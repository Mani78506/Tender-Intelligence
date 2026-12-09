/**
 * "Sync all" for the daily admin routine: runs CAPTCHA-portal syncs one after another, so an admin
 * answers each portal's CAPTCHA in turn in one sitting. Each step is an ordinary portal sync
 * (gepnicAssisted); the queue only decides what runs next.
 */
import { cancelPortalSync, getPortalSyncStatus, startPortalSync, type BatchOptions, type PortalSyncStatus } from './gepnicAssisted.ts';
import { gepnicPortal } from './gepnicPortals.ts';

export type QueueItemState = 'queued' | 'running' | 'done' | 'failed' | 'skipped';

export interface QueueItem {
  code: string;
  name: string;
  state: QueueItemState;
  collected: number;
  message: string;
}

export interface QueueStatus {
  running: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  items: QueueItem[];
  /** The portal sync currently running (CAPTCHA picture, progress) — admin only. */
  current: PortalSyncStatus | null;
}

const ACTIVE = ['starting', 'waiting_captcha', 'checking_captcha', 'collecting', 'saving'];

let queue: QueueStatus = { running: false, startedAt: null, finishedAt: null, items: [], current: null };
let options: Partial<BatchOptions> = {};
let stopRequested = false;
let skipRequested = false;

export function getQueueStatus(): QueueStatus {
  const cur = getPortalSyncStatus();
  return { ...queue, current: queue.running || ACTIVE.includes(cur.state) ? cur : null };
}

async function runQueue() {
  for (const item of queue.items) {
    if (stopRequested) {
      if (item.state === 'queued') item.state = 'skipped';
      continue;
    }
    if (item.state !== 'queued') continue;
    skipRequested = false;
    item.state = 'running';
    const started = startPortalSync(item.code, options);
    if (started.errorCode === 'BUSY') {
      item.state = 'failed';
      item.message = 'Another portal sync was already running.';
      continue;
    }
    // Wait for this portal to finish (the admin answers its CAPTCHA in the Sync Center meanwhile)
    for (;;) {
      await new Promise((r) => setTimeout(r, 700));
      const st = getPortalSyncStatus();
      item.collected = st.collected;
      if (stopRequested || skipRequested) {
        await cancelPortalSync();
      }
      if (!ACTIVE.includes(st.state)) {
        item.state = st.state === 'done' ? 'done' : skipRequested || stopRequested ? 'skipped' : 'failed';
        item.message = st.message;
        break;
      }
    }
  }
  queue = { ...queue, running: false, finishedAt: new Date().toISOString() };
}

export function startQueue(codes: string[], opts: Partial<BatchOptions> = {}): QueueStatus {
  if (queue.running) return getQueueStatus();
  options = opts;
  const items = [...new Set(codes.map((c) => c.toUpperCase()))]
    .map((code) => gepnicPortal(code))
    .filter((p): p is NonNullable<typeof p> => !!p)
    .map((p) => ({ code: p.code, name: p.name, state: 'queued' as const, collected: 0, message: '' }));
  if (!items.length) return getQueueStatus();
  stopRequested = false;
  queue = { running: true, startedAt: new Date().toISOString(), finishedAt: null, items, current: null };
  void runQueue();
  return getQueueStatus();
}

/** Skip the portal that is running now and move on to the next one. */
export function skipCurrent(): QueueStatus {
  if (queue.running) skipRequested = true;
  return getQueueStatus();
}

export async function stopQueue(): Promise<QueueStatus> {
  if (queue.running) {
    stopRequested = true;
    await cancelPortalSync();
  }
  return getQueueStatus();
}
