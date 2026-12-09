import { useCallback, useEffect, useState } from 'react';

export interface FreshnessItem {
  key: string;
  name: string;
  group: 'auto' | 'daily';
  region: string;
  updatedAt: string | null;
  count: number;
  status: 'live' | 'fresh' | 'stale' | 'never' | 'down';
  maintenance?: boolean;
  resumeAt?: number;
  listTotal?: number | null;
  withDetails?: number;
}

/** A daily portal that should be in today's run: not fresh and not under maintenance. */
export const isDue = (i: FreshnessItem) => i.group === 'daily' && i.key !== 'IREPS' && !i.maintenance && i.status !== 'fresh';

/** When each tender source was last updated (public). */
export function useFreshness(pollMs = 60_000) {
  const [items, setItems] = useState<FreshnessItem[] | null>(null);
  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/freshness', { cache: 'no-store' });
      if (r.ok) setItems(((await r.json()) as { items: FreshnessItem[] }).items);
    } catch {
      /* keep last */
    }
  }, []);
  useEffect(() => {
    void load();
    const t = window.setInterval(() => void load(), pollMs);
    return () => window.clearInterval(t);
  }, [load, pollMs]);
  return { items, reload: load };
}

const TIME = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
const DAY = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });

/** "today 9:40 am", "yesterday 6:15 pm", "3 Dec" — IST, like the portals. */
export function whenLabel(iso: string | null): string {
  if (!iso) return 'not yet';
  const d = new Date(iso);
  const ist = (x: Date) => new Date(x.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
  const today = ist(new Date());
  const yesterday = ist(new Date(Date.now() - 86_400_000));
  const day = ist(d);
  if (day === today) return `today ${TIME.format(d).toLowerCase()}`;
  if (day === yesterday) return `yesterday ${TIME.format(d).toLowerCase()}`;
  return DAY.format(d);
}

const DOT: Record<FreshnessItem['status'], string> = {
  live: 'bg-emerald-500',
  fresh: 'bg-emerald-500',
  stale: 'bg-amber-500',
  down: 'bg-red-500',
  never: 'bg-slate-300',
};

/** Read-only list for clients: only sources that have data, grouped by how they update. */
export function DataSourcesList({ items }: { items: FreshnessItem[] | null }) {
  if (!items) return <p className="text-[11.5px] text-slate-500">Loading sources…</p>;
  const visible = items.filter((i) => i.group === 'auto' || i.updatedAt);
  const groups = [
    { key: 'auto', title: 'Updated automatically every 15 minutes', rows: visible.filter((i) => i.group === 'auto') },
    { key: 'daily', title: 'Updated daily by the PCMR team', rows: visible.filter((i) => i.group === 'daily') },
  ];
  return (
    <div className="space-y-3">
      {groups.map(
        (g) =>
          g.rows.length > 0 && (
            <section key={g.key}>
              <h4 className="mb-1 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-slate-500">{g.title}</h4>
              <ul className="divide-y divide-slate-100 rounded-md border border-slate-200">
                {g.rows.map((i) => (
                  <li key={i.key} className="flex items-center gap-2.5 px-2.5 py-1.5 text-[12px]">
                    <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${DOT[i.status]}`} />
                    <span className="min-w-0 flex-1 truncate text-slate-800" title={i.name}>
                      {i.name}
                    </span>
                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-slate-500">{i.count.toLocaleString('en-IN')}</span>
                    <span className={`w-[118px] shrink-0 text-right text-[11px] ${i.status === 'stale' || i.status === 'down' ? 'text-amber-700' : 'text-slate-500'}`}>
                      {i.status === 'down' ? 'not reachable now' : whenLabel(i.updatedAt)}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )
      )}
      {!groups[1].rows.length && <p className="text-[11.5px] leading-snug text-slate-500">Central, other-state and railway tenders appear here after the PCMR team&apos;s daily update.</p>}
    </div>
  );
}
