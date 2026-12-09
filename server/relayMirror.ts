/**
 * Mirror to the live site: the office PC keeps the hosted app (Render) in step with everything it
 * collected from CAPTCHA portals and IREPS. It sends each portal's full stored list
 *   • right after a sync finishes,
 *   • a minute after the app starts, and
 *   • every 30 minutes,
 * so syncs made before the relay was set up, and data the hosted app lost on a restart or redeploy,
 * reach the live site again without anyone re-typing CAPTCHAs.
 *
 *   RELAY_URL   = https://<app>.onrender.com     RELAY_TOKEN = the hosted app's REFRESH_TOKEN
 */
import { gzipSync } from 'node:zlib';
import { getStoredSessions } from './scraper.ts';
import { nitEntriesForMirror } from './nitFetch.ts';

/** Last time NIT readings reached the live site (a NIT-only push sends what was read since). */
let lastNitPushAt = 0;

const EVERY_MS = 30 * 60_000;

export interface MirrorTarget {
  key: string;
  count: number;
  ok: boolean;
  message: string;
  at: string;
}

export interface MirrorStatus {
  configured: boolean;
  /** Host of the live site, e.g. tender-intelligence.onrender.com */
  target: string | null;
  running: boolean;
  lastPushAt: string | null;
  lastOk: boolean | null;
  results: MirrorTarget[];
}

let status: MirrorStatus = { configured: false, target: null, running: false, lastPushAt: null, lastOk: null, results: [] };
let timer: ReturnType<typeof setInterval> | null = null;
let pushing: Promise<MirrorStatus> | null = null;

function config(): { url: string; token: string } | null {
  const url = process.env.RELAY_URL?.trim().replace(/\/$/, '');
  const token = process.env.RELAY_TOKEN?.trim();
  // Never mirror while running against a local test portal
  if (!url || !token || process.env.GEPNIC_ASSIST_BASE) return null;
  return { url, token };
}

export function getMirrorStatus(): MirrorStatus {
  const c = config();
  return { ...status, configured: !!c, target: c ? new URL(c.url).host : null };
}

async function send(path: string, body: unknown): Promise<{ ok: boolean; message: string }> {
  const c = config()!;
  try {
    const res = await fetch(`${c.url}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', Authorization: `Bearer ${c.token}` },
      body: gzipSync(JSON.stringify(body)),
      signal: AbortSignal.timeout(120_000),
    });
    const j = (await res.json().catch(() => ({}))) as { error?: string; total?: number; added?: number };
    if (res.ok) return { ok: true, message: typeof j.total === 'number' ? `${j.total} stored on the live site` : typeof (j as { stored?: number }).stored === 'number' ? `${(j as { stored?: number }).stored} new or updated on the live site` : 'Received by the live site' };
    if (res.status === 401) return { ok: false, message: 'The live site refused the token — RELAY_TOKEN must equal REFRESH_TOKEN on Render.' };
    if (res.status === 404) return { ok: false, message: 'The live site does not have this feature yet — redeploy it with the latest code.' };
    return { ok: false, message: j.error ?? `HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, message: `Could not reach the live site (${err instanceof Error ? err.message.slice(0, 80) : 'error'}).` };
  }
}

/** Send stored portal data to the live site. `only` limits it to one source ("IREPS", "NIT" or a portal code). */
export function pushToLive(only?: string): Promise<MirrorStatus> {
  if (!config()) return Promise.resolve(getMirrorStatus());
  if (pushing) return pushing;
  pushing = (async () => {
    status = { ...status, running: true };
    const stored = await getStoredSessions();
    const results: MirrorTarget[] = [];
    const at = () => new Date().toISOString();
    for (const p of stored.portals) {
      if (only && only !== p.code) continue;
      const r = await send('/api/portals/ingest', { portalCode: p.code, complete: p.complete, syncedAt: p.syncedAt, tenders: p.tenders });
      results.push({ key: p.code, count: p.tenders.length, ok: r.ok, message: r.message, at: at() });
    }
    if ((!only || only === 'IREPS') && stored.ireps.tenders.length) {
      const r = await send('/api/ireps/relay', { syncedAt: stored.ireps.syncedAt, tenders: stored.ireps.tenders });
      results.push({ key: 'IREPS', count: stored.ireps.tenders.length, ok: r.ok, message: r.message, at: at() });
    }
    // NIT readings (requirements + eligibility inputs), so the live site needs no portal access for them
    if (!only || only === 'NIT') {
      const startedAt = Date.now();
      const entries = await nitEntriesForMirror(only === 'NIT' ? lastNitPushAt - 60_000 : 0);
      if (entries.length) {
        const r = await send('/api/nit/ingest', { entries });
        results.push({ key: 'NIT', count: entries.length, ok: r.ok, message: r.message, at: at() });
        if (r.ok) lastNitPushAt = startedAt;
      }
    }
    // Keep earlier results for sources not sent this time
    const merged = new Map(status.results.map((r) => [r.key, r]));
    for (const r of results) merged.set(r.key, r);
    status = { ...status, running: false, lastPushAt: at(), lastOk: results.every((r) => r.ok), results: [...merged.values()] };
    const failed = results.filter((r) => !r.ok);
    console.log(`[mirror] sent ${results.length} source(s) to ${getMirrorStatus().target}${failed.length ? ` — ${failed.length} failed: ${failed[0].message}` : ' ✓'}`);
    return getMirrorStatus();
  })().finally(() => {
    pushing = null;
  });
  return pushing;
}

/** Office PC: keep the live site in step (startup + every 30 minutes). */
export function startMirror() {
  if (!config() || timer) return;
  setTimeout(() => void pushToLive(), 60_000);
  timer = setInterval(() => void pushToLive(), EVERY_MS);
  console.log(`[mirror] CAPTCHA-portal and IREPS data will be sent to ${getMirrorStatus().target} after each sync and every 30 min`);
}
