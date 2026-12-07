import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ExternalLink, Loader2, TrainFront, X } from 'lucide-react';
import type { Tender } from '../types/tender';

interface Division {
  code: string;
  label: string;
  state: string;
}

interface Props {
  open: boolean;
  onClose: () => void;
  onAdded: (tender: Tender) => void;
}

export const IREPS_SEARCH_URL = 'https://www.ireps.gov.in/epsn/anonymSearch.do';

const field =
  'h-9 w-full rounded-md border border-slate-200 bg-white px-2.5 text-[13px] text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-[3px] focus:ring-indigo-500/15';
const label = 'block space-y-1 text-[11.5px] font-medium text-slate-600';
const empty = { tenderNumber: '', title: '', divisionCode: 'SCR-SC', valueCr: '', closingDate: '', department: '', completionMonths: '', url: '' };

/** Estimators add IREPS tenders from their logged-in IREPS session (search is CAPTCHA + OTP gated). */
export function AddIrepsTender({ open, onClose, onAdded }: Props) {
  const [divisions, setDivisions] = useState<Division[]>([]);
  const [form, setForm] = useState(empty);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const firstRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setError('');
    window.setTimeout(() => firstRef.current?.focus(), 30);
    if (!divisions.length) {
      fetch('/api/ireps/divisions')
        .then((r) => (r.ok ? r.json() : []))
        .then((d: Division[]) => Array.isArray(d) && setDivisions(d))
        .catch(() => {});
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!open) return null;
  const set = (k: keyof typeof empty, v: string) => setForm((f) => ({ ...f, [k]: v }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      const res = await fetch('/api/tenders/manual', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...form,
          valueCr: Number(form.valueCr),
          completionMonths: form.completionMonths ? Number(form.completionMonths) : undefined,
          // datetime-local is IST wall time
          closingDate: form.closingDate ? `${form.closingDate}:00+05:30` : '',
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || `Could not save (HTTP ${res.status}).`);
      setForm(empty);
      onAdded(json.tender as Tender);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-start justify-center overflow-y-auto bg-slate-950/40 p-4 pt-[8vh]" role="dialog" aria-modal="true" aria-labelledby="ireps-title" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form onSubmit={submit} className="w-full max-w-xl rounded-xl border border-slate-200 bg-white shadow-2xl">
        <header className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <div className="flex items-start gap-3">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-indigo-600 text-white">
              <TrainFront className="h-4.5 w-4.5" />
            </span>
            <div>
              <h2 id="ireps-title" className="text-[15px] font-semibold text-slate-900">Add IREPS tender</h2>
              <p className="mt-0.5 text-[12px] leading-snug text-slate-500">
                IREPS search needs a guest login with CAPTCHA + OTP, so it can’t be scraped. Copy the tender details from IREPS — PQ, AI summary and vendor RFQ then work as usual.
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700">
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="grid gap-3 px-5 py-4 sm:grid-cols-2">
          <label className={label}>
            Tender number
            <input ref={firstRef} className={`${field} font-mono`} value={form.tenderNumber} onChange={(e) => set('tenderNumber', e.target.value)} placeholder="e.g. 31253050" required />
          </label>
          <label className={label}>
            Railway division
            <select className={field} value={form.divisionCode} onChange={(e) => set('divisionCode', e.target.value)}>
              {(divisions.length ? divisions : [{ code: 'SCR-SC', label: 'South Central Railway · Secunderabad', state: '' }]).map((d) => (
                <option key={d.code} value={d.code}>
                  {d.label}
                </option>
              ))}
            </select>
          </label>
          <label className={`${label} sm:col-span-2`}>
            Name of work
            <textarea className={`${field} h-auto min-h-[64px] py-2 leading-snug`} value={form.title} onChange={(e) => set('title', e.target.value)} placeholder="As written in the IREPS NIT" required />
          </label>
          <label className={label}>
            Advertised value (₹ Cr)
            <input className={`${field} font-mono`} type="number" min="0" step="any" value={form.valueCr} onChange={(e) => set('valueCr', e.target.value)} placeholder="e.g. 6.85" required />
          </label>
          <label className={label}>
            Closing date &amp; time (IST)
            <input className={`${field} font-mono`} type="datetime-local" value={form.closingDate} onChange={(e) => set('closingDate', e.target.value)} required />
          </label>
          <label className={label}>
            Issuing office <span className="font-normal text-slate-400">(optional)</span>
            <input className={field} value={form.department} onChange={(e) => set('department', e.target.value)} placeholder="e.g. Sr. DEN/Co-ord/SC" />
          </label>
          <label className={label}>
            Completion period, months <span className="font-normal text-slate-400">(optional)</span>
            <input className={`${field} font-mono`} type="number" min="1" step="1" value={form.completionMonths} onChange={(e) => set('completionMonths', e.target.value)} placeholder="e.g. 12" />
          </label>
          <label className={`${label} sm:col-span-2`}>
            IREPS link <span className="font-normal text-slate-400">(optional, ireps.gov.in only)</span>
            <input className={field} type="url" value={form.url} onChange={(e) => set('url', e.target.value)} placeholder="https://www.ireps.gov.in/…" />
          </label>
        </div>

        {error && <div role="alert" className="mx-5 mb-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700">{error}</div>}

        <footer className="flex items-center justify-between gap-3 border-t border-slate-100 bg-slate-50/60 px-5 py-3">
          <a href={IREPS_SEARCH_URL} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[12px] font-medium text-indigo-600 hover:underline">
            Open IREPS tender search <ExternalLink className="h-3 w-3" />
          </a>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="h-9 rounded-md px-3 text-[13px] font-medium text-slate-600 hover:bg-slate-100">
              Cancel
            </button>
            <button type="submit" disabled={saving} className="inline-flex h-9 items-center gap-1.5 rounded-md bg-indigo-600 px-4 text-[13px] font-semibold text-white hover:bg-indigo-700 disabled:opacity-60">
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Add to register
            </button>
          </div>
        </footer>
      </form>
    </div>
  );
}
