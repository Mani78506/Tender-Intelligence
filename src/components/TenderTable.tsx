import {
  ArrowUpDown,
  Bookmark,
  Clock,
  Download,
  ExternalLink,
  RotateCcw,
  Sparkles,
} from 'lucide-react';
import type {
  EligibilityStatus,
  Tender,
  TenderCategory,
  WorkspaceTab,
} from '../types/tender';
import {
  formatCr,
  formatDateShort,
  getEligibilityMeta,
  getJurisdictionMeta,
} from '../utils/formatters';

export type SortOption = 'NEWEST' | 'MATCH_DESC' | 'CLOSING_ASC' | 'VALUE_DESC' | 'VALUE_ASC';

interface TenderTableProps {
  tenders: Tender[];
  loading: boolean;
  activeTab: WorkspaceTab;
  onTabChange: (tab: WorkspaceTab) => void;
  tabCounts: Record<WorkspaceTab, number>;
  availableDistricts: string[];
  districtFilter: string;
  onDistrictChange: (val: string) => void;
  eligibilityFilter: 'ALL' | EligibilityStatus;
  onEligibilityChange: (val: 'ALL' | EligibilityStatus) => void;
  categoryFilter: 'ALL' | TenderCategory;
  onCategoryChange: (val: 'ALL' | TenderCategory) => void;
  closingSoonOnly: boolean;
  onToggleClosingSoon: () => void;
  sortBy: SortOption;
  onSortChange: (val: SortOption) => void;
  hasActiveFilters: boolean;
  onResetFilters: () => void;
  onExportCsv: () => void;
  shortlistedIds: Set<string>;
  onToggleShortlist: (tenderId: string) => void;
  onOpenTender: (tender: Tender, initialTab?: 'AI_SUMMARY' | 'VENDOR_RFQ') => void;
  selectedTenderId: string | null;
}

const DISTRICTS = [
  'Hyderabad',
  'Warangal',
  'Karimnagar',
  'Visakhapatnam',
  'Vijayawada',
  'Tirupati',
];

const CATEGORIES: TenderCategory[] = [
  'Water & UGD',
  'Drains & Roads',
  'Buildings & Interiors',
];

const TABS: Array<{ id: WorkspaceTab; label: string }> = [
  { id: 'PREFERRED', label: 'Preferred for PCMR (Recommended)' },
  { id: 'TS', label: 'Telangana (TS eProc)' },
  { id: 'AP', label: 'Andhra Pradesh (AP eProc)' },
  { id: 'CENTRAL', label: 'Central (CPPP / BARC / Port)' },
  { id: 'ALL', label: 'All Tenders' },
];

export function TenderTable({
  tenders,
  loading,
  activeTab,
  onTabChange,
  tabCounts,
  availableDistricts,
  districtFilter,
  onDistrictChange,
  eligibilityFilter,
  onEligibilityChange,
  categoryFilter,
  onCategoryChange,
  closingSoonOnly,
  onToggleClosingSoon,
  sortBy,
  onSortChange,
  hasActiveFilters,
  onResetFilters,
  onExportCsv,
  shortlistedIds,
  onToggleShortlist,
  onOpenTender,
  selectedTenderId,
}: TenderTableProps) {
  const visiblePipelineCr = tenders.reduce((sum, t) => sum + t.estimatedValueCr, 0);

  return (
    <section className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
      {/* Navigation Tabs */}
      <div className="border-b border-slate-200 px-4 sm:px-5 pt-3 flex items-center justify-between gap-4">
        <div className="flex items-center gap-1 overflow-x-auto">
          {TABS.map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onTabChange(tab.id)}
                className={`relative pb-3 px-3 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-2 focus-visible:outline-none ${
                  isActive
                    ? 'text-indigo-700'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`font-mono text-[11px] tabular-nums ${
                    isActive ? 'text-indigo-600 font-bold' : 'text-slate-400'
                  }`}
                >
                  {tabCounts[tab.id]}
                </span>
                {isActive && (
                  <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-indigo-600 rounded-t" />
                )}
              </button>
            );
          })}
        </div>

        {/* Filtered Pipeline Value Summary */}
        <div className="hidden xl:flex items-center gap-2 pb-2.5 text-xs text-slate-500 whitespace-nowrap shrink-0">
          <span>Filtered Pipeline</span>
          <span className="font-mono font-bold text-slate-900 tabular-nums">
            {formatCr(visiblePipelineCr)}
          </span>
        </div>
      </div>

      {/* Filter & Sort Controls Row */}
      <div className="px-4 sm:px-5 py-3 bg-slate-50/70 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          {/* District Filter */}
          <select
            aria-label="Filter by District or City"
            value={districtFilter}
            onChange={(e) => onDistrictChange(e.target.value)}
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/15 cursor-pointer"
          >
            <option value="ALL">All Districts (TS &amp; AP)</option>
            {(availableDistricts.length > 0 ? availableDistricts : DISTRICTS).map((dist) => (
              <option key={dist} value={dist}>
                {dist}
              </option>
            ))}
          </select>

          {/* Eligibility Filter */}
          <select
            aria-label="Filter by Financial Eligibility"
            value={eligibilityFilter}
            onChange={(e) =>
              onEligibilityChange(e.target.value as 'ALL' | EligibilityStatus)
            }
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/15 cursor-pointer"
          >
            <option value="ALL">All Eligibility Tiers</option>
            <option value="DIRECT_ELIGIBLE">Direct Eligible (₹50L – ₹25 Cr)</option>
            <option value="JV_RECOMMENDED">JV Recommended (₹25 – ₹60 Cr)</option>
            <option value="OUT_OF_RANGE">Out of Turnover Range (&gt;₹60 Cr)</option>
          </select>

          {/* Category Filter */}
          <select
            aria-label="Filter by Project Category"
            value={categoryFilter}
            onChange={(e) =>
              onCategoryChange(e.target.value as 'ALL' | TenderCategory)
            }
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/15 cursor-pointer"
          >
            <option value="ALL">All Domains</option>
            {CATEGORIES.map((cat) => (
              <option key={cat} value={cat}>
                {cat}
              </option>
            ))}
          </select>

          {/* Closing <= 7 Days Interactive Toggle */}
          <button
            type="button"
            onClick={onToggleClosingSoon}
            aria-pressed={closingSoonOnly}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
              closingSoonOnly
                ? 'bg-amber-50 border-amber-300 text-amber-800'
                : 'bg-white border-slate-200 text-slate-600 hover:text-slate-900 hover:border-slate-300'
            }`}
          >
            <Clock className="h-3.5 w-3.5" />
            <span>Closing ≤7d</span>
          </button>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={onResetFilters}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 transition-colors cursor-pointer whitespace-nowrap"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reset</span>
            </button>
          )}
        </div>

        {/* Sort Control + Export CSV */}
        <div className="flex items-center gap-2.5 ml-auto">
          <span className="text-xs text-slate-500 tabular-nums hidden sm:inline">
            <strong className="font-semibold text-slate-800">{tenders.length}</strong>{' '}
            {tenders.length === 1 ? 'tender' : 'tenders'}
          </span>

          <div className="flex items-center gap-1.5">
            <ArrowUpDown className="h-3.5 w-3.5 text-slate-400 shrink-0" />
            <select
              aria-label="Sort tenders"
              value={sortBy}
              onChange={(e) => onSortChange(e.target.value as SortOption)}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/15 cursor-pointer"
            >
              <option value="NEWEST">Newest Bid Start</option>
              <option value="MATCH_DESC">Highest Match Score</option>
              <option value="CLOSING_ASC">Closing Soonest</option>
              <option value="VALUE_DESC">Est. Value: High to Low</option>
              <option value="VALUE_ASC">Est. Value: Low to High</option>
            </select>
          </div>

          <button
            type="button"
            onClick={onExportCsv}
            disabled={tenders.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-900 hover:text-white hover:border-slate-900 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            title="Download filtered tenders as CSV bid register"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Export CSV</span>
          </button>
        </div>
      </div>

      {/* Main Data Table */}
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse min-w-[1040px]">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/40 text-[11px] font-semibold text-slate-500">
              <th className="py-3 pl-5 pr-3 w-32">Match Score</th>
              <th className="py-3 px-3 w-36">State &amp; Portal</th>
              <th className="py-3 px-3 w-52">Tender ID &amp; Authority</th>
              <th className="py-3 px-3">Project Title &amp; District</th>
              <th className="py-3 px-3 text-right w-28">Est. Value</th>
              <th className="py-3 px-3 w-40">Eligibility</th>
              <th className="py-3 px-3 w-28">Closing</th>
              <th className="py-3 pl-3 pr-5 text-right w-40">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-xs">
            {loading ? (
              Array.from({ length: 6 }).map((_, idx) => (
                <tr key={idx} className="animate-pulse">
                  <td className="py-4 pl-5 pr-3">
                    <div className="h-3 w-20 bg-slate-200 rounded" />
                  </td>
                  <td className="py-4 px-3">
                    <div className="h-5 w-24 bg-slate-200 rounded" />
                  </td>
                  <td className="py-4 px-3">
                    <div className="h-3.5 w-36 bg-slate-200 rounded mb-1.5" />
                    <div className="h-3 w-24 bg-slate-100 rounded" />
                  </td>
                  <td className="py-4 px-3">
                    <div className="h-3.5 w-80 bg-slate-200 rounded mb-1.5" />
                    <div className="h-3 w-44 bg-slate-100 rounded" />
                  </td>
                  <td className="py-4 px-3">
                    <div className="h-3.5 w-16 bg-slate-200 rounded ml-auto" />
                  </td>
                  <td className="py-4 px-3">
                    <div className="h-5 w-28 bg-slate-200 rounded" />
                  </td>
                  <td className="py-4 px-3">
                    <div className="h-3.5 w-16 bg-slate-200 rounded" />
                  </td>
                  <td className="py-4 pl-3 pr-5">
                    <div className="h-7 w-28 bg-slate-200 rounded ml-auto" />
                  </td>
                </tr>
              ))
            ) : tenders.length === 0 ? (
              <tr>
                <td colSpan={8} className="py-14 px-6 text-center">
                  <p className="text-sm font-semibold text-slate-800">
                    No matching tenders found for the selected filters
                  </p>
                  <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
                    Try switching the state filter, turning off the 7-day closing filter, or resetting your search criteria.
                  </p>
                  <button
                    type="button"
                    onClick={onResetFilters}
                    className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 transition-colors cursor-pointer"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>Reset All Filters</span>
                  </button>
                </td>
              </tr>
            ) : (
              tenders.map((tender) => {
                const eligibilityMeta = getEligibilityMeta(tender.eligibility);
                const jurisdictionMeta = getJurisdictionMeta(tender.jurisdiction);
                const isShortlisted = shortlistedIds.has(tender.id);
                const isSelected = selectedTenderId === tender.id;

                const scoreBarColor =
                  tender.matchScore >= 90
                    ? 'bg-emerald-600'
                    : tender.matchScore >= 80
                      ? 'bg-indigo-600'
                      : tender.matchScore >= 70
                        ? 'bg-amber-500'
                        : 'bg-slate-400';

                const scoreTextColor =
                  tender.matchScore >= 90
                    ? 'text-emerald-700'
                    : tender.matchScore >= 80
                      ? 'text-indigo-700'
                      : 'text-slate-700';

                const isUrgent = tender.daysRemaining <= 7;

                return (
                  <tr
                    key={tender.id}
                    onClick={() => onOpenTender(tender, 'AI_SUMMARY')}
                    className={`group transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-indigo-50/60'
                        : 'hover:bg-slate-50/90'
                    }`}
                  >
                    {/* Match Score */}
                    <td className="py-3.5 pl-5 pr-3 align-top">
                      <div className="flex items-center gap-2">
                        <span
                          className={`font-mono font-bold text-xs tabular-nums w-9 ${scoreTextColor}`}
                        >
                          {tender.matchScoreAvailable === false ? 'N/A' : `${tender.matchScore}%`}
                        </span>
                        <div className="w-16 h-1.5 rounded-full bg-slate-100 overflow-hidden shrink-0">
                          <div
                            className={`h-full rounded-full ${scoreBarColor}`}
                            style={{ width: `${tender.matchScore}%` }}
                          />
                        </div>
                      </div>
                      <div className="text-[11px] text-slate-400 mt-1">
                        {tender.matchScoreAvailable === false ? 'Incomplete details' : tender.matchScore >= 90
                          ? 'Prime Fit'
                          : tender.matchScore >= 80
                            ? 'Recommended'
                            : 'Review PQ'}
                      </div>
                    </td>

                    {/* State & Portal Badge */}
                    <td className="py-3.5 px-3 align-top">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold tracking-wide font-mono ${jurisdictionMeta.badgeClass}`}
                      >
                        {jurisdictionMeta.code}
                      </span>
                      <div className="text-[11px] text-slate-500 mt-1 truncate max-w-[125px]">
                        {tender.portalName}
                      </div>
                    </td>

                    {/* Tender ID & Authority */}
                    <td className="py-3.5 px-3 align-top">
                      <div className="font-mono text-[11px] font-medium text-slate-800 break-all">
                        {tender.tenderNumber}
                      </div>
                      {tender.referenceNumber && <div className="text-[11px] text-slate-500 break-words">Ref: {tender.referenceNumber}</div>}
                      <div
                        className="text-xs font-semibold text-slate-700 mt-0.5 truncate max-w-[195px]"
                        title={tender.authority}
                      >
                        {tender.authority}
                      </div>
                    </td>

                    {/* Project Title & District */}
                    <td className="py-3.5 px-3 align-top">
                      <div className="text-[13px] font-semibold text-slate-900 group-hover:text-indigo-700 transition-colors leading-snug line-clamp-2">
                        {tender.title}
                      </div>
                      <div className="mt-1 flex items-center flex-wrap gap-1.5 text-[11px] text-slate-500">
                        <span className="font-medium text-slate-700">
                          {tender.district}, {tender.locationState}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{tender.category}</span>
                        <span aria-hidden="true">·</span>
                        <span>{tender.completionPeriodMonths ? `${tender.completionPeriodMonths}m duration` : 'Duration not available'}</span>
                        <span aria-hidden="true">·</span>
                        <a
                          href={
                            /^https?:\/\//i.test(tender.verifyUrl || tender.portalUrl)
                              ? tender.verifyUrl || tender.portalUrl
                              : '#'
                          }
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="inline-flex items-center gap-1 font-semibold text-emerald-700 hover:text-emerald-900 hover:underline whitespace-nowrap"
                        >
                          <span>Verify on Govt Portal</span>
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      </div>
                    </td>

                    {/* Estimated Value */}
                    <td className="py-3.5 px-3 align-top text-right">
                      <div className="font-mono font-semibold text-[13px] text-slate-900 tabular-nums whitespace-nowrap">
                        {formatCr(tender.estimatedValueCr)}
                      </div>
                      <div className="font-mono text-[11px] text-slate-400 tabular-nums mt-0.5 whitespace-nowrap">
                        {tender.sourceMode === 'live_html' ? (tender.detailStatus === 'verified' ? 'Detail verified' : 'Homepage listing') : `Estimated EMD ₹${(tender.estimatedValueCr * 1.5).toFixed(1)}L`}
                      </div>
                    </td>

                    {/* Eligibility Tag */}
                    <td className="py-3.5 px-3 align-top">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold tracking-wide whitespace-nowrap ${eligibilityMeta.badgeClass}`}
                      >
                        {eligibilityMeta.label}
                      </span>
                      <div className="text-[11px] text-slate-500 mt-1 leading-tight">
                        {eligibilityMeta.helper}
                      </div>
                    </td>

                    {/* Closing Countdown */}
                    <td className="py-3.5 px-3 align-top">
                      <div
                        className={`font-mono font-semibold text-xs tabular-nums whitespace-nowrap ${
                          isUrgent ? 'text-amber-700' : 'text-slate-800'
                        }`}
                      >
                        {tender.daysRemaining}d left
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5 whitespace-nowrap tabular-nums">
                        {formatDateShort(tender.closingDate)}
                      </div>
                    </td>

                    {/* Action Buttons */}
                    <td
                      className="py-3.5 pl-3 pr-5 align-top text-right"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="inline-flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => onToggleShortlist(tender.id)}
                          aria-label={
                            isShortlisted ? 'Remove from shortlist' : 'Shortlist tender'
                          }
                          title={isShortlisted ? 'Shortlisted' : 'Shortlist tender'}
                          className={`p-1.5 rounded-lg border transition-colors cursor-pointer ${
                            isShortlisted
                              ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                              : 'bg-white border-slate-200 text-slate-400 hover:text-slate-700 hover:border-slate-300'
                          }`}
                        >
                          <Bookmark
                            className={`h-3.5 w-3.5 ${isShortlisted ? 'fill-emerald-600' : ''}`}
                          />
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenTender(tender, 'AI_SUMMARY')}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer shadow-xs"
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                          <span>Analyze &amp; Bid</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
