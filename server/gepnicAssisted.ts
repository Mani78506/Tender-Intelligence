/**
 * Assisted sync for CAPTCHA-protected NIC GePNIC portals (CPPP, etenders.gov.in, most states).
 *
 * Opens the portal's Active Tenders page in a VISIBLE browser. A person types the CAPTCHA and
 * presses Search — nothing solves or bypasses the CAPTCHA. The portal's own page then pages
 * through results with that same search (offset/limit); this module does exactly the same thing
 * from inside the page, collecting every page. When the portal ends the search session
 * ("Time Exceed"), the person types the next CAPTCHA in the portal's popup and collection resumes.
 *
 * Needs a screen (the app running on a PC). Results can be relayed to the hosted app.
 */
import { chromium, type Browser, type Page, type Request } from 'playwright';
import type { Tender } from '../src/types/tender.ts';
import { GEPNIC_PORTALS, gepnicPortal, type GepnicPortal } from './gepnicPortals.ts';
import { mapGepnicRow, type RawGepnicRow } from './gepnicMap.ts';
import { hasDisplay } from './irepsAssisted.ts';
import { replacePortalTenders } from './scraper.ts';

export type PortalSyncState = 'idle' | 'starting' | 'waiting_captcha' | 'collecting' | 'saving' | 'done' | 'error' | 'cancelled';

export interface PortalSyncStatus {
  portalCode: string | null;
  portalName: string | null;
  state: PortalSyncState;
  message: string;
  startedAt: string | null;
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
  errorCode?: 'NO_DISPLAY' | 'BUSY' | 'UNKNOWN_PORTAL' | 'NO_SEARCH' | 'BROWSER' | 'CANCELLED';
}

const TEST_HEADLESS = process.env.GEPNIC_ASSIST_HEADLESS === '1';
/** Test hook: serve the portal from a local fixture instead of the real site. */
const TEST_BASE = process.env.GEPNIC_ASSIST_BASE?.trim();
const FIRST_SEARCH_MS = 6 * 60_000; // time allowed for the first CAPTCHA + Search
const RECAPTCHA_MS = 4 * 60_000; // time allowed to answer a "Time Exceed" CAPTCHA popup
const HARD_LIMIT_MS = 45 * 60_000;
const PAGE_SIZE = 100;
const PAGE_GAP_MS = 350; // be gentle with the portal
const LIST_PATH = /\/activesearch\/active-tender-list(\?|$)/;
/** Headers the browser sets itself (fetch() cannot set them, so they are not replayed). */
const SKIP_HEADERS = /^(host|cookie|user-agent|referer|origin|content-length|accept-encoding|connection|sec-|priority)/i;

let status: PortalSyncStatus = { portalCode: null, portalName: null, state: 'idle', message: '', startedAt: null, total: null, collected: 0, pages: 0 };
let browser: Browser | null = null;
let cancelRequested = false;

export const getPortalSyncStatus = (): PortalSyncStatus => status;
export const listGepnicPortals = () => GEPNIC_PORTALS.map(({ code, name, base, jurisdiction, state, hint }) => ({ code, name, base, jurisdiction, state, hint }));

interface SearchTemplate {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  capturedAt: number;
  /** Rows the portal returned for the person's own search (page they were on). */
  rows?: RawGepnicRow[];
}

async function banner(page: Page, text: string, tone: 'info' | 'warn' = 'info') {
  await page
    .evaluate(
      ([msg, t]) => {
        let el = document.getElementById('pcmr-portal-banner');
        if (!el) {
          el = document.createElement('div');
          el.id = 'pcmr-portal-banner';
          document.body?.appendChild(el);
        }
        el.setAttribute(
          'style',
          `position:fixed;z-index:2147483647;left:50%;bottom:16px;transform:translateX(-50%);background:${t === 'warn' ? '#92400e' : '#0f172a'};color:#fff;font:600 13px/1.45 system-ui,sans-serif;padding:10px 16px;border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.35);max-width:92vw;text-align:center`
        );
        el.textContent = msg;
      },
      [text, tone] as const
    )
    .catch(() => {});
}

function withoutCaptcha(body: Record<string, unknown>) {
  const { captcha: _drop, ...rest } = body;
  return rest;
}

/** Call the portal's list API from inside the page with the person's own search (same as the portal's pager). */
async function fetchPage(page: Page, tpl: SearchTemplate, offset: number, limit: number) {
  return page.evaluate(
    async ({ url, headers, body }) => {
      const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), credentials: 'include' });
      let json: unknown = null;
      try {
        json = await res.json();
      } catch {
        /* not JSON */
      }
      return { status: res.status, json };
    },
    // Exactly like the portal's own pager: same search, new offset, and the CAPTCHA answer removed
    // (the portal's server keeps the validated search in the session).
    { url: tpl.url, headers: tpl.headers, body: withoutCaptcha({ ...tpl.body, offset, limit, isCountRequest: false }) }
  );
}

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
    const flag = Number(j.flag);
    return { kind: 'captcha', expired: flag === 3, message: String((details as Record<string, unknown>).captcha ?? '') };
  }
  return { kind: 'error', message: `HTTP ${r.status}${typeof details === 'string' ? ` — ${details}` : ''}` };
}

async function relayResults(portal: GepnicPortal, rows: RawGepnicRow[], complete: boolean): Promise<string | undefined> {
  const url = process.env.RELAY_URL?.trim();
  const token = process.env.RELAY_TOKEN?.trim();
  if (!url || !token) return undefined;
  try {
    const { gzipSync } = await import('node:zlib');
    const res = await fetch(`${url.replace(/\/$/, '')}/api/portals/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', Authorization: `Bearer ${token}` },
      body: gzipSync(JSON.stringify({ portalCode: portal.code, complete, rows })),
      signal: AbortSignal.timeout(120_000),
    });
    const body = (await res.json().catch(() => ({}))) as { total?: number; error?: string };
    return res.ok ? `Sent to ${new URL(url).host}: ${body.total ?? rows.length} tenders stored there.` : `Relay to ${new URL(url).host} failed: ${body.error ?? `HTTP ${res.status}`}`;
  } catch (err) {
    return `Relay failed: ${err instanceof Error ? err.message.slice(0, 120) : 'error'}`;
  }
}

async function run(portal: GepnicPortal) {
  const started = Date.now();
  const rows = new Map<string, RawGepnicRow>();
  const tenders = new Map<string, Tender>();
  let template: SearchTemplate | null = null;
  let complete = false;

  const set = (patch: Partial<PortalSyncStatus>) => (status = { ...status, ...patch });

  try {
    browser = await chromium.launch({ headless: TEST_HEADLESS, args: ['--start-maximized'] });
    const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: null });
    const page = await context.newPage();
    let closed = false;
    browser.on('disconnected', () => (closed = true));

    // Watch the person's own searches: the request carries their CAPTCHA answer + search session
    const pending = new Map<Request, SearchTemplate>();
    page.on('request', (req) => {
      if (req.method() !== 'POST' || !LIST_PATH.test(req.url())) return;
      try {
        const body = JSON.parse(req.postData() || '{}') as Record<string, unknown>;
        if (!body.captcha) return; // our own pager calls reuse the template; only searches carry a fresh answer
        const headers = Object.fromEntries(Object.entries(req.headers()).filter(([k]) => !SKIP_HEADERS.test(k)));
        pending.set(req, { url: req.url(), headers, body, capturedAt: Date.now() });
      } catch {
        /* ignore */
      }
    });
    page.on('response', async (res) => {
      const tpl = pending.get(res.request());
      if (!tpl) return;
      pending.delete(res.request());
      let json: unknown = null;
      try {
        json = await res.json();
      } catch {
        return;
      }
      const r = readResult({ status: res.status(), json });
      if (r.kind === 'rows') {
        template = { ...tpl, rows: r.rows };
        if (r.total) set({ total: r.total });
      }
    });

    const base = TEST_BASE || portal.base;
    set({ state: 'waiting_captcha', message: `Type the CAPTCHA on ${portal.name} and press Search (leave Tender ID and Title empty).` });
    await page.goto(`${base}/#/ActiveTenders`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await banner(page, 'PCMR: type the CAPTCHA and press Search (leave Tender ID / Title empty). The app then collects every page automatically — keep this window open.');

    // 1) Wait for the person's first successful search
    const waitForTemplate = async (deadline: number, since: number) => {
      while (!closed && !cancelRequested && Date.now() < deadline) {
        if (template && template.capturedAt >= since) return true;
        await new Promise((r) => setTimeout(r, 500));
      }
      return Boolean(template && template.capturedAt >= since);
    };
    if (!(await waitForTemplate(started + FIRST_SEARCH_MS, started))) {
      throw Object.assign(new Error(closed ? 'The portal window was closed before a search was made.' : cancelRequested ? 'Cancelled.' : 'No search was made within 6 minutes.'), {
        code: cancelRequested ? 'CANCELLED' : 'NO_SEARCH',
      });
    }

    const take = (list: RawGepnicRow[]) => {
      for (const row of list) {
        const key = String(row.tenderId ?? row.id ?? JSON.stringify(row));
        rows.set(key, row);
        const t = mapGepnicRow(portal, row);
        if (t) tenders.set(t.id, t);
      }
    };
    // The person's search already returned its first page
    const firstTpl = template as SearchTemplate | null;
    take(firstTpl?.rows ?? []);

    // 2) Page through the whole active list with the person's search session
    let offset = Number(firstTpl?.body.offset ?? 0) + (firstTpl?.rows?.length ?? 0);
    if (firstTpl?.rows && firstTpl.rows.length === 0) complete = true;
    let limit = PAGE_SIZE;
    let errors = 0;
    set({ state: 'collecting', message: `Collecting active tenders from ${portal.name}…` });
    while (!complete && !closed && !cancelRequested && Date.now() - started < HARD_LIMIT_MS) {
      if (status.total !== null && offset >= status.total) {
        complete = true;
        break;
      }
      const r = readResult(await fetchPage(page, template!, offset, limit));
      if (r.kind === 'captcha') {
        // Portal ended the search session — ask the person for the next CAPTCHA (popup on the portal page)
        set({ state: 'waiting_captcha', message: `${portal.name} asked for a new CAPTCHA — type it in the portal window (search again if no popup appears). ${tenders.size} tenders collected so far.` });
        await banner(page, `PCMR: the portal ended the search session. Type the new CAPTCHA and press Search again — collection continues from tender ${offset + 1}.`, 'warn');
        const since = Date.now();
        if (!(await waitForTemplate(since + RECAPTCHA_MS, since))) break;
        take((template as SearchTemplate | null)?.rows ?? []);
        set({ state: 'collecting', collected: tenders.size });
        continue;
      }
      if (r.kind === 'error') {
        if (++errors >= 3) {
          set({ message: `Stopped after repeated portal errors (${r.message}).` });
          break;
        }
        await new Promise((res) => setTimeout(res, 2000 * errors));
        continue;
      }
      errors = 0;
      if (r.total) set({ total: r.total });
      take(r.rows);
      offset += r.rows.length;
      set({ collected: tenders.size, pages: status.pages + 1, message: `Collected ${offset}${status.total ? ` of ${status.total}` : ''} listings from ${portal.name}…` });
      await banner(page, `PCMR: collecting… ${offset}${status.total ? ` of ${status.total}` : ''} listings. Keep this window open.`);

      const total = status.total;
      if (!r.rows.length || (total !== null && offset >= total)) {
        complete = true;
        break;
      }
      // The portal may cap the page size below what we asked for — follow its size
      if (r.rows.length < limit) {
        if (total === null) {
          complete = true;
          break;
        }
        limit = r.rows.length;
      }
      await new Promise((res) => setTimeout(res, PAGE_GAP_MS));
    }

    if (cancelRequested) throw Object.assign(new Error('Cancelled.'), { code: 'CANCELLED' });
    await banner(page, `PCMR: done — ${tenders.size} open tenders collected. You can close this window.`);
    await browser.close().catch(() => {});
    browser = null;

    set({ state: 'saving', message: 'Saving tenders…' });
    const result = await replacePortalTenders(portal.code, [...tenders.values()], complete, 'local');
    const relay = await relayResults(portal, [...rows.values()], complete);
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
      errorCode: (code as PortalSyncStatus['errorCode']) ?? 'BROWSER',
      message: `${err instanceof Error ? err.message.split('\n')[0].slice(0, 200) : 'Portal sync failed.'}${saved}`,
    });
  }
}

export function startPortalSync(code: string): PortalSyncStatus {
  if (['starting', 'waiting_captcha', 'collecting', 'saving'].includes(status.state)) return { ...status, errorCode: 'BUSY' };
  const portal = gepnicPortal(code);
  if (!portal) return { ...status, state: 'error', errorCode: 'UNKNOWN_PORTAL', message: `Unknown portal "${code}".` };
  if (!hasDisplay() && !TEST_HEADLESS) {
    status = {
      portalCode: portal.code, portalName: portal.name, state: 'error', errorCode: 'NO_DISPLAY', startedAt: null, total: null, collected: 0, pages: 0,
      message: 'Portal sync opens the portal in a browser window for you to type its CAPTCHA, and this server has no screen (e.g. Render). Run it from the app on an office PC ("npm run dev"); with RELAY_URL set there, results are sent here automatically.',
    };
    return status;
  }
  cancelRequested = false;
  status = { portalCode: portal.code, portalName: portal.name, state: 'starting', message: `Opening ${portal.name}…`, startedAt: new Date().toISOString(), total: null, collected: 0, pages: 0 };
  void run(portal);
  return status;
}

export async function cancelPortalSync(): Promise<PortalSyncStatus> {
  cancelRequested = true;
  await browser?.close().catch(() => {});
  return status;
}
