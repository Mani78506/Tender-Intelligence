import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { CheckCircle2, Loader2, RefreshCw, ShieldCheck, TrainFront, X } from 'lucide-react';

type State = 'idle' | 'starting' | 'need_login' | 'sending_otp' | 'need_otp' | 'logging_in' | 'searching' | 'collecting' | 'saving' | 'done' | 'error' | 'cancelled';
interface Session {
  state: State;
  message: string;
  captchaImage?: string | null;
  otpSentTo?: string | null;
  collected: number;
  pages: number;
  relay?: string;
}

const BUSY: State[] = ['starting', 'sending_otp', 'logging_in', 'searching', 'collecting', 'saving'];
const STEPS = [
  { key: 'login', label: 'Mobile + CAPTCHA' },
  { key: 'otp', label: 'OTP' },
  { key: 'collect', label: 'Collect all tenders' },
];

const stepOf = (s: State) => (['need_otp', 'logging_in'].includes(s) ? 1 : ['searching', 'collecting', 'saving', 'done'].includes(s) ? 2 : 0);

/**
 * IREPS sync with the login inside the app: the server opens IREPS, shows its CAPTCHA here, the person
 * enters their mobile number and the OTP IREPS sends; the server then collects every railway tender.
 */
export function IrepsSyncDialog({ open, onClose, onImported }: { open: boolean; onClose: () => void; onImported: () => void }) {
  const [s, setS] = useState<Session | null>(null);
  const [mobile, setMobile] = useState('');
  const [captcha, setCaptcha] = useState('');
  const [otp, setOtp] = useState('');
  const [sending, setSending] = useState(false);
  const imported = useRef(false);

  const poll = useCallback(async () => {
    try {
      const j = (await (await fetch('/api/ireps/session', { cache: 'no-store' })).json()) as Session;
      setS(j);
      if (j.state === 'done' && !imported.current) {
        imported.current = true;
        onImported();
      }
    } catch {
      /* keep last state */
    }
  }, [onImported]);

  // Start (or rejoin) a session when the dialog opens
  useEffect(() => {
    if (!open) return;
    imported.current = false;
    setCaptcha('');
    setOtp('');
    void fetch('/api/ireps/session/start', { method: 'POST' }).then((r) => r.json()).then(setS).catch(() => {});
    const t = window.setInterval(() => void poll(), 1200);
    return () => window.clearInterval(t);
  }, [open, poll]);

  const post = async (path: string, body?: object) => {
    setSending(true);
    try {
      const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
      setS((await r.json()) as Session);
    } finally {
      setSending(false);
    }
  };

  const submitLogin = (e: FormEvent) => {
    e.preventDefault();
    void post('/api/ireps/session/login', { mobile, captcha }).then(() => setCaptcha(''));
  };
  const submitOtp = (e: FormEvent) => {
    e.preventDefault();
    void post('/api/ireps/session/otp', { otp }).then(() => setOtp(''));
  };
  const cancel = async () => {
    await post('/api/ireps/session/cancel');
    onClose();
  };

  if (!open) return null;
  const state = s?.state ?? 'starting';
  const step = stepOf(state);
  const busy = BUSY.includes(state);
  const finished = state === 'done' || state === 'error' || state === 'cancelled';

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/40 p-4" role="dialog" aria-modal="true" aria-labelledby="ireps-sync-title">
      <div className="w-full max-w-md overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl">
        <header className="flex items-center justify-between gap-3 border-b border-slate-100 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <span className="grid h-8 w-8 place-items-center rounded-md bg-indigo-600 text-white">
              <TrainFront className="h-4 w-4" />
            </span>
            <div>
              <h2 id="ireps-sync-title" className="text-[14px] font-semibold text-slate-900">Sync IREPS tenders</h2>
              <p className="text-[11.5px] text-slate-500">All of India · works tenders from every railway zone</p>
            </div>
          </div>
          <button type="button" onClick={() => (finished ? onClose() : void cancel())} aria-label={finished ? 'Close' : 'Cancel sync'} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
            <X className="h-4 w-4" />
          </button>
        </header>

        <ol className="flex gap-1.5 px-5 pt-4">
          {STEPS.map((st, i) => (
            <li key={st.key} className="flex-1">
              <span className={`block h-1 rounded-full ${i < step || state === 'done' ? 'bg-emerald-500' : i === step && !finished ? 'bg-indigo-500' : 'bg-slate-200'}`} />
              <span className={`mt-1 block text-[10.5px] font-medium ${i === step && !finished ? 'text-slate-900' : 'text-slate-400'}`}>{st.label}</span>
            </li>
          ))}
        </ol>

        <div className="space-y-3 px-5 py-4">
          <p className={`text-[12.5px] leading-snug ${state === 'error' ? 'text-amber-800' : state === 'done' ? 'text-emerald-800' : 'text-slate-700'}`}>
            {busy && <Loader2 className="mr-1.5 inline h-3.5 w-3.5 animate-spin align-[-2px] text-indigo-600" />}
            {state === 'done' && <CheckCircle2 className="mr-1.5 inline h-3.5 w-3.5 align-[-2px]" />}
            {s?.message || 'Opening IREPS…'}
          </p>

          {state === 'need_login' && s?.captchaImage && (
            <form onSubmit={submitLogin} className="space-y-2.5">
              <label className="block text-[11px] font-medium text-slate-600" htmlFor="ireps-mobile">
                Mobile number (receives the IREPS OTP)
              </label>
              <div className="flex h-9 overflow-hidden rounded-md border border-slate-200 focus-within:border-indigo-500 focus-within:ring-2 focus-within:ring-indigo-500/20">
                <span className="grid place-items-center border-r border-slate-200 bg-slate-50 px-2.5 text-[12.5px] text-slate-500">+91</span>
                <input
                  id="ireps-mobile"
                  inputMode="numeric"
                  autoComplete="tel-national"
                  value={mobile}
                  onChange={(e) => setMobile(e.target.value.replace(/[^\d]/g, '').slice(0, 10))}
                  placeholder="10-digit mobile"
                  className="min-w-0 flex-1 px-2.5 font-mono text-[13px] tracking-wide focus:outline-none"
                />
              </div>
              <label className="block text-[11px] font-medium text-slate-600" htmlFor="ireps-captcha">
                Characters in the picture
              </label>
              <div className="flex items-center gap-2">
                <img src={s.captchaImage} alt="IREPS CAPTCHA" className="h-10 rounded border border-slate-200 bg-white" />
                <button type="button" onClick={() => void post('/api/ireps/session/refresh')} disabled={sending} title="Show a different picture" className="rounded p-1.5 text-indigo-700 hover:bg-indigo-50 disabled:opacity-50">
                  <RefreshCw className="h-4 w-4" />
                </button>
                <input
                  id="ireps-captcha"
                  autoComplete="off"
                  spellCheck={false}
                  value={captcha}
                  onChange={(e) => setCaptcha(e.target.value)}
                  placeholder="Type them"
                  className="h-9 min-w-0 flex-1 rounded-md border border-slate-200 px-2.5 font-mono text-[13px] tracking-wider focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                />
              </div>
              <button type="submit" disabled={sending || mobile.length !== 10 || !captcha.trim()} className="h-9 w-full rounded-md bg-indigo-600 text-[12.5px] font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">
                {sending ? 'Sending…' : 'Get OTP'}
              </button>
            </form>
          )}

          {state === 'need_otp' && (
            <form onSubmit={submitOtp} className="space-y-2.5">
              <label className="block text-[11px] font-medium text-slate-600" htmlFor="ireps-otp">
                OTP sent to {s?.otpSentTo}
              </label>
              <input
                id="ireps-otp"
                autoFocus
                inputMode="numeric"
                autoComplete="one-time-code"
                value={otp}
                onChange={(e) => setOtp(e.target.value.replace(/[^\d]/g, '').slice(0, 8))}
                placeholder="Enter OTP"
                className="h-10 w-full rounded-md border border-slate-200 px-3 text-center font-mono text-[16px] tracking-[0.3em] focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
              <button type="submit" disabled={sending || otp.length < 4} className="h-9 w-full rounded-md bg-indigo-600 text-[12.5px] font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">
                {sending ? 'Logging in…' : 'Log in and collect tenders'}
              </button>
            </form>
          )}

          {(state === 'searching' || state === 'collecting' || state === 'saving') && (
            <div className="rounded-md bg-slate-50 px-3 py-2 text-[12px] text-slate-600">
              <span className="font-mono tabular-nums text-slate-900">{s?.collected ?? 0}</span> tenders · page <span className="font-mono tabular-nums">{s?.pages ?? 0}</span>. You can close this window; collection continues on the server.
            </div>
          )}

          {s?.relay && <p className="text-[11.5px] text-slate-500">{s.relay}</p>}
        </div>

        <footer className="flex items-center justify-between gap-3 border-t border-slate-100 bg-slate-50/60 px-5 py-3">
          <span className="inline-flex items-center gap-1 text-[10.5px] text-slate-500">
            <ShieldCheck className="h-3.5 w-3.5" /> Your number is only typed into IREPS — never stored.
          </span>
          {finished ? (
            <button type="button" onClick={onClose} className="h-8 rounded-md bg-slate-900 px-3 text-[12px] font-semibold text-white hover:bg-slate-800">
              Close
            </button>
          ) : (
            <button type="button" onClick={() => void cancel()} className="h-8 rounded-md px-3 text-[12px] font-medium text-slate-600 ring-1 ring-inset ring-slate-200 hover:bg-white">
              Cancel
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}
