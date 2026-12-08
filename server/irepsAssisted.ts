/**
 * Assisted IREPS sync.
 *
 * IREPS tender search requires a login with CAPTCHA + mobile OTP. This module opens a VISIBLE
 * Chromium window on the machine running the server; the user logs in with their own authorised
 * account (solving CAPTCHA/OTP themselves) and opens Search E-Tenders → Works. We only read the
 * tender result tables the user has on screen — no credentials, CAPTCHA or OTP are automated.
 *
 * Requires a desktop session (i.e. the server running on the user's PC via `npm run dev`).
 * Cloud hosts such as Render have no display, so the route returns NO_DISPLAY there.
 */
import { chromium, type Browser, type Page } from 'playwright';
import type { Tender } from '../src/types/tender.ts';
import { buildIrepsTenderAnywhere, recordPortalSync, upsertIrepsTenders } from './scraper.ts';
import { pushToLive } from './relayMirror.ts';

export type AssistedState = 'idle' | 'starting' | 'waiting_login' | 'capturing' | 'saving' | 'done' | 'error' | 'cancelled';

export interface AssistedStatus {
  id: string | null;
  state: AssistedState;
  message: string;
  startedAt: string | null;
  loginDeadline: string | null;
  /** Valid TS/AP tenders captured so far (deduplicated). */
  captured: number;
  /** Rows seen but skipped (outside TS / AP divisions, closed, unparseable). */
  skipped: number;
  added?: number;
  updated?: number;
  tenders?: Tender[];
  errorCode?: 'NO_DISPLAY' | 'BUSY' | 'NO_TABLE' | 'BROWSER' | 'CANCELLED';
}

const IREPS_HOME = 'https://www.ireps.gov.in';
// Test hooks (never set in production): start page override + headless run against a local fixture.
const START_URL = process.env.IREPS_ASSIST_START_URL || IREPS_HOME;
const TEST_HEADLESS = process.env.IREPS_ASSIST_HEADLESS === '1';
const IDLE_FINISH_MS = 30_000; // finish 30 s after the last new tender row
const HARD_LIMIT_MS = 15 * 60_000; // never keep a browser open longer than this

let status: AssistedStatus = { id: null, state: 'idle', message: '', startedAt: null, loginDeadline: null, captured: 0, skipped: 0 };
let browser: Browser | null = null;
let cancelRequested = false;

export const getAssistedStatus = (): AssistedStatus => status;

export function hasDisplay(): boolean {
  if (process.platform === 'win32' || process.platform === 'darwin') return true;
  return Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
}

/* ---------------- Parsing ---------------- */

interface RawTable {
  headers: string[];
  rows: string[][];
}

/**
 * Runs inside the IREPS page: return every table that looks like a tender result list.
 * Kept as plain JavaScript source so no TypeScript/tsx helpers leak into the browser context.
 */
// String.raw keeps regex backslashes (\s) intact — a plain template literal would turn "\s" into "s".
export const COLLECT_TABLES_JS = String.raw`(() => {
  const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const out = [];
  for (const table of Array.from(document.querySelectorAll('table'))) {
    const rows = Array.from(table.rows);
    if (rows.length < 2) continue;
    const hIdx = rows.findIndex((r) => {
      const cells = Array.from(r.cells).map((c) => norm(c.textContent).toLowerCase());
      return cells.length >= 4 && cells.every((c) => c.length < 80)
        && cells.some((c) => /tender\s*(no|number|id)/.test(c))
        && cells.some((c) => /clos|due\s*date|end\s*date/.test(c));
    });
    if (hIdx < 0 || hIdx > 6) continue;
    const headers = Array.from(rows[hIdx].cells).map((c) => norm(c.textContent));
    const body = [];
    for (const r of rows.slice(hIdx + 1)) {
      if (r.querySelector('table')) continue;
      const cells = Array.from(r.cells).map((c) => norm(c.innerText || c.textContent));
      if (cells.length >= headers.length - 1 && cells.some((c) => c.length > 0)) body.push(cells);
    }
    if (body.length) out.push({ headers, rows: body });
  }
  return out;
})()`;

const MONTHS: Record<string, string> = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };

/** IREPS shows IST wall-clock dates: "22/12/2026 15:00", "22-12-2026 15:00", "22-Dec-2026 15:00", optional AM/PM. */
export function parseIrepsDate(text: string): number | null {
  const t = text.replace(/\s+/g, ' ');
  let d: string | undefined, mo: string | undefined, y: string | undefined;
  let m = /(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/.exec(t);
  if (m) [, d, mo, y] = m;
  else if ((m = /(\d{1,2})[\s/.-]([A-Za-z]{3})[A-Za-z]*[\s/.-](\d{4})/.exec(t))) {
    d = m[1];
    mo = MONTHS[m[2].toLowerCase()];
    y = m[3];
  }
  if (!d || !mo || !y) return null;
  const tm = /(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?/i.exec(t.slice((m?.index ?? 0) + (m?.[0].length ?? 0)) || '') ?? /(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?/i.exec(t);
  let hh = tm ? Number(tm[1]) : 23;
  const mm = tm ? tm[2] : '59';
  if (tm?.[3]) hh = (hh % 12) + (tm[3].toUpperCase() === 'PM' ? 12 : 0);
  const iso = `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}T${String(hh).padStart(2, '0')}:${mm}:00+05:30`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

/** Advertised value → ₹ crore. Plain numbers are rupees; respects "Cr"/"Lakh" suffixes. */
export function parseIrepsValueCr(text: string): number | null {
  const m = /([\d,]+(?:\.\d+)?)\s*(crores?|cr\.?|lakhs?|lacs?)?/i.exec(text.replace(/₹|rs\.?|inr/gi, ' '));
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, ''));
  if (!Number.isFinite(n) || n <= 0) return null;
  const unit = (m[2] || '').toLowerCase();
  if (unit.startsWith('cr')) return n;
  if (unit.startsWith('la')) return n / 100;
  return n >= 10000 ? n / 1e7 : null;
}

/** Map zone / division text to our TS/AP division codes. Null = outside PCMR's geography. */
export function matchDivision(text: string): string | null {
  const t = text.toLowerCase();
  if (/kazipet|kzj/.test(t)) return 'SCR-KZJ';
  if (/secunderabad|\bsc\b(?!r)/.test(t)) return 'SCR-SC';
  if (/hyderabad|\bhyb\b/.test(t)) return 'SCR-HYB';
  if (/vijayawada|\bbza\b/.test(t)) return 'SCR-BZA';
  if (/guntur|\bgnt\b/.test(t)) return 'SCR-GNT';
  if (/guntakal|\bgtl\b/.test(t)) return 'SCR-GTL';
  if (/waltair|visakhapatnam|vizag|\bwat\b|south coast/.test(t)) return 'WAT';
  return null;
}

interface CaptureResult {
  tenders: Tender[];
  skipped: number;
}

export function mapTables(tables: RawTable[]): CaptureResult {
  const tenders: Tender[] = [];
  let skipped = 0;
  for (const { headers, rows } of tables) {
    const h = headers.map((x) => x.toLowerCase());
    const col = (re: RegExp, not?: RegExp) => h.findIndex((x) => re.test(x) && !(not && not.test(x)));
    const C = {
      no: col(/tender\s*(no|number|id)/),
      title: col(/name\s+of\s+work|work\s*description|description|tender\s*title|title|subject/),
      zone: col(/rly|railway|zone|division|dept|department|organi[sz]ation|unit/),
      value: col(/advertised|value|amount|cost|estimate/, /emd|earnest|fee/),
      closing: col(/clos|due\s*date|end\s*date/),
    };
    if (C.no < 0 || C.closing < 0) continue;
    for (const cells of rows) {
      const rawNo = cells[C.no] || '';
      const tenderNumber = /[A-Za-z0-9][A-Za-z0-9\-/.()]{3,60}/.exec(rawNo)?.[0];
      const closingMs = parseIrepsDate(cells[C.closing] || '');
      const title = (C.title >= 0 ? cells[C.title] : '').slice(0, 400);
      if (!tenderNumber || !closingMs || closingMs <= Date.now() || title.length < 6) {
        skipped++;
        continue;
      }
      // All of India: every open tender is kept; its state comes from the zone / division / department text
      tenders.push(
        buildIrepsTenderAnywhere(
          {
            tenderNumber,
            title,
            valueCr: C.value >= 0 ? parseIrepsValueCr(cells[C.value] || '') : null,
            closingMs,
            department: C.zone >= 0 ? cells[C.zone] : undefined,
            locationText: C.zone >= 0 ? cells[C.zone] : '',
          },
          'ireps_session'
        )
      );
    }
  }
  return { tenders, skipped };
}

/* ---------------- Session ---------------- */

async function showBanner(page: Page, text: string) {
  await page
    .evaluate((msg) => {
      let el = document.getElementById('pcmr-assist-banner');
      if (!el) {
        el = document.createElement('div');
        el.id = 'pcmr-assist-banner';
        el.setAttribute('style', 'position:fixed;z-index:2147483647;left:50%;bottom:16px;transform:translateX(-50%);background:#0f172a;color:#fff;font:600 13px/1.4 system-ui,sans-serif;padding:10px 16px;border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.35);max-width:90vw');
        document.body?.appendChild(el);
      }
      el.textContent = msg;
    }, text)
    .catch(() => {});
}

async function run(id: string, loginTimeoutMs: number) {
  const started = Date.now();
  const loginDeadline = started + loginTimeoutMs;
  const found = new Map<string, Tender>();
  let skipped = 0;
  let lastNewAt = 0;

  try {
    browser = await chromium.launch({ headless: TEST_HEADLESS, args: ['--start-maximized'] });
    const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: null });
    const page = await context.newPage();
    status = { ...status, state: 'waiting_login', message: 'Waiting for you to log in to IREPS (CAPTCHA + OTP) and open Search E-Tenders → Works.' };
    await page.goto(START_URL, { waitUntil: 'domcontentloaded', timeout: 45_000 }).catch(() => {});

    let closed = false;
    browser.on('disconnected', () => (closed = true));

    while (!closed && !cancelRequested) {
      const now = Date.now();
      if (now - started > HARD_LIMIT_MS) break;
      if (!found.size && now > loginDeadline) break;
      if (found.size && now - lastNewAt > IDLE_FINISH_MS) break;

      const pages = context.pages();
      if (!pages.length) break;
      for (const p of pages) {
        for (const frame of p.frames()) {
          const tables = (await frame.evaluate(COLLECT_TABLES_JS).catch(() => [])) as RawTable[];
          if (!tables.length) continue;
          const res = mapTables(tables);
          let fresh = 0;
          for (const t of res.tenders) {
            if (!found.has(t.id)) fresh++;
            found.set(t.id, t);
          }
          skipped = Math.max(skipped, res.skipped);
          if (fresh) lastNewAt = Date.now();
        }
        if (found.size) {
          await showBanner(p, `PCMR: ${found.size} TS/AP works tender${found.size > 1 ? 's' : ''} captured. Open the next results page to add more — this window closes automatically ${Math.max(0, Math.round((IDLE_FINISH_MS - (Date.now() - lastNewAt)) / 1000))}s after the last new tender (or close it now).`);
        }
      }
      if (found.size) {
        status = { ...status, state: 'capturing', captured: found.size, skipped, message: `${found.size} tender(s) captured from your IREPS session. Open more result pages, or close the IREPS window to finish.` };
      }
      await new Promise((r) => setTimeout(r, 1500));
    }

    await browser?.close().catch(() => {});
    browser = null;

    if (cancelRequested) {
      status = { ...status, state: 'cancelled', errorCode: 'CANCELLED', message: 'Assisted sync cancelled — nothing was imported.' };
      return;
    }
    if (!found.size) {
      status = {
        ...status,
        state: 'error',
        errorCode: 'NO_TABLE',
        skipped,
        message: skipped
          ? `A results table was found but none of its ${skipped} row(s) were open Telangana / Andhra Pradesh works tenders.`
          : `No IREPS tender results table was detected within ${Math.round(loginTimeoutMs / 1000)} s. Log in, open Search E-Tenders → Works and run the search, then try again.`,
      };
      return;
    }

    status = { ...status, state: 'saving', message: 'Saving tenders…' };
    const result = await upsertIrepsTenders([...found.values()]);
    await recordPortalSync('IREPS', found.size, true, 'local');
    const mirror = await pushToLive('IREPS');
    const sent = mirror.results.find((r) => r.key === 'IREPS');
    const relay = mirror.configured && sent ? (sent.ok ? `Sent to ${mirror.target}: ${sent.message}.` : `Not sent to the live site: ${sent.message}`) : undefined;
    status = {
      ...status,
      state: 'done',
      captured: found.size,
      skipped,
      added: result.added,
      updated: result.updated,
      tenders: result.tenders,
      message: `Imported ${result.added} new and refreshed ${result.updated} IREPS tender(s) from your session.${skipped ? ` ${skipped} row(s) skipped (outside TS/AP, closed or incomplete).` : ''}${relay ? ` ${relay}` : ''}`,
    };
    console.log(`[ireps] assisted sync ${id}: +${result.added} new, ${result.updated} updated, ${skipped} skipped`);
  } catch (err) {
    await browser?.close().catch(() => {});
    browser = null;
    status = { ...status, state: 'error', errorCode: 'BROWSER', message: `Could not run the IREPS browser: ${err instanceof Error ? err.message.split('\n')[0].slice(0, 200) : 'unknown error'}` };
  }
}

export function startAssistedSync(loginTimeoutSec = 120): AssistedStatus {
  if (status.state === 'starting' || status.state === 'waiting_login' || status.state === 'capturing' || status.state === 'saving') {
    return { ...status, errorCode: 'BUSY' };
  }
  if (!hasDisplay() && !TEST_HEADLESS) {
    status = {
      id: null, state: 'error', errorCode: 'NO_DISPLAY', startedAt: null, loginDeadline: null, captured: 0, skipped: 0,
      message: 'IREPS needs you to log in with CAPTCHA + OTP in a browser window, which only works on your laptop: open the app there (npm run dev → http://localhost:3000) and click "Sync via IREPS Login". With RELAY_URL set on the laptop, the tenders appear here automatically.',
    };
    return status;
  }
  const timeout = Math.min(Math.max(Number(loginTimeoutSec) || 120, 60), 600) * 1000;
  const id = `as-${Date.now().toString(36)}`;
  cancelRequested = false;
  status = { id, state: 'starting', message: 'Opening a browser window…', startedAt: new Date().toISOString(), loginDeadline: new Date(Date.now() + timeout).toISOString(), captured: 0, skipped: 0 };
  void run(id, timeout);
  return status;
}

export async function cancelAssistedSync(): Promise<AssistedStatus> {
  cancelRequested = true;
  await browser?.close().catch(() => {});
  return status;
}
