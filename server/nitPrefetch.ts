/**
 * Background NIT reading for TS / AP tenders.
 *
 * Once a tender has been scraped, its NIT (tender details + documents) is read in the background, so
 * the requirements — turnover, similar work, experience, bid capacity, minimum quantities, EMD — are
 * ready before anyone opens the tender, and the list can show whether PCMR qualifies.
 *
 *   • PCMR's kind of work only (water / UGD, drains / roads, buildings), still open for at least a day
 *   • newest and best-fitting first; one tender at a time (shares the single browser with the scrapes)
 *   • a per-run and a per-day limit keep Gemini usage inside its quota
 *   • a portal this host cannot reach (AP on Render) is left to the office PC, which sends its readings here
 *
 *   NIT_PREFETCH_MINUTES   how often (default 15; 0 = off)
 *   NIT_PREFETCH_PER_RUN   tenders per run (default 12)
 *   NIT_PREFETCH_PER_DAY   tenders per day (default 150)
 */
import type { Tender } from '../src/types/tender.ts';
import { freshCachedNit, getNitDetails, nitReading } from './nitFetch.ts';
import { getCurrentTenders, isRelayedHere } from './scraper.ts';

const RUN_LIMIT_MS = 15 * 60_000;
const GAP_MS = 3000;
const MIN_OPEN_MS = 24 * 3_600_000;
/** A tender whose reading failed is tried at most this often. */
const RETRY_AFTER_MS = 3 * 3_600_000;
const MAX_ATTEMPTS = 3;

const envInt = (name: string, def: number, max: number) => {
  const raw = process.env[name]?.trim();
  const v = raw ? Number(raw) : def;
  return Number.isFinite(v) && v >= 0 ? Math.min(Math.floor(v), max) : def;
};
const minutes = () => envInt('NIT_PREFETCH_MINUTES', 15, 24 * 60);
const perRun = () => envInt('NIT_PREFETCH_PER_RUN', 12, 200);
const perDay = () => envInt('NIT_PREFETCH_PER_DAY', 150, 5000);

export interface NitPrefetchStatus {
  enabled: boolean;
  running: boolean;
  current: string | null;
  lastRunAt: string | null;
  lastRun: { read: number; failed: number; seconds: number; reason: string } | null;
  readToday: number;
  dailyLimit: number;
  /** Open PCMR-type TS/AP tenders on this server, and how many already have a reading. */
  eligible: number;
  ready: number;
  /** Portals read by the office PC instead of this server. */
  leftToRelay: string[];
}

let status: NitPrefetchStatus = { enabled: false, running: false, current: null, lastRunAt: null, lastRun: null, readToday: 0, dailyLimit: 0, eligible: 0, ready: 0, leftToRelay: [] };
let day = '';
const attempts = new Map<string, { n: number; at: number }>();
let timer: ReturnType<typeof setInterval> | null = null;
let running: Promise<void> | null = null;
let onRead: (() => void) | null = null;

const istDay = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);

/** TS / AP tenders PCMR would bid for, still open long enough to prepare a bid. */
function candidates(tenders: Tender[]): Tender[] {
  const now = Date.now();
  return tenders
    .filter((t) => (t.jurisdiction === 'TS' || t.jurisdiction === 'AP') && !!t.portalRefs && t.category !== 'Other' && Date.parse(t.closingDate) - now > MIN_OPEN_MS)
    .sort((a, b) => Number(!!b.isNew) - Number(!!a.isNew) || b.matchScore - a.matchScore || Date.parse(a.closingDate) - Date.parse(b.closingDate));
}

async function run(reason: string): Promise<void> {
  const started = Date.now();
  if (day !== istDay()) {
    day = istDay();
    status.readToday = 0;
  }
  const all = candidates(await getCurrentTenders());
  const leftToRelay = [...new Set(all.filter((t) => isRelayedHere(t.jurisdiction)).map((t) => t.jurisdiction))];
  const mine = all.filter((t) => !isRelayedHere(t.jurisdiction));
  const todo: Tender[] = [];
  let ready = 0;
  for (const t of all) {
    const cached = await freshCachedNit(t);
    if (cached?.status === 'ready') ready++;
    if (cached || !mine.includes(t) || nitReading(t.id)) continue;
    const a = attempts.get(t.id);
    if (a && (a.n >= MAX_ATTEMPTS || started - a.at < RETRY_AFTER_MS)) continue;
    todo.push(t);
  }
  status = { ...status, eligible: all.length, ready, leftToRelay, dailyLimit: perDay() };

  const budget = Math.min(perRun(), perDay() - status.readToday);
  let read = 0;
  let failed = 0;
  for (const t of todo.slice(0, Math.max(0, budget))) {
    if (Date.now() - started > RUN_LIMIT_MS) break;
    status = { ...status, current: `${t.jurisdiction} ${t.tenderNumber}` };
    try {
      const d = await getNitDetails(t);
      status.readToday++;
      if (d.status === 'ready') {
        read++;
        ready++;
        attempts.delete(t.id);
      } else {
        failed++;
        const a = attempts.get(t.id);
        attempts.set(t.id, { n: (a?.n ?? 0) + 1, at: Date.now() });
      }
    } catch (err) {
      failed++;
      const a = attempts.get(t.id);
      attempts.set(t.id, { n: (a?.n ?? 0) + 1, at: Date.now() });
      console.warn(`[nit-prefetch] ${t.tenderNumber}:`, err instanceof Error ? err.message.slice(0, 120) : err);
    }
    status = { ...status, ready };
    await new Promise((r) => setTimeout(r, GAP_MS));
  }

  const seconds = Math.round((Date.now() - started) / 1000);
  status = { ...status, current: null, lastRunAt: new Date().toISOString(), lastRun: { read, failed, seconds, reason } };
  if (read || failed || todo.length) {
    console.log(
      `[nit-prefetch] ${reason}: read ${read}, failed ${failed} in ${seconds}s · ${ready}/${all.length} open PCMR-type TS/AP tenders have their NIT · ${Math.max(0, todo.length - read - failed)} waiting · ${status.readToday}/${perDay()} today` +
        (leftToRelay.length ? ` · ${leftToRelay.join(', ')} read by the office PC` : '')
    );
  }
  if (read) onRead?.();
}

/** Start a run now (no-op while one is running). */
export function runNitPrefetch(reason = 'manual'): NitPrefetchStatus {
  if (!running) {
    status = { ...status, running: true };
    running = run(reason)
      .catch((err) => console.error('[nit-prefetch] run failed:', err instanceof Error ? err.message : err))
      .finally(() => {
        running = null;
        status = { ...status, running: false, current: null };
      });
  }
  return getNitPrefetchStatus();
}

export function getNitPrefetchStatus(): NitPrefetchStatus {
  return { ...status, enabled: !!timer };
}

/** Server start: first run after 3 minutes (the first scrape goes first), then every NIT_PREFETCH_MINUTES. */
export function startNitPrefetch(afterRead?: () => void) {
  const m = minutes();
  if (!m || timer) {
    if (!m) console.log('[nit-prefetch] off (NIT_PREFETCH_MINUTES=0) — NITs are read when a tender is opened.');
    return;
  }
  onRead = afterRead ?? null;
  status.dailyLimit = perDay();
  setTimeout(() => void runNitPrefetch('startup'), 3 * 60_000);
  timer = setInterval(() => void runNitPrefetch('scheduled'), m * 60_000);
  console.log(`[nit-prefetch] TS/AP NITs read in the background every ${m} min (≤${perRun()} per run, ≤${perDay()} per day)`);
}
