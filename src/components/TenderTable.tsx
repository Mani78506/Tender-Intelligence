import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, ArrowUpDown, Bookmark, CalendarClock, CheckCircle2, Download, ExternalLink, History, Loader2, LogIn, Plus, RefreshCw, SearchX, ShieldCheck, TrainFront, X } from 'lucide-react';
import type { NitSummary } from '../types/nit';
import type { PqFilter, PqMatch } from '../utils/pqMatch';
import { isAssistedActive, type AssistedStatus } from '../types/ireps';
import { Dropdown, type DropdownOption } from './Dropdown';
import type { DrawerTab, Tender } from '../types/tender';
import {
  cleanTenderText,
  formatClosingParts,
  formatTenderAmount,
  getCountdownMeta,
  hasPublishedValue,
  getJurisdictionMeta,
  portalLinkHelp,
} from '../utils/formatters';

export type SortOption = 'BEST_MATCH' | 'NEWEST' | 'MATCH_DESC' | 'CLOSING_ASC' | 'VALUE_DESC' | 'VALUE_ASC';

const SORT_OPTIONS: DropdownOption<SortOption>[] = [
  { value: 'BEST_MATCH', label: 'Best match', hint: 'Exact ID first, then closest text match' },
  { value: 'NEWEST', label: 'Newest first', short: 'Newest', hint: 'Latest bid start / published date' },
  { value: 'CLOSING_ASC', label: 'Closing soonest', short: 'Closing soon', hint: 'Fewest days left first' },
  { value: 'MATCH_DESC', label: 'Best PCMR fit', short: 'PCMR fit', hint: 'UGD, water, drains & buildings first' },
  { value: 'VALUE_DESC', label: 'Amount: high to low', short: 'Amount ↓', hint: 'Refer NIT tenders last', divider: true },
  { value: 'VALUE_ASC', label: 'Amount: low to high', short: 'Amount ↑', hint: 'Refer NIT tenders last' },
];

interface TenderTableProps {
  title: string;
  totalCount: number;
  tenders: Tender[];
  loading: boolean;
  sortBy: SortOption;
  onSortChange: (value: SortOption) => void;
  isSearching: boolean;
  hasActiveFilters: boolean;
  onResetFilters: () => void;
  onExportCsv: () => void;
  shortlistedIds: Set<string>;
  onToggleShortlist: (id: string) => void;
  onOpenTender: (tender: Tender, tab?: DrawerTab) => void;
  selectedTenderId: string | null;
  /** Normalised search words to highlight. */
  highlight: string[];
  /** Changes whenever the result set changes (resets scroll + render window). */
  resultKey: string;
  /** A newer feed is waiting (auto-refresh) — shown as a banner, applied on click. */
  pendingUpdate: { added: number; revised: number; removed: number } | null;
  onApplyUpdate: () => void;
  /** IREPS filter active → show railway tools + guidance. */
  irepsMode: boolean;
  /** Admin: may sync IREPS and add entries. Clients only browse. */
  canManage: boolean;
  onAddIreps: () => void;
  assisted: AssistedStatus | null;
  onAssistedSync: () => void;
  onAssistedCancel: () => void;
  onAssistedDismiss: () => void;
  /** PQ verdict per tender (NIT reading × PCMR company data). */
  pqMatches: Map<string, PqMatch>;
  /** Tenders whose NIT has been read. */
  nitRead: Map<string, NitSummary>;
  pqFilter: PqFilter;
  pqCounts: Record<Exclude<PqFilter, 'ALL'>, number>;
  onPqFilterChange: (value: PqFilter) => void;
  /** PCMR turnover or certificates are on file (otherwise verdicts cannot be worked out). */
  companyReady: boolean;
}

const STATE_PILL: Record<Tender['jurisdiction'], string> = {
  TS: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  AP: 'bg-sky-50 text-sky-700 ring-sky-200',
  CENTRAL: 'bg-indigo-50 text-indigo-700 ring-indigo-200',
  IREPS: 'bg-indigo-600 text-white ring-indigo-700',
  STATE: 'bg-amber-50 text-amber-800 ring-amber-200',
  GEM: 'bg-orange-50 text-orange-800 ring-orange-200',
};

const PAGE = 60;

const TH = 'sticky top-0 z-10 bg-slate-50 py-2 px-3 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-slate-500 border-b border-slate-200';

export function TenderTable({
  title, totalCount, tenders, loading, sortBy, onSortChange, isSearching, onExportCsv, shortlistedIds, onToggleShortlist,
  onOpenTender, selectedTenderId, hasActiveFilters, onResetFilters, highlight, resultKey, pendingUpdate, onApplyUpdate, irepsMode, canManage, onAddIreps, assisted, onAssistedSync, onAssistedCancel, onAssistedDismiss,
  pqMatches, nitRead, pqFilter, pqCounts, onPqFilterChange, companyReady,
}: TenderTableProps) {
  // Incremental rendering: only PAGE rows at first, more as the sentinel scrolls into view.
  const [limit, setLimit] = useState(PAGE);
  const scrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLTableRowElement>(null);

  useEffect(() => {
    setLimit(PAGE);
    scrollRef.current?.scrollTo({ top: 0 });
  }, [resultKey]);

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) setLimit((l) => Math.min(l + PAGE * 2, tenders.length));
      },
      { root: scrollRef.current, rootMargin: '600px 0px' }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [tenders.length, limit]);

  const visible = tenders.length > limit ? tenders.slice(0, limit) : tenders;

  return (
    <section className="flex h-full min-h-0 flex-col overflow-hidden rounded-lg border border-slate-200 bg-white">
      {/* Register strip */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-slate-200 px-3">
        <div className="flex min-w-0 items-baseline gap-2">
          <h1 className="truncate text-[13px] font-semibold text-slate-900">{title}</h1>
          <span className="font-mono text-[11px] tabular-nums text-slate-400">
            {loading ? '—' : `${tenders.length.toLocaleString('en-IN')}${tenders.length !== totalCount ? ` of ${totalCount.toLocaleString('en-IN')}` : ''}`}
          </span>
          {hasActiveFilters && (
            <button type="button" onClick={onResetFilters} className="text-[11px] font-medium text-indigo-600 hover:text-indigo-800">
              Clear filters
            </button>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {irepsMode && canManage && (
            <>
              <button
                type="button"
                onClick={onAssistedSync}
                disabled={isAssistedActive(assisted)}
                title="Log in to IREPS here (CAPTCHA + OTP on your phone); every railway tender in India is then collected automatically"
                className="inline-flex h-7 items-center gap-1 rounded-md bg-indigo-600 px-2.5 text-[12px] font-semibold text-white hover:bg-indigo-700 disabled:opacity-60"
              >
                {isAssistedActive(assisted) ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <LogIn className="h-3.5 w-3.5" />}
                Sync IREPS
              </button>
              <button
                type="button"
                onClick={onAddIreps}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-indigo-200 bg-white px-2.5 text-[12px] font-semibold text-indigo-700 hover:bg-indigo-50"
              >
                <Plus className="h-3.5 w-3.5" /> Add IREPS tender
              </button>
            </>
          )}
          {(pqCounts.NIT_READ > 0 || pqFilter !== 'ALL') && (
            <Dropdown
              label="PQ eligibility"
              prefix="PQ:"
              icon={ShieldCheck}
              size="sm"
              align="right"
              menuWidth={270}
              value={pqFilter}
              options={[
                { value: 'ALL', label: 'All tenders', short: 'All' },
                { value: 'ELIGIBLE', label: 'PCMR qualifies', short: 'Qualifies', hint: 'Every NIT criterion met by PCMR', count: pqCounts.ELIGIBLE },
                { value: 'SHORT', label: 'Short on a criterion', short: 'Short', hint: 'Turnover, similar work, capacity or quantities short — JV?', count: pqCounts.SHORT },
                { value: 'CHECK', label: 'Needs a check', short: 'Check', hint: companyReady ? 'Nothing short; tender value or company data missing' : 'Add PCMR turnover + certificates in Company', count: pqCounts.CHECK },
                { value: 'NIT_READ', label: 'NIT read', short: 'NIT read', hint: 'Requirements already read from the tender documents', count: pqCounts.NIT_READ, divider: true },
              ]}
              onChange={onPqFilterChange}
            />
          )}
          <Dropdown
            label="Sort tenders"
            prefix="Sort:"
            icon={ArrowUpDown}
            size="sm"
            align="right"
            menuWidth={240}
            value={sortBy}
            options={isSearching ? SORT_OPTIONS : SORT_OPTIONS.filter((o) => o.value !== 'BEST_MATCH')}
            onChange={onSortChange}
          />
          <button
            type="button"
            onClick={onExportCsv}
            disabled={!tenders.length}
            title="Export visible tenders to CSV"
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 text-[12px] font-medium text-slate-600 hover:border-slate-300 hover:bg-slate-50 disabled:opacity-40"
          >
            <Download className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">CSV</span>
          </button>
        </div>
      </div>

      {irepsMode && assisted && assisted.state !== 'idle' && (
        <AssistedBanner status={assisted} onCancel={onAssistedCancel} onDismiss={onAssistedDismiss} />
      )}

      {pendingUpdate && (
        <button
          type="button"
          onClick={onApplyUpdate}
          className="flex shrink-0 items-center justify-center gap-2 border-b border-indigo-200 bg-indigo-50 px-3 py-1.5 text-[12px] font-medium text-indigo-800 transition-colors hover:bg-indigo-100"
        >
          <span className="relative flex h-2 w-2">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-indigo-400 opacity-60" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-indigo-500" />
          </span>
          Portals updated:
          {[
            pendingUpdate.added && `${pendingUpdate.added} new`,
            pendingUpdate.revised && `${pendingUpdate.revised} date revised`,
            pendingUpdate.removed && `${pendingUpdate.removed} closed / withdrawn`,
          ]
            .filter(Boolean)
            .join(' · ')}
          <span className="inline-flex items-center gap-1 rounded bg-indigo-600 px-2 py-0.5 text-[11px] font-semibold text-white">
            <RefreshCw className="h-3 w-3" /> Show updates
          </span>
        </button>
      )}

      {/* Scroll region with sticky header */}
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto [scrollbar-width:thin]">
        <table className="w-full min-w-[1140px] table-fixed border-separate border-spacing-0 text-left">
          <colgroup>
            <col className="w-36" />
            <col className="min-w-[380px]" />
            <col className="w-56" />
            <col className="w-32" />
            <col className="w-36" />
            <col className="w-28" />
          </colgroup>
          <thead>
            <tr>
              <th scope="col" className={TH}>Tender ID</th>
              <th scope="col" className={TH}>Tender Name</th>
              <th scope="col" className={TH}>Department</th>
              <th scope="col" className={`${TH} text-right`}>Amount</th>
              <th scope="col" className={TH}>Closing Date</th>
              <th scope="col" className={`${TH} text-right`}>Action</th>
            </tr>
          </thead>
          <tbody className="text-[12.5px] tabular-nums">
            {loading ? (
              Array.from({ length: 12 }).map((_, i) => <SkeletonRow key={i} />)
            ) : tenders.length === 0 && irepsMode ? (
              <tr>
                <td colSpan={6} className="px-3 py-14 text-center">
                  <span className="mx-auto grid h-10 w-10 place-items-center rounded-lg bg-indigo-50 text-indigo-600">
                    <TrainFront className="h-5 w-5" />
                  </span>
                  <div className="mt-3 text-[14px] font-semibold text-slate-900">No railway tenders yet</div>
                  {canManage ? (
                    <>
                      <p className="mx-auto mt-1 max-w-md text-[12.5px] leading-relaxed text-slate-500">
                        IREPS shows tenders only after a login with CAPTCHA and an OTP to your phone. Sync once and every open railway tender in India is collected; clients then see them here.
                      </p>
                      <div className="mt-4 flex items-center justify-center gap-2">
                        <button type="button" onClick={onAssistedSync} className="inline-flex h-8 items-center gap-1 rounded-md bg-indigo-600 px-3 text-[12.5px] font-semibold text-white hover:bg-indigo-700">
                          <LogIn className="h-3.5 w-3.5" /> Sync IREPS
                        </button>
                        <button type="button" onClick={onAddIreps} className="inline-flex h-8 items-center gap-1 rounded-md border border-indigo-200 bg-white px-3 text-[12.5px] font-semibold text-indigo-700 hover:bg-indigo-50">
                          <Plus className="h-3.5 w-3.5" /> Add one tender
                        </button>
                      </div>
                    </>
                  ) : (
                    <p className="mx-auto mt-1 max-w-md text-[12.5px] leading-relaxed text-slate-500">
                      Indian Railways tenders from every zone appear here after the PCMR team&apos;s daily update.{' '}
                      <a href="https://www.ireps.gov.in/" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 font-medium text-indigo-600 hover:underline">
                        IREPS <ExternalLink className="h-3 w-3" />
                      </a>
                    </p>
                  )}
                </td>
              </tr>
            ) : tenders.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-3 py-16 text-center">
                  <SearchX className="mx-auto h-6 w-6 text-slate-300" />
                  <div className="mt-2 text-[13px] font-medium text-slate-700">No tenders match the current filters</div>
                  {hasActiveFilters && (
                    <button type="button" onClick={onResetFilters} className="mt-2 text-[12px] font-medium text-indigo-600 hover:underline">
                      Clear all filters
                    </button>
                  )}
                </td>
              </tr>
            ) : (
              <>
                {visible.map((tender) => (
                  <TenderRow
                    key={tender.id}
                    tender={tender}
                    selected={selectedTenderId === tender.id}
                    shortlisted={shortlistedIds.has(tender.id)}
                    onOpen={onOpenTender}
                    onToggleShortlist={onToggleShortlist}
                    highlight={highlight}
                    pq={pqMatches.get(tender.id)}
                    nitRead={nitRead.has(tender.id)}
                    companyReady={companyReady}
                  />
                ))}
                {visible.length < tenders.length && (
                  <tr ref={sentinelRef}>
                    <td colSpan={6} className="px-3 py-3 text-center text-[11px] text-slate-400">
                      Loading more… {visible.length.toLocaleString('en-IN')} of {tenders.length.toLocaleString('en-IN')}
                    </td>
                  </tr>
                )}
              </>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const TD = 'py-2.5 px-3 align-top border-b border-slate-200/70';

const PQ_BADGE: Record<PqMatch['status'], string> = {
  eligible: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  short: 'bg-red-50 text-red-700 ring-red-200',
  check: 'bg-amber-50 text-amber-800 ring-amber-200',
};

const TenderRow = memo(function TenderRow({
  tender, selected, shortlisted, onOpen, onToggleShortlist, highlight, pq, nitRead, companyReady,
}: {
  highlight: string[];
  pq: PqMatch | undefined;
  nitRead: boolean;
  companyReady: boolean;
  tender: Tender;
  selected: boolean;
  shortlisted: boolean;
  onOpen: (tender: Tender, tab?: DrawerTab) => void;
  onToggleShortlist: (id: string) => void;
}) {
  const rawUrl = tender.verifyUrl || tender.portalUrl;
  const url = /^https?:\/\//i.test(rawUrl) ? rawUrl : undefined;
  const name = cleanTenderText(tender.title) || 'Untitled tender — refer NIT';
  const dept = cleanTenderText(tender.authority) || tender.portalName;
  const ref = cleanTenderText(tender.referenceNumber);
  const closing = formatClosingParts(tender.closingDate);
  const countdown = getCountdownMeta(tender.daysRemaining);
  const amount = formatTenderAmount(tender.estimatedValueCr);
  const stateCode = getJurisdictionMeta(tender.jurisdiction, tender.locationState).code;

  return (
    <tr
      onClick={() => onOpen(tender, 'PQ')}
      className={`group cursor-pointer transition-colors ${selected ? 'bg-indigo-50/70' : 'hover:bg-slate-50'}`}
    >
      <td className={TD}>
        <div className="flex min-w-0 items-center gap-1.5">
          {/* NIC IDs like 2026_TNRD_123456_1 are long: wrap at underscores instead of cutting them off */}
          <span
            className={`font-mono font-semibold text-slate-900 ${tender.tenderNumber.length > 12 ? 'break-all text-[11px] leading-tight' : 'truncate text-[12px]'}`}
            title={tender.tenderNumber}
          >
            <Highlight text={tender.tenderNumber} words={highlight} />
          </span>
        </div>
        <div className="mt-1 flex min-w-0 items-center gap-1.5">
          <span className={`shrink-0 rounded px-1 py-px text-[9.5px] font-bold tracking-wide ring-1 ring-inset ${STATE_PILL[tender.jurisdiction]}`}>
            {stateCode}
          </span>
          {tender.isNew && (
            <span title={tender.firstSeenAt ? `First seen ${new Date(tender.firstSeenAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}` : 'New'} className="shrink-0 rounded bg-sky-600 px-1 py-px text-[9.5px] font-bold tracking-wide text-white">
              NEW
            </span>
          )}
          {tender.staleSince && (
            <span title={`Portal did not respond in the latest sync — shown from the sync of ${new Date(tender.staleSince).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}`} className="shrink-0 text-slate-400">
              <History className="h-3 w-3" />
            </span>
          )}
          {ref && (
            <span className="truncate font-mono text-[10.5px] text-slate-400" title={ref}>
              <Highlight text={ref} words={highlight} />
            </span>
          )}
        </div>
      </td>
      <td className={TD}>
        <div className="line-clamp-2 font-medium leading-[1.4] text-slate-900" title={name}>
          <Highlight text={name} words={highlight} />
          {url && (
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => {
                e.stopPropagation();
                portalLinkHelp(tender).onOpen?.();
              }}
              title={portalLinkHelp(tender).title}
              className="ml-1.5 inline-flex items-center gap-0.5 whitespace-nowrap align-baseline text-[11px] font-medium text-indigo-600 hover:text-indigo-800 hover:underline"
            >
              Portal
              <ExternalLink className="h-2.5 w-2.5" />
            </a>
          )}
        </div>
      </td>
      <td className={TD}>
        <div className="line-clamp-2 leading-[1.4] text-slate-600" title={dept}>
          <Highlight text={dept} words={highlight} />
        </div>
        {tender.railwayDivision && <div className="mt-0.5 truncate text-[10.5px] text-indigo-600">{tender.railwayDivision}</div>}
      </td>
      <td className={`${TD} text-right`}>
        <div className={`whitespace-nowrap font-mono text-[12px] ${amount === 'Refer NIT' ? 'text-slate-400' : 'font-semibold text-slate-900'}`}>
          {amount}
        </div>
        {pq && companyReady ? (
          <span
            title={['PQ check from the NIT (indicative — open for details):', ...pq.lines].join(String.fromCharCode(10))}
            className={`mt-1 inline-block max-w-full truncate rounded px-1.5 py-px text-[10px] font-semibold ring-1 ring-inset ${PQ_BADGE[pq.status]}`}
          >
            {pq.label}
          </span>
        ) : nitRead ? (
          <span
            title={companyReady ? 'NIT read — open the tender for its requirements' : "NIT requirements read. Add PCMR's turnover and completion certificates (Company) to see whether PCMR qualifies."}
            className="mt-1 inline-block rounded bg-slate-50 px-1.5 py-px text-[10px] font-semibold text-slate-600 ring-1 ring-inset ring-slate-200"
          >
            NIT read
          </span>
        ) : null}
        {!nitRead && hasPublishedValue(tender.estimatedValueCr) && tender.eligibility === 'DIRECT_ELIGIBLE' && (
          <span title="Within PCMR direct turnover band (indicative)" className="mt-1 inline-block rounded bg-emerald-50 px-1.5 py-px text-[10px] font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-200">
            Eligible
          </span>
        )}
        {!nitRead && hasPublishedValue(tender.estimatedValueCr) && tender.eligibility === 'JV_RECOMMENDED' && (
          <span title="Above direct band — JV partner recommended (indicative)" className="mt-1 inline-block rounded bg-amber-50 px-1.5 py-px text-[10px] font-semibold text-amber-800 ring-1 ring-inset ring-amber-200">
            JV
          </span>
        )}
      </td>
      <td className={TD}>
        <div className="whitespace-nowrap font-medium text-slate-800">{closing.date}</div>
        <div className="mt-1 flex items-center gap-1.5">
          <span className={`rounded px-1.5 py-px text-[10px] font-semibold ${countdown.className}`}>{countdown.label}</span>
          {closing.time && <span className="font-mono text-[10px] text-slate-400">{closing.time}</span>}
          {tender.dateRevised && (
            <span
              title={tender.previousClosingDate ? `Closing date revised (corrigendum). Was ${formatClosingParts(tender.previousClosingDate).date} ${formatClosingParts(tender.previousClosingDate).time}` : 'Closing date revised'}
              className="inline-flex items-center gap-0.5 rounded bg-violet-50 px-1 py-px text-[9.5px] font-semibold text-violet-700 ring-1 ring-inset ring-violet-200"
            >
              <CalendarClock className="h-2.5 w-2.5" /> Revised
            </span>
          )}
        </div>
      </td>
      <td className={`${TD} text-right`} onClick={(e) => e.stopPropagation()}>
        <div className="inline-flex items-center gap-1">
          <button
            type="button"
            aria-label={shortlisted ? 'Remove from shortlist' : 'Shortlist tender'}
            aria-pressed={shortlisted}
            title={shortlisted ? 'Shortlisted' : 'Shortlist'}
            onClick={() => onToggleShortlist(tender.id)}
            className={`grid h-6 w-6 place-items-center rounded transition-colors hover:bg-slate-100 ${
              shortlisted ? 'text-indigo-600' : 'text-slate-300 group-hover:text-slate-500'
            }`}
          >
            <Bookmark className={`h-3.5 w-3.5 ${shortlisted ? 'fill-indigo-600' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => onOpen(tender, 'PQ')}
            className="h-6 rounded bg-slate-900 px-2 text-[11px] font-semibold text-white hover:bg-indigo-600 transition-colors"
          >
            Analyze
          </button>
        </div>
      </td>
    </tr>
  );
});

function SkeletonRow() {
  return (
    <tr>
      {[60, 90, 70, 50, 55, 40].map((w, i) => (
        <td key={i} className={TD}>
          <div className="h-3 animate-pulse rounded bg-slate-100" style={{ width: `${w}%`, marginLeft: i === 3 || i === 5 ? 'auto' : undefined }} />
          <div className="mt-2 h-2.5 animate-pulse rounded bg-slate-100/70" style={{ width: `${w * 0.6}%`, marginLeft: i === 3 || i === 5 ? 'auto' : undefined }} />
        </td>
      ))}
    </tr>
  );
}

const escapeRe = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Highlights search words inside display text (case-insensitive). */
function Highlight({ text, words }: { text: string; words: string[] }): ReactNode {
  if (!words.length || !text) return text;
  const re = new RegExp(`(${words.map(escapeRe).sort((a, b) => b.length - a.length).join('|')})`, 'gi');
  const parts = text.split(re);
  if (parts.length === 1) return text;
  return parts.map((part, i) =>
    i % 2 === 1 ? (
      <mark key={i} className="rounded-[2px] bg-amber-100 px-px text-inherit">
        {part}
      </mark>
    ) : (
      part
    )
  );
}

function AssistedBanner({ status, onCancel, onDismiss }: { status: AssistedStatus; onCancel: () => void; onDismiss: () => void }) {
  const active = isAssistedActive(status);
  const tone =
    status.state === 'done'
      ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
      : status.state === 'error'
        ? 'border-amber-200 bg-amber-50 text-amber-900'
        : status.state === 'cancelled'
          ? 'border-slate-200 bg-slate-50 text-slate-700'
          : 'border-indigo-200 bg-indigo-50 text-indigo-900';
  const Icon = active ? Loader2 : status.state === 'done' ? CheckCircle2 : status.state === 'error' ? AlertTriangle : X;
  const deadline = status.loginDeadline ? Math.max(0, Math.round((Date.parse(status.loginDeadline) - Date.now()) / 1000)) : null;
  return (
    <div role="status" aria-live="polite" className={`flex shrink-0 items-start gap-2.5 border-b px-3 py-2.5 text-[12.5px] ${tone}`}>
      <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${active ? 'animate-spin' : ''}`} />
      <div className="min-w-0 flex-1">
        {status.state === 'starting' || status.state === 'waiting_login' ? (
          <>
            <div className="font-semibold">A browser window has opened on your screen — please complete the IREPS CAPTCHA &amp; OTP login and open Search E-Tenders.</div>
            <div className="mt-0.5 text-[11.5px] opacity-80">
              Choose Works and filter South Central Railway / East Coast Railway, then run the search. Your tenders will import automatically
              {deadline !== null && status.captured === 0 ? ` · waiting ${deadline}s for a results table` : ''}.
            </div>
          </>
        ) : (
          <div className="font-medium">{status.message}</div>
        )}
        {status.state === 'capturing' && <div className="mt-0.5 text-[11.5px] opacity-80">Open more result pages to add them; the window closes 30 s after the last new tender, or close it yourself to finish.</div>}
      </div>
      {active ? (
        <button type="button" onClick={onCancel} className="shrink-0 rounded px-2 py-0.5 text-[11.5px] font-medium hover:bg-black/5">
          Cancel
        </button>
      ) : (
        <button type="button" onClick={onDismiss} aria-label="Dismiss" className="shrink-0 rounded p-0.5 hover:bg-black/5">
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}
