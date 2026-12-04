import type { StateScopeFilter, Tender } from '../types/tender';
import { formatCr } from '../utils/formatters';

export type KpiQuickFilter = 'ALL' | 'PREFERRED' | 'DIRECT_ELIGIBLE' | 'CLOSING_7D';

interface KpiRowProps {
  scopedTenders: Tender[];
  stateScope: StateScopeFilter;
  loading: boolean;
  activeQuickFilter: KpiQuickFilter | null;
  onSelectQuickFilter: (filter: KpiQuickFilter) => void;
}

export function KpiRow({
  scopedTenders,
  stateScope,
  loading,
  activeQuickFilter,
  onSelectQuickFilter,
}: KpiRowProps) {
  const total = scopedTenders.length;
  const tsCount = scopedTenders.filter((t) => t.jurisdiction === 'TS').length;
  const apCount = scopedTenders.filter((t) => t.jurisdiction === 'AP').length;
  const centralCount = scopedTenders.filter((t) => t.jurisdiction === 'CENTRAL').length;

  const tsPct = total > 0 ? (tsCount / total) * 100 : 0;
  const apPct = total > 0 ? (apCount / total) * 100 : 0;
  const centralPct = total > 0 ? (centralCount / total) * 100 : 0;

  const preferredTenders = scopedTenders.filter((t) => t.matchScore > 80);
  const directEligibleTenders = scopedTenders.filter(
    (t) => t.eligibility === 'DIRECT_ELIGIBLE'
  );
  const directPipelineCr = directEligibleTenders.reduce(
    (sum, t) => sum + t.estimatedValueCr,
    0
  );
  const closingSoonTenders = scopedTenders.filter((t) => t.daysRemaining <= 7);
  const earliestDays =
    closingSoonTenders.length > 0
      ? Math.min(...closingSoonTenders.map((t) => t.daysRemaining))
      : null;

  const scopeLabel =
    stateScope === 'ALL'
      ? 'TS + AP + Central'
      : stateScope === 'TS'
        ? 'Telangana Portal'
        : stateScope === 'AP'
          ? 'Andhra Pradesh Portal'
          : 'Central PSU / CPPP';

  if (loading) {
    return (
      <section
        className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4"
        aria-label="Loading KPI summary"
      >
        {[0, 1, 2, 3].map((idx) => (
          <div
            key={idx}
            className="bg-white border border-slate-200 rounded-xl p-5 animate-pulse"
          >
            <div className="h-3.5 w-32 bg-slate-200 rounded mb-3" />
            <div className="h-8 w-20 bg-slate-200 rounded mb-3" />
            <div className="h-3 w-44 bg-slate-100 rounded" />
          </div>
        ))}
      </section>
    );
  }

  const cardBase =
    'text-left bg-white rounded-xl p-5 flex flex-col justify-between transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500';

  return (
    <section
      className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4"
      aria-label="State-Aware Tender Metrics"
    >
      {/* Card 1: Active Tenders Scanned */}
      <button
        type="button"
        onClick={() => onSelectQuickFilter('ALL')}
        className={`${cardBase} border ${
          activeQuickFilter === 'ALL'
            ? 'border-slate-900 ring-1 ring-slate-900/10'
            : 'border-slate-200 hover:border-slate-300'
        }`}
      >
        <div className="w-full flex items-center justify-between gap-2 text-xs font-medium text-slate-500">
          <span>Active Tenders Scanned</span>
          <span className="text-[11px] text-slate-400 truncate">{scopeLabel}</span>
        </div>
        <div className="mt-2.5 flex items-baseline gap-2">
          <span className="text-3xl font-bold tracking-tight text-slate-900 font-mono tabular-nums">
            {total}
          </span>
          <span className="text-xs font-medium text-slate-500">open NITs</span>
        </div>
        <div className="w-full mt-3 pt-2.5 border-t border-slate-100 space-y-1.5">
          {/* Proportional TS / AP / Central Micro-Distribution Bar */}
          <div className="h-1.5 w-full rounded-full bg-slate-100 overflow-hidden flex">
            {tsPct > 0 && (
              <div className="h-full bg-emerald-500" style={{ width: `${tsPct}%` }} />
            )}
            {apPct > 0 && (
              <div className="h-full bg-sky-500" style={{ width: `${apPct}%` }} />
            )}
            {centralPct > 0 && (
              <div className="h-full bg-indigo-500" style={{ width: `${centralPct}%` }} />
            )}
          </div>
          <div className="flex items-center gap-2 text-[11px] text-slate-600 font-mono tabular-nums">
            <span className="text-emerald-700 font-medium">TS {tsCount}</span>
            <span className="text-slate-300" aria-hidden="true">·</span>
            <span className="text-sky-700 font-medium">AP {apCount}</span>
            <span className="text-slate-300" aria-hidden="true">·</span>
            <span className="text-indigo-700 font-medium">Central {centralCount}</span>
          </div>
        </div>
      </button>

      {/* Card 2: Preferred for PCMR (>80% Match Score) */}
      <button
        type="button"
        onClick={() => onSelectQuickFilter('PREFERRED')}
        className={`${cardBase} border ${
          activeQuickFilter === 'PREFERRED'
            ? 'border-emerald-600 ring-1 ring-emerald-600/15 bg-emerald-50/20'
            : 'border-slate-200 hover:border-emerald-300'
        }`}
      >
        <div className="w-full flex items-center justify-between gap-2 text-xs font-medium text-slate-500">
          <span>Preferred for PCMR</span>
          <span className="text-[11px] font-semibold text-emerald-700">
            &gt;80% Match
          </span>
        </div>
        <div className="mt-2.5 flex items-baseline gap-2">
          <span className="text-3xl font-bold tracking-tight text-emerald-700 font-mono tabular-nums">
            {preferredTenders.length}
          </span>
          <span className="text-xs font-medium text-slate-500">
            high-fit bids
          </span>
        </div>
        <div className="w-full mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between text-xs text-slate-600 tabular-nums">
          <span>
            {total > 0
              ? `${Math.round((preferredTenders.length / total) * 100)}% core-domain hit rate`
              : 'No tenders in scope'}
          </span>
          <span className="text-[11px] font-semibold text-emerald-700">
            {activeQuickFilter === 'PREFERRED' ? 'Filtered' : 'Filter'}
          </span>
        </div>
      </button>

      {/* Card 3: Direct Turnover Eligible */}
      <button
        type="button"
        onClick={() => onSelectQuickFilter('DIRECT_ELIGIBLE')}
        className={`${cardBase} border ${
          activeQuickFilter === 'DIRECT_ELIGIBLE'
            ? 'border-indigo-600 ring-1 ring-indigo-600/15 bg-indigo-50/20'
            : 'border-slate-200 hover:border-indigo-300'
        }`}
      >
        <div className="w-full flex items-center justify-between gap-2 text-xs font-medium text-slate-500">
          <span>Direct Turnover Eligible</span>
          <span className="text-[11px] text-slate-500 font-mono tabular-nums">
            ₹50L – ₹25 Cr
          </span>
        </div>
        <div className="mt-2.5 flex items-baseline gap-2">
          <span className="text-3xl font-bold tracking-tight text-slate-900 font-mono tabular-nums">
            {directEligibleTenders.length}
          </span>
          <span className="text-xs font-medium text-slate-500">standalone bids</span>
        </div>
        <div className="w-full mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between text-xs text-slate-600">
          <span>Addressable Value</span>
          <span className="font-mono font-semibold text-slate-900 tabular-nums">
            {formatCr(directPipelineCr)}
          </span>
        </div>
      </button>

      {/* Card 4: Closing Within 7 Days */}
      <button
        type="button"
        onClick={() => onSelectQuickFilter('CLOSING_7D')}
        className={`${cardBase} border ${
          activeQuickFilter === 'CLOSING_7D'
            ? 'border-amber-500 ring-1 ring-amber-500/20 bg-amber-50/25'
            : 'border-slate-200 hover:border-amber-300'
        }`}
      >
        <div className="w-full flex items-center justify-between gap-2 text-xs font-medium text-slate-500">
          <span>Closing Within 7 Days</span>
          <span className="text-[11px] font-semibold text-amber-700">
            Urgent Pre-Bid
          </span>
        </div>
        <div className="mt-2.5 flex items-baseline gap-2">
          <span className="text-3xl font-bold tracking-tight text-amber-700 font-mono tabular-nums">
            {closingSoonTenders.length}
          </span>
          <span className="text-xs font-medium text-slate-500">deadlines ahead</span>
        </div>
        <div className="w-full mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between text-xs text-slate-600 tabular-nums">
          <span>
            {earliestDays !== null
              ? `Next closes in ${earliestDays} ${earliestDays === 1 ? 'day' : 'days'}`
              : 'No urgent deadlines'}
          </span>
          <span className="text-[11px] font-semibold text-amber-700">
            {activeQuickFilter === 'CLOSING_7D' ? 'Filtered' : 'Filter'}
          </span>
        </div>
      </button>
    </section>
  );
}
