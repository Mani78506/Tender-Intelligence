import { useEffect, useState } from 'react';
import { AlertTriangle, ArrowRight, CheckCircle2, ClipboardCheck, Package, RefreshCw, Sparkles } from 'lucide-react';
import type { Tender, TenderAIAnalysis } from '../../types/tender';
import { cleanTenderText } from '../../utils/formatters';

const CHECKLIST_STORAGE_KEY = 'pcmr_prebid_checklist_v1';

function loadChecklistState(): Record<string, Record<number, boolean>> {
  try {
    const raw = window.localStorage.getItem(CHECKLIST_STORAGE_KEY);
    if (raw) return JSON.parse(raw);
  } catch {
    // Ignore restricted storage errors
  }
  return {};
}

interface Props {
  tender: Tender;
  analysis: TenderAIAnalysis | null;
  analysisLoading: boolean;
  analysisError: string | null;
  incomplete: boolean;
  onRunAnalysis: (tenderId: string, force?: boolean) => void;
  onGoToRfq: () => void;
}

export function AiSummaryTab({ tender, analysis, analysisLoading, analysisError, incomplete, onRunAnalysis, onGoToRfq }: Props) {
  const [checked, setChecked] = useState<Record<string, Record<number, boolean>>>(() => loadChecklistState());

  useEffect(() => {
    try {
      window.localStorage.setItem(CHECKLIST_STORAGE_KEY, JSON.stringify(checked));
    } catch {
      // Ignore storage write issues
    }
  }, [checked]);

  const toggle = (idx: number) =>
    setChecked((prev) => ({ ...prev, [tender.id]: { ...(prev[tender.id] ?? {}), [idx]: !prev[tender.id]?.[idx] } }));

  const checklistMap = checked[tender.id] ?? {};
  const checklist = analysis?.siteAndApprovalChecklist ?? [];
  const done = checklist.filter((_, i) => checklistMap[i]).length;
  const scope = cleanTenderText(tender.scopeSummary);
  const score = analysis?.stateAndTechnicalFitScore ?? null;
  const missing = [
    !(tender.estimatedValueCr > 0) && 'tender value',
    !cleanTenderText(tender.district) && 'work location (district)',
  ].filter(Boolean).join(' and ') || 'required details';

  return (
    <div className="space-y-4">
      {scope && (
        <section className="rounded-lg border border-slate-200 bg-white px-4 py-3">
          <div className="mb-1 flex items-center justify-between gap-2">
            <h3 className="text-[12px] font-semibold text-slate-900">Scope &amp; procurement terms</h3>
            <span className="font-mono text-[10.5px] text-slate-500">
              {tender.bidSystem}
              {tender.completionPeriodMonths > 0 ? ` · ${tender.completionPeriodMonths} months` : ''}
            </span>
          </div>
          <p className="text-[12px] leading-relaxed text-slate-600">{scope}</p>
        </section>
      )}

      <section className="rounded-lg border border-slate-200 bg-white">
        <header className="flex items-center justify-between gap-2 border-b border-slate-100 px-4 py-2.5">
          <div className="flex items-center gap-1.5">
            <Sparkles className="h-3.5 w-3.5 text-indigo-600" />
            <h3 className="text-[12px] font-semibold text-slate-900">Gemini pre-bid summary</h3>
            {analysis && <span className="font-mono text-[10px] text-slate-400">{analysis.modelUsed}</span>}
          </div>
          {!incomplete && (
            <button
              type="button"
              onClick={() => onRunAnalysis(tender.id, true)}
              disabled={analysisLoading}
              className="inline-flex items-center gap-1 text-[11.5px] font-medium text-indigo-600 hover:text-indigo-800 disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${analysisLoading ? 'animate-spin' : ''}`} />
              {analysisLoading ? 'Analyzing…' : analysis ? 'Re-run' : 'Run analysis'}
            </button>
          )}
        </header>
        <div className="px-4 py-3">
          {incomplete ? (
            <div className="flex gap-2 rounded-md bg-amber-50 px-3 py-2.5 text-[12px] leading-relaxed text-amber-900">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
              The portal listing does not publish the {missing}, so AI analysis is unavailable for this tender. Verify the NIT on the government portal; the PQ tab still works with the ECV entered manually.
            </div>
          ) : analysisLoading ? (
            <div className="space-y-2.5 animate-pulse">
              <div className="h-4 w-2/3 rounded bg-slate-200" />
              <div className="h-3 w-full rounded bg-slate-100" />
              <div className="h-3 w-5/6 rounded bg-slate-100" />
              <div className="h-16 w-full rounded bg-slate-100" />
            </div>
          ) : analysisError ? (
            <div className="flex items-start justify-between gap-3 rounded-md bg-amber-50 px-3 py-2.5 text-[12px] text-amber-900">
              <div className="flex gap-2">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                <div>
                  <div className="font-semibold">AI analysis unavailable</div>
                  <p className="mt-0.5 text-amber-800">{analysisError}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onRunAnalysis(tender.id, true)}
                className="shrink-0 rounded bg-amber-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-800"
              >
                Retry
              </button>
            </div>
          ) : analysis ? (
            <div className="space-y-3.5">
              <div className="flex items-start gap-3">
                {score !== null && (
                  <div
                    className={`grid h-11 w-11 shrink-0 place-items-center rounded-md font-mono text-[13px] font-bold tabular-nums ring-1 ring-inset ${
                      score >= 85 ? 'bg-emerald-50 text-emerald-700 ring-emerald-200' : score >= 75 ? 'bg-indigo-50 text-indigo-700 ring-indigo-200' : 'bg-amber-50 text-amber-700 ring-amber-200'
                    }`}
                    title="State & technical fit score"
                  >
                    {score}
                  </div>
                )}
                <div className="min-w-0">
                  <div className="text-[13px] font-semibold text-slate-900">{analysis.fitVerdict}</div>
                  <p className="mt-0.5 text-[12px] leading-relaxed text-slate-600">{analysis.executiveSummary}</p>
                </div>
              </div>
              {analysis.qualificationReasons.length > 0 && (
                <ul className="space-y-1.5">
                  {analysis.qualificationReasons.map((reason, i) => (
                    <li key={i} className="flex items-start gap-2 text-[12px] leading-relaxed text-slate-700">
                      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
                      <span>{reason}</span>
                    </li>
                  ))}
                </ul>
              )}
              <div className="rounded-md border-l-2 border-indigo-400 bg-indigo-50/60 px-3 py-2">
                <div className="text-[10.5px] font-semibold uppercase tracking-wide text-indigo-800">Bid strategy</div>
                <p className="mt-0.5 text-[12px] leading-relaxed text-indigo-950/90">{analysis.bidStrategyRecommendation}</p>
              </div>
            </div>
          ) : (
            <div className="text-[12px] text-slate-500">Analysis not run yet.</div>
          )}
        </div>
      </section>

      <section className="overflow-hidden rounded-lg border border-slate-200 bg-white">
        <header className="flex items-center justify-between gap-2 border-b border-slate-100 px-4 py-2.5">
          <div className="flex items-center gap-1.5">
            <Package className="h-3.5 w-3.5 text-slate-500" />
            <h3 className="text-[12px] font-semibold text-slate-900">Key ISI / BIS materials</h3>
          </div>
          <button type="button" onClick={onGoToRfq} className="inline-flex items-center gap-1 text-[11.5px] font-medium text-emerald-700 hover:text-emerald-900">
            Request quotes <ArrowRight className="h-3 w-3" />
          </button>
        </header>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-[12px]">
            <thead className="bg-slate-50 text-[10.5px] font-semibold uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-1.5">Material</th>
                <th className="px-3 py-1.5">Specification</th>
                <th className="px-3 py-1.5">Est. qty</th>
                <th className="px-4 py-1.5 text-right">Code</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {analysis && analysis.bulkMaterials.length > 0
                ? analysis.bulkMaterials.map((item, idx) => (
                    <tr key={idx}>
                      <td className="px-4 py-2 font-medium text-slate-900">{item.material}</td>
                      <td className="px-3 py-2 text-slate-600">{item.specification}</td>
                      <td className="whitespace-nowrap px-3 py-2 font-mono tabular-nums text-slate-800">{item.estimatedQuantity}</td>
                      <td className="whitespace-nowrap px-4 py-2 text-right font-mono text-[11px] text-indigo-700">{item.standardCode}</td>
                    </tr>
                  ))
                : tender.keyMaterials.map((mat, idx) => (
                    <tr key={idx}>
                      <td className="px-4 py-2 font-medium text-slate-900">{mat}</td>
                      <td className="px-3 py-2 text-slate-500">Per {tender.authorityShort} BOQ</td>
                      <td className="px-3 py-2 font-mono text-slate-400">Refer NIT</td>
                      <td className="px-4 py-2 text-right font-mono text-[11px] text-slate-400">BIS</td>
                    </tr>
                  ))}
              {(!analysis || analysis.bulkMaterials.length === 0) && tender.keyMaterials.length === 0 && (
                <tr>
                  <td colSpan={4} className="px-4 py-3 text-slate-400">No material list available — refer BOQ.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {checklist.length > 0 && (
        <section className="rounded-lg border border-slate-200 bg-white">
          <header className="flex items-center justify-between gap-2 border-b border-slate-100 px-4 py-2.5">
            <div className="flex items-center gap-1.5">
              <ClipboardCheck className="h-3.5 w-3.5 text-slate-500" />
              <h3 className="text-[12px] font-semibold text-slate-900">Site &amp; approval checklist</h3>
            </div>
            <span className="font-mono text-[11px] tabular-nums text-emerald-700">
              {done}/{checklist.length}
            </span>
          </header>
          <div className="divide-y divide-slate-100">
            {checklist.map((entry, idx) => {
              const isChecked = Boolean(checklistMap[idx]);
              return (
                <label key={idx} className="flex cursor-pointer items-start justify-between gap-3 px-4 py-2 text-[12px] hover:bg-slate-50">
                  <div className="flex min-w-0 items-start gap-2.5">
                    <input
                      type="checkbox"
                      checked={isChecked}
                      onChange={() => toggle(idx)}
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 rounded border-slate-300 accent-emerald-600"
                    />
                    <div className="min-w-0">
                      <div className={isChecked ? 'text-slate-400 line-through' : 'text-slate-800'}>{entry.item}</div>
                      <div className="text-[10.5px] text-slate-500">{entry.authority}</div>
                    </div>
                  </div>
                  <span
                    className={`shrink-0 rounded px-1.5 py-px text-[9.5px] font-bold uppercase tracking-wide ring-1 ring-inset ${
                      entry.priority === 'Mandatory'
                        ? 'bg-emerald-50 text-emerald-700 ring-emerald-200'
                        : entry.priority === 'Pre-Bid'
                          ? 'bg-amber-50 text-amber-800 ring-amber-200'
                          : 'bg-slate-50 text-slate-600 ring-slate-200'
                    }`}
                  >
                    {entry.priority}
                  </span>
                </label>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
