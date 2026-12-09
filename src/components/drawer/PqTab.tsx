import { useEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { AlertTriangle, ArrowRight, Calculator, CircleCheck, CircleDashed, CircleX, Cpu, HardHat, Loader2, Pencil, Sparkles, Undo2 } from 'lucide-react';
import type { SidebarView, Tender, TenderAIAnalysis } from '../../types/tender';
import type { NitDetails, NitQuantity } from '../../types/nit';
import type { CompanyData } from '../CompanyWorkspace';
import { computeBidFinancials, formatLakhs, formatTenderAmount, hasPublishedValue } from '../../utils/formatters';
import { num } from '../../utils/pq';
import { effectiveQuantities, QUANTITY_KEYS } from '../../utils/company';
import { NitPanel, useNit } from './NitPanel';

const QUOTE_PRESETS = [
  { label: 'At par', value: 0 },
  { label: '−9.5% safe', value: -9.5 },
  { label: '−12.5% ASD', value: -12.5 },
  { label: '−15%', value: -15 },
];

const INR = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });

interface Props {
  tender: Tender;
  company: CompanyData;
  analysis: TenderAIAnalysis | null;
  onNavigate: (view: SidebarView) => void;
  onOpenPq: (tender: Tender) => void;
}

/** NIT requirement summed per PCMR bucket (several NIT concrete items → one Concrete requirement). */
export function requirementsFromNit(nit: NitDetails | null): Record<string, string> {
  const req: Record<string, number> = {};
  for (const q of nit?.minQuantities ?? []) if (q.mapsTo && q.normalizedQty) req[q.mapsTo] = (req[q.mapsTo] ?? 0) + q.normalizedQty;
  return Object.fromEntries(Object.entries(req).map(([k, v]) => [k, String(Number(v.toFixed(2)))]));
}

export function PqTab({ tender, company, analysis, onNavigate, onOpenPq }: Props) {
  const [ecv, setEcv] = useState('');
  const [quoteDeltaPercent, setQuoteDeltaPercent] = useState(-6);
  const [flash, setFlash] = useState(false);
  const ecvRef = useRef<HTMLInputElement>(null);

  // Required quantities: taken from the NIT reading; only edited by hand when the user chooses to override
  const [override, setOverride] = useState<Record<string, string> | null>(null);
  const nitState = useNit(tender);
  const { nit } = nitState;

  useEffect(() => {
    setEcv(hasPublishedValue(tender.estimatedValueCr) ? String(Number(tender.estimatedValueCr.toFixed(4))) : '');
    setQuoteDeltaPercent(-6);
    setOverride(null);
  }, [tender.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const nitReady = nit?.status === 'ready' && nit.tenderId === tender.id;
  const nitReq = useMemo(() => (nitReady ? requirementsFromNit(nit) : {}), [nit, nitReady]);
  const required = override ?? nitReq;
  const peaks = useMemo(() => effectiveQuantities(company), [company]);

  const ecvCr = num(ecv);
  const financials = computeBidFinancials(ecvCr ?? 0, quoteDeltaPercent, tender.jurisdiction);
  // EMD as published on the portal beats the % estimate
  const nitEmdLakhs = nit?.emdRupees ? nit.emdRupees / 100_000 : null;
  const emdLakhs = nitEmdLakhs ?? financials.emdLakhs;
  const totalLakhs = financials.totalUpfrontGuaranteeLakhs - financials.emdLakhs + emdLakhs;

  const focusEcv = () => {
    ecvRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    ecvRef.current?.focus();
    setFlash(true);
    window.setTimeout(() => setFlash(false), 1400);
  };

  return (
    <div className="space-y-3.5">
      <NitPanel tender={tender} nit={nit} loading={nitState.loading} error={nitState.error} supported={nitState.supported} onReload={nitState.reload} />

      <TechnicalEligibility
        nit={nitReady ? nit : null}
        nitLoading={nitState.loading}
        nitSupported={nitState.supported}
        required={required}
        overridden={override !== null}
        onEdit={() => setOverride({ ...nitReq })}
        onChange={(key, v) => setOverride((o) => ({ ...(o ?? nitReq), [key]: v }))}
        onReset={() => setOverride(null)}
        peaks={peaks}
        certificateCount={company.certificates.length}
        onNavigate={onNavigate}
        onOpenFull={() => onOpenPq(tender)}
      />

      {/* ---------- Tender value · EMD / PBG / ASD ---------- */}
      <section className="rounded-lg border border-slate-200 bg-white">
        <Header
          title={
            <span className="inline-flex items-center gap-1.5">
              <Calculator className="h-3.5 w-3.5 text-slate-500" /> {tender.jurisdiction === 'IREPS' ? 'EMD · PBG 5% (Railway GCC)' : 'EMD · PBG 5% · ASD'}
            </span>
          }
          right={tender.jurisdiction === 'TS' ? 'Telangana G.O. ASD rules' : tender.jurisdiction === 'AP' ? 'AP eProc ASD rules' : tender.jurisdiction === 'IREPS' ? 'Indian Railways GCC' : 'CPWD / PSU norms'}
        />
        <div className="space-y-3 px-4 py-3.5">
          <div className="flex flex-wrap items-end gap-3">
            <NumField
              inputRef={ecvRef}
              label="Tender value (ECV)"
              unit="₹ Cr"
              value={ecv}
              onChange={setEcv}
              placeholder="Refer NIT"
              flash={flash}
              warn={ecvCr === null}
              help={ecvCr !== null ? `₹${INR.format(ecvCr * 1e7)}` : 'Not in the listing — enter from the NIT'}
            />
            {ecvCr !== null && ecvCr > 0 && (
              <div className="ml-auto text-right">
                <span className="block text-[10.5px] text-slate-400">Quoted</span>
                <span className={`font-mono text-[13px] font-semibold tabular-nums ${quoteDeltaPercent < -10 ? 'text-amber-700' : 'text-slate-900'}`}>
                  {quoteDeltaPercent > 0 ? '+' : ''}
                  {quoteDeltaPercent}% · {formatLakhs(financials.quotedLakhs)}
                </span>
              </div>
            )}
          </div>

          {ecvCr === null || ecvCr <= 0 ? (
            <div className="flex items-center justify-between gap-3 rounded-md bg-slate-50 px-3 py-2.5 text-[12px] text-slate-500">
              Enter the tender value to compute EMD, PBG and ASD.
              <button type="button" onClick={focusEcv} className="font-medium text-indigo-600 hover:underline">
                Enter ECV
              </button>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-1">
                {QUOTE_PRESETS.map((preset) => {
                  const active = Math.abs(quoteDeltaPercent - preset.value) < 0.01;
                  return (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => setQuoteDeltaPercent(preset.value)}
                      className={`h-7 rounded-md px-2.5 text-[11.5px] font-medium ring-1 ring-inset transition-colors ${
                        active ? 'bg-slate-900 text-white ring-slate-900' : 'bg-white text-slate-600 ring-slate-200 hover:text-slate-900'
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
              <input
                aria-label="Quote versus estimate percentage"
                type="range"
                min={-20}
                max={5}
                step={0.5}
                value={quoteDeltaPercent}
                onChange={(e) => setQuoteDeltaPercent(parseFloat(e.target.value))}
                className="w-full accent-indigo-600"
              />
              <div className="grid grid-cols-2 overflow-hidden rounded-md border border-slate-200 sm:grid-cols-4">
                <Stat label={nitEmdLakhs !== null ? 'EMD (per portal)' : financials.emdLabel} value={formatLakhs(emdLakhs)} />
                <Stat label="PBG (5%)" value={formatLakhs(financials.pbgLakhs)} />
                <Stat label={`ASD (${financials.asdPercent}%)`} value={formatLakhs(financials.asdLakhs)} warn={financials.asdTriggered} />
                <Stat label="Total BG / cash" value={formatLakhs(totalLakhs)} dark />
              </div>
              <div className={`flex gap-2 rounded-md px-3 py-2 text-[11.5px] leading-relaxed ${financials.asdTriggered ? 'bg-amber-50 text-amber-900' : 'bg-slate-50 text-slate-600'}`}>
                {financials.asdTriggered && <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />}
                <div>
                  <span className="font-semibold">{analysis?.financialSummary.asdRuleHeadline || financials.asdLabel}.</span>{' '}
                  {analysis?.financialSummary.asdRuleDetails ||
                    'In TS & AP eProcurement, quoting more than 10% below estimate triggers an Additional Security Deposit payable before agreement.'}
                </div>
              </div>
            </>
          )}
        </div>
      </section>

      <p className="px-1 pb-2 text-[10.5px] leading-relaxed text-slate-400">
        Indicative screening of {formatTenderAmount(ecvCr ?? 0)} tender. Confirm quantities and security amounts against the NIT before bidding.
      </p>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Technical eligibility — quantities                                  */
/* ------------------------------------------------------------------ */

type RowStatus = 'pass' | 'fail' | 'pending';

export function TechnicalEligibility({
  nit, nitLoading, nitSupported, required, overridden, onEdit, onChange, onReset, peaks, certificateCount, onNavigate, onOpenFull,
}: {
  nit: NitDetails | null;
  nitLoading: boolean;
  nitSupported: boolean;
  required: Record<string, string>;
  overridden: boolean;
  onEdit: () => void;
  onChange: (key: string, value: string) => void;
  onReset: () => void;
  peaks: Record<string, string>;
  certificateCount: number;
  onNavigate: (view: SidebarView) => void;
  onOpenFull?: () => void;
}) {
  const nitItems = nit?.minQuantities ?? [];
  const itemsByBucket = useMemo(() => {
    const m = new Map<string, NitQuantity[]>();
    for (const q of nitItems) if (q.mapsTo) m.set(q.mapsTo, [...(m.get(q.mapsTo) ?? []), q]);
    return m;
  }, [nitItems]);
  const untracked = nitItems.filter((q) => !q.mapsTo);

  // Manual entry only when there is nothing to read (non-TS/AP tenders, read errors) or the user overrides
  const manual = overridden || (!nitLoading && !nit && !nitSupported);
  const buckets = QUANTITY_KEYS.filter(({ key }) => manual || num(required[key]) !== null);

  const rows = buckets.map(({ key, unit }) => {
    const req = num(required[key]);
    const have = num(peaks[key]);
    // No PCMR figure on file is "not known", never "short"
    const status: RowStatus = req === null || req <= 0 || have === null ? 'pending' : have >= req ? 'pass' : 'fail';
    return { key, unit, label: key.replace(/\s*\([^)]*\)$/, ''), req, have, status };
  });
  const judged = rows.filter((r) => r.status !== 'pending');
  const short = judged.filter((r) => r.status === 'fail');
  const missingPeak = rows.filter((r) => r.req && r.have === null);

  const engine = nit?.engine === 'gemini' ? { icon: Sparkles, text: 'Gemini' } : nit?.engine === 'rules' ? { icon: Cpu, text: 'Rules' } : null;

  let summary: { tone: string; icon: typeof CircleCheck; text: string } | null = null;
  if (!judged.length && missingPeak.length) {
    summary = {
      tone: 'bg-amber-50 text-amber-900',
      icon: CircleDashed,
      text: `No executed quantities on file for ${missingPeak.map((r) => r.label).join(', ')} — upload work-done certificates to check eligibility.`,
    };
  } else if (judged.length) {
    summary = short.length
      ? { tone: 'bg-red-50 text-red-800', icon: CircleX, text: `Short on ${short.map((r) => r.label).join(', ')} — consider a JV partner with the missing quantity.` }
      : missingPeak.length
        ? { tone: 'bg-slate-50 text-slate-700', icon: CircleDashed, text: `${judged.length} of ${rows.length} met — upload certificates for ${missingPeak.map((r) => r.label).join(', ')}.` }
        : { tone: 'bg-emerald-50 text-emerald-800', icon: CircleCheck, text: `PCMR meets all ${judged.length} quantity requirement${judged.length > 1 ? 's' : ''} of this NIT.` };
  }

  return (
    <section className="overflow-hidden rounded-lg border border-slate-200 bg-white">
      <header className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <HardHat className="h-3.5 w-3.5 shrink-0 text-indigo-500" />
          <h3 className="text-[12.5px] font-semibold text-slate-900">Technical eligibility · Quantities</h3>
        </div>
        <div className="flex shrink-0 items-center gap-2 text-[11px]">
          {overridden ? (
            <>
              <span className="rounded bg-amber-50 px-1.5 py-px text-[10px] font-medium text-amber-700">Edited</span>
              {nit && (
                <button type="button" onClick={onReset} className="inline-flex items-center gap-1 font-medium text-indigo-600 hover:text-indigo-800">
                  <Undo2 className="h-3 w-3" /> Use NIT values
                </button>
              )}
            </>
          ) : (
            <>
              {nit && engine && rows.length > 0 && (
                <span className="inline-flex items-center gap-0.5 rounded bg-indigo-50 px-1.5 py-px text-[10px] font-medium text-indigo-700" title="Required quantities read from the tender documents">
                  <engine.icon className="h-2.5 w-2.5" /> From NIT · {engine.text}
                </span>
              )}
              {nit && (
                <button type="button" onClick={onEdit} title="Override the NIT values" className="inline-flex items-center gap-1 text-slate-400 hover:text-slate-700">
                  <Pencil className="h-3 w-3" />
                </button>
              )}
            </>
          )}
        </div>
      </header>

      {nitLoading && !overridden ? (
        <div className="flex items-center gap-2 px-4 py-4 text-[12px] text-slate-600">
          <Loader2 className="h-4 w-4 animate-spin text-indigo-500" /> Reading the required quantities from the NIT…
        </div>
      ) : rows.length === 0 ? (
        <div className="px-4 py-3.5 text-[12px] leading-relaxed text-slate-500">
          {nit?.engine === 'portal'
            ? 'Minimum quantities are in the NIT documents, which this portal releases only after its own CAPTCHA. Open the NIT on the portal and '
            : nit?.quantitiesClausePresent
            ? 'The NIT has a quantities clause but no amounts could be read — see the notes above, or '
            : nit
              ? 'This NIT sets no minimum quantities — technical eligibility rests on similar-works experience. '
              : 'The NIT could not be read for this tender. '}
          <button type="button" onClick={onEdit} className="font-medium text-indigo-600 hover:underline">
            enter quantities manually
          </button>
          .
        </div>
      ) : (
        <>
          {summary && (
            <div className={`flex items-start gap-2 px-4 py-2 text-[12px] ${summary.tone}`}>
              <summary.icon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {summary.text}
            </div>
          )}
          <ul>
            {rows.map((r) => {
              const pct = r.req && r.have !== null ? Math.min(100, (r.have / r.req) * 100) : 0;
              const sources = itemsByBucket.get(r.key) ?? [];
              return (
                <li key={r.key} className="border-t border-slate-100 px-4 py-2.5 first:border-t-0">
                  <div className="flex items-center gap-3">
                    <StatusIcon status={r.status} />
                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] font-medium text-slate-900">
                        {r.label} <span className="font-mono text-[10.5px] font-normal text-slate-400">{r.unit}</span>
                      </div>
                      {!manual && sources.length > 0 && (
                        <div className="truncate text-[10.5px] text-slate-400" title={sources.map((s) => `${s.item}: ${s.quantity ?? '—'} ${s.unit ?? ''}`).join('\n')}>
                          {sources.map((s) => s.item).join(' · ')}
                        </div>
                      )}
                    </div>
                    <div className="w-28 shrink-0 text-right">
                      <div className="text-[9.5px] font-semibold uppercase tracking-wide text-slate-400">Required</div>
                      {manual ? (
                        <input
                          aria-label={`Required ${r.label}`}
                          type="number"
                          min="0"
                          step="any"
                          placeholder="—"
                          value={required[r.key] ?? ''}
                          onChange={(e) => onChange(r.key, e.target.value)}
                          className="mt-0.5 h-7 w-full rounded-md border border-slate-200 bg-white px-2 text-right font-mono text-[12px] tabular-nums focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/15 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
                        />
                      ) : (
                        <div className="font-mono text-[13px] font-semibold tabular-nums text-slate-900">{r.req !== null ? INR.format(r.req) : '—'}</div>
                      )}
                    </div>
                    <div className="w-24 shrink-0 text-right">
                      <div className="text-[9.5px] font-semibold uppercase tracking-wide text-slate-400">PCMR peak</div>
                      {r.have !== null ? (
                        <div className={`font-mono text-[13px] tabular-nums ${r.status === 'fail' ? 'text-red-700' : r.status === 'pass' ? 'text-emerald-700' : 'text-slate-700'}`}>{INR.format(r.have)}</div>
                      ) : (
                        <button type="button" onClick={() => onNavigate('CERTIFICATES')} className="text-[11.5px] font-medium text-indigo-600 hover:underline">
                          Upload cert.
                        </button>
                      )}
                    </div>
                  </div>
                  {r.req !== null && r.req > 0 && r.have !== null && (
                    <div className="ml-7 mt-1.5 h-1 overflow-hidden rounded-full bg-slate-100">
                      <div className={`h-full rounded-full ${r.status === 'pass' ? 'bg-emerald-500' : 'bg-red-500'}`} style={{ width: `${pct}%` }} />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}

      {!manual && untracked.length > 0 && (
        <div className="border-t border-slate-100 px-4 py-2 text-[11.5px] text-slate-600">
          <span className="font-semibold text-slate-700">Also required (not tracked): </span>
          {untracked.map((q) => `${q.item}${q.quantity !== null ? ` ${q.quantity.toLocaleString('en-IN')} ${q.unit ?? ''}` : ''}`).join(' · ')}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-slate-100 bg-slate-50/60 px-4 py-2 text-[11.5px]">
        <span className="text-slate-500">Company data:</span>
        {(
          [
            ['CERTIFICATES', `Certificates · ${certificateCount}`],
            ['QUANTITIES', 'Peak quantities'],
            ['FINANCIALS', 'Turnover & works in hand'],
          ] as const
        ).map(([view, text]) => (
          <button key={view} type="button" onClick={() => onNavigate(view)} className="font-medium text-indigo-600 hover:text-indigo-800">
            {text}
          </button>
        ))}
        {onOpenFull && (
          <button type="button" onClick={onOpenFull} className="ml-auto inline-flex items-center gap-1 font-medium text-slate-600 hover:text-slate-900">
            Full PQ workspace <ArrowRight className="h-3 w-3" />
          </button>
        )}
      </div>
    </section>
  );
}

function StatusIcon({ status }: { status: RowStatus }) {
  if (status === 'pass') return <CircleCheck className="h-4 w-4 shrink-0 text-emerald-600" />;
  if (status === 'fail') return <CircleX className="h-4 w-4 shrink-0 text-red-600" />;
  return <CircleDashed className="h-4 w-4 shrink-0 text-slate-300" />;
}

function Header({ title, right }: { title: ReactNode; right?: ReactNode }) {
  return (
    <header className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-2.5">
      <h3 className="text-[12.5px] font-semibold text-slate-900">{title}</h3>
      {right && <span className="truncate text-[11px] text-slate-500">{right}</span>}
    </header>
  );
}

function NumField({
  label, unit, value, onChange, help, placeholder, step = 'any', warn, flash, inputRef,
}: {
  label: string;
  unit: string;
  value: string;
  onChange: (v: string) => void;
  help?: string;
  placeholder?: string;
  step?: string;
  warn?: boolean;
  flash?: boolean;
  inputRef?: Ref<HTMLInputElement>;
}) {
  return (
    <label className="block w-48 min-w-0">
      <span className="mb-1 block text-[11px] font-medium text-slate-600">{label}</span>
      <span
        className={`flex h-8 items-center overflow-hidden rounded-md border bg-white transition-shadow focus-within:border-indigo-500 focus-within:ring-[3px] focus-within:ring-indigo-500/15 ${
          flash ? 'border-indigo-500 ring-[3px] ring-indigo-500/25' : warn ? 'border-amber-300 bg-amber-50/40' : 'border-slate-200'
        }`}
      >
        <input
          ref={inputRef}
          type="number"
          min="0"
          step={step}
          value={value}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
          className="h-full min-w-0 flex-1 bg-transparent px-2.5 font-mono text-[12.5px] tabular-nums text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
        />
        <span className="shrink-0 border-l border-slate-200 bg-slate-50 px-2 text-[11px] leading-8 text-slate-500">{unit}</span>
      </span>
      {help && <span className={`mt-1 block truncate text-[10.5px] ${warn ? 'text-amber-700' : 'text-slate-400'}`}>{help}</span>}
    </label>
  );
}

function Stat({ label, value, warn, dark }: { label: string; value: string; warn?: boolean; dark?: boolean }) {
  return (
    <div className={`border-slate-200 px-3 py-2 [&:not(:last-child)]:border-r ${dark ? 'bg-slate-900' : warn ? 'bg-amber-50' : 'bg-white'}`}>
      <div className={`text-[10.5px] ${dark ? 'text-slate-400' : 'text-slate-500'}`}>{label}</div>
      <div className={`mt-0.5 font-mono text-[13px] font-semibold tabular-nums ${dark ? 'text-white' : warn ? 'text-amber-800' : 'text-slate-900'}`}>{value}</div>
    </div>
  );
}
