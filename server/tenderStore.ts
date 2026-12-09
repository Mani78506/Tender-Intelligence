/**
 * Tender feed persistence + change tracking.
 *
 * - Merges each scrape with the last known-good feed so a portal that fails / times out
 *   does not wipe its tenders (they are kept, marked stale, until they close).
 * - Tracks when each tender was first seen and when its closing date was revised (corrigendum).
 * - Persists the feed to disk (DATA_DIR) so restarts / redeploys serve data instantly.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { LiveTendersResponse, Tender } from '../src/types/tender.ts';

export interface TenderTrack {
  firstSeenAt: string;
  lastSeenAt: string;
  closingDate: string;
  previousClosingDate?: string;
  closingChangedAt?: string;
}

export interface FeedChange {
  at: string;
  added: number;
  removed: number;
  dateRevised: number;
  addedIds: string[];
}

export interface FeedState {
  /** Increments whenever the served tender list changes. */
  version: number;
  /** When tracking started — tenders present in the very first sync are not "new". */
  baselineAt: string;
  lastSuccessAt: string | null;
  lastAttemptAt: string | null;
  consecutiveFailures: number;
  lastChange: FeedChange | null;
  response: LiveTendersResponse | null;
  track: Record<string, TenderTrack>;
  /** Tenders entered by estimators from portals that cannot be scraped (IREPS). Never touched by scrapes. */
  manual: Tender[];
  /** Last assisted (CAPTCHA) sync per GePNIC portal code. */
  portalSyncs?: Record<string, PortalSyncRecord>;
  /** Portals scraped by an office PC and relayed here (e.g. AP, which blocks foreign servers). */
  relayed?: Record<string, RelayedPortal>;
  /** Where "Continue full list" resumes for each CAPTCHA portal. */
  portalCursors?: Record<string, PortalCursor>;
}

export interface PortalCursor {
  /** Next listing position to read in the portal's published-date order (0 = top). */
  offset: number;
  /** The portal's total active listings when last seen. */
  total: number | null;
  /** True once a "continue" pass reached the end of the list (it then starts again from the top). */
  passComplete: boolean;
  updatedAt: string;
}

export interface RelayedPortal {
  at: string;
  /** The PC's own portal status note for that scrape. */
  note: string;
  tenders: Tender[];
}

/** Relayed data older than this is shown as "not refreshed" (PC off / offline). */
export const RELAY_FRESH_MS = 90 * 60_000;

export interface PortalSyncRecord {
  at: string;
  count: number;
  /** True when every page of the portal's active list was collected. */
  complete: boolean;
  /** Where the sync ran ("this server" or a relay). */
  via: 'local' | 'relay';
}

const SNAPSHOT_FILE = 'tender-feed.json';
const NEW_WINDOW_MS = 24 * 3600_000;
const REVISED_WINDOW_MS = 7 * 24 * 3600_000;
const TRACK_RETENTION_MS = 45 * 24 * 3600_000;

export function dataDir(): string {
  return process.env.DATA_DIR?.trim() || path.join(process.cwd(), '.data');
}

export function emptyState(): FeedState {
  return { version: 0, baselineAt: new Date().toISOString(), lastSuccessAt: null, lastAttemptAt: null, consecutiveFailures: 0, lastChange: null, response: null, track: {}, manual: [] };
}

export async function loadState(): Promise<FeedState> {
  try {
    const raw = await fs.readFile(path.join(dataDir(), SNAPSHOT_FILE), 'utf8');
    const parsed = JSON.parse(raw) as FeedState;
    if (!parsed || typeof parsed !== 'object' || !parsed.track) return emptyState();
    return { ...emptyState(), ...parsed };
  } catch {
    return emptyState();
  }
}

/** Atomic write: tmp file + rename, so a crash mid-write never corrupts the snapshot. */
export async function saveState(state: FeedState): Promise<void> {
  const dir = dataDir();
  try {
    await fs.mkdir(dir, { recursive: true });
    const tmp = path.join(dir, `${SNAPSHOT_FILE}.${process.pid}.tmp`);
    await fs.writeFile(tmp, JSON.stringify(state));
    await fs.rename(tmp, path.join(dir, SNAPSHOT_FILE));
  } catch (err) {
    console.error(`[feed] Could not persist snapshot to ${dir}:`, err instanceof Error ? err.message : err);
  }
}

const isOpen = (t: Tender, now: number) => {
  const close = Date.parse(t.closingDate);
  return Number.isFinite(close) && close > now;
};

const daysLeft = (iso: string, now: number) => Math.max(0, Math.ceil((Date.parse(iso) - now) / 86_400_000));

/** Same calendar minute → same date (portals sometimes re-render seconds). */
const sameClosing = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) < 60_000;

/**
 * Merge a fresh scrape into the persisted state.
 * `fresh.tenders` only contains tenders from sources that succeeded this run.
 */
export function mergeScrape(state: FeedState, fresh: LiveTendersResponse): FeedState {
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const prev = state.response;
  const prevTenders = (prev?.syncMode === 'cached' ? [] : prev?.tenders ?? []).filter((t) => t.sourceMode !== 'manual' && t.sourceMode !== 'ireps_session');
  const freshIsSeedOnly = fresh.syncMode === 'cached';

  // 1. Start with tenders actually scraped this run (skip seed/demo fallback data when we have real data)
  let merged: Tender[] = freshIsSeedOnly && prevTenders.length ? [] : [...fresh.tenders];
  const have = new Set(merged.map((t) => t.id));

  // 2. Carry over still-open tenders from portals that failed this run (or from everything if all failed)
  const failedJurisdictions = new Set(
    fresh.portals.filter((p) => p.status !== 'live' && p.jurisdiction !== 'GROUNDING').map((p) => p.jurisdiction)
  );
  // Portals that answered but returned only part of their search pages: missing rows are not "withdrawn"
  const partialJurisdictions = new Set(fresh.portals.filter((p) => p.status === 'live' && p.complete === false).map((p) => p.jurisdiction));
  let carried = 0;
  for (const t of prevTenders) {
    if (have.has(t.id) || !isOpen(t, now)) continue;
    if (partialJurisdictions.has(t.jurisdiction)) {
      merged.push({ ...t, daysRemaining: daysLeft(t.closingDate, now) });
      have.add(t.id);
      continue;
    }
    const portalFailed = failedJurisdictions.has(t.jurisdiction) || freshIsSeedOnly;
    if (!portalFailed) continue; // portal fully listed and no longer has it → withdrawn / closed
    merged.push({ ...t, daysRemaining: daysLeft(t.closingDate, now), staleSince: t.staleSince ?? state.lastSuccessAt ?? nowIso });
    have.add(t.id);
    carried++;
  }
  merged = merged.filter((t) => isOpen(t, now));

  // 3. Track first-seen + closing-date revisions
  const isFirstSync = state.lastSuccessAt === null && prevTenders.length === 0;
  const baselineAt = isFirstSync ? nowIso : state.baselineAt;
  const track = { ...state.track };
  let added = 0;
  let dateRevised = 0;
  const addedIds: string[] = [];
  for (const t of merged) {
    const tr = track[t.id];
    if (!tr) {
      track[t.id] = { firstSeenAt: isFirstSync ? baselineAt : nowIso, lastSeenAt: nowIso, closingDate: t.closingDate };
      if (!isFirstSync) {
        added++;
        addedIds.push(t.id);
      }
      continue;
    }
    const next: TenderTrack = { ...tr, lastSeenAt: t.staleSince ? tr.lastSeenAt : nowIso };
    if (!t.staleSince && !sameClosing(tr.closingDate, t.closingDate)) {
      next.previousClosingDate = tr.closingDate;
      next.closingChangedAt = nowIso;
      next.closingDate = t.closingDate;
      dateRevised++;
    }
    track[t.id] = next;
  }
  for (const [id, tr] of Object.entries(track)) {
    if (now - Date.parse(tr.lastSeenAt) > TRACK_RETENTION_MS) delete track[id];
  }

  const mergedIds = new Set(merged.map((t) => t.id));
  const removed = prevTenders.filter((t) => !mergedIds.has(t.id)).length;
  const changed = added > 0 || removed > 0 || dateRevised > 0 || prevTenders.length !== merged.length || !prev;

  const anyLive = fresh.syncMode !== 'cached';
  const usingSnapshot = freshIsSeedOnly && prevTenders.length > 0;
  const lastGood = anyLive ? nowIso : state.lastSuccessAt;
  const syncLabel = usingSnapshot
    ? `Portals unreachable — showing last successful sync${state.lastSuccessAt ? ` (${new Date(state.lastSuccessAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })})` : ''}`
    : carried > 0
      ? `${fresh.syncLabel} · ${carried} kept from last sync`
      : fresh.syncLabel;

  return {
    ...state,
    version: changed ? state.version + 1 : state.version,
    baselineAt,
    lastAttemptAt: nowIso,
    lastSuccessAt: lastGood,
    consecutiveFailures: anyLive ? 0 : state.consecutiveFailures + 1,
    lastChange: changed && !isFirstSync ? { at: nowIso, added, removed, dateRevised, addedIds: addedIds.slice(0, 200) } : state.lastChange,
    response: {
      ...fresh,
      syncMode: usingSnapshot ? (prev?.syncMode ?? 'live') : fresh.syncMode,
      syncLabel,
      lastSyncedAt: usingSnapshot ? (prev?.lastSyncedAt ?? nowIso) : nowIso,
      groundingSources: fresh.groundingSources.length ? fresh.groundingSources : prev?.groundingSources ?? [],
      tenders: merged,
    },
    track,
  };
}

/** Record a refresh that threw (timeout / crash) without losing data. */
export function markFailure(state: FeedState, message: string): FeedState {
  const r = state.response;
  return {
    ...state,
    lastAttemptAt: new Date().toISOString(),
    consecutiveFailures: state.consecutiveFailures + 1,
    response: r
      ? { ...r, syncLabel: `Latest sync failed (${message.slice(0, 80)}) — showing previous results`, portals: r.portals.map((p) => ({ ...p, note: p.note.includes('latest sync failed') ? p.note : `${p.note} — latest sync failed` })) }
      : r,
  };
}

/** Decorate tenders with time-relative flags at serve time (ages change between syncs). */
export function decorate(state: FeedState): Tender[] {
  const now = Date.now();
  const baseline = Date.parse(state.baselineAt);
  // A portal's first import is its baseline: those tenders are not "new" (only later additions are)
  const manual = (state.manual ?? []).map((t) => ({ ...t, isNew: !t.baseline && now - Date.parse(t.firstSeenAt ?? '') < NEW_WINDOW_MS }));
  // Relayed portals replace whatever this server scraped for that jurisdiction
  const relayed = Object.entries(state.relayed ?? {});
  const relayedJur = new Set(relayed.map(([j]) => j));
  const own = (state.response?.tenders ?? []).filter((t) => !relayedJur.has(t.jurisdiction));
  return [...own, ...relayed.flatMap(([, r]) => r.tenders), ...manual]
    .filter((t) => isOpen(t, now))
    .map((t) => {
      const tr = state.track[t.id];
      const first = tr ? Date.parse(tr.firstSeenAt) : NaN;
      const changedAt = tr?.closingChangedAt ? Date.parse(tr.closingChangedAt) : NaN;
      if (t.sourceMode === 'manual' || t.sourceMode === 'ireps_session' || t.sourceMode === 'portal_session' || t.sourceMode === 'gem') {
        const changedAt = t.closingDateChangedAt ? Date.parse(t.closingDateChangedAt) : NaN;
        return { ...t, daysRemaining: daysLeft(t.closingDate, now), dateRevised: Number.isFinite(changedAt) && now - changedAt < REVISED_WINDOW_MS };
      }
      return {
        ...t,
        daysRemaining: daysLeft(t.closingDate, now),
        firstSeenAt: tr?.firstSeenAt,
        isNew: Number.isFinite(first) && first > baseline && now - first < NEW_WINDOW_MS,
        previousClosingDate: tr?.previousClosingDate,
        closingDateChangedAt: tr?.closingChangedAt,
        dateRevised: Number.isFinite(changedAt) && now - changedAt < REVISED_WINDOW_MS,
      };
    });
}
