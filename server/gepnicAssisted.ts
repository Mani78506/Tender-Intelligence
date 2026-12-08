/**
 * Portal sync for CAPTCHA-protected NIC GePNIC portals (CPPP, etenders.gov.in, most states).
 *
 * The server opens the portal's Active Tenders page in a headless browser and shows the portal's own
 * CAPTCHA picture inside our app. A person (admin or client) types what they see; the server enters it
 * on the portal and presses Search. Nothing solves or guesses the CAPTCHA — a person always answers it.
 *
 * After that the server collects everything automatically, the way it scrapes TS / AP: it picks the
 * largest "Items Per Page" and clicks the portal's own "next page" arrow until the last page, recording
 * every tender list the portal loads. If the portal asks for the CAPTCHA again mid-way ("Time Exceed"),
 * the new picture appears in the app and collection continues once it is answered.
 *
 * No screen needed, so it also runs on a cloud host (when the portal accepts that host's network).
 */
import { chromium, type Browser, type Page } from 'playwright';
import type { Tender } from '../src/types/tender.ts';
import { acquireBrowserSlot } from './browser.ts';
import { GEPNIC_PORTALS, gepnicPortal, type GepnicPortal } from './gepnicPortals.ts';
import { mapGepnicRow, type RawGepnicRow } from './gepnicMap.ts';
import { replacePortalTenders } from './scraper.ts';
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

async function run(portal: GepnicPortal) {
  const started = Date.now();
  const rows = new Map<string, RawGepnicRow>();
  const tenders = new Map<string, Tender>();
  let complete = false;
  const set = (patch: Partial<PortalSyncStatus>) => (status = { ...status, ...patch });
  const release = await acquireBrowserSlot();

  try {
    // Images stay on (the CAPTCHA is a picture); /dev/shm flag for containers
    browser = await chromium.launch({ headless: true, timeout: 30_000, args: ['--disable-dev-shm-usage', '--disable-gpu'] });
    const page = await (await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1366, height: 900 } })).newPage();
    let closed = false;
    browser.on('disconnected', () => (closed = true));

    const take = (list: RawGepnicRow[]) => {
      for (const row of list) {
        const key = String(row.tenderId ?? row.id ?? JSON.stringify(row));
        rows.set(key, row);
        const t = mapGepnicRow(portal, row);
        if (t) tenders.set(t.id, t);
      }
    };

    // Record every tender list the portal's own page loads (the search, then each page we click to)
    let listResponses = 0;
    let captchaRejections = 0;
    let pagesAtSolve = 0;
    let solvedAt = Date.now();
    let lastError = '';
    page.on('response', async (res) => {
      if (res.request().method() !== 'POST' || !LIST_PATH.test(res.url())) return;
      let json: unknown = null;
      try {
        json = await res.json();
      } catch {
        return;
      }
      const r = readResult({ status: res.status(), json });
      if (r.kind === 'rows') {
        take(r.rows);
        if (r.total) set({ total: r.total });
        listResponses++;
        set({ collected: tenders.size, pages: listResponses });
      } else if (r.kind === 'captcha') {
        captchaRejections++;
        if (r.expired) {
          console.log(`[portal-sync] ${portal.code}: portal asked for the CAPTCHA again after ${listResponses - pagesAtSolve} page(s) / ${Math.round((Date.now() - solvedAt) / 1000)} s`);
        }
      } else {
        lastError = r.message;
      }
    });

    const waitFor = async (cond: () => boolean, deadline: number) => {
      while (!closed && !cancelRequested && Date.now() < deadline) {
        if (cond()) return true;
        await new Promise((r) => setTimeout(r, 300));
      }
      return cond();
    };

    /**
     * Show the CAPTCHA on screen in the app until a person answers it correctly.
     * Resolves true once the portal returned a tender list after the answer.
     */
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
          return true;
        }
        message = 'The portal did not accept that CAPTCHA. Type the new picture.';
        await page.waitForTimeout(700);
      }
      return false;
    };

    // 1) Open the portal and get the person's CAPTCHA answer
    const base = TEST_BASE || portal.base;
    set({ message: `Opening ${portal.name}…` });
    await page.goto(`${base}/#/ActiveTenders`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    if (!(await solveWithPerson(`Type the characters shown to load ${portal.name}'s tenders.`))) {
      throw Object.assign(new Error(closed ? 'The portal session closed.' : cancelRequested ? 'Cancelled.' : 'Nobody typed the CAPTCHA within 6 minutes.'), {
        code: cancelRequested ? 'CANCELLED' : 'NO_SEARCH',
      });
    }
    set({ state: 'collecting', captchaImage: null, message: `Collecting active tenders from ${portal.name}…` });
    await page.waitForTimeout(800);

    // 2) Largest "Items Per Page" the portal offers — fewer pages to click through
    {
      const before = listResponses;
      const rejects = captchaRejections;
      if (await choosePageSize(page)) await waitFor(() => listResponses > before || captchaRejections > rejects, Date.now() + 30_000);
    }

    // 3) Click the portal's own "next page" arrow until it is disabled (or every listing is in)
    let stalls = 0;
    let seenRejects = captchaRejections;
    while (!closed && !cancelRequested && Date.now() - started < HARD_LIMIT_MS) {
      if (status.total !== null && rows.size >= status.total) {
        complete = true;
        break;
      }
      if (captchaRejections > seenRejects) {
        // Portal ended the search session ("Time Exceed") and shows its CAPTCHA popup again
        await page.waitForTimeout(800);
        if (!(await solveWithPerson(`${portal.name} asked for the CAPTCHA again. ${tenders.size} tenders collected so far — type it to continue.`))) break;
        seenRejects = captchaRejections;
        set({ state: 'collecting', captchaImage: null, message: `Collecting active tenders from ${portal.name}… (${tenders.size} so far)` });
        continue;
      }
      const before = listResponses;
      const click = String(await page.evaluate(CLICK_NEXT_JS).catch(() => 'error'));
      if (click === 'end') {
        complete = true;
        break;
      }
      if (click !== 'clicked') {
        if (++stalls >= 4) {
          set({ message: `Could not find the portal's page buttons (${click}). ${lastError}`.trim() });
          break;
        }
        await page.waitForTimeout(1500);
        continue;
      }
      const got = await waitFor(() => listResponses > before || captchaRejections > seenRejects, Date.now() + 30_000);
      if (!got) {
        if (++stalls >= 4) {
          set({ message: `The portal stopped answering page requests.${lastError ? ` (${lastError})` : ''}` });
          break;
        }
        continue;
      }
      if (listResponses > before) stalls = 0;
      set({ message: `Collected ${rows.size}${status.total ? ` of ${status.total}` : ''} listings from ${portal.name}…` });
      await page.waitForTimeout(PAGE_GAP_MS);
    }

    if (cancelRequested) throw Object.assign(new Error('Cancelled.'), { code: 'CANCELLED' });
    await browser.close().catch(() => {});
    browser = null;

    set({ state: 'saving', captchaImage: null, message: 'Saving tenders…' });
    const result = await replacePortalTenders(portal.code, [...tenders.values()], complete, 'local');
    // Send this portal's stored list to the live site (when RELAY_URL is set)
    const mirror = await pushToLive(portal.code);
    const sent = mirror.results.find((r) => r.key === portal.code);
    const relay = mirror.configured && sent ? (sent.ok ? `Sent to ${mirror.target}: ${sent.message}.` : `Not sent to the live site: ${sent.message}`) : undefined;
    set({
      state: 'done',
      collected: tenders.size,
      complete,
      added: result.added,
      updated: result.updated,
      removed: result.removed,
      relay,
      message: `${portal.name}: ${tenders.size} open tenders${complete ? ' (complete list)' : ' (partial — the session stopped early; nothing was removed)'}. ${result.added} new, ${result.updated} changed${result.removed ? `, ${result.removed} withdrawn/closed removed` : ''}.`,
    });
    console.log(`[portal-sync] ${portal.code}: ${tenders.size} tenders, complete=${complete}, +${result.added} ~${result.updated} -${result.removed}${relay ? ` · ${relay}` : ''}`);
  } catch (err) {
    await browser?.close().catch(() => {});
    browser = null;
    const code = (err as { code?: string }).code;
    // Keep whatever was collected before the stop (merged, nothing removed)
    let saved = '';
    if (tenders.size && code !== 'CANCELLED') {
      const r = await replacePortalTenders(portal.code, [...tenders.values()], false, 'local');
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

export function startPortalSync(code: string): PortalSyncStatus {
  if (['starting', 'waiting_captcha', 'checking_captcha', 'collecting', 'saving'].includes(status.state)) return { ...status, errorCode: 'BUSY' };
  const portal = gepnicPortal(code);
  if (!portal) return { ...status, state: 'error', errorCode: 'UNKNOWN_PORTAL', message: `Unknown portal "${code}".` };
  cancelRequested = false;
  inbox = null;
  status = { portalCode: portal.code, portalName: portal.name, state: 'starting', message: `Opening ${portal.name}…`, startedAt: new Date().toISOString(), captchaImage: null, total: null, collected: 0, pages: 0 };
  void run(portal);
  return status;
}

export async function cancelPortalSync(): Promise<PortalSyncStatus> {
  cancelRequested = true;
  await browser?.close().catch(() => {});
  return status;
}
