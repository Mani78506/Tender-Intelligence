import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, KeyRound, Loader2, X } from 'lucide-react';

interface PortalInfo {
  code: string;
  name: string;
  base: string;
  jurisdiction: 'CENTRAL' | 'STATE';
  state: string;
  hint: string;
}
interface SyncRecord {
  at: string;
  count: number;
  complete: boolean;
  via: 'local' | 'relay';
}
interface RunStatus {
  portalCode: string | null;
  portalName: string | null;
  state: 'idle' | 'starting' | 'waiting_captcha' | 'collecting' | 'saving' | 'done' | 'error' | 'cancelled';
  message: string;
  total: number | null;
  collected: number;
  relay?: string;
  errorCode?: string;
}
interface PortalsResponse {
  portals: PortalInfo[];
  syncs: Record<string, SyncRecord>;
  canSyncHere: boolean;
  status: RunStatus;
}

const RUNNING = new Set(['starting', 'waiting_captcha', 'collecting', 'saving']);

const ago = (iso: string) => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} d ago`;
};

/**
 * CAPTCHA-protected NIC portals (CPPP, etenders.gov.in, other states). Each sync opens the portal in a
 * browser window on the PC running the app; a person types the CAPTCHA, the app collects the whole list.
 */
export function PortalSyncPanel({ onImported }: { onImported: () => void }) {
  const [data, setData] = useState<PortalsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const lastDone = useRef<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/portals', { cache: 'no-store' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = (await r.json()) as PortalsResponse;
      setData(j);
      setError(null);
      // A run just finished → refresh the tender list once
      const key = j.status.state === 'done' ? `${j.status.portalCode}:${j.status.collected}:${j.syncs[j.status.portalCode ?? '']?.at}` : null;
      if (key && key !== lastDone.current) {
        if (lastDone.current !== null) onImported();
        lastDone.current = key;
      } else if (lastDone.current === null) lastDone.current = key ?? '';
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load portals');
    }
  }, [onImported]);

  const running = !!data && RUNNING.has(data.status.state);
  useEffect(() => {
    void load();
    const t = window.setInterval(() => void load(), running ? 1500 : 15_000);
    return () => window.clearInterval(t);
  }, [load, running]);

  const start = async (code: string) => {
    const r = await fetch(`/api/portals/${code}/sync`, { method: 'POST' });
    const j = (await r.json()) as RunStatus;
    setData((d) => (d ? { ...d, status: j } : d));
    if (!r.ok && j.message) setError(j.message);
    void load();
  };
  const cancel = async () => {
    await fetch('/api/portals/sync/cancel', { method: 'POST' });
    void load();
  };

  if (!data) {
    return <div className="py-2 text-[11px] text-slate-500">{error ? `Portals unavailable: ${error}` : 'Loading portals…'}</div>;
  }

  const st = data.status;
  const pct = st.total ? Math.min(100, Math.round((st.collected / st.total) * 100)) : null;

  return (
    <div>
      <div className="mb-1 flex items-center gap-1.5 text-[11px] font-bold text-slate-800">
        <KeyRound className="h-3.5 w-3.5 text-indigo-600" />
        CAPTCHA portals — central, PSUs/banks & other states
      </div>
      <p className="mb-2 text-[11px] leading-snug text-slate-500">
        These NIC portals require their CAPTCHA to list tenders. <b className="font-semibold text-slate-700">Sync</b> opens the portal in a browser window — type the CAPTCHA and press Search once; the app then collects every page.
        {!data.canSyncHere && ' This server has no screen (cloud), so run syncs from the app on an office PC — with RELAY_URL set there, results arrive here automatically.'}
      </p>

      {st.state !== 'idle' && st.portalName && (
        <div
          className={`mb-2 rounded-md border px-2.5 py-2 text-[11px] ${
            st.state === 'error' ? 'border-amber-200 bg-amber-50 text-amber-900' : st.state === 'done' ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-indigo-200 bg-indigo-50 text-indigo-900'
          }`}
        >
          <div className="flex items-start gap-1.5">
            {running ? <Loader2 className="mt-px h-3.5 w-3.5 shrink-0 animate-spin" /> : st.state === 'done' ? <CheckCircle2 className="mt-px h-3.5 w-3.5 shrink-0" /> : <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />}
            <div className="min-w-0 flex-1">
              <div className="font-semibold">
                {st.state === 'waiting_captcha' ? `${st.portalName}: waiting for the CAPTCHA` : st.portalName}
              </div>
              <div className="leading-snug">{st.message}</div>
              {st.relay && <div className="mt-0.5 leading-snug opacity-80">{st.relay}</div>}
              {running && pct !== null && (
                <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-indigo-200">
                  <div className="h-full rounded-full bg-indigo-600 transition-[width]" style={{ width: `${pct}%` }} />
                </div>
              )}
            </div>
            {running && (
              <button type="button" onClick={() => void cancel()} title="Cancel" className="shrink-0 rounded p-0.5 hover:bg-white/60">
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      )}
      {error && !running && st.state !== 'error' && <div className="mb-2 text-[11px] text-amber-700">{error}</div>}

      <ul className="divide-y divide-slate-100 rounded-md border border-slate-200">
        {data.portals.map((p) => {
          const s = data.syncs[p.code];
          const busy = running && st.portalCode === p.code;
          return (
            <li key={p.code} className="flex items-center gap-2 px-2.5 py-1.5 text-[11.5px]">
              <span className="w-[68px] shrink-0 font-mono text-[10.5px] font-semibold text-slate-500">{p.code}</span>
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium text-slate-800" title={p.hint}>
                  {p.name}
                </div>
                <div className="truncate text-[10.5px] text-slate-500">
                  {s ? `${s.count.toLocaleString('en-IN')} tenders · ${ago(s.at)}${s.complete ? '' : ' · partial'}${s.via === 'relay' ? ' · from PC' : ''}` : 'Never synced'}
                </div>
              </div>
              <button
                type="button"
                disabled={running || !data.canSyncHere}
                onClick={() => void start(p.code)}
                title={data.canSyncHere ? `Open ${p.base} to type its CAPTCHA` : 'Run from the app on an office PC'}
                className="shrink-0 rounded-md px-2 py-1 text-[11px] font-semibold text-indigo-700 ring-1 ring-inset ring-indigo-200 hover:bg-indigo-50 disabled:cursor-not-allowed disabled:text-slate-400 disabled:ring-slate-200 disabled:hover:bg-transparent"
              >
                {busy ? 'Syncing…' : 'Sync'}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
