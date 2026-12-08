import { useMemo, useState } from 'react';
import {
  Bookmark,
  CheckCircle2,
  ExternalLink,
  Mail,
  MessageSquare,
  Search,
  Send,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  RfqDispatchRecord,
  Tender,
  TenderCategory,
  Vendor,
} from '../types/tender';
import {
  formatCr,
  formatDateShort,
  formatSyncTime,
  getEligibilityMeta,
  getJurisdictionMeta,
} from '../utils/formatters';

interface ShortlistedViewProps {
  tenders: Tender[];
  onOpenTender: (tender: Tender, tab?: 'AI_SUMMARY' | 'VENDOR_RFQ') => void;
  onRemoveShortlist: (tenderId: string) => void;
  onBackToIntelligence: () => void;
}

export function ShortlistedView({
  tenders,
  onOpenTender,
  onRemoveShortlist,
  onBackToIntelligence,
}: ShortlistedViewProps) {
  const totalValueCr = tenders.reduce((acc, t) => acc + t.estimatedValueCr, 0);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 tracking-tight">
            Shortlisted Bids Pipeline
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Tenders marked for pre-bid site inspection, EMD preparation, and vendor quotation lock-in.
          </p>
        </div>
        <div className="text-right">
          <div className="text-[11px] text-slate-500">Shortlisted Value</div>
          <div className="font-mono text-lg font-bold text-slate-900 tabular-nums">
            {formatCr(totalValueCr)}
          </div>
        </div>
      </div>

      {tenders.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-12 text-center">
          <Bookmark className="h-8 w-8 text-slate-300 mx-auto" />
          <h2 className="mt-3 text-sm font-bold text-slate-900">
            No tenders shortlisted yet
          </h2>
          <p className="mt-1 text-xs text-slate-500 max-w-md mx-auto">
            Bookmark high-match tenders from the Tender Intelligence table to track EMD commitments and vendor quotes here.
          </p>
          <button
            type="button"
            onClick={onBackToIntelligence}
            className="mt-4 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 transition-colors cursor-pointer"
          >
            Browse Open Tenders
          </button>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="divide-y divide-slate-100">
            {tenders.map((tender) => {
              const jMeta = getJurisdictionMeta(tender.jurisdiction, tender.locationState);
              const eMeta = getEligibilityMeta(tender.eligibility);
              return (
                <div
                  key={tender.id}
                  className="p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4 hover:bg-slate-50/70 transition-colors"
                >
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex items-center flex-wrap gap-2 text-xs">
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-bold font-mono ${jMeta.badgeClass}`}
                      >
                        {jMeta.code}
                      </span>
                      <span className="font-mono text-slate-600">
                        {tender.tenderNumber}
                      </span>
                      <span className="text-slate-300" aria-hidden="true">·</span>
                      <span className="font-semibold text-slate-700">
                        {tender.authorityShort}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-bold ${eMeta.badgeClass}`}
                      >
                        {eMeta.label}
                      </span>
                    </div>
                    <h3 className="text-sm font-bold text-slate-900 leading-snug">
                      {tender.title}
                    </h3>
                    <div className="flex items-center flex-wrap gap-2 text-xs text-slate-500 tabular-nums">
                      <span>
                        {tender.district}, {tender.locationState}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono font-semibold text-slate-900">
                        {formatCr(tender.estimatedValueCr)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="text-emerald-700 font-semibold font-mono">
                        {tender.matchScoreAvailable === false ? 'Match unavailable' : `${tender.matchScore}% Match`}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        Closes {formatDateShort(tender.closingDate)} ({tender.daysRemaining}d left)
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center flex-wrap gap-2 shrink-0">
                    <a
                      href={
                        /^https?:\/\//i.test(tender.verifyUrl || tender.portalUrl)
                          ? tender.verifyUrl || tender.portalUrl
                          : '#'
                      }
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 transition-colors whitespace-nowrap"
                    >
                      <span>Verify on Govt Portal</span>
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                    <button
                      type="button"
                      onClick={() => onOpenTender(tender, 'AI_SUMMARY')}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 transition-colors whitespace-nowrap cursor-pointer"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      <span>AI Analysis</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenTender(tender, 'VENDOR_RFQ')}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap cursor-pointer"
                    >
                      <Send className="h-3.5 w-3.5" />
                      <span>Vendor RFQ</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemoveShortlist(tender.id)}
                      aria-label="Remove from shortlist"
                      className="p-2 rounded-lg border border-slate-200 text-slate-400 hover:text-red-600 hover:border-red-200 transition-colors cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

interface VendorsDirectoryViewProps {
  vendors: Vendor[];
  tenders: Tender[];
  onOpenTenderRfq: (tender: Tender) => void;
}

export function VendorsDirectoryView({
  vendors,
  tenders,
  onOpenTenderRfq,
}: VendorsDirectoryViewProps) {
  const [stateFilter, setStateFilter] = useState<'ALL' | 'Telangana' | 'Andhra Pradesh'>('ALL');
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | TenderCategory>('ALL');
  const [query, setQuery] = useState('');

  const filteredVendors = useMemo(() => {
    const q = query.trim().toLowerCase();
    return vendors.filter((v) => {
      if (stateFilter !== 'ALL' && v.state !== stateFilter) return false;
      if (categoryFilter !== 'ALL' && !v.categories.includes(categoryFilter)) return false;
      if (
        q &&
        !`${v.name} ${v.district} ${v.cityHub} ${v.specialties.join(' ')} ${v.gstin}`
          .toLowerCase()
          .includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [vendors, stateFilter, categoryFilter, query]);

  const handleQuickRfqForVendor = (vendor: Vendor) => {
    const matchingTender =
      tenders.find(
        (t) =>
          t.locationState === vendor.state &&
          t.district.toLowerCase() === vendor.district.toLowerCase()
      ) ??
      tenders.find((t) => t.locationState === vendor.state) ??
      tenders[0];
    if (matchingTender) {
      onOpenTenderRfq(matchingTender);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 tracking-tight">
            Empaneled TS &amp; AP Pre-Bid Vendor Directory
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Verified bulk material, RMC, TMT steel, RCC/DI pipe, and interior subcontractors across Hyderabad and Visakhapatnam corridors.
          </p>
        </div>

        <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-100 border border-slate-200/80">
          {(['ALL', 'Telangana', 'Andhra Pradesh'] as const).map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStateFilter(st)}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                stateFilter === st
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {st === 'ALL' ? 'All States (14)' : st}
            </button>
          ))}
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-4 py-3 bg-slate-50/70 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="relative w-full sm:w-72">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search material, vendor, district, GSTIN..."
              className="w-full rounded-lg border border-slate-200 bg-white pl-8 pr-3 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/15"
            />
          </div>
          <select
            aria-label="Filter vendors by category"
            value={categoryFilter}
            onChange={(e) =>
              setCategoryFilter(e.target.value as 'ALL' | TenderCategory)
            }
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 cursor-pointer"
          >
            <option value="ALL">All Material Trades</option>
            <option value="Water & UGD">Water &amp; UGD</option>
            <option value="Drains & Roads">Drains &amp; Roads</option>
            <option value="Buildings & Interiors">Buildings &amp; Interiors</option>
          </select>
        </div>

        <div className="divide-y divide-slate-100">
          {filteredVendors.map((vendor) => (
            <div
              key={vendor.id}
              className="p-4 sm:px-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-slate-50/60 transition-colors"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex items-center flex-wrap gap-2">
                  <span className="text-sm font-bold text-slate-900">{vendor.name}</span>
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-bold font-mono ${
                      vendor.state === 'Telangana'
                        ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                        : 'bg-sky-50 text-sky-800 border border-sky-200'
                    }`}
                  >
                    {vendor.state === 'Telangana' ? 'TS' : 'AP'} · {vendor.district}
                  </span>
                  <span className="text-[11px] text-slate-500">
                    {vendor.empanelmentTier}
                  </span>
                </div>
                <div className="text-xs text-slate-600">
                  {vendor.specialties.join(' · ')}
                </div>
                <div className="flex items-center flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-slate-500 font-mono">
                  <span>{vendor.cityHub}</span>
                  <span aria-hidden="true">·</span>
                  <span>GSTIN: {vendor.gstin}</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {vendor.contactPerson} ({vendor.phone})
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>Lead: {vendor.avgLeadTimeDays}d</span>
                </div>
              </div>

              <button
                type="button"
                onClick={() => handleQuickRfqForVendor(vendor)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-900 hover:text-white hover:border-slate-900 transition-colors whitespace-nowrap shrink-0 cursor-pointer self-start lg:self-center"
              >
                <Send className="h-3.5 w-3.5" />
                <span>Request Regional Quote</span>
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

interface RfqLogViewProps {
  history: RfqDispatchRecord[];
  onBackToIntelligence: () => void;
}

export function RfqLogView({ history, onBackToIntelligence }: RfqLogViewProps) {
  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-bold text-slate-900 tracking-tight">
          Pre-Bid RFQ Dispatch Log
        </h1>
        <p className="text-xs text-slate-500 mt-1">
          Session record of simulated WhatsApp Business and Email rate inquiries sent to empaneled Telangana &amp; Andhra Pradesh suppliers.
        </p>
      </div>

      {history.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-12 text-center">
          <Send className="h-8 w-8 text-slate-300 mx-auto" />
          <h2 className="mt-3 text-sm font-bold text-slate-900">
            No pre-bid RFQs dispatched yet
          </h2>
          <p className="mt-1 text-xs text-slate-500 max-w-md mx-auto">
            Click &ldquo;Analyze &amp; Bid&rdquo; on any tender, switch to the State-Matched Vendor RFQ tab, and send a rate inquiry to see it logged here.
          </p>
          <button
            type="button"
            onClick={onBackToIntelligence}
            className="mt-4 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 transition-colors cursor-pointer"
          >
            Open Tender Intelligence
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {history.map((record) => (
            <div
              key={record.id}
              className="bg-white border border-slate-200 rounded-xl p-5 space-y-3"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex items-center flex-wrap gap-2 text-xs">
                    <span className="font-mono font-bold text-emerald-700">
                      {record.id}
                    </span>
                    <span className="text-slate-300" aria-hidden="true">·</span>
                    <span className="font-mono text-slate-600">
                      {record.tenderNumber}
                    </span>
                    <span className="text-slate-300" aria-hidden="true">·</span>
                    <span className="text-slate-600">
                      {record.district}, {record.state}
                    </span>
                  </div>
                  <h3 className="mt-1 text-sm font-bold text-slate-900">
                    {record.tenderTitle}
                  </h3>
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    {record.status}
                  </span>
                  <span className="text-slate-300" aria-hidden="true">·</span>
                  <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                    {formatSyncTime(record.dispatchedAt)}
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                <span className="inline-flex items-center gap-1 font-semibold text-slate-800">
                  {record.channel === 'whatsapp' ? (
                    <MessageSquare className="h-3.5 w-3.5 text-emerald-600" />
                  ) : (
                    <Mail className="h-3.5 w-3.5 text-indigo-600" />
                  )}
                  Channel: {record.channel.toUpperCase()}
                </span>
                <span className="text-slate-300" aria-hidden="true">·</span>
                <span>
                  Recipients ({record.vendors.length}):{' '}
                  {record.vendors.map((v) => v.name).join(', ')}
                </span>
              </div>

              <pre className="rounded-lg bg-slate-50 border border-slate-200/80 p-3 text-[11px] font-mono text-slate-700 whitespace-pre-wrap leading-relaxed">
                {record.messagePreview}
              </pre>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
