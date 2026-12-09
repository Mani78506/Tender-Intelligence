/**
 * Portal sync for CAPTCHA-protected NIC GePNIC portals (CPPP, etenders.gov.in, most states).
 *
 * The server opens the portal's Active Tenders page in a headless browser and shows the portal's own
 * CAPTCHA picture inside our app. A person (admin or client) types what they see; the server enters it
 * on the portal and presses Search. Nothing solves or guesses the CAPTCHA — a person always answers it.
 *
 * One CAPTCHA = one batch. After the answer the server works on its own: it sorts by published date,
 * takes the largest "Items Per Page", reads the list page by page with the portal's own pager and opens
 * each tender's details page (same session, no further CAPTCHA). It stops when the batch is full, when
 * a "new tenders" run reaches tenders already collected, or the moment the portal wants another CAPTCHA
 * — it never asks twice. The next run continues where this one stopped.
 *
 * No screen needed, so it also runs on a cloud host (when the portal accepts that host's network).
 */
import { chromium, type Browser, type Page } from 'playwright';
import type { Tender } from '../src/types/tender.ts';
import { acquireBrowserSlot } from './browser.ts';
import { GEPNIC_PORTALS, gepnicPortal, type GepnicPortal } from './gepnicPortals.ts';
import { mapGepnicRow, type RawGepnicRow } from './gepnicMap.ts';
import { getPortalCursor, knownPortalTenderNumbers, replacePortalTenders, setPortalCursor, storedPortalDetails } from './scraper.ts';
import { parsePortalDetails } from './gepnicDetails.ts';
import { parseIrepsDate } from './irepsAssisted.ts';
import { pushToLive } from './relayMirror.ts';

export type PortalSyncState = 'idle' | 'starting' | 'waiting_captcha' | 'checking_captcha' | 'collecting' | 'saving' | 'done' | 'error' | 'cancelled';

export interface PortalSyncStatus {
  portalCode: string | null;
  portalName: string | null;
  state: PortalSyncState;
  message: string;
  startedAt: string | null;
  /** The portal's CAPTCHA picture (data: URL) while waiting for a person to type it. */
  captchaImage?: string | null;
  /** Portal's reported number of active tenders (after the first search). */
  total: number | null;
  /** Open tenders collected so far. */
  collected: number;
  pages: number;
  added?: number;
  updated?: number;
  removed?: number;
  complete?: boolean;
  relay?: string;
  errorCode?: 'BUSY' | 'UNKNOWN_PORTAL' | 'NO_SEARCH' | 'NO_CAPTCHA' | 'BROWSER' | 'CANCELLED';
}

/** Test hook: serve the portal from a local fixture instead of the real site. */
const TEST_BASE = process.env.GEPNIC_ASSIST_BASE?.trim();
const ANSWER_WAIT_MS = 6 * 60_000; // how long a CAPTCHA picture waits for someone to type it
const HARD_LIMIT_MS = 45 * 60_000;
const PAGE_GAP_MS = 350; // be gentle with the portal
const LIST_PATH = /\/activesearch\/active-tender-list(\?|$)/;

let status: PortalSyncStatus = { portalCode: null, portalName: null, state: 'idle', message: '', startedAt: null, total: null, collected: 0, pages: 0 };
let browser: Browser | null = null;
let cancelRequested = false;
/** What the person sent from the app: an answer to the current picture, or a request for a new picture. */
let inbox: { answer?: string; refresh?: boolean } | null = null;

export const getPortalSyncStatus = (): PortalSyncStatus => status;
export const listGepnicPortals = () => GEPNIC_PORTALS.map(({ code, name, base, jurisdiction, state, hint, maintenance }) => ({ code, name, base, jurisdiction, state, hint, maintenance: !!maintenance }));

export function submitPortalCaptcha(answer: string): PortalSyncStatus {
  const a = String(answer ?? '').trim();
  if (status.state !== 'waiting_captcha') return status;
  if (!/^[A-Za-z0-9]{3,12}$/.test(a)) return { ...status, message: 'Type the characters shown in the picture (letters and numbers only).' };
  inbox = { answer: a };
  status = { ...status, state: 'checking_captcha', message: 'Checking the CAPTCHA with the portal…' };
  return status;
}

export function refreshPortalCaptcha(): PortalSyncStatus {
  if (status.state === 'waiting_captcha') inbox = { refresh: true };
  return status;
}

/* ---------------------------------------------------------------- portal page helpers */

type PageResult =
  | { kind: 'rows'; rows: RawGepnicRow[]; total: number | null }
  | { kind: 'captcha'; expired: boolean; message: string }
  | { kind: 'error'; message: string };

function readResult(r: { status: number; json: unknown }): PageResult {
  const j = (r.json ?? {}) as Record<string, unknown>;
  const list = (j.tenderDetailListDto ?? j.tenderDetailList ?? j.tenderList) as unknown;
  if (r.status === 200 && Array.isArray(list)) {
    const total = Number(j.tendersCount ?? j.totalCount);
    return { kind: 'rows', rows: list as RawGepnicRow[], total: Number.isFinite(total) && total > 0 ? total : null };
  }
  const details = j['error-details'];
  if (details && typeof details === 'object' && 'captcha' in (details as object)) {
    return { kind: 'captcha', expired: Number(j.flag) === 3, message: String((details as Record<string, unknown>).captcha ?? '') };
  }
  return { kind: 'error', message: `HTTP ${r.status}${typeof details === 'string' ? ` — ${details}` : ''}` };
}

const CAPTCHA_IMG = 'img[alt="Captcha image"]:visible, img[src*="captcha/generate"]:visible';
const CAPTCHA_INPUT = 'input#captcha:visible, input[name="captcha"]:visible, input[placeholder*="aptcha" i]:visible';
const DIALOG = '.v-overlay--active [role="dialog"], [role="dialog"]:visible, .v-dialog:visible';

/** Picture of the CAPTCHA currently on screen (the popup's one when a popup is open). */
async function captchaPicture(page: Page): Promise<string | null> {
  try {
    const img = page.locator(CAPTCHA_IMG).last();
    await img.waitFor({ state: 'visible', timeout: 20_000 });
    await img.evaluate((el) => (el as HTMLImageElement).complete || new Promise((r) => el.addEventListener('load', r, { once: true }))).catch(() => {});
    const png = await img.screenshot({ timeout: 10_000 });
    return `data:image/png;base64,${png.toString('base64')}`;
  } catch {
    return null;
  }
}

/** Ask the portal for a new CAPTCHA picture (its own refresh icon next to the picture). */
async function newPicture(page: Page) {
  const refresh = page.locator('img[src*="refresh"]:visible').last();
  if (await refresh.count()) await refresh.click({ timeout: 5000 }).catch(() => {});
  else await page.locator(CAPTCHA_IMG).last().click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(900);
}

/** Type the person's answer into the visible CAPTCHA box and submit it (search form or "Time Exceed" popup). */
async function enterCaptcha(page: Page, answer: string) {
  const input = page.locator(CAPTCHA_INPUT).last();
  await input.fill(answer, { timeout: 10_000 });
  const dialog = page.locator(DIALOG).last();
  if (await dialog.count()) {
    const buttons = dialog.locator('button:visible');
    const n = await buttons.count();
    for (let i = n - 1; i >= 0; i--) {
      const text = (await buttons.nth(i).innerText().catch(() => '')).trim();
      if (text && !/cancel|close|reset|clear|no\b/i.test(text)) {
        await buttons.nth(i).click({ timeout: 5000 });
        return;
      }
    }
    await input.press('Enter');
    return;
  }
  const search = page.locator('#btn_Search:visible');
  if (await search.count()) await search.click({ timeout: 5000 });
  else await input.press('Enter');
}

/**
 * Runs in the portal page: click the "next page" arrow of the portal's pager (the block that holds the
 * "Items Per Page" select #drp_countPerPage and four arrow buttons: first, previous, next, last).
 * Plain JavaScript source so no TypeScript helpers leak into the page.
 */
const CLICK_NEXT_JS = String.raw`(() => {
  const sel = document.getElementById('drp_countPerPage');
  if (!sel) return 'nopager';
  let root = sel;
  for (let i = 0; i < 10 && root; i++) {
    if (root.querySelectorAll('button').length >= 4) break;
    root = root.parentElement;
  }
  if (!root) return 'nopager';
  const buttons = Array.from(root.querySelectorAll('button'));
  const next = buttons[buttons.length - 2];
  if (!next) return 'nopager';
  if (next.disabled || next.getAttribute('aria-disabled') === 'true' || next.classList.contains('v-btn--disabled')) return 'end';
  next.click();
  return 'clicked';
})()`;

/** Pick the largest "Items Per Page" option the portal offers. Returns true when a new size was chosen. */
async function choosePageSize(page: Page): Promise<boolean> {
  try {
    const select = page.locator('#drp_countPerPage');
    if (!(await select.count())) return false;
    await select.first().scrollIntoViewIfNeeded().catch(() => {});
    const options = page.locator('.v-overlay-container .v-list-item:visible, [role="listbox"] [role="option"]:visible');
    // Vuetify opens the list from its field wrapper or arrow icon, not always from the read-only input
    const openers = [
      select.first().locator('xpath=ancestor::*[contains(@class,"v-field")][1]'),
      select.first().locator('xpath=ancestor::*[contains(@class,"v-input")][1]//*[contains(@class,"v-select__menu-icon")]'),
      select.first(),
    ];
    let opened = false;
    for (const opener of openers) {
      if (!(await opener.count())) continue;
      await opener.first().click({ force: true, timeout: 4000 }).catch(() => {});
      if (await options.first().waitFor({ timeout: 2500 }).then(() => true, () => false)) {
        opened = true;
        break;
      }
    }
    if (!opened) {
      console.log('[portal-sync] could not open the portal\'s "Items Per Page" list — paging with its default size');
      return false;
    }
    const labels = await options.allInnerTexts();
    let best = -1;
    let bestValue = 0;
    labels.forEach((text, i) => {
      const n = Number(text.replace(/[^\d]/g, ''));
      if (n > bestValue) {
        bestValue = n;
        best = i;
      }
    });
    if (best < 0) return false;
    await options.nth(best).click({ timeout: 5000 });
    console.log(`[portal-sync] "Items Per Page" set to ${bestValue} (portal offers: ${labels.map((l) => l.trim()).join(', ')})`);
    return true;
  } catch {
    await page.keyboard.press('Escape').catch(() => {});
    return false;
  }
}

/* ---------------------------------------------------------------- the run */

/** How a CAPTCHA run collects: one CAPTCHA, one batch. */
export interface BatchOptions {
  /** Tenders to collect in this run (the portal's own pages, newest first). */
  batchSize: number;
  /** 'new' = newest first, stop once tenders we already have appear; 'continue' = resume the full list where the last run stopped. */
  mode: 'new' | 'continue';
  /** Open each tender's details page (EMD, period, location, equipment, documents) in the same session. */
  details: boolean;
}

export const DEFAULT_BATCH: BatchOptions = { batchSize: 300, mode: 'new', details: true };
const DETAILS_PATH = /\/(home|activesearch)\/tender-(info-)?details(-view-more)?(\?|$)/;
const DETAILS_FRESH_MS = 3 * 86_400_000;

/** Runs in the portal page: click a pager arrow (first / prev / next / last). Returns 'clicked', 'disabled' or 'nopager'. */
const PAGER_JS = String.raw`((which) => {
  const sel = document.getElementById('drp_countPerPage');
  if (!sel) return 'nopager';
  let root = sel;
  for (let i = 0; i < 10 && root; i++) {
    if (root.querySelectorAll('button').length >= 4) break;
    root = root.parentElement;
  }
  if (!root) return 'nopager';
  const b = Array.from(root.querySelectorAll('button')).slice(-4);
  const btn = { first: b[0], prev: b[1], next: b[2], last: b[3] }[which];
  if (!btn) return 'nopager';
  if (btn.disabled || btn.getAttribute('aria-disabled') === 'true' || btn.classList.contains('v-btn--disabled')) return 'disabled';
  btn.click();
  return 'clicked';
})`;

/** Choose an option in one of the portal's Vuetify selects (e.g. sort by "Published Date"). */
async function chooseOption(page: Page, selector: string, want: RegExp): Promise<boolean> {
  try {
    const select = page.locator(selector).first();
    if (!(await select.count())) return false;
    const options = page.locator('.v-overlay-container .v-list-item:visible, [role="listbox"] [role="option"]:visible');
    for (const opener of [select.locator('xpath=ancestor::*[contains(@class,"v-field")][1]'), select]) {
      if (!(await opener.count())) continue;
      await opener.first().click({ force: true, timeout: 4000 }).catch(() => {});
      if (await options.first().waitFor({ timeout: 2500 }).then(() => true, () => false)) break;
    }
    const labels = await options.allInnerTexts().catch(() => [] as string[]);
    const i = labels.findIndex((l) => want.test(l));
    if (i < 0) {
      await page.keyboard.press('Escape').catch(() => {});
      return false;
    }
    await options.nth(i).click({ timeout: 4000 });
    return true;
  } catch {
    await page.keyboard.press('Escape').catch(() => {});
    return false;
  }
}

const rowDate = (r: RawGepnicRow) => parseIrepsDate(String(r.publishDate ?? r.publishedDate ?? '')) ?? 0;

async function run(portal: GepnicPortal, opts: BatchOptions) {
  const started = Date.now();
  const rows = new Map<string, RawGepnicRow>();
  const tenders = new Map<string, Tender>();
  const set = (patch: Partial<PortalSyncStatus>) => (status = { ...status, ...patch });
  const release = await acquireBrowserSlot();

  const known = await knownPortalTenderNumbers(portal.code);
  const oldDetails = await storedPortalDetails(portal.code);
  const cursor = await getPortalCursor(portal.code);
  const details = new Map<string, NonNullable<Tender['portalDetails']>>();
  let fresh = 0; // tenders in this batch that were not stored before
  let stopReason = '';
  let endOfList = false;

  try {
    // Images stay on (the CAPTCHA is a picture); /dev/shm flag for containers
    browser = await chromium.launch({ headless: true, timeout: 30_000, args: ['--disable-dev-shm-usage', '--disable-gpu'] });
    const page = await (await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1366, height: 900 } })).newPage();
    let closed = false;
    browser.on('disconnected', () => (closed = true));

    // Every list page the portal loads, with the offset it asked for
    let listResponses = 0;
    let captchaRejections = 0;
    let expired = false;
    let pagesAtSolve = 0;
    let solvedAt = Date.now();
    let lastError = '';
    let current: { offset: number; rows: RawGepnicRow[] } = { offset: 0, rows: [] };
    let detailParts: unknown[] = [];
    let detailResponses = 0;
    page.on('response', async (res) => {
      const req = res.request();
      if (req.method() !== 'POST') return;
      if (DETAILS_PATH.test(res.url())) {
        if (!res.ok()) {
          lastError = `details request answered HTTP ${res.status()}`;
          return;
        }
        try {
          detailParts.push(await res.json());
          detailResponses++;
        } catch {
          /* not JSON */
        }
        return;
      }
      if (!LIST_PATH.test(res.url())) return;
      let json: unknown = null;
      try {
        json = await res.json();
      } catch {
        return;
      }
      const r = readResult({ status: res.status(), json });
      if (r.kind === 'rows') {
        let offset = 0;
        try {
          offset = Number(JSON.parse(req.postData() || '{}').offset) || 0;
        } catch {
          /* keep 0 */
        }
        current = { offset, rows: r.rows };
        if (r.total) set({ total: r.total });
        listResponses++;
      } else if (r.kind === 'captcha') {
        captchaRejections++;
        if (r.expired) {
          expired = true;
          console.log(`[portal-sync] ${portal.code}: portal asked for the CAPTCHA again after ${listResponses - pagesAtSolve} page(s) / ${Math.round((Date.now() - solvedAt) / 1000)} s — stopping this batch`);
        }
      } else {
        lastError = r.message;
      }
    });

    const waitFor = async (cond: () => boolean, deadline: number) => {
      while (!closed && !cancelRequested && Date.now() < deadline) {
        if (cond()) return true;
        await new Promise((r) => setTimeout(r, 250));
      }
      return cond();
    };

    /** Show the CAPTCHA in the app until a person answers it correctly (once per run). */
    const solveWithPerson = async (prompt: string): Promise<boolean> => {
      let message = prompt;
      const deadline = Date.now() + ANSWER_WAIT_MS;
      while (!closed && !cancelRequested && Date.now() < deadline) {
        const picture = await captchaPicture(page);
        if (!picture) throw Object.assign(new Error(`${portal.name} did not show its CAPTCHA picture — the portal may be down or blocking this server.`), { code: 'NO_CAPTCHA' });
        inbox = null;
        set({ state: 'waiting_captcha', captchaImage: picture, message });
        await waitFor(() => inbox !== null, deadline);
        const msg = inbox as { answer?: string; refresh?: boolean } | null;
        inbox = null;
        if (!msg) break;
        if (msg.refresh) {
          await newPicture(page);
          message = prompt;
          continue;
        }
        const beforeRows = listResponses;
        const beforeRejects = captchaRejections;
        set({ state: 'checking_captcha', captchaImage: null, message: 'Checking the CAPTCHA with the portal…' });
        await enterCaptcha(page, msg.answer!);
        await waitFor(() => listResponses > beforeRows || captchaRejections > beforeRejects, Date.now() + 25_000);
        if (listResponses > beforeRows) {
          pagesAtSolve = listResponses;
          solvedAt = Date.now();
          expired = false;
          return true;
        }
        message = 'The portal did not accept that CAPTCHA. Type the new picture.';
        await page.waitForTimeout(700);
      }
      return false;
    };

    const pager = async (which: 'first' | 'prev' | 'next' | 'last'): Promise<'moved' | 'end' | 'stuck'> => {
      const before = listResponses;
      const r = String(await page.evaluate(`${PAGER_JS}(${JSON.stringify(which)})`).catch(() => 'error'));
      if (r === 'disabled') return 'end';
      if (r !== 'clicked') return 'stuck';
      const ok = await waitFor(() => listResponses > before || expired, Date.now() + 30_000);
      return ok && !expired ? 'moved' : 'stuck';
    };

    /** Open one row's details page (same session — no CAPTCHA), read it, come back to the list. */
    /**
     * Open one row's details page (same session — no CAPTCHA), read it, come back to the list.
     * Tight time limits: a portal whose details do not load must never slow down the list.
     */
    const readDetails = async (index: number): Promise<{ details: NonNullable<Tender['portalDetails']> | null; ms: number; why: string }> => {
      const t0 = Date.now();
      const view = page.locator('[aria-label="View Button"]').nth(index);
      if (!(await view.count())) return { details: null, ms: 0, why: 'no "View" button on the list' };
      detailParts = [];
      const beforeDetails = detailResponses;
      const beforeList = listResponses;
      const listUrl = page.url();
      await view.click({ timeout: 6000 }).catch(() => {});
      const got = await waitFor(() => detailResponses > beforeDetails || expired, Date.now() + 8000);
      if (got) await page.waitForTimeout(600); // the "view more" request follows the first one
      const parts = detailParts;
      const why = got
        ? ''
        : `details did not load (page went to ${page.url().replace(/^https?:\/\/[^/]+/, '')}${(await page.locator(CAPTCHA_IMG).count().catch(() => 0)) ? ', which shows a CAPTCHA' : ''})`;
      // Back to the list: the portal re-loads the same page by itself
      if (page.url() !== listUrl) {
        await page.goBack({ timeout: 10_000 }).catch(() => {});
        if (!(await waitFor(() => listResponses > beforeList || expired, Date.now() + 10_000))) {
          await page.locator('button:visible, a:visible').filter({ hasText: /^\s*back\b/i }).first().click({ timeout: 3000 }).catch(() => {});
          await waitFor(() => listResponses > beforeList || expired, Date.now() + 8000);
        }
      }
      return { details: parts.length ? parsePortalDetails(...parts) : null, ms: Date.now() - t0, why };
    };
    let detailsOn = opts.details;
    let detailFailures = 0;
    let detailsNote = '';

    // 1) Open the portal, sort newest first, and get the person's CAPTCHA answer (the only one this run)
    const base = TEST_BASE || portal.base;
    set({ message: `Opening ${portal.name}…` });
    await page.goto(`${base}/#/ActiveTenders`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.locator(CAPTCHA_IMG).first().waitFor({ timeout: 30_000 }).catch(() => {});
    const sorted = await chooseOption(page, '#drp_sortingOption', /published/i);
    if (!(await solveWithPerson(`Type the characters shown to collect up to ${opts.batchSize} ${opts.mode === 'new' ? 'newest' : 'more'} tenders from ${portal.name}.`))) {
      throw Object.assign(new Error(closed ? 'The portal session closed.' : cancelRequested ? 'Cancelled.' : 'Nobody typed the CAPTCHA within 6 minutes.'), {
        code: cancelRequested ? 'CANCELLED' : 'NO_SEARCH',
      });
    }
    set({ state: 'collecting', captchaImage: null, message: `Collecting from ${portal.name}…` });
    await page.waitForTimeout(800);

    // 2) Largest "Items Per Page" the portal offers
    {
      const before = listResponses;
      if (await choosePageSize(page)) await waitFor(() => listResponses > before || expired, Date.now() + 30_000);
    }

    // 3) Which end of the list is newest? (published-date sort may run either way)
    const first = current.rows[0];
    const last = current.rows[current.rows.length - 1];
    const ascending = sorted && first && last ? rowDate(first) < rowDate(last) : false;
    let forward: 'next' | 'prev' = 'next';
    if (opts.mode === 'new' && ascending) {
      // Newest are on the last page: start there and walk backwards
      if ((await pager('last')) === 'moved') forward = 'prev';
    }
    if (opts.mode === 'continue' && cursor && !cursor.passComplete && cursor.offset > 0) {
      // Resume: step forward page by page to where the last run stopped (listing pages only, no CAPTCHA)
      set({ message: `Resuming ${portal.name} at listing ${cursor.offset + 1}…` });
      while (current.offset + current.rows.length <= cursor.offset && !expired && !closed && !cancelRequested) {
        const r = await pager('next');
        if (r !== 'moved') break;
      }
    }

    // 4) Phase 1 — the list: page by page until the batch is full, we are caught up, the list ends,
    //    or the portal wants another CAPTCHA. Listing pages are cheap, so the batch always comes first.
    let lastOffset = current.offset;
    const visited: number[] = []; // page offsets in the order we read them
    const needDetails = new Map<string, Tender>(); // tenderNumber → tender, details missing or old
    const hasFreshDetails = (id: string) => {
      const prev = oldDetails.get(id);
      return !!prev && Date.now() - Date.parse(prev.readAt) < DETAILS_FRESH_MS;
    };
    while (!closed && !cancelRequested && Date.now() - started < HARD_LIMIT_MS && !expired) {
      const pageRows = [...current.rows];
      const pageOffset = current.offset;
      lastOffset = pageOffset;
      if (!visited.includes(pageOffset)) visited.push(pageOffset);
      const order = forward === 'prev' ? [...pageRows.keys()].reverse() : [...pageRows.keys()];
      let knownOnPage = 0;
      for (const i of order) {
        const row = pageRows[i];
        const t = mapGepnicRow(portal, row);
        const key = String(row.tenderId ?? row.id ?? i);
        const isKnown = known.has(String(row.tenderId ?? ''));
        if (isKnown) knownOnPage++;
        if (!t) continue;
        // Known tenders on pages we pass still get their details filled in later (phase 2)
        if (opts.details && !hasFreshDetails(t.id)) needDetails.set(t.tenderNumber, t);
        if (rows.has(key)) continue;
        if (opts.mode === 'new' && isKnown) continue;
        if (fresh >= opts.batchSize) break;
        rows.set(key, row);
        if (!isKnown) fresh++;
        const prev = oldDetails.get(t.id);
        if (prev) details.set(t.id, prev);
        tenders.set(t.id, t);
      }
      set({ collected: tenders.size, pages: listResponses, message: `Collected ${tenders.size} of up to ${opts.batchSize} from ${portal.name}…` });
      if (fresh >= opts.batchSize) {
        stopReason = `batch of ${opts.batchSize} reached`;
        break;
      }
      if (opts.mode === 'new' && pageRows.length && knownOnPage === pageRows.length) {
        stopReason = 'caught up — the rest were already collected';
        break;
      }
      if (expired) break;
      const moved = await pager(forward);
      if (moved === 'end') {
        endOfList = true;
        stopReason = 'reached the end of the list';
        break;
      }
      if (moved === 'stuck') {
        stopReason = expired ? '' : `the portal stopped answering${lastError ? ` (${lastError})` : ''}`;
        break;
      }
      await page.waitForTimeout(PAGE_GAP_MS);
    }
    if (expired) stopReason = 'the portal ended the CAPTCHA session — sync again to continue';

    // 5) Phase 2 — details with whatever session is left: walk back over the pages we read,
    //    PCMR-relevant works first on each page. Whatever is not reached is read by the next sync.
    let detailsRead = 0;
    if (detailsOn && needDetails.size && !expired && !closed && !cancelRequested) {
      const relevant = (t: Tender) => (t.category !== 'Other' ? 0 : 1) + (t.estimatedValueCr >= 0.25 && t.estimatedValueCr <= 60 ? 0 : 1);
      const back = forward === 'next' ? 'prev' : 'next';
      const pagesLeft = new Set(visited);
      while (detailsOn && !expired && !closed && !cancelRequested && Date.now() - started < HARD_LIMIT_MS) {
        pagesLeft.delete(current.offset);
        const onPage = current.rows
          .map((r, idx) => ({ idx, t: needDetails.get(String(r.tenderId ?? '')) }))
          .filter((x): x is { idx: number; t: Tender } => !!x.t)
          .sort((x, y) => relevant(x.t) - relevant(y.t));
        for (const { t } of onPage) {
          if (!detailsOn || expired || closed || cancelRequested) break;
          // Find the row again — the portal re-loads the page after each details visit
          const idx = current.rows.findIndex((r) => String(r.tenderId ?? '') === t.tenderNumber);
          if (idx < 0) continue;
          set({ message: `Reading tender details: ${detailsRead + 1} of ${needDetails.size} (while the portal's session lasts)…` });
          const r = await readDetails(idx);
          if (r.details) {
            details.set(t.id, r.details);
            tenders.set(t.id, tenders.get(t.id) ?? t);
            needDetails.delete(t.tenderNumber);
            detailsRead++;
            detailFailures = 0;
          } else if (!expired) {
            detailFailures++;
            console.log(`[portal-sync] ${portal.code}: tender details not read for ${t.tenderNumber} — ${r.why || 'no data returned'} (${Math.round(r.ms / 1000)} s)`);
          }
          if (detailFailures >= 2 || r.ms > 20_000) {
            detailsOn = false;
            detailsNote = detailFailures >= 2 ? `tender details could not be read here — ${r.why || 'the portal returned no data'}` : 'tender details were too slow on this portal';
            console.log(`[portal-sync] ${portal.code}: details stopped for this run — ${detailsNote}`);
          }
        }
        if (!pagesLeft.size || !detailsOn || expired) break;
        const moved = await pager(back);
        if (moved !== 'moved') break;
      }
      if (needDetails.size) {
        detailsNote = `${detailsNote ? `${detailsNote}; ` : ''}details read for ${detailsRead} tender${detailsRead === 1 ? '' : 's'}${expired ? ' before the portal ended the session' : ''} — ${needDetails.size} still need details, the next sync continues them`;
      }
      if (expired) console.log(`[portal-sync] ${portal.code}: session ended during details — ${detailsRead} read, ${needDetails.size} left for the next sync`);
    }
    if (!sorted) console.log(`[portal-sync] ${portal.code}: could not set "Published Date" sort — used the portal's default order`);

    if (cancelRequested) throw Object.assign(new Error('Cancelled.'), { code: 'CANCELLED' });
    await browser.close().catch(() => {});
    browser = null;

    // 5) Save (merge — a batch never removes tenders), remember where "continue" resumes
    set({ state: 'saving', captchaImage: null, message: 'Saving tenders…' });
    const withDetails = [...tenders.values()].map((t) => (details.has(t.id) ? { ...t, portalDetails: details.get(t.id) } : t));
    const result = await replacePortalTenders(portal.code, withDetails, false, 'local');
    if (opts.mode === 'continue') {
      const next = endOfList ? 0 : Math.max(cursor?.offset ?? 0, lastOffset + current.rows.length);
      await setPortalCursor(portal.code, { offset: next, total: status.total, passComplete: endOfList, updatedAt: new Date().toISOString() });
    } else if (!cursor) {
      await setPortalCursor(portal.code, { offset: 0, total: status.total, passComplete: false, updatedAt: new Date().toISOString() });
    }
    const mirror = await pushToLive(portal.code);
    const sent = mirror.results.find((r) => r.key === portal.code);
    const relay = mirror.configured && sent ? (sent.ok ? `Sent to ${mirror.target}: ${sent.message}.` : `Not sent to the live site: ${sent.message}`) : undefined;
    const detailCount = withDetails.filter((t) => t.portalDetails).length;
    set({
      state: 'done',
      collected: tenders.size,
      complete: endOfList,
      added: result.added,
      updated: result.updated,
      removed: 0,
      relay,
      message: `${portal.name}: ${tenders.size} tenders this run (${result.added} new${opts.details ? `, ${detailCount} with details` : ''}) — ${stopReason || 'done'}. ${result.total} stored in total.${detailsNote ? ` Note: ${detailsNote}.` : ''}`,
    });
    console.log(`[portal-sync] ${portal.code}: ${tenders.size} tenders (+${result.added}), details ${detailCount}, stop: ${stopReason}${relay ? ` · ${relay}` : ''}`);
  } catch (err) {
    await browser?.close().catch(() => {});
    browser = null;
    const code = (err as { code?: string }).code;
    // Keep whatever was collected before the stop (merged, nothing removed)
    let saved = '';
    if (tenders.size && code !== 'CANCELLED') {
      const withDetails = [...tenders.values()].map((t) => (details.has(t.id) ? { ...t, portalDetails: details.get(t.id) } : t));
      const r = await replacePortalTenders(portal.code, withDetails, false, 'local');
      saved = ` ${tenders.size} tenders collected before the stop were saved (${r.added} new).`;
    }
    set({
      state: code === 'CANCELLED' ? 'cancelled' : 'error',
      captchaImage: null,
      errorCode: (code as PortalSyncStatus['errorCode']) ?? 'BROWSER',
      message: `${err instanceof Error ? err.message.split('\n')[0].slice(0, 200) : 'Portal sync failed.'}${saved}`,
    });
  } finally {
    inbox = null;
    release();
  }
}

export function startPortalSync(code: string, options: Partial<BatchOptions> = {}): PortalSyncStatus {
  if (['starting', 'waiting_captcha', 'checking_captcha', 'collecting', 'saving'].includes(status.state)) return { ...status, errorCode: 'BUSY' };
  const portal = gepnicPortal(code);
  if (!portal) return { ...status, state: 'error', errorCode: 'UNKNOWN_PORTAL', message: `Unknown portal "${code}".` };
  const size = Number(options.batchSize);
  const opts: BatchOptions = {
    batchSize: Number.isFinite(size) && size >= 10 ? Math.min(Math.round(size), 1000) : DEFAULT_BATCH.batchSize,
    mode: options.mode === 'continue' ? 'continue' : 'new',
    details: options.details !== false,
  };
  cancelRequested = false;
  inbox = null;
  status = { portalCode: portal.code, portalName: portal.name, state: 'starting', message: `Opening ${portal.name}…`, startedAt: new Date().toISOString(), captchaImage: null, total: null, collected: 0, pages: 0 };
  void run(portal, opts);
  return status;
}

export async function cancelPortalSync(): Promise<PortalSyncStatus> {
  cancelRequested = true;
  await browser?.close().catch(() => {});
  return status;
}
