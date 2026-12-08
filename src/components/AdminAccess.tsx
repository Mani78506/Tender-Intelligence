import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { KeyRound, Loader2, X } from 'lucide-react';

export interface AdminState {
  admin: boolean;
  /** ADMIN_PASSWORD is set on the server. */
  configured: boolean;
  /** Local development server without a password: everyone is admin. */
  devMode: boolean;
}

/** Who is using the app: a client (browse only) or an admin (runs the daily portal sync). */
export function useAdmin() {
  const [state, setState] = useState<AdminState>({ admin: false, configured: false, devMode: false });
  const [ready, setReady] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const r = await fetch('/api/admin/me', { cache: 'no-store' });
      if (r.ok) setState((await r.json()) as AdminState);
    } catch {
      /* stay as client */
    } finally {
      setReady(true);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const signIn = useCallback(async (password: string): Promise<string | null> => {
    const r = await fetch('/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) });
    const j = (await r.json().catch(() => ({}))) as { error?: string };
    if (!r.ok) return j.error ?? 'Sign-in failed.';
    await refresh();
    return null;
  }, [refresh]);

  const signOut = useCallback(async () => {
    await fetch('/api/admin/logout', { method: 'POST' }).catch(() => {});
    await refresh();
  }, [refresh]);

  return { ...state, ready, signIn, signOut };
}

export function AdminSignIn({ open, onClose, onSignIn }: { open: boolean; onClose: () => void; onSignIn: (password: string) => Promise<string | null> }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setPassword('');
    setError(null);
    const t = window.setTimeout(() => inputRef.current?.focus(), 30);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  if (!open) return null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!password) return;
    setBusy(true);
    const err = await onSignIn(password);
    setBusy(false);
    if (err) {
      setError(err);
      setPassword('');
      inputRef.current?.focus();
    } else onClose();
  };

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/40 p-4" role="dialog" aria-modal="true" aria-labelledby="admin-signin-title" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form onSubmit={submit} className="w-full max-w-sm overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-start justify-between gap-3 px-5 pt-5">
          <div className="flex items-center gap-2.5">
            <span className="grid h-9 w-9 place-items-center rounded-lg bg-slate-900 text-white">
              <KeyRound className="h-4 w-4" />
            </span>
            <div>
              <h2 id="admin-signin-title" className="text-[14.5px] font-semibold text-slate-900">Admin sign in</h2>
              <p className="text-[12px] text-slate-500">Runs the daily portal sync</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="space-y-2 px-5 py-4">
          <label htmlFor="admin-password" className="block text-[11.5px] font-medium text-slate-600">
            Password
          </label>
          <input
            ref={inputRef}
            id="admin-password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={`h-10 w-full rounded-md border px-3 text-[13.5px] focus:outline-none focus:ring-2 ${error ? 'border-red-300 focus:border-red-400 focus:ring-red-500/15' : 'border-slate-200 focus:border-indigo-500 focus:ring-indigo-500/20'}`}
          />
          {error && <p className="text-[12px] text-red-700">{error}</p>}
        </div>
        <div className="flex justify-end gap-2 border-t border-slate-100 bg-slate-50/70 px-5 py-3">
          <button type="button" onClick={onClose} className="h-9 rounded-md px-3 text-[12.5px] font-medium text-slate-600 hover:bg-white hover:ring-1 hover:ring-inset hover:ring-slate-200">
            Cancel
          </button>
          <button type="submit" disabled={busy || !password} className="inline-flex h-9 items-center gap-1.5 rounded-md bg-slate-900 px-4 text-[12.5px] font-semibold text-white hover:bg-slate-800 disabled:opacity-50">
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Sign in
          </button>
        </div>
      </form>
    </div>
  );
}
