/** Desktop alerts for newly published tenders (browser Notification API). */
import type { Tender } from '../types/tender';

export type AlertMode = 'off' | 'preferred' | 'all';

const MODE_KEY = 'pcmr_new_tender_alerts_v1';
const SEEN_KEY = 'pcmr_alerted_tender_ids_v1';

export const alertsSupported = () => typeof window !== 'undefined' && 'Notification' in window;

export function loadAlertMode(): AlertMode {
  try {
    const v = localStorage.getItem(MODE_KEY);
    return v === 'preferred' || v === 'all' ? v : 'off';
  } catch {
    return 'off';
  }
}

export function saveAlertMode(mode: AlertMode) {
  try {
    localStorage.setItem(MODE_KEY, mode);
  } catch {
    /* ignore */
  }
}

/** Ask for permission (must be called from a click). Returns the resulting permission. */
export async function requestAlertPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (!alertsSupported()) return 'unsupported';
  if (Notification.permission !== 'default') return Notification.permission;
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

function loadSeen(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(SEEN_KEY) || '[]'));
  } catch {
    return new Set();
  }
}

function saveSeen(ids: Set<string>) {
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify([...ids].slice(-1500)));
  } catch {
    /* ignore */
  }
}

/**
 * Show one grouped desktop notification for tenders not alerted before.
 * Returns the tenders that were announced (also useful for in-app toasts).
 */
export function notifyNewTenders(
  candidates: Tender[],
  mode: AlertMode,
  isPreferred: (t: Tender) => boolean,
  onClick: () => void
): Tender[] {
  if (mode === 'off' || !candidates.length) return [];
  const seen = loadSeen();
  const fresh = candidates.filter((t) => !seen.has(t.id) && (mode === 'all' || isPreferred(t)));
  if (!fresh.length) return [];
  fresh.forEach((t) => seen.add(t.id));
  saveSeen(seen);

  if (alertsSupported() && Notification.permission === 'granted') {
    const first = fresh[0];
    const title =
      fresh.length === 1
        ? `New ${mode === 'preferred' ? 'PCMR-preferred ' : ''}tender · ${first.jurisdiction}`
        : `${fresh.length} new ${mode === 'preferred' ? 'PCMR-preferred ' : ''}tenders`;
    const body =
      fresh
        .slice(0, 3)
        .map((t) => `• ${t.title.slice(0, 90)}`)
        .join('\n') + (fresh.length > 3 ? `\n+${fresh.length - 3} more` : '');
    try {
      const n = new Notification(title, { body, tag: 'pcmr-new-tenders', icon: '/favicon.ico' });
      n.onclick = () => {
        window.focus();
        onClick();
        n.close();
      };
    } catch {
      /* some browsers only allow notifications from a service worker */
    }
  }
  return fresh;
}
