/**
 * IREPS (Indian Railways) sync with the login done inside our app.
 *
 * IREPS shows tenders only after a guest login: mobile number + CAPTCHA → OTP by SMS → Proceed.
 * The server opens IREPS in a headless browser and shows its CAPTCHA picture in the app; a person types
 * the mobile number and the CAPTCHA, then the OTP that arrives on that phone. Nothing is solved or
 * bypassed — a person answers both. The mobile number is used only to fill IREPS's form; it is never
 * stored or logged.
 *
 * After login the server opens the e-tender search and reads every results page (all of India), the same
 * way it scrapes the other portals. It also records the page layout (form fields, buttons, table headers —
 * no personal data) under DATA_DIR/ireps-layout so the navigation can be tuned to IREPS's real pages.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import type { Tender } from '../src/types/tender.ts';
import { acquireBrowserSlot } from './browser.ts';
import { COLLECT_TABLES_JS, mapTables } from './irepsAssisted.ts';
import { recordPortalSync, upsertIrepsTenders } from './scraper.ts';
import { pushToLive } from './relayMirror.ts';
import { dataDir } from './tenderStore.ts';

export type IrepsSessionState =
  | 'idle' | 'starting' | 'need_login' | 'sending_otp' | 'need_otp' | 'logging_in' | 'searching' | 'collecting' | 'saving' | 'done' | 'error' | 'cancelled';

export interface IrepsSessionStatus {
  state: IrepsSessionState;
  message: string;
  startedAt: string | null;
  /** IREPS's CAPTCHA picture while waiting for the login step. */
  captchaImage?: string | null;
  /** Masked number the OTP went to, e.g. "+91 ******3210". */
  otpSentTo?: string | null;
  collected: number;
  pages: number;
  skipped: number;
  added?: number;
  updated?: number;
  relay?: string;
}

const HOME = 'https://www.ireps.gov.in/';
const GUEST_LOGIN = 'https://www.ireps.gov.in/epsn/guestLogin.do';
const STEP_WAIT_MS = 6 * 60_000; // time for a person to answer each step
const HARD_LIMIT_MS = 40 * 60_000;
const MAX_PAGES = 400;

let status: IrepsSessionStatus = { state: 'idle', message: '', startedAt: null, collected: 0, pages: 0, skipped: 0 };
let browser: Browser | null = null;
let cancelRequested = false;
let inbox: { mobile?: string; captcha?: string; otp?: string; refresh?: boolean } | null = null;

export const getIrepsSession = (): IrepsSessionStatus => status;

export function irepsLogin(mobile: string, captcha: string): IrepsSessionStatus {
  if (status.state !== 'need_login') return status;
  const m = String(mobile ?? '').replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '');
  const c = String(captcha ?? '').trim();
  if (!/^\d{10}$/.test(m)) return { ...status, message: 'Enter a 10-digit Indian mobile number.' };
  if (!/^[A-Za-z0-9]{3,10}$/.test(c)) return { ...status, message: 'Type the characters shown in the picture.' };
  inbox = { mobile: m, captcha: c };
  status = { ...status, state: 'sending_otp', captchaImage: null, message: 'Asking IREPS to send the OTP…' };
  return status;
}

export function irepsOtp(otp: string): IrepsSessionStatus {
  if (status.state !== 'need_otp') return status;
  const o = String(otp ?? '').trim();
  if (!/^\d{4,8}$/.test(o)) return { ...status, message: 'Enter the OTP from the SMS (digits only).' };
  inbox = { otp: o };
  status = { ...status, state: 'logging_in', message: 'Logging in to IREPS…' };
  return status;
}

export function irepsRefreshCaptcha(): IrepsSessionStatus {
  if (status.state === 'need_login') inbox = { refresh: true };
  return status;
}

/* ---------------------------------------------------------------- helpers */

const mask = (m: string) => `+91 ******${m.slice(-4)}`;

async function captchaPicture(page: Page): Promise<string | null> {
  try {
    const img = page.locator('#imgCaptcha, img[id*="aptcha" i], img[src*="aptcha" i]').first();
    await img.waitFor({ state: 'visible', timeout: 20_000 });
    const src = await img.getAttribute('src');
    if (src?.startsWith('data:image')) return src;
    const png = await img.screenshot({ timeout: 10_000 });
    return `data:image/png;base64,${png.toString('base64')}`;
  } catch {
    return null;
  }
}

async function clickButton(page: Page, name: RegExp, fallbackSelector?: string): Promise<boolean> {
  const byRole = page.getByRole('button', { name }).first();
  if (await byRole.count()) {
    await byRole.click({ timeout: 8000 });
    return true;
  }
  if (fallbackSelector && (await page.locator(fallbackSelector).count())) {
    await page.locator(fallbackSelector).first().click({ timeout: 8000 });
    return true;
  }
  return false;
}

/** Page structure only — field names/types, option labels, button and link texts, table headers. No values typed by people. */
const LAYOUT_JS = String.raw`(() => {
  const vis = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const t = (s) => (s || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  return {
    url: location.href.replace(/([?&](mobile|otp|ph)[^=]*=)[^&]*/gi, '$1…'),
    title: document.title,
    fields: Array.from(document.querySelectorAll('input, select, textarea')).filter(vis).map((el) => ({
      tag: el.tagName, type: el.type, id: el.id, name: el.name, label: t(el.labels && el.labels[0] && el.labels[0].innerText),
      options: el.tagName === 'SELECT' ? Array.from(el.options).slice(0, 40).map((o) => t(o.text)) : undefined,
      value: (el.type === 'radio' || el.type === 'checkbox' || el.type === 'button' || el.type === 'submit') ? t(el.value) : undefined,
    })),
    buttons: Array.from(document.querySelectorAll('button, input[type=button], input[type=submit]')).filter(vis).map((b) => t(b.innerText || b.value)),
    links: Array.from(document.querySelectorAll('a')).filter(vis).map((a) => t(a.innerText) + ' => ' + (a.getAttribute('href') || '').slice(0, 100) + (a.getAttribute('onclick') ? ' onclick=' + a.getAttribute('onclick').slice(0, 80) : '')).slice(0, 150),
    tables: Array.from(document.querySelectorAll('table')).filter(vis).map((tb) => Array.from((tb.rows[0] || { cells: [] }).cells).map((c) => t(c.innerText))).filter((h) => h.length > 2).slice(0, 10),
  };
})()`;

async function saveLayout(page: Page, step: string) {
  try {
    const dir = path.join(dataDir(), 'ireps-layout');
    await fs.mkdir(dir, { recursive: true });
    const frames = [];
    for (const f of page.frames()) frames.push({ frame: f.url().slice(0, 120), layout: await f.evaluate(LAYOUT_JS).catch(() => null) });
    await fs.writeFile(path.join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${step}.json`), JSON.stringify(frames, null, 1));
  } catch {
    /* diagnostics only */
  }
}

/** Every frame of the page (IREPS uses frames on some screens). */
const frames = (page: Page): Frame[] => page.frames();

/** Click the first visible element (link / button / tab) whose text matches, in any frame. */
async function clickText(page: Page, re: RegExp): Promise<boolean> {
  for (const f of frames(page)) {
    const hit = f.locator('a:visible, button:visible, input[type=button]:visible, input[type=submit]:visible, li:visible, span:visible, label:visible').filter({ hasText: re }).first();
    if (await hit.count().catch(() => 0)) {
      await hit.click({ timeout: 8000 }).catch(() => {});
      return true;
    }
    const val = f.locator('input[type=button]:visible, input[type=submit]:visible');
    const n = await val.count().catch(() => 0);
    for (let i = 0; i < n; i++) {
      const v = (await val.nth(i).getAttribute('value').catch(() => '')) || '';
      if (re.test(v)) {
        await val.nth(i).click({ timeout: 8000 }).catch(() => {});
        return true;
      }
    }
  }
  return false;
}

/** Results-page "next" link/button in any frame. */
async function clickNext(page: Page): Promise<boolean> {
  return clickText(page, /^\s*(next|next page|>|›|»|>>)\s*$/i);
}

/* ---------------------------------------------------------------- the run */

async function run() {
  const started = Date.now();
  const found = new Map<string, Tender>();
  let skipped = 0;
  let dialogMessage = '';
  const set = (patch: Partial<IrepsSessionStatus>) => (status = { ...status, ...patch });
  const release = await acquireBrowserSlot();

  const waitInbox = async (deadline: number) => {
    while (!cancelRequested && Date.now() < deadline) {
      if (inbox) {
        const m = inbox;
        inbox = null;
        return m;
      }
      await new Promise((r) => setTimeout(r, 300));
    }
    return null;
  };

  try {
    browser = await chromium.launch({ headless: true, timeout: 30_000, args: ['--disable-dev-shm-usage', '--disable-gpu'] });
    const page = await (await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1366, height: 900 } })).newPage();
    page.on('dialog', async (d) => {
      dialogMessage = d.message().replace(/\s+/g, ' ').trim().slice(0, 200);
      await d.accept().catch(() => {});
    });

    // 1) Guest login page (via the home page, as a visitor would)
    set({ message: 'Opening IREPS…' });
    await page.goto(HOME, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.evaluate('typeof anonymSearch === "function" && anonymSearch()').catch(() => {});
    await page.waitForSelector('#mobileNo', { timeout: 20_000 }).catch(async () => {
      await page.goto(GUEST_LOGIN, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    });
    await page.waitForSelector('#mobileNo', { timeout: 30_000 });
    await saveLayout(page, '1-login');

    // 2) Mobile + CAPTCHA → OTP
    let mobile = '';
    let prompt = 'Enter the mobile number that will receive the IREPS OTP, and the characters in the picture.';
    for (;;) {
      if (Date.now() - started > STEP_WAIT_MS * 2) throw Object.assign(new Error('Login was not completed in time.'), { code: 'TIMEOUT' });
      const picture = await captchaPicture(page);
      if (!picture) throw new Error('IREPS did not show its CAPTCHA picture — the site may be down or blocking this server.');
      set({ state: 'need_login', captchaImage: picture, message: prompt });
      const msg = await waitInbox(Date.now() + STEP_WAIT_MS);
      if (!msg) throw Object.assign(new Error(cancelRequested ? 'Cancelled.' : 'Nobody completed the IREPS login in time.'), { code: cancelRequested ? 'CANCELLED' : 'TIMEOUT' });
      if (msg.refresh) {
        await page.locator('img[onclick*="aptcha" i], a[onclick*="aptcha" i], img[src*="refresh" i]').first().click({ timeout: 5000 }).catch(() => {});
        await page.waitForTimeout(800);
        continue;
      }
      mobile = msg.mobile!;
      await page.locator('#ccode').selectOption({ value: '91' }).catch(() => page.locator('#ccode').selectOption({ label: '91 (IN)' }).catch(() => {}));
      await page.fill('#mobileNo', mobile);
      await page.fill('#verification', msg.captcha!);
      dialogMessage = '';
      if (!(await clickButton(page, /get otp/i))) throw new Error('Could not find the "Get OTP" button on IREPS.');
      await page.waitForTimeout(4000);
      const otpReady = await page.locator('#otp:visible').count().then((n) => n > 0).catch(() => false);
      const bad = /invalid|incorrect|wrong|not match|expired|error/i.test(dialogMessage);
      if (!bad && otpReady) break;
      prompt = dialogMessage ? `IREPS says: "${dialogMessage}". Type the new picture and try again.` : 'IREPS did not send the OTP. Check the number and the characters, then try again.';
    }

    // 3) OTP → Proceed
    set({ state: 'need_otp', captchaImage: null, otpSentTo: mask(mobile), message: `IREPS sent an OTP to ${mask(mobile)}. Enter it to continue.${dialogMessage ? ` (IREPS: ${dialogMessage})` : ''}` });
    mobile = '';
    for (;;) {
      const msg = await waitInbox(Date.now() + STEP_WAIT_MS);
      if (!msg?.otp) throw Object.assign(new Error(cancelRequested ? 'Cancelled.' : 'The OTP was not entered in time.'), { code: cancelRequested ? 'CANCELLED' : 'TIMEOUT' });
      dialogMessage = '';
      await page.fill('#otp', msg.otp);
      await Promise.all([
        page.waitForLoadState('domcontentloaded', { timeout: 30_000 }).catch(() => {}),
        clickButton(page, /proceed|submit|login/i, '#submit'),
      ]);
      await page.waitForTimeout(3000);
      const stillLogin = /guestLogin/i.test(page.url()) && (await page.locator('#otp:visible').count().catch(() => 0)) > 0;
      if (!stillLogin) break;
      set({ state: 'need_otp', message: `IREPS did not accept that OTP${dialogMessage ? ` ("${dialogMessage}")` : ''}. Enter it again.` });
    }

    // 4) Find the e-tender search and run it (best effort; layout is saved at each step for tuning)
    set({ state: 'searching', otpSentTo: null, message: 'Logged in. Opening the IREPS e-tender search…' });
    await saveLayout(page, '2-after-login');
    const readTables = async () => {
      let fresh = 0;
      for (const f of frames(page)) {
        const tables = (await f.evaluate(COLLECT_TABLES_JS).catch(() => [])) as Parameters<typeof mapTables>[0];
        if (!tables.length) continue;
        const res = mapTables(tables);
        skipped = Math.max(skipped, res.skipped);
        for (const t of res.tenders) {
          if (!found.has(t.id)) fresh++;
          found.set(t.id, t);
        }
      }
      return fresh;
    };

    if (!(await readTables())) {
      // Choose "Works" if offered, keep every zone, then search
      await clickText(page, /search\s*e-?\s*tenders?|e-?tender search|search tender/i);
      await page.waitForTimeout(2500);
      await clickText(page, /^\s*works\s*$/i);
      await page.waitForTimeout(1500);
      await saveLayout(page, '3-search-form');
      await clickText(page, /^\s*(search|show|submit|go|view)\s*$/i);
      await page.waitForTimeout(5000);
      await saveLayout(page, '4-results');
    }

    // 5) Read every results page
    set({ state: 'collecting', message: 'Reading IREPS results…' });
    let pages = 0;
    let idle = 0;
    while (!cancelRequested && pages < MAX_PAGES && Date.now() - started < HARD_LIMIT_MS) {
      const fresh = await readTables();
      pages++;
      set({ collected: found.size, pages, skipped, message: `Read ${pages} page(s): ${found.size} open railway tenders so far…` });
      idle = fresh ? 0 : idle + 1;
      if (idle >= 2) break;
      if (!(await clickNext(page))) break;
      await page.waitForLoadState('domcontentloaded', { timeout: 30_000 }).catch(() => {});
      await page.waitForTimeout(1500);
    }
    if (!found.size) await saveLayout(page, '5-no-results');

    await browser.close().catch(() => {});
    browser = null;
    if (!found.size) {
      set({
        state: 'error',
        message: 'Logged in to IREPS, but no tender results table was found automatically. The page layout was saved (DATA_DIR/ireps-layout) so the search can be tuned — please share those files.',
      });
      return;
    }

    set({ state: 'saving', message: 'Saving tenders…' });
    const result = await upsertIrepsTenders([...found.values()]);
    await recordPortalSync('IREPS', found.size, true, 'local');
    const mirror = await pushToLive('IREPS');
    const sent = mirror.results.find((r) => r.key === 'IREPS');
    const relay = mirror.configured && sent ? (sent.ok ? `Sent to ${mirror.target}: ${sent.message}.` : `Not sent to the live site: ${sent.message}`) : undefined;
    set({
      state: 'done',
      collected: found.size,
      added: result.added,
      updated: result.updated,
      relay,
      message: `IREPS: ${found.size} open railway tenders from all of India (${pages} page(s)). ${result.added} new, ${result.updated} changed.${skipped ? ` ${skipped} closed or incomplete row(s) skipped.` : ''}`,
    });
    console.log(`[ireps] in-app session: ${found.size} tenders, ${pages} pages, +${result.added} ~${result.updated}`);
  } catch (err) {
    await browser?.close().catch(() => {});
    browser = null;
    let saved = '';
    if (found.size) {
      const r = await upsertIrepsTenders([...found.values()]);
      saved = ` ${found.size} tenders read before the stop were saved (${r.added} new).`;
    }
    set({
      state: (err as { code?: string }).code === 'CANCELLED' ? 'cancelled' : 'error',
      captchaImage: null,
      otpSentTo: null,
      message: `${err instanceof Error ? err.message.split('\n')[0].slice(0, 200) : 'IREPS sync failed.'}${saved}`,
    });
  } finally {
    inbox = null;
    release();
  }
}

export function startIrepsSession(): IrepsSessionStatus {
  if (['starting', 'need_login', 'sending_otp', 'need_otp', 'logging_in', 'searching', 'collecting', 'saving'].includes(status.state)) return status;
  cancelRequested = false;
  inbox = null;
  status = { state: 'starting', message: 'Opening IREPS…', startedAt: new Date().toISOString(), captchaImage: null, otpSentTo: null, collected: 0, pages: 0, skipped: 0 };
  void run();
  return status;
}

export async function cancelIrepsSession(): Promise<IrepsSessionStatus> {
  cancelRequested = true;
  await browser?.close().catch(() => {});
  return status;
}
