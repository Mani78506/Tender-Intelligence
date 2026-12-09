import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { AlertTriangle, Cpu, FileText, Loader2, RefreshCw, ScrollText, Sparkles } from 'lucide-react';
import type { Tender } from '../../types/tender';
import type { NitDetails } from '../../types/nit';

/** Fetch the NIT reading for a tender (server caches per tender; first read takes ~5–30 s). */
export function useNit(tender: Tender) {
  const [nit, setNit] = useState<NitDetails | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const supported = ((tender.jurisdiction === 'TS' || tender.jurisdiction === 'AP') && !!tender.portalRefs) || tender.sourceMode === 'portal_session' || tender.sourceMode === 'gem';

  const load = useCallback(
    async (refresh: boolean, signal?: AbortSignal) => {
      if (!supported) return;
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(`/api/tenders/${encodeURIComponent(tender.id)}/nit${refresh ? '?refresh=1' : ''}`, { signal: signal ?? AbortSignal.timeout(200_000) });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
        setNit(json as NitDetails);
      } catch (err) {
        if ((err as Error).name !== 'AbortError') setError(err instanceof Error ? err.message : 'Could not read the NIT.');
      } finally {
        setLoading(false);
      }
    },
    [tender.id, supported]
  );

  useEffect(() => {
    setNit(null);
    setError(null);
    if (!supported) return;
    const ctl = new AbortController();
    void load(false, ctl.signal);
    return () => ctl.abort();
  }, [tender.id]); // eslint-disable-line react-hooks/exhaustive-deps

  return { nit, loading, error, supported, reload: () => void load(true) };
}

const crFmt = (v: number) => (v >= 1 ? `₹${v.toLocaleString('en-IN', { maximumFractionDigits: 2 })} Cr` : `₹${(v * 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })} L`);
const rupees = (v: number) => `₹${v.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;

interface Props {
  tender: Tender;
  nit: NitDetails | null;
  loading: boolean;
  error: string | null;
  supported: boolean;
  onReload: () => void;
}

export function NitPanel({ tender, nit, loading, error, supported, onReload }: Props) {
  if (!supported) {
    return (
      <div className="flex items-start gap-2 rounded-lg border border-slate-200 bg-white px-4 py-3 text-[12px] text-slate-500">
        <ScrollText className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        {tender.jurisdiction === 'TS' || tender.jurisdiction === 'AP'
          ? 'NIT reading becomes available for this tender after the next portal sync.'
          : 'Automatic NIT reading covers Telangana and AP eProcurement tenders. Enter the required quantities from its NIT below.'}
      </div>
    );
  }

  const portal = tender.jurisdiction === 'TS' ? 'Telangana eProcurement' : tender.jurisdiction === 'AP' ? 'AP eProcurement' : tender.portalName;

  return (
    <section className="overflow-hidden rounded-lg border border-slate-200 bg-white">
      <header className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <ScrollText className="h-3.5 w-3.5 shrink-0 text-indigo-500" />
          <h3 className="text-[12.5px] font-semibold text-slate-900">NIT parameters</h3>
          {nit?.status === 'ready' && (
            <span
              title={nit.engine === 'gemini' ? 'Read by Gemini from the tender documents' : nit.engine === 'portal' ? "Read from the portal's tender details page during the CAPTCHA sync" : 'Read by rules from the document text'}
              className="inline-flex items-center gap-0.5 rounded bg-slate-100 px-1.5 py-px text-[10px] font-medium text-slate-500"
            >
              {nit.engine === 'gemini' ? <Sparkles className="h-2.5 w-2.5" /> : <Cpu className="h-2.5 w-2.5" />}
              {nit.engine === 'gemini' ? 'Gemini' : nit.engine === 'rules' ? 'Rules' : nit.engine === 'portal' ? 'Portal details' : 'Detail page'}
            </span>
          )}
        </div>
        {!loading && (nit || error) && (
          <button type="button" onClick={onReload} className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-600 hover:text-indigo-800">
            <RefreshCw className="h-3 w-3" /> Re-read
          </button>
        )}
      </header>

      {loading ? (
        <div className="flex items-center gap-2 px-4 py-4 text-[12px] text-slate-600">
          <Loader2 className="h-4 w-4 animate-spin text-indigo-500" />
          Reading the NIT from {portal} — downloading tender documents and extracting PQ clauses (usually 5–30 s)…
        </div>
      ) : error ? (
        <div className="flex items-start gap-2 px-4 py-3 text-[12px] text-amber-800">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {error}
        </div>
      ) : nit ? (
        <div className="space-y-3 px-4 py-3">
          {nit.message && <div className="rounded bg-amber-50 px-2.5 py-1.5 text-[11.5px] text-amber-800">{nit.message}</div>}

          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
            <Fact label="Completion period" value={nit.periodMonths ? `${nit.periodMonths} months` : null} />
            <Fact label="EMD" value={nit.emdRupees ? rupees(nit.emdRupees) : null} />
            <Fact label="Experience window" value={nit.experienceYears ? `Last ${nit.experienceYears} FYs` : null} />
            <Fact label="Bid capacity" value={nit.bidCapacityMultiplier ? `${nit.bidCapacityMultiplier}AN − B` : null} />
            <Fact
              label="Similar works value"
              value={nit.similarWorkValueCr ? `${crFmt(nit.similarWorkValueCr)} in one FY` : nit.similarWorkClause === 'blank' ? <span className="text-slate-400">Left blank in NIT</span> : null}
            />
            <Fact label="Liquid assets / solvency" value={nit.liquidAssetsCr ? crFmt(nit.liquidAssetsCr) : null} />
            <Fact label="Annual turnover" value={nit.turnoverRequirementCr ? crFmt(nit.turnoverRequirementCr) : null} />
            <Fact label="JV / consortium" value={nit.jvAllowed} />
          </dl>

          {nit.equipment.length > 0 && (
            <div className="text-[11.5px] text-slate-600">
              <span className="font-semibold text-slate-700">Key equipment: </span>
              {nit.equipment.map((e) => `${e.item} × ${e.qty}`).join(' · ')}
            </div>
          )}

          {nit.notes.length > 0 && (
            <ul className="space-y-0.5 text-[11.5px] text-slate-600">
              {nit.notes.map((n, i) => (
                <li key={i} className="flex gap-1.5">
                  <span className="text-slate-400">•</span>
                  {n}
                </li>
              ))}
            </ul>
          )}

          {nit.portalFacts && nit.portalFacts.length > 0 && (
            <details className="group rounded-md border border-slate-200">
              <summary className="cursor-pointer select-none px-2.5 py-1.5 text-[11.5px] font-medium text-slate-700 hover:bg-slate-50">
                All details from the portal <span className="font-normal text-slate-400">({nit.portalFacts.length})</span>
              </summary>
              <dl className="grid grid-cols-1 gap-x-4 border-t border-slate-100 px-2.5 py-2 sm:grid-cols-2">
                {nit.portalFacts.map((f, i) => (
                  <div key={i} className="flex min-w-0 gap-2 py-0.5 text-[11.5px]">
                    <dt className="w-40 shrink-0 truncate text-slate-500" title={f.label}>
                      {f.label}
                    </dt>
                    <dd className="min-w-0 break-words text-slate-800">{f.value}</dd>
                  </div>
                ))}
              </dl>
            </details>
          )}

          {nit.portalDocuments && nit.portalDocuments.length > 0 && (
            <div className="rounded-md bg-slate-50 px-2.5 py-2 text-[11.5px] text-slate-600">
              <span className="font-semibold text-slate-700">Documents on the portal ({nit.portalDocuments.length}): </span>
              {nit.portalDocuments.join(' · ')}
              <div className="mt-1 text-[11px] text-slate-500">The portal asks for its own CAPTCHA to download these. Open the tender on the portal to download the NIT.</div>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-slate-100 pt-2 text-[10.5px] text-slate-400">
            <span className="inline-flex items-center gap-1">
              <FileText className="h-3 w-3" />
              {nit.engine === 'portal'
                ? 'From the portal’s tender details page'
                : nit.documents.length
                  ? nit.documents.map((d) => `${d.name}${d.read === 'unreadable' ? ' (not readable)' : d.read === 'ai' ? ' (AI)' : ''}`).join(' · ')
                  : 'No documents read'}
            </span>
            <span>Read {new Date(nit.fetchedAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</span>
          </div>
        </div>
      ) : null}
    </section>
  );
}

function Fact({ label, value }: { label: string; value: ReactNode | null }) {
  return (
    <div className="min-w-0">
      <dt className="text-[10px] font-medium uppercase tracking-wide text-slate-400">{label}</dt>
      <dd className="truncate text-[12.5px] text-slate-900">{value ?? <span className="text-slate-400">Not stated</span>}</dd>
    </div>
  );
}
