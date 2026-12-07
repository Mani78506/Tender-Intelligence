import { useEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { ArrowRight, CircleCheck, CircleDashed, CircleX, ExternalLink, ShieldAlert, ShieldCheck, ShieldQuestion } from 'lucide-react';
import type { SidebarView, Tender } from '../types/tender';
import type { CompanyData } from './CompanyWorkspace';
import { cleanTenderText, formatClosingParts, formatTenderAmount, getCountdownMeta, hasPublishedValue } from '../utils/formatters';
import { evaluatePq, num, type PqAction, type PqStatus } from '../utils/pq';
import { effectiveQuantities, QUANTITY_KEYS } from '../utils/company';
import { NitPanel, useNit } from './drawer/NitPanel';
import { requirementsFromNit, TechnicalEligibility } from './drawer/PqTab';

const STATUS: Record<PqStatus, { icon: typeof CircleCheck; text: string; bar: string; pill: string; iconCls: string }> = {
  pass: { icon: CircleCheck, text: 'Meets', bar: 'bg-emerald-500', pill: 'bg-emerald-50 text-emerald-700 ring-emerald-200', iconCls: 'text-emerald-600' },
  fail: { icon: CircleX, text: 'Short', bar: 'bg-red-500', pill: 'bg-red-50 text-red-700 ring-red-200', iconCls: 'text-red-600' },
  pending: { icon: CircleDashed, text: 'Needs data', bar: 'bg-slate-300', pill: 'bg-slate-50 text-slate-500 ring-slate-200', iconCls: 'text-slate-400' },
};

type Source = 'NIT' | 'Listing' | 'Norm' | 'Edited' | null;

/**
 * Full PQ report for one tender: every requirement read from the tender's NIT, tested against
 * PCMR's evidence from uploaded certificates and financials. Inputs stay editable for corrections.
 */
export function PqWorkspace({ tender, company, onNavigate }: { tender: Tender; company: CompanyData; onNavigate: (view: SidebarView) => void }) {
  const nitState = useNit(tender);
  const { nit } = nitState;
  const nitReady = nit?.status === 'ready' && nit.tenderId === tender.id;

  const [ecv, setEcv] = useState('');
  const [period, setPeriod] = useState('');
  const [turnoverPct, setTurnoverPct] = useState('');
  const [lookback, setLookback] = useState('7');
  const [capMult, setCapMult] = useState<number | null>(null);
  const [qtyOverride, setQtyOverride] = useState<Record<string, string> | null>(null);
  const [sources, setSources] = useState<Record<string, Source>>({});
  const [flash, setFlash] = useState<string | null>(null);
  const appliedFor = useRef<string | null>(null);
  const ecvRef = useRef<HTMLInputElement>(null);
  const periodRef = useRef<HTMLInputElement>(null);
  const qtyRef = useRef<HTMLDivElement>(null);

  const railway = tender.jurisdiction === 'IREPS';
  const defaultPct = railway ? '150' : tender.jurisdiction === 'CENTRAL' ? '30' : '50';

  useEffect(() => {
    const hasEcv = hasPublishedValue(tender.estimatedValueCr);
    setEcv(hasEcv ? String(Number(tender.estimatedValueCr.toFixed(4))) : '');
    setPeriod(tender.completionPeriodMonths > 0 ? String(tender.completionPeriodMonths) : '');
    setTurnoverPct(defaultPct);
    setLookback('7');
    setCapMult(null);
    setQtyOverride(null);
    setSources({ ecv: hasEcv ? 'Listing' : null, period: tender.completionPeriodMonths > 0 ? 'Listing' : null, turnover: 'Norm', lookback: 'Norm', capacity: 'Norm' });
    appliedFor.current = null;
  }, [tender.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Apply the NIT reading once per reading; later edits by the user are kept
  useEffect(() => {
    if (!nitReady || !nit) return;
    const key = `${tender.id}:${nit.fetchedAt}`;
    if (appliedFor.current === key) return;
    appliedFor.current = key;
    const next: Record<string, Source> = {};
    if (nit.periodMonths) {
      setPeriod(String(nit.periodMonths));
      next.period = 'NIT';
    }
    if (nit.experienceYears) {
      setLookback(String(nit.experienceYears));
      next.lookback = 'NIT';
    }
    if (nit.bidCapacityMultiplier) {
      setCapMult(nit.bidCapacityMultiplier);
      next.capacity = 'NIT';
    }
    if (nit.turnoverRequirementCr) next.turnover = 'NIT';
    setSources((s) => ({ ...s, ...next }));
  }, [nit, nitReady, tender.id]);

  const edit = (key: string, set: (v: string) => void) => (v: string) => {
    set(v);
    setSources((s) => ({ ...s, [key]: 'Edited' }));
  };

  const nitReq = useMemo(() => (nitReady ? requirementsFromNit(nit) : {}), [nit, nitReady]);
  const requiredQty = qtyOverride ?? nitReq;
  const peaks = useMemo(() => effectiveQuantities(company), [company]);
  const ecvCr = num(ecv);
  const turnoverFromNit = sources.turnover === 'NIT' ? nit?.turnoverRequirementCr ?? null : null;

  const result = useMemo(
    () =>
      evaluatePq(tender, company, {
        ecvCr,
        periodMonths: num(period),
        turnoverPct: num(turnoverPct) ?? Number(defaultPct),
        lookbackYears: num(lookback) ?? 7,
        requiredQty,
        capacityMultiplier: capMult,
        similarValueCr: nitReady ? nit?.similarWorkValueCr ?? null : null,
        turnoverRequiredCr: turnoverFromNit,
      }),
    [tender, company, ecvCr, period, turnoverPct, lookback, requiredQty, capMult, nit, nitReady, turnoverFromNit, defaultPct]
  );

  const runAction = (action: PqAction) => {
    if (action.kind === 'view') return onNavigate(action.view);
    const target = action.field === 'ecv' ? ecvRef.current : action.field === 'period' ? periodRef.current : qtyRef.current;
    target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (target instanceof HTMLInputElement) target.focus();
    setFlash(action.field);
    window.setTimeout(() => setFlash(null), 1400);
  };

  const total = result.checks.length;
  const verdict =
    result.failCount > 0
      ? { icon: ShieldAlert, tone: 'border-red-200 bg-red-50/70', iconCls: 'text-red-600', title: `Not eligible on ${result.failCount} of ${total} criteria`, sub: 'Consider a JV partner for the short criteria, or re-check the NIT values below.' }
      : result.pendingCount === 0
        ? { icon: ShieldCheck, tone: 'border-emerald-200 bg-emerald-50/70', iconCls: 'text-emerald-600', title: `Eligible on all ${total} criteria`, sub: 'Indicative — verify the original documents against the NIT before bidding.' }
        : { icon: ShieldQuestion, tone: 'border-amber-200 bg-amber-50/60', iconCls: 'text-amber-600', title: `${result.passCount} of ${total} met · ${result.pendingCount} need company data`, sub: 'Nothing is short so far. Upload the missing documents to complete the check.' };
  const VerdictIcon = verdict.icon;
  const closing = formatClosingParts(tender.closingDate);
  const countdown = getCountdownMeta(tender.daysRemaining);

  return (
    <div className="space-y-3">
      {/* ---------- Tender ---------- */}
      <section className="rounded-lg border border-slate-200 bg-white px-4 py-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
              <span className="font-mono font-semibold text-slate-700">{tender.tenderNumber}</span>
              <span className="rounded bg-slate-100 px-1.5 py-px font-medium">{tender.jurisdiction}</span>
              <span>{tender.category}</span>
            </div>
            <h2 className="mt-1 line-clamp-2 text-[14px] font-semibold leading-snug text-slate-900">{cleanTenderText(tender.title)}</h2>
            <p className="mt-0.5 truncate text-[12px] text-slate-500">{tender.authority}</p>
          </div>
          <div className="flex shrink-0 items-start gap-4 text-right">
            <div>
              <div className="text-[10px] font-medium uppercase tracking-wide text-slate-400">Value</div>
              <div className="font-mono text-[13px] font-semibold tabular-nums text-slate-900">{ecvCr ? formatTenderAmount(ecvCr) : 'Refer NIT'}</div>
            </div>
            <div>
              <div className="text-[10px] font-medium uppercase tracking-wide text-slate-400">Closes</div>
              <div className="text-[12.5px] text-slate-900">
                {closing.date} <span className={`ml-1 rounded px-1.5 py-px text-[10.5px] font-medium ${countdown.className}`}>{countdown.label}</span>
              </div>
            </div>
            {tender.verifyUrl && (
              <a href={tender.verifyUrl} target="_blank" rel="noopener noreferrer" className="mt-3 text-slate-400 hover:text-indigo-600" title="Open on the portal">
                <ExternalLink className="h-4 w-4" />
              </a>
            )}
          </div>
        </div>
      </section>

      {/* ---------- Verdict ---------- */}
      <section className={`rounded-lg border px-4 py-3 ${verdict.tone}`}>
        <div className="flex items-start gap-3">
          <VerdictIcon className={`mt-0.5 h-5 w-5 shrink-0 ${verdict.iconCls}`} />
          <div className="min-w-0 flex-1">
            <div className="text-[14px] font-semibold text-slate-900">{verdict.title}</div>
            <p className="mt-0.5 text-[12px] text-slate-600">{verdict.sub}</p>
          </div>
          {nitState.loading && <span className="text-[11px] text-slate-500">Reading NIT…</span>}
        </div>
        <div className="mt-3 grid grid-cols-5 gap-1.5">
          {result.checks.map((c) => (
            <div key={c.key} title={`${c.title}: ${STATUS[c.status].text}`}>
              <span className={`block h-1.5 rounded-full ${STATUS[c.status].bar}`} />
              <span className="mt-1 block truncate text-[10.5px] font-medium text-slate-500">{c.title}</span>
            </div>
          ))}
        </div>
      </section>

      <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="min-w-0 space-y-3">
          {/* ---------- Criteria ---------- */}
          <section className="overflow-hidden rounded-lg border border-slate-200 bg-white">
            <header className="flex items-center justify-between border-b border-slate-100 px-4 py-2.5">
              <h3 className="text-[12.5px] font-semibold text-slate-900">PQ criteria · NIT requirement vs PCMR evidence</h3>
              <span className="font-mono text-[11px] tabular-nums text-slate-500">
                {result.passCount}/{total} met
              </span>
            </header>
            <ol>
              {result.checks.map((c, i) => {
                const st = STATUS[c.status];
                const Icon = st.icon;
                return (
                  <li key={c.key} className="grid grid-cols-[20px_minmax(0,1fr)] gap-x-3 border-t border-slate-100 px-4 py-3 first:border-t-0 sm:grid-cols-[20px_minmax(0,1.1fr)_minmax(0,1fr)_auto]">
                    <Icon className={`mt-0.5 h-4 w-4 ${st.iconCls}`} />
                    <div className="min-w-0">
                      <div className="text-[13px] font-semibold text-slate-900">
                        <span className="mr-1.5 font-mono text-[10.5px] font-normal text-slate-400">{i + 1}</span>
                        {c.title}
                      </div>
                      <div className="mt-0.5 text-[11.5px] leading-snug text-slate-500">{c.rule}</div>
                    </div>
                    <div className="col-start-2 mt-1.5 min-w-0 sm:col-start-auto sm:mt-0">
                      <div className={`font-mono text-[12.5px] tabular-nums ${c.status === 'pass' ? 'text-emerald-700' : c.status === 'fail' ? 'text-red-700' : 'text-slate-600'}`}>{c.value}</div>
                      <div className="mt-0.5 text-[11.5px] leading-snug text-slate-500">{c.detail}</div>
                    </div>
                    <div className="col-start-2 mt-2 flex items-start gap-2 sm:col-start-auto sm:mt-0 sm:flex-col sm:items-end">
                      <span className={`rounded px-1.5 py-px text-[10px] font-semibold ring-1 ring-inset ${st.pill}`}>{st.text}</span>
                      {c.action && (
                        <button type="button" onClick={() => runAction(c.action!)} className="inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-md bg-slate-900 px-2 text-[11px] font-semibold text-white hover:bg-indigo-600">
                          {c.action.label} <ArrowRight className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
          </section>

          {/* ---------- Quantities ---------- */}
          <div ref={qtyRef} className={`rounded-lg transition-shadow ${flash === 'quantities' ? 'ring-[3px] ring-indigo-500/30' : ''}`}>
            <TechnicalEligibility
              nit={nitReady ? nit : null}
              nitLoading={nitState.loading}
              nitSupported={nitState.supported}
              required={requiredQty}
              overridden={qtyOverride !== null}
              onEdit={() => setQtyOverride({ ...nitReq })}
              onChange={(key, v) => setQtyOverride((o) => ({ ...(o ?? nitReq), [key]: v }))}
              onReset={() => setQtyOverride(null)}
              peaks={peaks}
              certificateCount={company.certificates.length}
              onNavigate={onNavigate}
            />
          </div>

          <NitPanel tender={tender} nit={nit} loading={nitState.loading} error={nitState.error} supported={nitState.supported} onReload={nitState.reload} />
        </div>

        {/* ---------- Side: inputs + evidence ---------- */}
        <aside className="space-y-3">
          <section className="rounded-lg border border-slate-200 bg-white">
            <header className="border-b border-slate-100 px-4 py-2.5">
              <h3 className="text-[12.5px] font-semibold text-slate-900">Values used</h3>
              <p className="text-[11px] text-slate-500">Filled from the NIT · edit only to correct</p>
            </header>
            <div className="space-y-2.5 px-4 py-3">
              <Field inputRef={ecvRef} label="Tender value (ECV)" unit="₹ Cr" value={ecv} onChange={edit('ecv', setEcv)} source={sources.ecv ?? null} flash={flash === 'ecv'} placeholder="Refer NIT" />
              <Field inputRef={periodRef} label="Completion period" unit="months" value={period} onChange={edit('period', setPeriod)} source={sources.period ?? null} flash={flash === 'period'} />
              {turnoverFromNit ? (
                <ReadOnly label="Min. annual turnover" value={formatTenderAmount(turnoverFromNit)} source="NIT" onEdit={() => setSources((s) => ({ ...s, turnover: 'Edited' }))} />
              ) : (
                <Field label={railway ? 'Turnover (3 FY total)' : 'Min. annual turnover'} unit="% ECV" value={turnoverPct} onChange={edit('turnover', setTurnoverPct)} source={sources.turnover === 'NIT' ? 'Norm' : sources.turnover ?? null} />
              )}
              <Field label="Experience window" unit="yrs" value={lookback} onChange={edit('lookback', setLookback)} source={sources.lookback ?? null} />
              {!railway && (
                <div>
                  <div className="mb-1 flex items-center justify-between text-[11px] font-medium text-slate-600">
                    Bid capacity formula <SourceTag source={sources.capacity ?? null} />
                  </div>
                  <div className="flex gap-1">
                    {[2, 3].map((k) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => {
                          setCapMult(k);
                          setSources((s) => ({ ...s, capacity: nit?.bidCapacityMultiplier === k ? 'NIT' : 'Edited' }));
                        }}
                        className={`h-7 flex-1 rounded-md font-mono text-[11.5px] ring-1 ring-inset ${(capMult ?? 2) === k ? 'bg-slate-900 text-white ring-slate-900' : 'bg-white text-slate-500 ring-slate-200 hover:text-slate-900'}`}
                      >
                        {k} × A × N − B
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </section>

          <section className="rounded-lg border border-slate-200 bg-white">
            <header className="border-b border-slate-100 px-4 py-2.5">
              <h3 className="text-[12.5px] font-semibold text-slate-900">PCMR evidence on file</h3>
              <p className="text-[11px] text-slate-500">From uploaded documents</p>
            </header>
            <dl className="divide-y divide-slate-100 text-[12px]">
              <Evidence label="A · best annual turnover" value={result.A !== null ? formatTenderAmount(result.A) : null} onFix={() => onNavigate('FINANCIALS')} fix="Upload turnover cert." />
              <Evidence label="B · works in hand" value={result.B > 0 ? formatTenderAmount(result.B) : '₹0'} />
              <Evidence label="Completion certificates" value={company.certificates.length ? String(company.certificates.length) : null} onFix={() => onNavigate('CERTIFICATES')} fix="Upload" />
              <Evidence label={`Similar (${tender.category})`} value={company.certificates.length ? String(result.similar.length) : null} />
              {QUANTITY_KEYS.map(({ key, unit }) => (
                <Evidence key={key} label={`Peak ${key.replace(/\s*\([^)]*\)$/, '')}`} value={num(peaks[key]) !== null ? `${Number(peaks[key]).toLocaleString('en-IN')} ${unit}` : null} onFix={() => onNavigate('CERTIFICATES')} fix="Upload cert." />
              ))}
            </dl>
          </section>
        </aside>
      </div>

      <p className="px-1 text-[10.5px] text-slate-400">Indicative screening. Confirm against the original NIT and the estimation team before bidding.</p>
    </div>
  );
}

function SourceTag({ source }: { source: Source }) {
  if (!source) return <span className="text-[10px] font-medium text-amber-700">Missing</span>;
  const cls = source === 'NIT' ? 'bg-indigo-50 text-indigo-700' : source === 'Edited' ? 'bg-amber-50 text-amber-700' : 'bg-slate-100 text-slate-500';
  const text = source === 'NIT' ? 'From NIT' : source === 'Listing' ? 'From listing' : source === 'Norm' ? 'Default norm' : 'Edited';
  return <span className={`rounded px-1.5 py-px text-[10px] font-medium ${cls}`}>{text}</span>;
}

function Field({
  label, unit, value, onChange, source, flash, placeholder, inputRef,
}: {
  label: string;
  unit: string;
  value: string;
  onChange: (v: string) => void;
  source: Source;
  flash?: boolean;
  placeholder?: string;
  inputRef?: Ref<HTMLInputElement>;
}) {
  return (
    <label className="block">
      <span className="mb-1 flex items-center justify-between text-[11px] font-medium text-slate-600">
        {label} <SourceTag source={value.trim() ? source : null} />
      </span>
      <span
        className={`flex h-8 items-center overflow-hidden rounded-md border bg-white focus-within:border-indigo-500 focus-within:ring-[3px] focus-within:ring-indigo-500/15 ${
          flash ? 'border-indigo-500 ring-[3px] ring-indigo-500/25' : !value.trim() ? 'border-amber-300 bg-amber-50/40' : 'border-slate-200'
        }`}
      >
        <input
          ref={inputRef}
          type="number"
          min="0"
          step="any"
          value={value}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
          className="h-full min-w-0 flex-1 bg-transparent px-2.5 font-mono text-[12.5px] tabular-nums text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
        />
        <span className="shrink-0 border-l border-slate-200 bg-slate-50 px-2 text-[11px] leading-8 text-slate-500">{unit}</span>
      </span>
    </label>
  );
}

function ReadOnly({ label, value, source, onEdit }: { label: string; value: string; source: Source; onEdit: () => void }) {
  return (
    <div>
      <div className="mb-1 flex items-center justify-between text-[11px] font-medium text-slate-600">
        {label} <SourceTag source={source} />
      </div>
      <div className="flex h-8 items-center justify-between rounded-md border border-slate-200 bg-slate-50 px-2.5">
        <span className="font-mono text-[12.5px] tabular-nums text-slate-900">{value}</span>
        <button type="button" onClick={onEdit} className="text-[11px] font-medium text-indigo-600 hover:underline">
          Use % instead
        </button>
      </div>
    </div>
  );
}

function Evidence({ label, value, onFix, fix }: { label: string; value: ReactNode | null; onFix?: () => void; fix?: string }) {
  return (
    <div className="flex items-center justify-between gap-2 px-4 py-2">
      <dt className="text-slate-500">{label}</dt>
      <dd className="text-right font-mono tabular-nums text-slate-900">
        {value ?? (onFix ? (
          <button type="button" onClick={onFix} className="font-sans text-[11.5px] font-medium text-indigo-600 hover:underline">
            {fix}
          </button>
        ) : (
          '—'
        ))}
      </dd>
    </div>
  );
}
