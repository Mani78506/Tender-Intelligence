/**
 * NIT reader for TS / AP eProcurement tenders (NIC software).
 *
 * On demand (when a user opens Analyze) we open the tender on its portal, read the public tender
 * detail page, download the public tender documents, and extract PQ parameters — minimum quantities
 * in any one FY, similar-work value, turnover, liquid assets, bid-capacity formula, experience window,
 * equipment — with Gemini (gemini-2.5-flash by default), falling back to rule-based parsing.
 * Results are cached per tender + closing date (a corrigendum that moves the date triggers a re-read).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import * as cheerio from 'cheerio';
import { acquireBrowserSlot, launchChromium } from './browser.ts';
import { proxyFor } from './proxy.ts';
import { GoogleGenAI, Type } from '@google/genai';
import type { Tender } from '../src/types/tender.ts';
import type { NitDetails, NitQuantity, NitSummary } from '../src/types/nit.ts';
import { summarizeNit } from '../src/utils/nitSummary.ts';
import { generateWithFallback, geminiApiKey } from './geminiConfig.ts';

/** A reading whose AI step failed (Gemini busy) is retried on the next open after this long. */
const AI_RETRY_MS = 20 * 60_000;
import { docxToText, readZipEntries, xlsxToText } from './officeText.ts';
import { extractPdfText } from './pdfText.ts';
import { mapQuantity, normalizeQty, parseNitClauses, toCr } from './nitParse.ts';
import { dataDir } from './tenderStore.ts';

const PORTAL_URL: Record<string, string> = {
  TS: 'https://tender.telangana.gov.in/',
  AP: 'https://tender.apeprocurement.gov.in/',
};
const MAX_DOCS = 3;
const MAX_DOC_BYTES = 20 * 1024 * 1024;
const ERROR_CACHE_MS = 10 * 60_000;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const cacheDir = () => path.join(dataDir(), 'nit');
const cacheFile = (id: string) => path.join(cacheDir(), `${id.replace(/[^a-z0-9-]/gi, '_')}.json`);

export interface CacheEntry {
  closingDate: string;
  details: NitDetails;
}

const inFlight = new Map<string, Promise<NitDetails>>();
let queue: Promise<unknown> = Promise.resolve();

/** One browser at a time — keeps memory predictable next to the scheduled scrapes. */
function serial<T>(job: () => Promise<T>): Promise<T> {
  const run = queue.then(job, job);
  queue = run.catch(() => undefined);
  return run;
}

function base(tender: Tender, status: NitDetails['status'], message?: string): NitDetails {
  return {
    tenderId: tender.id,
    fetchedAt: new Date().toISOString(),
    status,
    engine: 'none',
    message,
    documents: [],
    periodMonths: null,
    emdRupees: null,
    formOfContract: null,
    jvAllowed: null,
    typeOfWork: null,
    quantitiesClausePresent: false,
    minQuantities: [],
    experienceYears: null,
    similarWorkValueCr: null,
    similarWorkClause: 'absent',
    turnoverRequirementCr: null,
    liquidAssetsCr: null,
    bidCapacityMultiplier: null,
    bidCapacityFormula: null,
    equipment: [],
    notes: [],
  };
}

/** CAPTCHA portals: NIT parameters from the details page read during the sync (documents need the portal's CAPTCHA). */
function fromPortalDetails(tender: Tender): NitDetails {
  const d = tender.portalDetails!;
  const out = base(tender, 'ready');
  out.engine = 'portal';
  out.fetchedAt = d.readAt;
  out.periodMonths = d.periodMonths;
  out.emdRupees = d.emdRupees;
  out.equipment = d.equipment;
  out.portalFacts = d.facts;
  out.portalDocuments = d.documents;
  if (d.location) out.notes.push(`Location: ${d.location}`);
  if (d.preBidMeeting) out.notes.push(`Pre-bid meeting: ${d.preBidMeeting}`);
  if (d.tenderFeeRupees) out.notes.push(`Tender fee: ₹${d.tenderFeeRupees.toLocaleString('en-IN')}`);
  out.message = "Read from the portal's tender details page. Minimum quantities and similar-work values are in the NIT documents, which the portal releases only after its own CAPTCHA.";
  return out;
}

/** GeM: the bid document PDF is public (no CAPTCHA). Downloaded in a browser session (GeM's firewall blocks plain requests). */
async function readGemNit(tender: Tender): Promise<NitDetails> {
  const started = Date.now();
  const marks: Record<string, number> = {};
  const out = base(tender, 'ready');
  const docs: Downloaded[] = [];
  const url = tender.verifyUrl;
  const release = await acquireBrowserSlot();
  let browser: Awaited<ReturnType<typeof launchChromium>> | undefined;
  try {
    browser = await launchChromium();
    // No custom user-agent: GeM's firewall serves an HTML page instead of the PDF when the browser's identity is altered
    const page = await (await browser.newContext({ acceptDownloads: true })).newPage();
    // GeM's firewall cookies are in place once the page's own first bid list has loaded
    const listLoaded = page.waitForResponse((res) => /\/all-bids-data/.test(res.url()), { timeout: 45_000 }).catch(() => null);
    await page.goto('https://bidplus.gem.gov.in/all-bids', { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await listLoaded;
    let r = await page.request.get(url, { timeout: 60_000 });
    if ((await r.body()).subarray(0, 5).toString() !== '%PDF-') {
      await page.waitForTimeout(2000);
      r = await page.request.get(url, { timeout: 60_000 });
    }
    const buf = await r.body();
    if (r.ok() && buf.subarray(0, 5).toString() === '%PDF-' && buf.length <= MAX_DOC_BYTES) docs.push({ name: `GeM bid document ${tender.tenderNumber}.pdf`, buf });
    else out.message = `GeM did not return the bid document (HTTP ${r.status()}, ${r.headers()['content-type'] ?? 'unknown type'}).`;
  } catch (err) {
    out.status = 'error';
    out.message = `GeM could not be reached: ${err instanceof Error ? err.message.split(String.fromCharCode(10))[0].slice(0, 160) : 'unknown error'}`;
  } finally {
    await browser?.close().catch(() => {});
    release();
  }
  marks.docs = Date.now();
  if (!docs.length) return out;
  return analyzeDocuments(tender, out, docs, started, marks);
}

export async function getNitDetails(tender: Tender, refresh = false): Promise<NitDetails> {
  if (tender.sourceMode === 'gem') return cachedRead(tender, refresh, () => readGemNit(tender));
  if (tender.sourceMode === 'portal_session') {
    if (tender.portalDetails) return fromPortalDetails(tender);
    return base(tender, 'unsupported', 'Details for this tender have not been read yet — the next portal sync with "Read tender details" on will add them.');
  }
  if (!['TS', 'AP'].includes(tender.jurisdiction) || !tender.portalRefs) {
    return base(
      tender,
      'unsupported',
      tender.jurisdiction === 'IREPS' || tender.jurisdiction === 'CENTRAL'
        ? 'Automatic NIT reading is available for Telangana and AP eProcurement tenders.'
        : 'Portal reference for this tender is not available yet — it appears after the next sync.'
    );
  }
  return cachedRead(tender, refresh, () => readNit(tender));
}

/** Readings cached before a unit-conversion fix get the current conversion (e.g. steel in kg → MT). */
function withCurrentUnits(d: NitDetails): NitDetails {
  return { ...d, minQuantities: d.minQuantities.map((q) => ({ ...q, normalizedQty: normalizeQty(q.quantity, q.unit, q.mapsTo) })) };
}

/** The cached reading when it is still valid for this tender (same closing date, not an expired error / AI retry). */
export async function freshCachedNit(tender: Pick<Tender, 'id' | 'closingDate'>): Promise<NitDetails | null> {
  try {
    const cached = JSON.parse(await fs.readFile(cacheFile(tender.id), 'utf8')) as CacheEntry;
    const age = Date.now() - Date.parse(cached.details.fetchedAt);
    const fresh = cached.details.status === 'ready' ? !(cached.details.aiPending && age > AI_RETRY_MS) : age < ERROR_CACHE_MS;
    return cached.closingDate === tender.closingDate && fresh ? withCurrentUnits(cached.details) : null;
  } catch {
    return null;
  }
}

/** True while a reading for this tender is running (on-demand or background). */
export const nitReading = (id: string) => inFlight.has(id);

/** Cached per tender (re-read when the closing date changes, after errors, or when Gemini was busy). */
async function cachedRead(tender: Tender, refresh: boolean, reader: () => Promise<NitDetails>): Promise<NitDetails> {
  if (!refresh) {
    const cached = await freshCachedNit(tender);
    if (cached) return cached;
  }
  const existing = inFlight.get(tender.id);
  if (existing) return existing;
  const job = serial(reader)
    .then(async (details) => {
      await writeEntry({ closingDate: tender.closingDate, details });
      return details;
    })
    .finally(() => inFlight.delete(tender.id));
  inFlight.set(tender.id, job);
  return job;
}

/* ------------------------------------------------------------------------------------------ */
/* Summary index (list badges) · mirror to the live site                                        */
/* ------------------------------------------------------------------------------------------ */

/** tenderId → { closingDate, summary } for every cached reading; loaded from disk once. */
let index: Map<string, { closingDate: string; summary: NitSummary }> | null = null;
let indexLoading: Promise<Map<string, { closingDate: string; summary: NitSummary }>> | null = null;

async function loadIndex() {
  if (index) return index;
  indexLoading ??= (async () => {
    const map = new Map<string, { closingDate: string; summary: NitSummary }>();
    const prune = Date.now() - 14 * 86_400_000;
    let names: string[] = [];
    try {
      names = (await fs.readdir(cacheDir())).filter((n) => n.endsWith('.json'));
    } catch {
      /* no cache yet */
    }
    for (const n of names) {
      try {
        const e = JSON.parse(await fs.readFile(path.join(cacheDir(), n), 'utf8')) as CacheEntry;
        // Tenders closed more than two weeks ago: drop the file
        if (Date.parse(e.closingDate) < prune) {
          await fs.unlink(path.join(cacheDir(), n)).catch(() => {});
          continue;
        }
        if (e.details?.tenderId) map.set(e.details.tenderId, { closingDate: e.closingDate, summary: summarizeNit(withCurrentUnits(e.details)) });
      } catch {
        /* unreadable entry */
      }
    }
    index = map;
    return map;
  })();
  return indexLoading;
}

async function writeEntry(entry: CacheEntry) {
  try {
    await fs.mkdir(cacheDir(), { recursive: true });
    await fs.writeFile(cacheFile(entry.details.tenderId), JSON.stringify(entry));
    (await loadIndex()).set(entry.details.tenderId, { closingDate: entry.closingDate, summary: summarizeNit(entry.details) });
  } catch (err) {
    console.error('[nit] cache write failed:', err instanceof Error ? err.message : err);
  }
}

/** Summaries of the readings that belong to these tenders (same closing date → still valid). */
export async function nitSummariesFor(tenders: Array<Pick<Tender, 'id' | 'closingDate'>>): Promise<NitSummary[]> {
  const map = await loadIndex();
  const out: NitSummary[] = [];
  for (const t of tenders) {
    const e = map.get(t.id);
    if (e && e.closingDate === t.closingDate && e.summary.status === 'ready') out.push(e.summary);
  }
  return out;
}

/** Office PC → live site: every successful reading of a still-open tender (full details, for the drawer too). */
export async function nitEntriesForMirror(since = 0): Promise<CacheEntry[]> {
  const map = await loadIndex();
  const now = Date.now();
  const out: CacheEntry[] = [];
  for (const [id, e] of map) {
    if (e.summary.status !== 'ready' || Date.parse(e.closingDate) < now || Date.parse(e.summary.fetchedAt) < since) continue;
    try {
      out.push(JSON.parse(await fs.readFile(cacheFile(id), 'utf8')) as CacheEntry);
    } catch {
      /* removed meanwhile */
    }
  }
  return out;
}

const NIT_ID = /^[\w.-]{1,120}$/;

/** Live site: store readings sent by the office PC (a newer local reading is kept). */
export async function ingestNitEntries(input: unknown[]): Promise<{ stored: number; skipped: number }> {
  const map = await loadIndex();
  let stored = 0;
  let skipped = 0;
  for (const raw of input.slice(0, 5000)) {
    const e = raw as Partial<CacheEntry> | null;
    const d = e?.details as NitDetails | undefined;
    const valid =
      !!d && typeof e?.closingDate === 'string' && Number.isFinite(Date.parse(e.closingDate)) && typeof d.tenderId === 'string' && NIT_ID.test(d.tenderId) &&
      d.status === 'ready' && typeof d.fetchedAt === 'string' && Array.isArray(d.documents) && Array.isArray(d.minQuantities) && Array.isArray(d.notes) && Array.isArray(d.equipment);
    if (!valid) {
      skipped++;
      continue;
    }
    const mine = map.get(d.tenderId);
    if (mine && mine.closingDate === e.closingDate && Date.parse(mine.summary.fetchedAt) >= Date.parse(d.fetchedAt) && !mine.summary.aiPending) {
      skipped++;
      continue;
    }
    await writeEntry({ closingDate: e.closingDate!, details: d });
    stored++;
  }
  return { stored, skipped };
}

/* ----------------------------------------------------------------------------------------- */

interface Downloaded {
  name: string;
  buf: Buffer;
}

async function readNit(tender: Tender): Promise<NitDetails> {
  const started = Date.now();
  const marks: Record<string, number> = {};
  const out = base(tender, 'ready');
  const refs = tender.portalRefs!;
  let browser: Awaited<ReturnType<typeof launchChromium>> | undefined;
  const docs: Downloaded[] = [];
  let detailHtml = '';
  const release = await acquireBrowserSlot();
  try {
    browser = await launchChromium();
    const proxy = proxyFor(tender.jurisdiction);
    const ctx = await browser.newContext({ ignoreHTTPSErrors: true, acceptDownloads: true, userAgent: UA, ...(proxy ? { proxy } : {}) });
    const page = await ctx.newPage();
    page.setDefaultTimeout(30_000);
    await page.goto(PORTAL_URL[tender.jurisdiction], { waitUntil: 'domcontentloaded', timeout: 40_000 });
    await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
    await page.waitForSelector('form[name=loginForm]', { timeout: 20_000 });

    // 1) Search-page form fields (session + CSRF) and the public tender detail page
    const prep = await page.evaluate(async (r) => {
      const form = document.forms.namedItem('loginForm');
      if (!form) throw new Error('Portal session form missing');
      const initial = new FormData(form);
      initial.set('hdnType', 'current');
      const html = await (await fetch('/TenderDetailsHome.html', { method: 'POST', body: new URLSearchParams(initial as unknown as Record<string, string>) })).text();
      const sform = new DOMParser().parseFromString(html, 'text/html').querySelector<HTMLFormElement>('form#tenderDetailsHome');
      if (!sform) throw new Error('Search form missing');
      const fields: Record<string, string> = {};
      new FormData(sform).forEach((v, k) => (fields[k] = String(v)));
      const vf = new URLSearchParams(fields);
      vf.set('popUPRequestParameter', 'popUPRequestParameter');
      vf.set('hdnPreviousPage', 'TenderDetailsHome.html');
      vf.set('hdnIndentID', r.indentId);
      vf.set('hdnTenderCategory', r.category);
      vf.set('hdnProcurementID', r.procurementId);
      const detail = await (await fetch('/ViewTender.html', { method: 'POST', body: vf })).text();
      return { fields, detail };
    }, refs);
    detailHtml = prep.detail;

    // 2) Documents page — a real navigation so the portal's own downloadFun() works
    await page.evaluate(
      ({ fields, r }) => {
        const f = document.createElement('form');
        f.method = 'POST';
        f.action = '/ViewTenderDocuments.html';
        const all = { ...fields, popUPRequestParameter: 'popUPRequestParameter', hdnFromStatus: 'moretenders', hdnPreviousPage: 'TenderDetailsHome.html', hdnProcurementID: r.procurementId, hdnIndentID: r.indentId };
        for (const [k, v] of Object.entries(all)) {
          const i = document.createElement('input');
          i.type = 'hidden';
          i.name = k;
          i.value = v;
          f.appendChild(i);
        }
        document.body.appendChild(f);
        setTimeout(() => f.submit(), 0);
      },
      { fields: prep.fields, r: refs }
    );
    await page.waitForLoadState('domcontentloaded', { timeout: 30_000 });
    await page.waitForTimeout(800);
    // downloadFun() calls the portal's temp() (encrypts the form), defined by a script loaded last on the page
    await page.waitForFunction(() => typeof (window as unknown as { temp?: unknown }).temp === 'function', null, { timeout: 15_000 }).catch(() => {});

    marks.portal = Date.now();
    const links = await page.evaluate(() =>
      Array.from(document.querySelectorAll('a[onclick*="downloadFun"]')).map((a) => ({ js: a.getAttribute('onclick') || '', label: (a.textContent || '').trim() }))
    );
    const candidates = links
      .map((l) => ({ ...l, name: /downloadFun\('[^']*',\s*'([^']+)'/.exec(l.js)?.[1] || l.label || 'document' }))
      .filter((l) => !/drawing|\.dwg|\.jpe?g|\.png|photo|map\b|layout/i.test(l.name))
      .sort((a, b) => score(b.name) - score(a.name))
      .slice(0, MAX_DOCS);
    if (!links.length) out.notes.push('No downloadable tender documents are published for this tender yet.');

    for (const c of candidates) {
      try {
        const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.evaluate((js) => new Function(js)(), c.js)]);
        const file = await dl.path();
        if (!file) continue;
        const buf = await fs.readFile(file);
        if (buf.length > MAX_DOC_BYTES) {
          out.notes.push(`${c.name} is larger than 20 MB — not read.`);
          continue;
        }
        docs.push({ name: dl.suggestedFilename() || c.name, buf });
        if (process.env.NIT_SAVE_DOCS) {
          const dir = path.join(cacheDir(), 'files', tender.id);
          await fs.mkdir(dir, { recursive: true }).catch(() => {});
          await fs.writeFile(path.join(dir, (dl.suggestedFilename() || c.name).replace(/[\\/:*?"<>|]/g, '_')), buf).catch(() => {});
        }
      } catch (err) {
        out.notes.push(`Could not download ${c.name}: ${err instanceof Error ? err.message.split('\n')[0].slice(0, 100) : 'error'}`);
      }
    }
    // Documents exist but none came down: keep the detail-page fields, read again later
    if (candidates.length && !docs.length) out.aiPending = true;
  } catch (err) {
    out.status = docs.length || detailHtml ? 'ready' : 'error';
    out.message = `Portal could not be read: ${err instanceof Error ? err.message.split('\n')[0].slice(0, 160) : 'unknown error'}`;
  } finally {
    await browser?.close().catch(() => {});
    release();
  }

  marks.docs = Date.now();
  if (process.env.NIT_SAVE_DOCS && detailHtml) {
    await fs.mkdir(path.join(cacheDir(), 'files', tender.id), { recursive: true }).catch(() => {});
    await fs.writeFile(path.join(cacheDir(), 'files', tender.id, '_detail.html'), detailHtml).catch(() => {});
  }
  applyDetailPage(out, detailHtml);
  return analyzeDocuments(tender, out, docs, started, marks);
}

/** Shared by every source: unpack bundles, read text (or send scans to Gemini), extract PQ clauses. */
async function analyzeDocuments(tender: Tender, out: NitDetails, docs: Downloaded[], started: number, marks: Record<string, number>): Promise<NitDetails> {

  // 3) Unpack ZIP bundles (departments often upload "SBD.zip" / "NIT.zip" holding the .docx / .pdf / .xlsx)
  const files: Downloaded[] = [];
  for (const d of docs) {
    if (sniff(d) !== 'zip') {
      files.push(d);
      continue;
    }
    try {
      const inner = readZipEntries(d.buf, (n) => /\.(docx|pdf|xlsx)$/i.test(n) && !/__MACOSX|\/\./.test(n));
      const sorted = [...inner].filter(([, b]) => b.length > 0 && b.length <= MAX_DOC_BYTES).sort(([a], [b]) => score(b) - score(a));
      for (const [n, b] of sorted.slice(0, 4)) files.push({ name: `${d.name} › ${n.split('/').pop()}`, buf: b });
      if (!sorted.length) out.notes.push(`${d.name}: archive has no readable .docx / .pdf / .xlsx files.`);
    } catch {
      out.notes.push(`${d.name}: archive could not be opened.`);
    }
  }

  // 4) Documents → text (or raw PDF for Gemini when it is a scan)
  const texts: string[] = [];
  const scannedPdfs: Downloaded[] = [];
  for (const d of files) {
    const kind = sniff(d);
    let text = '';
    try {
      if (kind === 'docx') text = docxToText(d.buf);
      else if (kind === 'xlsx') text = xlsxToText(d.buf);
      else if (kind === 'pdf') text = extractPdfText(d.buf).text;
    } catch {
      text = '';
    }
    if (text.replace(/\s/g, '').length > 200) {
      texts.push(`===== ${d.name} =====\n${text}`);
      out.documents.push({ name: d.name, bytes: d.buf.length, read: 'text' });
    } else if (kind === 'pdf') {
      scannedPdfs.push(d);
      out.documents.push({ name: d.name, bytes: d.buf.length, read: geminiApiKey() ? 'ai' : 'unreadable' });
    } else {
      out.documents.push({ name: d.name, bytes: d.buf.length, read: 'unreadable' });
      out.notes.push(`${d.name}: format not readable (${kind}).`);
    }
  }
  const fullText = texts.join('\n\n');

  // 4) Clauses — rules first (fast, deterministic), Gemini when configured
  const { quantitiesWindowHasNumbers, ...rules } = parseNitClauses(fullText);
  Object.assign(out, rules);
  out.engine = fullText ? 'rules' : 'none';

  const key = geminiApiKey();
  marks.text = Date.now();
  if (key && (fullText || scannedPdfs.length)) {
    try {
      const ai = await extractWithGemini(key, fullText, scannedPdfs);
      mergeAi(out, ai);
      out.engine = 'gemini';
    } catch (err) {
      out.aiPending = true;
      const msg = err instanceof Error ? err.message : String(err);
      out.notes.push(
        /503|429|UNAVAILABLE|RESOURCE_EXHAUSTED|high demand|no answer/i.test(msg)
          ? 'Gemini is busy right now — showing rule-based reading. Gemini will re-read this NIT automatically on a later open (or click Re-read).'
          : `Gemini reading failed (${msg.split(String.fromCharCode(10))[0].slice(0, 120)}) — rule-based results shown.`
      );
    }
  } else if (scannedPdfs.length) {
    out.notes.push('Some documents are scanned PDFs — configure GEMINI_API_KEY to read them.');
  }

  marks.ai = Date.now();
  if (out.quantitiesClausePresent && !out.minQuantities.length) {
    // Only claim "left empty" when the text after the clause really has no quantity in it
    out.notes.push(
      quantitiesWindowHasNumbers
        ? 'The NIT lists minimum quantities but they could not be read reliably — check the NIT document.'
        : 'The NIT has a minimum-quantities clause but the department left the table empty.'
    );
  }
  if (out.similarWorkClause === 'blank') out.notes.push('Similar-work value is left blank in the NIT ("Rs.____").');
  if (!docs.length && out.status === 'ready' && !out.message) out.message = 'Tender documents could not be downloaded; detail-page fields only.';
  console.log(`[nit] ${tender.jurisdiction} ${tender.tenderNumber}: ${docs.length} doc(s), ${out.minQuantities.length} qty row(s), engine ${out.engine}, ${((Date.now() - started) / 1000).toFixed(0)}s (${phaseTimes(started, marks)})`);
  return out;
}

function phaseTimes(started: number, marks: Record<string, number>): string {
  let prev = started;
  return Object.entries(marks)
    .map(([k, t]) => {
      const d = ((t - prev) / 1000).toFixed(1);
      prev = t;
      return `${k} ${d}s`;
    })
    .join(' · ');
}

function score(name: string): number {
  const n = name.toLowerCase();
  let s = 0;
  if (/nit|tender\s*doc|bid\s*doc|\btd\b|sbd|tender notice|eligib|pq/.test(n)) s += 5;
  if (/\.docx?$|\.pdf$/.test(n)) s += 3;
  if (/boq|schedule|price/.test(n)) s += 1;
  return s;
}

function sniff(d: Downloaded): 'docx' | 'xlsx' | 'pdf' | 'doc' | 'zip' | 'other' {
  const head = d.buf.subarray(0, 4).toString('latin1');
  if (head.startsWith('%PDF')) return 'pdf';
  if (head.startsWith('PK')) {
    try {
      const marker = readZipEntries(d.buf, (n) => n === 'word/document.xml' || n === 'xl/workbook.xml');
      if (marker.has('word/document.xml')) return 'docx';
      if (marker.has('xl/workbook.xml')) return 'xlsx';
    } catch {
      return 'other';
    }
    return 'zip';
  }
  if (d.buf.readUInt32BE(0) === 0xd0cf11e0) return 'doc'; // legacy .doc / .xls (OLE)
  return 'other';
}

/** Public tender detail page: period of completion, EMD, contract form, JV, type of work. */
function applyDetailPage(out: NitDetails, html: string) {
  if (!html) return;
  const $ = cheerio.load(html);
  const fields = new Map<string, string>();
  $('tr').each((_, row) => {
    const cells = $(row).children('td,th').map((__, c) => $(c).text().replace(/\s+/g, ' ').trim()).get();
    for (let i = 0; i + 1 < cells.length; i += 2) if (cells[i] && cells[i + 1] && !fields.has(cells[i].toLowerCase())) fields.set(cells[i].toLowerCase(), cells[i + 1]);
  });
  const get = (re: RegExp) => [...fields].find(([k]) => re.test(k))?.[1] ?? '';
  const months = Number(get(/period of completion/).replace(/[^\d.]/g, ''));
  if (months > 0 && months < 240) out.periodMonths = months;
  out.formOfContract = get(/^form of contract/) || null;
  out.jvAllowed = get(/consortium|joint venture/) || null;
  out.typeOfWork = get(/^type of work/) || null;
  const text = $('body').text().replace(/\s+/g, ' ');
  // TS: "… EMD Applicable Rs.139500.00", AP: "Bid Security (INR) Rs.5278134.00"
  const emdField = get(/^bid security \(inr\)$/);
  const emd = /Rs\.?\s*([\d,]+(?:\.\d+)?)/i.exec(emdField) ?? /(?:Bid Security|EMD)[^\n]{0,160}?Rs\.?\s*([\d,]+(?:\.\d+)?)/i.exec(text);
  if (emd) {
    const v = Number(emd[1].replace(/,/g, ''));
    if (v > 0) out.emdRupees = v;
  }
}

/* ---------------- Gemini ---------------- */

interface AiClauses {
  emdRupees?: number | null;
  quantitiesClausePresent?: boolean;
  minQuantities?: Array<{ item?: string; quantity?: number | null; unit?: string | null }>;
  experienceYears?: number | null;
  similarWorkValueCr?: number | null;
  similarWorkClause?: 'filled' | 'blank' | 'absent';
  turnoverRequirementCr?: number | null;
  liquidAssetsCr?: number | null;
  bidCapacityMultiplier?: number | null;
  equipment?: Array<{ item?: string; qty?: string }>;
  notes?: string[];
}

const NIT_PROMPT = `You read an Indian government tender document — a state eProcurement NIT, a CPPP tender document or a GeM (Government e-Marketplace) bid document — and extract the bidder pre-qualification (PQ) requirements as JSON.

Extract exactly what the document states — never invent or estimate values. Use null when a value is absent or left blank (e.g. "Rs.________ Lakhs").

- quantitiesClausePresent: true if there is a clause like "should have executed the following minimum quantities of items in any one financial year".
- minQuantities: the rows of that minimum-quantities table: item description, quantity (number), unit as written (Cum, MT, RMT, Km, Sqm, Nos…). Empty list if the table is empty. Do NOT use BOQ / schedule of quantities here.
- experienceYears: the window, e.g. "during the last ten financial years" → 10.
- similarWorkValueCr: value in "completed similar nature of works of value not less than Rs. X" converted to ₹ crore (1 crore = 100 lakh). similarWorkClause: "filled" if a number is given, "blank" if the amount is left empty, "absent" if there is no such clause.
- turnoverRequirementCr: minimum annual turnover required, in ₹ crore.
- liquidAssetsCr: liquid assets / credit facilities / solvency required, in ₹ crore.
- bidCapacityMultiplier: k in the bid capacity formula "(k A N − B)" — e.g. "(3AN-B)" → 3, "(2AN-B)" → 2.
- equipment: key & critical equipment required with quantities.
- emdRupees: EMD / bid security amount in rupees (GeM: "EMD Amount"); null if exempted or not stated.
- GeM wording: "Minimum Average Annual Turnover of the bidder" → turnoverRequirementCr (convert lakh/rupees to crore); "Years of Past Experience Required" → experienceYears; "Past Performance" (% of bid quantity supplied earlier) and "Past Experience of Similar Services" → mention in notes with the percentage.
- notes: up to 4 short notes on anything unusual in the PQ (e.g. registration class required, JV conditions, MSE / startup exemptions).`;

const NIT_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    quantitiesClausePresent: { type: Type.BOOLEAN },
    minQuantities: {
      type: Type.ARRAY,
      items: { type: Type.OBJECT, properties: { item: { type: Type.STRING }, quantity: { type: Type.NUMBER, nullable: true }, unit: { type: Type.STRING, nullable: true } }, required: ['item'] },
    },
    experienceYears: { type: Type.INTEGER, nullable: true },
    similarWorkValueCr: { type: Type.NUMBER, nullable: true },
    similarWorkClause: { type: Type.STRING, enum: ['filled', 'blank', 'absent'] },
    turnoverRequirementCr: { type: Type.NUMBER, nullable: true },
    liquidAssetsCr: { type: Type.NUMBER, nullable: true },
    emdRupees: { type: Type.NUMBER, nullable: true },
    bidCapacityMultiplier: { type: Type.NUMBER, nullable: true },
    equipment: { type: Type.ARRAY, items: { type: Type.OBJECT, properties: { item: { type: Type.STRING }, qty: { type: Type.STRING } } } },
    notes: { type: Type.ARRAY, items: { type: Type.STRING } },
  },
  required: ['quantitiesClausePresent', 'minQuantities', 'similarWorkClause'],
};

/** Keep the PQ-relevant parts of very long bid documents (quantities, financial, capacity, equipment). */
function focusText(text: string, max = 120_000): string {
  if (text.length <= max) return text;
  const lines = text.split('\n');
  const keep = new Set<number>();
  lines.forEach((l, i) => {
    if (/minimum\s+quantit|similar\s+nature|turnover|liquid\s+assets|solvency|bid\s+capacity|\bAN\s*-\s*B|equipment|experience|qualif|eligib|registration|class/i.test(l)) {
      for (let j = Math.max(0, i - 3); j <= Math.min(lines.length - 1, i + 25); j++) keep.add(j);
    }
  });
  const focused = [...keep].sort((a, b) => a - b).map((i) => lines[i]).join('\n');
  return (focused.length > 2000 ? focused : text).slice(0, max);
}

async function extractWithGemini(key: string, text: string, scanned: Downloaded[]): Promise<AiClauses> {
  const ai = new GoogleGenAI({ apiKey: key });
  const parts: Array<Record<string, unknown>> = [];
  for (const d of scanned.slice(0, 2)) parts.push({ inlineData: { mimeType: 'application/pdf', data: d.buf.toString('base64') } });
  if (text) parts.push({ text: `TENDER DOCUMENT TEXT (table cells separated by " | "):\n${focusText(text)}` });
  parts.push({ text: NIT_PROMPT });
  const { response } = await generateWithFallback(ai, {
    contents: [{ role: 'user', parts }],
    config: { responseMimeType: 'application/json', responseSchema: NIT_SCHEMA, temperature: 0 },
  }, 60_000);
  if (!response.text) throw new Error('empty response');
  return JSON.parse(response.text) as AiClauses;
}

const pos = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);

/** Gemini values win where present; rule-based values fill gaps. Everything is validated. */
function mergeAi(out: NitDetails, ai: AiClauses) {
  if (typeof ai.quantitiesClausePresent === 'boolean') out.quantitiesClausePresent = out.quantitiesClausePresent || ai.quantitiesClausePresent;
  const aiQty: NitQuantity[] = (ai.minQuantities ?? [])
    .filter((q) => q.item && pos(q.quantity))
    .slice(0, 30)
    .map((q) => {
      const item = String(q.item).slice(0, 200);
      const unit = q.unit ? String(q.unit).slice(0, 20) : null;
      const mapsTo = mapQuantity(item, unit);
      return { item, quantity: q.quantity!, unit, mapsTo, normalizedQty: normalizeQty(q.quantity!, unit, mapsTo) };
    });
  if (aiQty.length) out.minQuantities = aiQty;
  const yrs = pos(ai.experienceYears);
  if (yrs && yrs <= 25) out.experienceYears = yrs;
  if (ai.similarWorkClause && ai.similarWorkClause !== 'absent') out.similarWorkClause = ai.similarWorkClause;
  out.similarWorkValueCr = pos(ai.similarWorkValueCr) ?? out.similarWorkValueCr;
  if (out.similarWorkValueCr) out.similarWorkClause = 'filled';
  out.turnoverRequirementCr = pos(ai.turnoverRequirementCr) ?? out.turnoverRequirementCr;
  out.liquidAssetsCr = pos(ai.liquidAssetsCr) ?? out.liquidAssetsCr;
  out.emdRupees = out.emdRupees ?? pos(ai.emdRupees);
  const k = pos(ai.bidCapacityMultiplier);
  if (k && k >= 1 && k <= 4) {
    out.bidCapacityMultiplier = k;
    out.bidCapacityFormula = `(${k} × A × N) − B`;
  }
  const eq = (ai.equipment ?? []).filter((e) => e.item).map((e) => ({ item: String(e.item).slice(0, 120), qty: String(e.qty ?? '').slice(0, 30) }));
  if (eq.length) out.equipment = eq.slice(0, 25);
  for (const n of (ai.notes ?? []).slice(0, 4)) if (typeof n === 'string' && n.trim()) out.notes.push(n.trim().slice(0, 200));
}

// Re-export for callers that only need amount parsing
export { toCr };
