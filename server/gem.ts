/**
 * GeM (Government e-Marketplace, bidplus.gem.gov.in) — public "All Bids" list, no CAPTCHA.
 *
 * GeM's firewall rejects plain HTTP clients, so this uses a headless browser and GeM's own page
 * controls, exactly as a visitor does: type a keyword in its search box, choose its
 * "Bid Start Date: Latest First" sort, and click its page numbers (10 bids per page). The results the
 * page receives are recorded. Runs on the server's schedule (default every 30 minutes):
 *   • PCMR's kinds of work only (GEM_KEYWORDS), newest first;
 *   • a keyword stops as soon as a page has only bids we already have (so later runs fetch just new bids);
 *   • at most GEM_PAGES_PER_KEYWORD pages per keyword per run (the first runs back-fill gradually);
 *   • a pause between page clicks to stay gentle with the portal.
 * Each bid's document (PDF) is public; the NIT panel reads it for EMD / turnover / experience.
 */
import type { Page } from 'playwright';
import type { Tender } from '../src/types/tender.ts';
import { acquireBrowserSlot, launchChromium } from './browser.ts';
import { inferCategory, inferDefaultMaterials, knownPortalTenderNumbers, replacePortalTenders } from './scraper.ts';

const LIST_URL = 'https://bidplus.gem.gov.in/all-bids';
const DOC_URL = (id: string | number) => `https://bidplus.gem.gov.in/showbidDocument/${id}`;
const CODE = 'GEM';

/** PCMR's work: civil works, water / UGD, drains & roads, buildings & interiors. */
const DEFAULT_KEYWORDS = [
  'construction', 'civil work', 'repair', 'renovation', 'road', 'pipeline', 'water supply', 'drainage', 'sewer',
  'building', 'painting', 'waterproofing', 'boundary wall', 'plumbing', 'interior',
];
const keywords = () =>
  (process.env.GEM_KEYWORDS?.split(',').map((k) => k.trim()).filter(Boolean) ?? DEFAULT_KEYWORDS).slice(0, 40);
const pagesPerKeyword = () => Math.min(Math.max(Number(process.env.GEM_PAGES_PER_KEYWORD) || 15, 1), 100);
const refreshMinutes = () => {
  const v = Number(process.env.GEM_REFRESH_MINUTES);
  return Number.isFinite(v) && v >= 0 ? v : 30;
};
const PAGE_GAP_MS = 1200;
const RUN_LIMIT_MS = 12 * 60_000;

type GemDoc = Record<string, unknown>;
const first = (v: unknown): string => (Array.isArray(v) ? String(v[0] ?? '') : v === undefined || v === null ? '' : String(v)).replace(/\s+/g, ' ').trim();

/** GeM's "…Z" sort dates are Indian wall-clock times (the list shows 11:39 AM for "11:39:38Z"). */
function gemDate(v: unknown): number | null {
  const s = first(v);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) return null;
  const ms = Date.parse(`${s.slice(0, 19)}+05:30`);
  return Number.isFinite(ms) ? ms : null;
}

/** Supplies that match a works keyword by accident ("LED luminaire for road lights", "cable for building"). */
const GOODS = /\b(luminaire|led\b|lamp|light fitting|street ?light|cable|capacitor|battery|computer|laptop|printer|toner|furniture|chair|uniform|blanket|medicine|drug|vehicle|tyre|spare|fan\b|motor\b|transformer|conductor|insulator|switchgear|ups\b|cctv|camera|stationery|paper)/i;
const WORKS = /\b(construction|construct|repair|renovation|civil|work|works|laying|excavation|painting|waterproof|plaster|masonry|road ?work|resurfac|boundary wall|drain|sewer|pipeline|plumbing|interior|fabrication|erection|installation of.*(pipe|tank))/i;

/** PCMR's world: works, not supplies. Keeps a bid when it reads like work, or is not an obvious supply item. */
export const isWorksBid = (title: string) => WORKS.test(title) || !GOODS.test(title);

export function mapGemDoc(d: GemDoc, now = Date.now()): Tender | null {
  // Reverse-auction rows carry their parent bid; clients bid on the bid (B) number
  const bidNumber = first(d.b_bid_number_parent) || first(d.b_bid_number);
  const docId = first(d.b_id_parent) || first(d.b_id) || first(d.id);
  const title = (first(d.b_category_name) || first(d.bd_category_name)).slice(0, 400);
  const closingMs = gemDate(d.final_end_date_sort);
  if (!bidNumber || !docId || title.length < 3 || !closingMs || closingMs <= now) return null;
  const ministry = first(d.ba_official_details_minName);
  const dept = first(d.ba_official_details_deptName);
  const authority = [ministry, dept].filter(Boolean).join(' › ') || 'Government buyer on GeM';
  const category = inferCategory(`${title} ${authority}`);
  const publishedMs = gemDate(d.final_start_date_sort);
  const qty = first(d.b_total_quantity);
  const ra = first(d.b_bid_number_parent) ? first(d.b_bid_number) : '';
  const highValue = first(d.is_high_value) === 'true';
  return {
    id: `gem-${bidNumber.toLowerCase().replace(/[^a-z0-9]/g, '')}`,
    tenderNumber: bidNumber,
    referenceNumber: ra ? `RA ${ra}` : undefined,
    detailStatus: 'listing_only',
    title,
    authority,
    authorityShort: (dept || ministry || 'GeM').slice(0, 80),
    jurisdiction: 'GEM',
    locationState: 'India',
    district: 'Not available',
    portalName: 'GeM — Government e-Marketplace',
    portalDomain: 'bidplus.gem.gov.in',
    portalUrl: LIST_URL,
    verifyUrl: DOC_URL(docId),
    category,
    domainTags: ['GEM', ...(ra ? ['Reverse auction'] : []), ...(highValue ? ['High value'] : [])],
    estimatedValueCr: 0,
    eligibility: 'UNKNOWN', // GeM lists do not publish a value
    matchScore: 0,
    matchScoreAvailable: false,
    closingDate: new Date(closingMs).toISOString(),
    daysRemaining: Math.ceil((closingMs - now) / 86_400_000),
    publishedDate: publishedMs ? new Date(publishedMs).toISOString() : '',
    completionPeriodMonths: 0,
    bidSystem: 'Single-Stage Two-Bid',
    scopeSummary: `GeM bid ${bidNumber}${qty && qty !== '1' ? ` · quantity ${qty}` : ''}${ra ? ` · reverse auction ${ra}` : ''}. The bid document (PDF) lists EMD, turnover, experience and past-performance criteria.`,
    keyMaterials: inferDefaultMaterials(category),
    sourceMode: 'gem',
    portalCode: CODE,
  };
}

export interface GemRunResult {
  ok: boolean;
  collected: number;
  added: number;
  keywords: Array<{ keyword: string; found: number | null; pages: number; fresh: number; stop: string }>;
  error?: string;
  ms: number;
}

let running: Promise<GemRunResult> | null = null;
let lastRun: (GemRunResult & { at: string }) | null = null;
export const getGemStatus = () => ({ enabled: refreshMinutes() > 0, everyMinutes: refreshMinutes(), running: !!running, lastRun });

async function collect(): Promise<GemRunResult> {
  const t0 = Date.now();
  const known = await knownPortalTenderNumbers(CODE);
  const tenders = new Map<string, Tender>();
  const result: GemRunResult = { ok: false, collected: 0, added: 0, keywords: [], ms: 0 };
  const release = await acquireBrowserSlot();
  let browser: Awaited<ReturnType<typeof launchChromium>> | undefined;
  try {
    browser = await launchChromium({ timeout: 30_000 });
    const page: Page = await (await browser.newContext()).newPage();
    page.setDefaultTimeout(30_000);

    // Every result list GeM's own page receives
    let responses = 0;
    let latest: { found: number; page: number; query: string; docs: GemDoc[] } | null = null;
    page.on('response', async (r) => {
      if (!/\/all-bids-data(\?|$)/.test(r.url())) return;
      try {
        const d = (await r.json()).response.response;
        const raw = decodeURIComponent((r.request().postData() || '').split('&')[0].replace(/^payload=/, ''));
        const p = JSON.parse(raw);
        latest = { found: Number(d.numFound) || 0, page: Number(p.page) || 1, query: String(p.param?.searchBid ?? ''), docs: Array.isArray(d.docs) ? d.docs : [] };
        responses++;
      } catch {
        /* not a result list */
      }
    });
    const waitList = async (before: number, ms = 25_000) => {
      const end = Date.now() + ms;
      while (Date.now() < end && responses <= before) await page.waitForTimeout(200);
      return responses > before;
    };

    await page.goto(LIST_URL, { waitUntil: 'networkidle', timeout: 60_000 });
    if (!(await page.locator('#searchBid').count())) throw new Error('GeM search box not found — the page may have changed or blocked this server.');

    for (const keyword of keywords()) {
      if (Date.now() - t0 > RUN_LIMIT_MS) break;
      const k = { keyword, found: null as number | null, pages: 0, fresh: 0, stop: '' };
      result.keywords.push(k);
      // 1) GeM's search box
      let before = responses;
      await page.locator('#searchBid').fill(keyword);
      const searchBtn = page.locator('#searchBidRA');
      if (await searchBtn.count()) await searchBtn.click();
      else await page.locator('#searchBid').press('Enter');
      if (!(await waitList(before))) {
        k.stop = 'no answer to the search';
        continue;
      }
      // 2) GeM's own sort: newest bids first
      before = responses;
      await page.evaluate("typeof sort === 'function' && sort('Bid-Start-Date-Latest')").catch(() => {});
      await waitList(before, 15_000);
      // 3) Pages, newest first, until we reach bids we already have
      for (let pg = 1; pg <= pagesPerKeyword(); pg++) {
        const cur = latest as { found: number; page: number; query: string; docs: GemDoc[] } | null;
        if (!cur || cur.query !== keyword) break;
        k.found = cur.found;
        k.pages = pg;
        let knownOnPage = 0;
        for (const d of cur.docs) {
          const t = mapGemDoc(d);
          if (!t) continue;
          if (!isWorksBid(t.title)) {
            if (known.has(t.tenderNumber)) knownOnPage++;
            continue;
          }
          if (known.has(t.tenderNumber)) knownOnPage++;
          else if (!tenders.has(t.id)) k.fresh++;
          tenders.set(t.id, t);
        }
        if (cur.docs.length && knownOnPage === cur.docs.length) {
          k.stop = 'caught up';
          break;
        }
        if (cur.docs.length < 10 || pg * 10 >= cur.found) {
          k.stop = 'end of results';
          break;
        }
        if (pg === pagesPerKeyword()) {
          k.stop = 'page limit for this run — continues next run';
          break;
        }
        // GeM's pager: the link to the next page number
        before = responses;
        await page.waitForTimeout(PAGE_GAP_MS);
        const link = page.locator(`a[href="#page-${pg + 1}"]`).first();
        if (!(await link.count())) {
          k.stop = 'no next page link';
          break;
        }
        await link.click();
        if (!(await waitList(before))) {
          k.stop = 'next page did not load';
          break;
        }
      }
      await page.waitForTimeout(PAGE_GAP_MS);
    }

    const list = [...tenders.values()];
    const saved = await replacePortalTenders(CODE, list, false, 'local');
    result.ok = true;
    result.collected = list.length;
    result.added = saved.added;
  } catch (err) {
    result.error = err instanceof Error ? err.message.split('\n')[0].slice(0, 200) : 'GeM collection failed';
    // Keep what was read before the failure
    if (tenders.size) {
      const saved = await replacePortalTenders(CODE, [...tenders.values()], false, 'local');
      result.collected = tenders.size;
      result.added = saved.added;
    }
  } finally {
    await browser?.close().catch(() => {});
    release();
  }
  result.ms = Date.now() - t0;
  console.log(
    `[gem] ${result.ok ? 'ok' : 'failed'} in ${Math.round(result.ms / 1000)} s: ${result.collected} bids seen, +${result.added} new` +
      `${result.error ? ` — ${result.error}` : ''} · ${result.keywords.map((k) => `${k.keyword} ${k.fresh}/${k.found ?? '?'}`).join(', ')}`
  );
  return result;
}

/** Run once now (or join the run in progress). */
export function runGemNow(): Promise<GemRunResult> {
  if (running) return running;
  running = collect()
    .then((r) => {
      lastRun = { ...r, at: new Date().toISOString() };
      return r;
    })
    .finally(() => {
      running = null;
    });
  return running;
}

/** Server schedule: first run 2 minutes after start, then every GEM_REFRESH_MINUTES (0 = off). */
export function startGemScheduler() {
  const minutes = refreshMinutes();
  if (!minutes) {
    console.log('[gem] automatic GeM collection is off (GEM_REFRESH_MINUTES=0)');
    return;
  }
  setTimeout(() => void runGemNow(), 2 * 60_000);
  setInterval(() => void runGemNow(), minutes * 60_000);
  console.log(`[gem] GeM bids (${keywords().length} keywords) collected every ${minutes} min`);
}
