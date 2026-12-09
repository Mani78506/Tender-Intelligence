import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { CheckCircle2, Circle, CircleSlash, CloudUpload, Loader2, RefreshCw, RotateCw, Square, TrainFront, TriangleAlert, Zap } from 'lucide-react';
import { isDue, useFreshness, whenLabel, type FreshnessItem } from './DataSources';

interface RunStatus {
  portalCode: string | null;
  portalName: string | null;
  state: 'idle' | 'starting' | 'waiting_captcha' | 'checking_captcha' | 'collecting' | 'saving' | 'done' | 'error' | 'cancelled';
  message: string;
  captchaImage?: string | null;
  total: number | null;
  collected: number;
  pages: number;
}
interface QueueItem {
  code: string;
  name: string;
  state: 'queued' | 'running' | 'done' | 'failed' | 'skipped';
  collected: number;
  message: string;
}
interface Queue {
  running: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  items: QueueItem[];
  current: RunStatus | null;
}

const STATUS_PILL: Record<FreshnessItem['status'], { text: string; cls: string }> = {
  fresh: { text: 'Up to date', cls: 'bg-emerald-50 text-emerald-700 ring-emerald-200' },
  live: { text: 'Live', cls: 'bg-emerald-50 text-emerald-700 ring-emerald-200' },
  stale: { text: 'Due', cls: 'bg-amber-50 text-amber-800 ring-amber-200' },
  never: { text: 'Never synced', cls: 'bg-slate-100 text-slate-600 ring-slate-200' },
  down: { text: 'Not reachable', cls: 'bg-red-50 text-red-700 ring-red-200' },
};

const post = (path: string, body?: object) =>
  fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) }).then((r) => r.json());

/**
 * Admin's daily routine: pick the CAPTCHA-protected portals to update and run them one after another.
 * One CAPTCHA card at a time, keyboard first (type, Enter); everything else happens on the server.
 */
export function SyncCenter({ onImported, onOpenIreps }: { onImported: () => void; onOpenIreps: () => void }) {
  const { items, reload } = useFreshness(15_000);
  const [queue, setQueue] = useState<Queue | null>(null);
  const [selected, setSelected] = useState<Set<string> | null>(null);
  const [showSummary, setShowSummary] = useState(false);
  // One CAPTCHA = one batch
  const [batchSize, setBatchSize] = useState(300);
  const [mode, setMode] = useState<'new' | 'continue'>('new');
  const [withDetails, setWithDetails] = useState(true);
  const wasRunning = useRef(false);

  const daily = useMemo(() => (items ?? []).filter((i) => i.group === 'daily' && i.key !== 'IREPS'), [items]);
  const ireps = items?.find((i) => i.key === 'IREPS');
  const auto = (items ?? []).filter((i) => i.group === 'auto');
  const due = daily.filter(isDue);
  const upToDate = daily.filter((i) => i.status === 'fresh').length;

  // Default selection: everything that is due
  useEffect(() => {
    if (selected === null && items) setSelected(new Set(due.map((d) => d.key)));
  }, [items, due, selected]);

  const loadQueue = useCallback(async () => {
    try {
      const r = await fetch('/api/sync/queue', { cache: 'no-store' });
      if (!r.ok) return;
      const q = (await r.json()) as Queue;
      setQueue(q);
      if (wasRunning.current && !q.running) {
        setShowSummary(true);
        setSelected(null);
        onImported();
        void reload();
      }
      wasRunning.current = q.running;
    } catch {
      /* keep */
    }
  }, [onImported, reload]);

  const running = !!queue?.running;
  useEffect(() => {
    void loadQueue();
    const t = window.setInterval(() => void loadQueue(), running ? 900 : 8000);
    return () => window.clearInterval(t);
  }, [loadQueue, running]);

  // Tab title tells the admin when a CAPTCHA is waiting (they may be in another tab)
  const waiting = queue?.current?.state === 'waiting_captcha';
  useEffect(() => {
    const base = document.title.replace(/^● Type CAPTCHA · /, '');
    document.title = waiting ? `● Type CAPTCHA · ${base}` : base;
    return () => {
      document.title = document.title.replace(/^● Type CAPTCHA · /, '');
    };
  }, [waiting]);

  const start = async (codes: string[]) => {
    if (!codes.length) return;
    setShowSummary(false);
    setQueue((await post('/api/sync/queue', { codes, options: { batchSize, mode, details: withDetails } })) as Queue);
    wasRunning.current = true;
  };

  const toggle = (key: string) =>
    setSelected((s) => {
      const next = new Set(s ?? []);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const sel = selected ?? new Set<string>();

  return (
    <div className="mx-auto max-w-5xl space-y-4 pb-10">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-3 px-0.5 pt-0.5">
        <div className="flex items-center gap-2.5">
          <span className="grid h-9 w-9 place-items-center rounded-lg bg-slate-900 text-white">
            <RotateCw className="h-4 w-4" />
          </span>
          <div>
            <h1 className="text-[16px] font-semibold text-slate-900">Sync Center</h1>
            <p className="text-[12px] text-slate-500">Update the CAPTCHA-protected portals once a day. Clients see the result straight away and never type a CAPTCHA.</p>
          </div>
        </div>
        {items && (
          <div className="flex items-center gap-1.5 text-[11.5px]">
            <span className="rounded-full bg-amber-50 px-2 py-0.5 font-medium text-amber-800 ring-1 ring-inset ring-amber-200">{due.length} due</span>
            <span className="rounded-full bg-emerald-50 px-2 py-0.5 font-medium text-emerald-700 ring-1 ring-inset ring-emerald-200">{upToDate} up to date</span>
          </div>
        )}
      </div>

      <LiveSiteBar refreshKey={queue?.finishedAt ?? ''} />

      {running && queue ? (
        <RunPanel queue={queue} onSkip={() => void post('/api/sync/queue/skip').then(() => loadQueue())} onStop={() => void post('/api/sync/queue/stop').then(() => loadQueue())} />
      ) : (
        <>
          {showSummary && queue && queue.items.length > 0 && <Summary queue={queue} onClose={() => setShowSummary(false)} />}

          {/* Daily portals */}
          <section className="overflow-hidden rounded-lg border border-slate-200 bg-white">
            <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-3">
              <div>
                <h2 className="text-[13px] font-semibold text-slate-900">Daily portals</h2>
                <p className="text-[11.5px] text-slate-500">One CAPTCHA per portal per run. Keep this page open while it runs.</p>
              </div>
              <div className="flex items-center gap-3">
                <div className="flex items-center gap-1 text-[11.5px] text-slate-500">
                  Select
                  <button type="button" onClick={() => setSelected(new Set(due.map((d) => d.key)))} className="font-medium text-indigo-600 hover:underline">
                    due ({due.length})
                  </button>
                  ·
                  <button type="button" onClick={() => setSelected(new Set(daily.map((d) => d.key)))} className="font-medium text-indigo-600 hover:underline">
                    all
                  </button>
                  ·
                  <button type="button" onClick={() => setSelected(new Set())} className="font-medium text-indigo-600 hover:underline">
                    none
                  </button>
                </div>
                <button
                  type="button"
                  disabled={!sel.size}
                  onClick={() => void start(daily.filter((d) => sel.has(d.key)).map((d) => d.key))}
                  className="inline-flex h-9 items-center gap-1.5 rounded-md bg-indigo-600 px-3.5 text-[12.5px] font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Sync {sel.size} portal{sel.size === 1 ? '' : 's'}
                </button>
              </div>
            </header>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-slate-100 bg-slate-50/60 px-4 py-2.5 text-[12px]">
              <div className="flex items-center gap-2">
                <span className="text-slate-500">Each CAPTCHA collects</span>
                <div role="radiogroup" aria-label="Tenders per CAPTCHA" className="inline-flex overflow-hidden rounded-md ring-1 ring-inset ring-slate-200">
                  {[100, 300, 500].map((n) => (
                    <button
                      key={n}
                      type="button"
                      role="radio"
                      aria-checked={batchSize === n}
                      onClick={() => setBatchSize(n)}
                      className={`h-7 px-2.5 font-mono text-[11.5px] tabular-nums ${batchSize === n ? 'bg-slate-900 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'}`}
                    >
                      {n}
                    </button>
                  ))}
                </div>
                <span className="text-slate-500">tenders</span>
              </div>
              <div role="radiogroup" aria-label="Which tenders" className="inline-flex overflow-hidden rounded-md ring-1 ring-inset ring-slate-200">
                {(
                  [
                    ['new', 'Newest first', 'Newest published first; stops once it reaches tenders already collected. Use daily.'],
                    ['continue', 'Continue full list', 'Carries on from where the last "continue" run stopped, until the whole list is in.'],
                  ] as const
                ).map(([v, l, hint]) => (
                  <button
                    key={v}
                    type="button"
                    role="radio"
                    aria-checked={mode === v}
                    title={hint}
                    onClick={() => setMode(v)}
                    className={`h-7 px-2.5 text-[11.5px] font-medium ${mode === v ? 'bg-indigo-600 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'}`}
                  >
                    {l}
                  </button>
                ))}
              </div>
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-slate-600" title="Opens each tender's details page in the same session (no extra CAPTCHA): EMD, period, location, equipment, document list">
                <input id="sync-details" type="checkbox" checked={withDetails} onChange={(e) => setWithDetails(e.target.checked)} className="h-3.5 w-3.5 accent-indigo-600" />
                Read tender details <span className="text-slate-400">(EMD, period, equipment — slower)</span>
              </label>
            </div>
            {!items ? (
              <p className="px-4 py-6 text-center text-[12px] text-slate-500">Loading portals…</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-left text-[12.5px]">
                  <thead>
                    <tr className="border-b border-slate-100 bg-slate-50/70 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-slate-500">
                      <th className="w-10 py-2 pl-4" />
                      <th className="py-2">Portal</th>
                      <th className="py-2 pr-4 text-right">Tenders</th>
                      <th className="py-2 pr-4">Last updated</th>
                      <th className="py-2 pr-4">Status</th>
                      <th className="py-2 pr-4" />
                    </tr>
                  </thead>
                  <tbody>
                    {daily.map((p) => {
                      const pill = p.maintenance && p.status !== 'fresh' ? { text: 'Under maintenance', cls: 'bg-slate-100 text-slate-500 ring-slate-200' } : STATUS_PILL[p.status];
                      const checked = sel.has(p.key);
                      return (
                        <tr key={p.key} className={`border-b border-slate-100 last:border-0 ${checked ? 'bg-indigo-50/40' : 'hover:bg-slate-50'}`}>
                          <td className="py-2 pl-4">
                            <input
                              id={`sync-${p.key}`}
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggle(p.key)}
                              className="h-4 w-4 rounded border-slate-300 text-indigo-600 accent-indigo-600"
                            />
                          </td>
                          <td className="py-2">
                            <label htmlFor={`sync-${p.key}`} className="cursor-pointer">
                              <span className="font-medium text-slate-900">{p.name}</span>
                              <span className="ml-2 text-[11px] text-slate-500">{p.region === 'India' ? 'Central' : p.region}</span>
                              {p.maintenance && <span className="ml-2 text-[10.5px] text-slate-400" title="NIC shows an emergency-maintenance notice on this portal. Sync it by hand once it is back.">· NIC maintenance</span>}
                              {p.listTotal ? (
                                <span className="mt-0.5 block text-[10.5px] text-slate-500">
                                  {p.count.toLocaleString('en-IN')} of ~{p.listTotal.toLocaleString('en-IN')} on the portal
                                  {p.withDetails ? ` · ${p.withDetails.toLocaleString('en-IN')} with details` : ''}
                                  {p.resumeAt ? ` · continue from #${(p.resumeAt + 1).toLocaleString('en-IN')}` : ''}
                                </span>
                              ) : null}
                            </label>
                          </td>
                          <td className="py-2 pr-4 text-right font-mono tabular-nums text-slate-700">{p.updatedAt ? p.count.toLocaleString('en-IN') : '—'}</td>
                          <td className="py-2 pr-4 text-slate-600">{whenLabel(p.updatedAt)}</td>
                          <td className="py-2 pr-4">
                            <span className={`rounded-full px-2 py-0.5 text-[10.5px] font-semibold ring-1 ring-inset ${pill.cls}`}>{pill.text}</span>
                          </td>
                          <td className="py-2 pr-4 text-right">
                            <button type="button" onClick={() => void start([p.key])} className="text-[11.5px] font-medium text-indigo-600 hover:text-indigo-800">
                              Sync now
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <div className="grid gap-4 md:grid-cols-2">
            {/* IREPS */}
            <section className="rounded-lg border border-slate-200 bg-white p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-indigo-600 text-white">
                    <TrainFront className="h-4 w-4" />
                  </span>
                  <div>
                    <h2 className="text-[13px] font-semibold text-slate-900">IREPS — Indian Railways</h2>
                    <p className="text-[11.5px] leading-snug text-slate-500">All of India. Needs the OTP sent to your phone, so it runs on its own.</p>
                  </div>
                </div>
                {ireps && <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-semibold ring-1 ring-inset ${STATUS_PILL[ireps.status].cls}`}>{STATUS_PILL[ireps.status].text}</span>}
              </div>
              <div className="mt-3 flex items-center justify-between gap-3 border-t border-slate-100 pt-3">
                <span className="text-[11.5px] text-slate-500">
                  {ireps?.updatedAt ? `${ireps.count.toLocaleString('en-IN')} tenders · updated ${whenLabel(ireps.updatedAt)}` : 'Not synced yet'}
                </span>
                <button type="button" onClick={onOpenIreps} className="h-8 rounded-md bg-slate-900 px-3 text-[12px] font-semibold text-white hover:bg-slate-800">
                  Sync IREPS
                </button>
              </div>
            </section>

            {/* Automatic */}
            <section className="rounded-lg border border-slate-200 bg-white p-4">
              <div className="flex items-start gap-2.5">
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-emerald-600 text-white">
                  <Zap className="h-4 w-4" />
                </span>
                <div>
                  <h2 className="text-[13px] font-semibold text-slate-900">Automatic — no CAPTCHA</h2>
                  <p className="text-[11.5px] leading-snug text-slate-500">TS and AP every 15 minutes, GeM every 30 minutes; NITs of new TS/AP works tenders are read in the background. Nothing to do here.</p>
                </div>
              </div>
              <ul className="mt-3 space-y-1.5 border-t border-slate-100 pt-3">
                {auto.map((a) => (
                  <li key={a.key} className="flex items-center justify-between gap-3 text-[12px]">
                    <span className="flex items-center gap-2 text-slate-800">
                      <span className={`h-1.5 w-1.5 rounded-full ${a.status === 'live' ? 'bg-emerald-500' : a.status === 'down' ? 'bg-red-500' : 'bg-amber-500'}`} />
                      {a.name}
                    </span>
                    <span className="flex items-center gap-2 text-[11.5px] text-slate-500">
                      <span>
                        <span className="font-mono tabular-nums">{a.count.toLocaleString('en-IN')}</span> · {a.status === 'down' ? 'not reachable now' : whenLabel(a.updatedAt)}
                      </span>
                      {a.key === 'GEM' && <GemNow onDone={() => void reload()} />}
                    </span>
                  </li>
                ))}
                <NitReading />
              </ul>
            </section>
          </div>
        </>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ run */

function RunPanel({ queue, onSkip, onStop }: { queue: Queue; onSkip: () => void; onStop: () => void }) {
  const cur = queue.current;
  const index = queue.items.findIndex((i) => i.state === 'running');
  const next = queue.items.find((i, n) => n > index && i.state === 'queued');
  const doneCount = queue.items.filter((i) => i.state !== 'queued' && i.state !== 'running').length;

  return (
    <div className="grid gap-4 md:grid-cols-[240px_minmax(0,1fr)]">
      <aside className="h-fit rounded-lg border border-slate-200 bg-white">
        <div className="border-b border-slate-100 px-4 py-3">
          <div className="text-[13px] font-semibold text-slate-900">Running</div>
          <div className="text-[11.5px] text-slate-500">
            {doneCount} of {queue.items.length} finished
          </div>
          <div className="mt-2 h-1 overflow-hidden rounded-full bg-slate-100">
            <div className="h-full rounded-full bg-indigo-600 transition-[width] duration-500" style={{ width: `${(doneCount / queue.items.length) * 100}%` }} />
          </div>
        </div>
        <ol className="max-h-[420px] overflow-y-auto px-2 py-2">
          {queue.items.map((i) => (
            <li key={i.code} className={`flex items-center gap-2 rounded-md px-2 py-1.5 text-[12px] ${i.state === 'running' ? 'bg-indigo-50 font-medium text-indigo-900' : 'text-slate-700'}`}>
              <QueueIcon state={i.state} />
              <span className="min-w-0 flex-1 truncate" title={i.message || i.name}>
                {i.name}
              </span>
              {(i.state === 'done' || i.state === 'running') && i.collected > 0 && <span className="font-mono text-[10.5px] tabular-nums text-slate-500">{i.collected.toLocaleString('en-IN')}</span>}
            </li>
          ))}
        </ol>
        <div className="border-t border-slate-100 p-2">
          <button type="button" onClick={onStop} className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-md text-[12px] font-medium text-slate-600 hover:bg-red-50 hover:text-red-700">
            <Square className="h-3 w-3" /> Stop all
          </button>
        </div>
      </aside>

      <section className="rounded-lg border border-slate-200 bg-white">
        <header className="flex items-center justify-between gap-3 border-b border-slate-100 px-5 py-3.5">
          <div className="min-w-0">
            <div className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-slate-500">Now syncing</div>
            <h2 className="truncate text-[15px] font-semibold text-slate-900">{cur?.portalName ?? queue.items[index]?.name ?? 'Starting…'}</h2>
          </div>
          <button type="button" onClick={onSkip} className="shrink-0 rounded-md px-2.5 py-1.5 text-[12px] font-medium text-slate-600 ring-1 ring-inset ring-slate-200 hover:bg-slate-50">
            Skip this portal
          </button>
        </header>
        <div className="px-5 py-5">
          {cur?.state === 'waiting_captcha' && cur.captchaImage ? (
            <CaptchaCard key={cur.captchaImage} image={cur.captchaImage} message={cur.message} />
          ) : cur?.state === 'collecting' || cur?.state === 'saving' ? (
            <Collecting cur={cur} />
          ) : (
            <div className="flex items-center gap-2.5 py-8 text-[13px] text-slate-600">
              <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />
              {cur?.state === 'checking_captcha' ? 'Checking the CAPTCHA with the portal…' : cur?.message || 'Opening the portal…'}
            </div>
          )}
          {next && <p className="mt-5 border-t border-slate-100 pt-3 text-[11.5px] text-slate-500">Next: {next.name}</p>}
        </div>
      </section>
    </div>
  );
}

function CaptchaCard({ image, message }: { image: string; message: string }) {
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => inputRef.current?.focus(), []);
  const rejected = /did not accept/i.test(message);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!answer.trim()) return;
    setBusy(true);
    await post('/api/portals/sync/captcha', { answer: answer.trim() }).catch(() => {});
    setBusy(false);
  };

  return (
    <form onSubmit={submit} className="mx-auto max-w-sm">
      <p className={`text-[12.5px] leading-snug ${rejected ? 'text-amber-800' : 'text-slate-600'}`}>
        {rejected && <TriangleAlert className="mr-1 inline h-3.5 w-3.5 align-[-2px]" />}
        {message}
      </p>
      <div className="mt-4 flex items-center gap-3">
        <div className="grid h-[72px] flex-1 place-items-center rounded-lg border border-slate-200 bg-white px-3">
          <img src={image} alt="Portal CAPTCHA" className="h-14 max-w-full object-contain [image-rendering:pixelated]" />
        </div>
        <button
          type="button"
          onClick={() => void post('/api/portals/sync/captcha', { refresh: true })}
          title="Show a different picture"
          className="grid h-10 w-10 place-items-center rounded-md text-slate-500 ring-1 ring-inset ring-slate-200 hover:bg-slate-50 hover:text-indigo-700"
        >
          <RefreshCw className="h-4 w-4" />
          <span className="sr-only">New picture</span>
        </button>
      </div>
      <label htmlFor="sync-captcha" className="mt-4 block text-[11.5px] font-medium text-slate-600">
        Characters in the picture
      </label>
      <div className="mt-1 flex gap-2">
        <input
          ref={inputRef}
          id="sync-captcha"
          autoComplete="off"
          spellCheck={false}
          value={answer}
          onChange={(e) => setAnswer(e.target.value)}
          className="h-12 min-w-0 flex-1 rounded-md border border-slate-300 px-3 font-mono text-[18px] tracking-[0.2em] text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
        />
        <button type="submit" disabled={busy || !answer.trim()} className="h-12 rounded-md bg-indigo-600 px-5 text-[13px] font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Submit'}
        </button>
      </div>
      <p className="mt-2 text-[11px] text-slate-400">Press Enter to submit. Collection continues by itself afterwards.</p>
    </form>
  );
}

function Collecting({ cur }: { cur: RunStatus }) {
  const pct = cur.total ? Math.min(100, Math.round((cur.collected / cur.total) * 100)) : null;
  return (
    <div className="py-2">
      <div className="flex items-baseline justify-between gap-3">
        <div className="font-mono text-[26px] font-semibold tabular-nums text-slate-900">
          {cur.collected.toLocaleString('en-IN')}
          {cur.total ? <span className="text-[14px] font-normal text-slate-400"> / {cur.total.toLocaleString('en-IN')}</span> : null}
        </div>
        <span className="text-[12px] text-slate-500">{cur.state === 'saving' ? 'Saving…' : `page ${cur.pages}`}</span>
      </div>
      <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100">
        <div className={`h-full rounded-full bg-indigo-600 transition-[width] duration-500 ${pct === null ? 'w-1/3 animate-pulse' : ''}`} style={pct === null ? undefined : { width: `${pct}%` }} />
      </div>
      <p className="mt-3 text-[12px] text-slate-500">Collecting open tenders. If the portal asks for its CAPTCHA again, it appears here.</p>
    </div>
  );
}

function QueueIcon({ state }: { state: QueueItem['state'] }) {
  if (state === 'running') return <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-indigo-600" />;
  if (state === 'done') return <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />;
  if (state === 'failed') return <TriangleAlert className="h-3.5 w-3.5 shrink-0 text-amber-600" />;
  if (state === 'skipped') return <CircleSlash className="h-3.5 w-3.5 shrink-0 text-slate-400" />;
  return <Circle className="h-3.5 w-3.5 shrink-0 text-slate-300" />;
}

function Summary({ queue, onClose }: { queue: Queue; onClose: () => void }) {
  const done = queue.items.filter((i) => i.state === 'done');
  const failed = queue.items.filter((i) => i.state === 'failed');
  const skipped = queue.items.filter((i) => i.state === 'skipped');
  const total = done.reduce((a, i) => a + i.collected, 0);
  return (
    <section className={`rounded-lg border px-4 py-3.5 ${failed.length ? 'border-amber-200 bg-amber-50/60' : 'border-emerald-200 bg-emerald-50/60'}`}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-[13.5px] font-semibold text-slate-900">
            Sync finished · {total.toLocaleString('en-IN')} tenders from {done.length} portal{done.length === 1 ? '' : 's'}
          </h2>
          <p className="text-[12px] text-slate-600">
            {done.length} done{failed.length ? ` · ${failed.length} need attention` : ''}
            {skipped.length ? ` · ${skipped.length} skipped` : ''}. Clients already see the updated list.
          </p>
        </div>
        <button type="button" onClick={onClose} className="shrink-0 text-[12px] font-medium text-slate-600 hover:text-slate-900">
          Dismiss
        </button>
      </div>
      {failed.length > 0 && (
        <ul className="mt-2 space-y-1 border-t border-amber-200/70 pt-2 text-[12px] text-amber-900">
          {failed.map((f) => (
            <li key={f.code}>
              <span className="font-semibold">{f.name}:</span> {f.message}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ live site (mirror) */

interface Mirror {
  configured: boolean;
  target: string | null;
  running: boolean;
  lastPushAt: string | null;
  lastOk: boolean | null;
  results: Array<{ key: string; count: number; ok: boolean; message: string; at: string }>;
}

/** Office PC: shows whether synced tenders reached the live site, and sends them on demand. */
function LiveSiteBar({ refreshKey }: { refreshKey: string }) {
  const [m, setM] = useState<Mirror | null>(null);
  const [sending, setSending] = useState(false);
  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/relay/status', { cache: 'no-store' });
      if (r.ok) setM((await r.json()) as Mirror);
    } catch {
      /* keep */
    }
  }, []);
  useEffect(() => {
    void load();
    const t = window.setInterval(() => void load(), 10_000);
    return () => window.clearInterval(t);
  }, [load, refreshKey]);

  if (!m || !m.configured) return null;
  const failed = m.results.filter((r) => !r.ok);
  const sendNow = async () => {
    setSending(true);
    try {
      setM((await post('/api/relay/push')) as Mirror);
    } finally {
      setSending(false);
    }
  };
  const tone = m.lastOk === false ? 'border-amber-200 bg-amber-50/70' : 'border-slate-200 bg-white';

  return (
    <section className={`flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border px-4 py-2.5 ${tone}`}>
      <CloudUpload className={`h-4 w-4 shrink-0 ${m.lastOk === false ? 'text-amber-700' : 'text-indigo-600'}`} />
      <div className="min-w-0 flex-1 text-[12px] leading-snug">
        <span className="font-semibold text-slate-900">Live site: {m.target}</span>
        <span className="text-slate-600">
          {' · '}
          {m.running || sending
            ? 'sending…'
            : !m.lastPushAt
              ? 'first send in about a minute (then after every sync and every 30 min)'
              : m.lastOk
                ? `all synced data sent ${whenLabel(m.lastPushAt)} (${m.results.reduce((a, r) => a + r.count, 0).toLocaleString('en-IN')} tenders from ${m.results.length} source${m.results.length === 1 ? '' : 's'})`
                : `${failed.length} source${failed.length === 1 ? '' : 's'} not sent — ${failed[0]?.message}`}
        </span>
      </div>
      <button
        type="button"
        onClick={() => void sendNow()}
        disabled={sending || m.running}
        className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-3 text-[12px] font-semibold text-indigo-700 ring-1 ring-inset ring-indigo-200 hover:bg-indigo-50 disabled:opacity-50"
      >
        {sending || m.running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CloudUpload className="h-3.5 w-3.5" />}
        Send to live site now
      </button>
    </section>
  );
}

/** Admin: collect GeM bids now instead of waiting for the next scheduled run. */
function GemNow({ onDone }: { onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    await post('/api/gem/run').catch(() => {});
    // Poll until the run finishes (usually under a minute once caught up)
    for (let i = 0; i < 120; i++) {
      await new Promise((r) => setTimeout(r, 3000));
      const st = (await fetch('/api/gem/status', { cache: 'no-store' }).then((r) => r.json()).catch(() => null)) as { running?: boolean } | null;
      if (st && !st.running) break;
    }
    setBusy(false);
    onDone();
  };
  return (
    <button type="button" onClick={() => void run()} disabled={busy} className="inline-flex items-center gap-1 font-medium text-indigo-600 hover:text-indigo-800 disabled:text-slate-400">
      {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
      {busy ? 'Collecting…' : 'Collect now'}
    </button>
  );
}

/* ------------------------------------------------------------------ NIT reading */

interface PrefetchStatus {
  enabled: boolean;
  running: boolean;
  current: string | null;
  lastRunAt: string | null;
  readToday: number;
  dailyLimit: number;
  eligible: number;
  ready: number;
  leftToRelay: string[];
}

/** Background NIT reading of TS / AP tenders: progress + "Read now". */
function NitReading() {
  const [st, setSt] = useState<PrefetchStatus | null>(null);
  const load = useCallback(async () => {
    const j = (await fetch('/api/nit/summaries', { cache: 'no-store' }).then((r) => r.json()).catch(() => null)) as { prefetch?: PrefetchStatus } | null;
    if (j?.prefetch) setSt(j.prefetch);
  }, []);
  useEffect(() => {
    void load();
    const t = window.setInterval(() => void load(), st?.running ? 5000 : 30_000);
    return () => window.clearInterval(t);
  }, [load, st?.running]);
  if (!st) return null;
  const title = [
    `${st.ready} of ${st.eligible} open TS/AP works tenders have their NIT read.`,
    `${st.readToday} read today (limit ${st.dailyLimit}).`,
    st.leftToRelay.length ? `${st.leftToRelay.join(', ')} NITs are read on the office PC and sent here.` : '',
    st.lastRunAt ? `Last run ${whenLabel(st.lastRunAt)}.` : '',
  ].filter(Boolean).join(' ');
  return (
    <li className="flex items-center justify-between gap-3 text-[12px]" title={title}>
      <span className="flex items-center gap-2 text-slate-800">
        <span className={`h-1.5 w-1.5 rounded-full ${st.enabled ? 'bg-emerald-500' : 'bg-slate-300'}`} />
        NIT requirements (TS / AP)
      </span>
      <span className="flex items-center gap-2 text-[11.5px] text-slate-500">
        <span>
          {st.running && st.current ? (
            <>Reading {st.current}…</>
          ) : (
            <>
              <span className="font-mono tabular-nums">{st.ready.toLocaleString('en-IN')}</span> / {st.eligible.toLocaleString('en-IN')} read
            </>
          )}
        </span>
        <button
          type="button"
          disabled={st.running}
          onClick={async () => {
            await post('/api/nit/prefetch/run').catch(() => {});
            void load();
          }}
          className="inline-flex items-center gap-1 font-medium text-indigo-600 hover:text-indigo-800 disabled:text-slate-400"
        >
          {st.running ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
          {st.running ? 'Reading…' : 'Read now'}
        </button>
      </span>
    </li>
  );
}
