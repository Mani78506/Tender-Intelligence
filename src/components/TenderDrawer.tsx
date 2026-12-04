import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Bookmark,
  Calculator,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Copy,
  ExternalLink,
  Mail,
  MessageSquare,
  Package,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type {
  RfqDispatchRecord,
  Tender,
  TenderAIAnalysis,
  Vendor,
} from '../types/tender';
import {
  computeBidFinancials,
  formatCr,
  formatDateShort,
  formatLakhs,
  getEligibilityMeta,
  getJurisdictionMeta,
} from '../utils/formatters';

interface TenderDrawerProps {
  tender: Tender | null;
  initialTab: 'AI_SUMMARY' | 'VENDOR_RFQ';
  onClose: () => void;
  canStepPrev: boolean;
  canStepNext: boolean;
  stepPositionLabel: string;
  onStepPrev: () => void;
  onStepNext: () => void;
  vendors: Vendor[];
  analysis: TenderAIAnalysis | null;
  analysisLoading: boolean;
  analysisError: string | null;
  onRunAnalysis: (tenderId: string, force?: boolean) => void;
  isShortlisted: boolean;
  onToggleShortlist: (tenderId: string) => void;
  onRfqDispatched: (record: RfqDispatchRecord) => void;
  onViewRfqLog: () => void;
  onNotify: (message: string, tone?: 'success' | 'info') => void;
}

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

const QUOTE_PRESETS = [
  { label: 'At Par (0%)', value: 0 },
  { label: 'Safe Floor (-9.5%)', value: -9.5 },
  { label: 'ASD Trigger (-12.5%)', value: -12.5 },
  { label: 'Aggressive (-15%)', value: -15 },
];

export function TenderDrawer({
  tender,
  initialTab,
  onClose,
  canStepPrev,
  canStepNext,
  stepPositionLabel,
  onStepPrev,
  onStepNext,
  vendors,
  analysis,
  analysisLoading,
  analysisError,
  onRunAnalysis,
  isShortlisted,
  onToggleShortlist,
  onRfqDispatched,
  onViewRfqLog,
  onNotify,
}: TenderDrawerProps) {
  const [activeTab, setActiveTab] = useState<'AI_SUMMARY' | 'VENDOR_RFQ'>(initialTab);
  const [quoteDeltaPercent, setQuoteDeltaPercent] = useState<number>(-6);
  const [includeCrossState, setIncludeCrossState] = useState<boolean>(false);
  const [selectedVendorIds, setSelectedVendorIds] = useState<Set<string>>(new Set());
  const [rfqChannel, setRfqChannel] = useState<'whatsapp' | 'email' | 'both'>('both');
  const [rfqMessage, setRfqMessage] = useState<string>('');
  const [rfqSending, setRfqSending] = useState<boolean>(false);
  const [rfqError, setRfqError] = useState<string | null>(null);
  const [lastDispatch, setLastDispatch] = useState<RfqDispatchRecord | null>(null);
  const [checkedChecklist, setCheckedChecklist] = useState<
    Record<string, Record<number, boolean>>
  >(() => loadChecklistState());

  // Persist interactive pre-bid checklist ticks
  useEffect(() => {
    try {
      window.localStorage.setItem(CHECKLIST_STORAGE_KEY, JSON.stringify(checkedChecklist));
    } catch {
      // Ignore storage write issues
    }
  }, [checkedChecklist]);

  // Reset transient state when switching tenders
  useEffect(() => {
    setActiveTab(initialTab);
    setQuoteDeltaPercent(-6);
    setIncludeCrossState(false);
    setLastDispatch(null);
    setRfqError(null);
  }, [tender?.id, initialTab]);

  // Keyboard navigation: Escape closes, Left/Right steps tenders when not typing
  useEffect(() => {
    if (!tender) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'ArrowLeft' && canStepPrev) {
        onStepPrev();
      } else if (e.key === 'ArrowRight' && canStepNext) {
        onStepNext();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [tender, onClose, canStepPrev, canStepNext, onStepPrev, onStepNext]);

  // Trigger Gemini analysis automatically when drawer opens for an uncached tender
  useEffect(() => {
    if (tender && !analysis && !analysisLoading && !analysisError) {
      onRunAnalysis(tender.id, false);
    }
  }, [tender, analysis, analysisLoading, analysisError, onRunAnalysis]);

  // Compute state & district matched vendors
  const matchedVendors = useMemo(() => {
    if (!tender) return [];
    const baseList = includeCrossState
      ? vendors
      : vendors.filter((v) => v.state === tender.locationState);

    return [...baseList].sort((a, b) => {
      const aExactDistrict = a.district.toLowerCase() === tender.district.toLowerCase() ? 1 : 0;
      const bExactDistrict = b.district.toLowerCase() === tender.district.toLowerCase() ? 1 : 0;
      if (aExactDistrict !== bExactDistrict) return bExactDistrict - aExactDistrict;

      const aSameState = a.state === tender.locationState ? 1 : 0;
      const bSameState = b.state === tender.locationState ? 1 : 0;
      if (aSameState !== bSameState) return bSameState - aSameState;

      const aMatchesCat = a.categories.includes(tender.category) ? 1 : 0;
      const bMatchesCat = b.categories.includes(tender.category) ? 1 : 0;
      if (aMatchesCat !== bMatchesCat) return bMatchesCat - aMatchesCat;

      return b.rating - a.rating;
    });
  }, [tender, vendors, includeCrossState]);

  // Auto-preselect top 3 exact/category matched vendors on tender switch
  useEffect(() => {
    if (!tender) return;
    const preselected = matchedVendors
      .filter(
        (v) =>
          v.state === tender.locationState &&
          (v.district.toLowerCase() === tender.district.toLowerCase() ||
            v.categories.includes(tender.category))
      )
      .slice(0, 3)
      .map((v) => v.id);
    setSelectedVendorIds(new Set(preselected));
  }, [tender?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Draft RFQ message automatically
  useEffect(() => {
    if (!tender) return;
    const materialsList =
      analysis && analysis.bulkMaterials.length > 0
        ? analysis.bulkMaterials
            .map((m) => `• ${m.material} (${m.standardCode}) — Est. ${m.estimatedQuantity}`)
            .join('\n')
        : tender.keyMaterials.map((m) => `• ${m}`).join('\n');

    setRfqMessage(
      `Pre-Bid Rate Inquiry — PCMR Infrastructure Pvt Ltd (CIN: U45400TG2007PTC055154)\n\n` +
        `Tender Ref: ${tender.tenderNumber}\n` +
        `Authority: ${tender.authority} (${tender.district}, ${tender.locationState})\n` +
        `Est. Project Value: ${formatCr(tender.estimatedValueCr)} | Bid Closing: ${formatDateShort(tender.closingDate)}\n\n` +
        `Please share your best landed pre-bid quotation (GST extra, FOR ${tender.district} site) within 48 hours for:\n` +
        `${materialsList}\n\n` +
        `Regards,\nProcurement & Bidding Desk, PCMR Infrastructure Pvt Ltd`
    );
  }, [tender, analysis]);

  const toggleVendor = (id: string) => {
    setSelectedVendorIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSelectAllVisible = () => {
    if (selectedVendorIds.size === matchedVendors.length) {
      setSelectedVendorIds(new Set());
    } else {
      setSelectedVendorIds(new Set(matchedVendors.map((v) => v.id)));
    }
  };

  const handleToggleChecklistItem = (tenderId: string, index: number) => {
    setCheckedChecklist((prev) => ({
      ...prev,
      [tenderId]: {
        ...(prev[tenderId] ?? {}),
        [index]: !prev[tenderId]?.[index],
      },
    }));
  };

  const handleCopyRfq = async () => {
    try {
      await navigator.clipboard.writeText(rfqMessage);
      onNotify('Pre-bid RFQ message copied to clipboard.');
    } catch {
      onNotify('Copy unavailable in this browser context.', 'info');
    }
  };

  const handleDispatchRfq = async () => {
    if (!tender) return;
    if (selectedVendorIds.size === 0) {
      setRfqError('Select at least one empaneled vendor to send a pre-bid inquiry.');
      return;
    }
    setRfqSending(true);
    setRfqError(null);
    try {
      const response = await fetch('/api/rfq/dispatch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tenderId: tender.id,
          vendorIds: Array.from(selectedVendorIds),
          channel: rfqChannel,
          message: rfqMessage,
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || 'Could not dispatch pre-bid RFQ.');
      }
      setLastDispatch(data.record);
      onRfqDispatched(data.record);
      onNotify(
        `RFQ ${data.record.id} dispatched to ${data.record.vendors.length} ${tender.locationState} vendors.`
      );
    } catch (err) {
      setRfqError(err instanceof Error ? err.message : 'Failed to dispatch RFQ.');
    } finally {
      setRfqSending(false);
    }
  };

  return (
    <AnimatePresence>
      {tender && (
        <div
          className="fixed inset-0 z-50 flex justify-end"
          role="dialog"
          aria-modal="true"
          aria-labelledby="drawer-tender-title"
        >
          {/* Smooth Fade Backdrop */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="fixed inset-0 bg-slate-950/45 backdrop-blur-[1px]"
            onClick={onClose}
            aria-hidden="true"
          />

          {/* Smooth Slide-Over Panel */}
          <motion.div
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
            className="relative z-10 w-full max-w-3xl bg-white h-full shadow-2xl flex flex-col border-l border-slate-200"
          >
            {(() => {
              const eligibilityMeta = getEligibilityMeta(tender.eligibility);
              const jurisdictionMeta = getJurisdictionMeta(tender.jurisdiction);
              const financials = computeBidFinancials(
                tender.estimatedValueCr,
                quoteDeltaPercent,
                tender.jurisdiction
              );
              const safePortalUrl = /^https?:\/\//i.test(
                tender.verifyUrl || tender.portalUrl
              )
                ? tender.verifyUrl || tender.portalUrl
                : '#';

              const sourceProvenanceLabel =
                tender.sourceMode === 'live_grounded'
                  ? 'Google Search Grounded'
                  : tender.sourceMode === 'live_html'
                    ? 'Direct Portal HTML'
                    : 'Verified Mirror';

              const checklistMap = checkedChecklist[tender.id] ?? {};
              const checklistTotal = analysis?.siteAndApprovalChecklist.length ?? 0;
              const checklistDone = analysis
                ? analysis.siteAndApprovalChecklist.filter((_, idx) => checklistMap[idx]).length
                : 0;

              const scoreVal = analysis?.stateAndTechnicalFitScore ?? tender.matchScore;
              const circumference = 2 * Math.PI * 26;
              const strokeOffset = circumference - (scoreVal / 100) * circumference;

              return (
                <>
                  {/* Sticky Drawer Header */}
                  <div className="px-6 pt-4 pb-4 border-b border-slate-200 bg-white shrink-0">
                    {/* Top Utility Strip: Prev/Next Tender Stepper + Actions */}
                    <div className="flex items-center justify-between gap-3 pb-3 mb-3 border-b border-slate-100">
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={onStepPrev}
                          disabled={!canStepPrev}
                          aria-label="Previous tender"
                          title="Previous tender (Left Arrow)"
                          className="inline-flex items-center justify-center h-7 w-7 rounded-md border border-slate-200 text-slate-600 hover:bg-slate-50 hover:text-slate-900 disabled:opacity-35 transition-colors cursor-pointer"
                        >
                          <ChevronLeft className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={onStepNext}
                          disabled={!canStepNext}
                          aria-label="Next tender"
                          title="Next tender (Right Arrow)"
                          className="inline-flex items-center justify-center h-7 w-7 rounded-md border border-slate-200 text-slate-600 hover:bg-slate-50 hover:text-slate-900 disabled:opacity-35 transition-colors cursor-pointer"
                        >
                          <ChevronRight className="h-4 w-4" />
                        </button>
                        <span className="ml-1 font-mono text-[11px] text-slate-500 tabular-nums">
                          {stepPositionLabel}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onToggleShortlist(tender.id)}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                            isShortlisted
                              ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                              : 'bg-white border-slate-200 text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          <Bookmark
                            className={`h-3.5 w-3.5 ${isShortlisted ? 'fill-emerald-600' : ''}`}
                          />
                          <span>{isShortlisted ? 'Shortlisted' : 'Shortlist'}</span>
                        </button>
                        <a
                          href={safePortalUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          title={`Verify ${tender.tenderNumber} on official government portal`}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-200 bg-emerald-50 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 transition-colors whitespace-nowrap"
                        >
                          <span>Verify on Govt Portal</span>
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                        <button
                          type="button"
                          onClick={onClose}
                          aria-label="Close tender analysis drawer"
                          className="p-1.5 rounded-lg border border-slate-200 text-slate-500 hover:text-slate-900 hover:bg-slate-50 transition-colors cursor-pointer"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </div>
                    </div>

                    {/* Tender Headline & Metadata */}
                    <div className="flex items-center flex-wrap gap-2 text-xs">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold font-mono ${jurisdictionMeta.badgeClass}`}
                      >
                        {jurisdictionMeta.code}
                      </span>
                      <span className="font-mono text-slate-600 font-medium">
                        {tender.tenderNumber}
                      </span>
                      <span className="text-slate-300" aria-hidden="true">·</span>
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold ${eligibilityMeta.badgeClass}`}
                      >
                        {eligibilityMeta.label}
                      </span>
                      <span className="text-slate-300" aria-hidden="true">·</span>
                      <span className="text-[11px] font-medium text-emerald-700">
                        {sourceProvenanceLabel}
                      </span>
                    </div>

                    <h2
                      id="drawer-tender-title"
                      className="mt-2 text-base sm:text-lg font-bold text-slate-900 leading-snug"
                    >
                      {tender.title}
                    </h2>

                    <div className="mt-1.5 flex items-center flex-wrap gap-x-2.5 gap-y-1 text-xs text-slate-500">
                      <span className="font-semibold text-slate-700">{tender.authority}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {tender.district}, {tender.locationState}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono font-bold text-slate-900 tabular-nums">
                        {formatCr(tender.estimatedValueCr)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums font-medium text-amber-700">
                        Closes {formatDateShort(tender.closingDate)} ({tender.daysRemaining}d left)
                      </span>
                    </div>

                    {/* Drawer Tabs */}
                    <div className="mt-4 flex items-center gap-1 p-1 rounded-lg bg-slate-100 border border-slate-200/80">
                      <button
                        type="button"
                        onClick={() => setActiveTab('AI_SUMMARY')}
                        className={`flex-1 flex items-center justify-center gap-2 py-2 px-3 rounded-md text-xs font-semibold transition-all whitespace-nowrap cursor-pointer ${
                          activeTab === 'AI_SUMMARY'
                            ? 'bg-white text-indigo-700 shadow-xs border border-slate-200/80'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        <Sparkles className="h-3.5 w-3.5" />
                        <span>PCMR Fit &amp; AI Summary</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setActiveTab('VENDOR_RFQ')}
                        className={`flex-1 flex items-center justify-center gap-2 py-2 px-3 rounded-md text-xs font-semibold transition-all whitespace-nowrap cursor-pointer ${
                          activeTab === 'VENDOR_RFQ'
                            ? 'bg-white text-emerald-700 shadow-xs border border-slate-200/80'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        <Send className="h-3.5 w-3.5" />
                        <span>
                          State-Matched Pre-Bid Vendor RFQ ({matchedVendors.length})
                        </span>
                      </button>
                    </div>
                  </div>

                  {/* Scrollable Body */}
                  <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5 bg-slate-50/50">
                    {activeTab === 'AI_SUMMARY' && tender.sourceMode === 'live_html' && tender.matchScoreAvailable === false ? (
                      <div className="bg-white border border-amber-200 rounded-xl p-5 text-sm text-slate-700">
                        The portal listing does not provide enough information to calculate a reliable match score or bid financials. Verify the tender value, location, eligibility and scope on the government portal.
                      </div>
                    ) : activeTab === 'AI_SUMMARY' ? (
                      <>
                        {/* Scope Snapshot */}
                        <div className="bg-white border border-slate-200 rounded-xl p-4">
                          <div className="flex items-center justify-between gap-2 text-xs font-semibold text-slate-700 mb-1.5">
                            <span>Project Scope &amp; Procurement Terms</span>
                            <span className="font-mono text-[11px] text-slate-500">
                              {tender.bidSystem} · {tender.completionPeriodMonths} Months
                            </span>
                          </div>
                          <p className="text-xs text-slate-600 leading-relaxed">
                            {tender.scopeSummary}
                          </p>
                        </div>

                        {/* AI Evaluation Section */}
                        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                          <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between gap-3 bg-indigo-50/40">
                            <div className="flex items-center gap-2">
                              <Sparkles className="h-4 w-4 text-indigo-600" />
                              <h3 className="text-xs font-bold text-slate-900">
                                Gemini Pre-Bid Intelligence for PCMR Infrastructure
                              </h3>
                            </div>
                            <button
                              type="button"
                              onClick={() => onRunAnalysis(tender.id, true)}
                              disabled={analysisLoading}
                              className="inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-700 hover:text-indigo-900 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                            >
                              <RefreshCw
                                className={`h-3.5 w-3.5 ${analysisLoading ? 'animate-spin' : ''}`}
                              />
                              <span>{analysisLoading ? 'Evaluating...' : 'Re-run Analysis'}</span>
                            </button>
                          </div>

                          <div className="p-5">
                            {analysisLoading ? (
                              <div className="space-y-4 animate-pulse">
                                <div className="flex items-center gap-4">
                                  <div className="h-16 w-16 rounded-full bg-indigo-100 shrink-0" />
                                  <div className="flex-1 space-y-2">
                                    <div className="h-4 w-64 bg-slate-200 rounded" />
                                    <div className="h-3 w-full bg-slate-100 rounded" />
                                    <div className="h-3 w-5/6 bg-slate-100 rounded" />
                                  </div>
                                </div>
                                <div className="h-24 w-full bg-slate-100 rounded-lg" />
                                <div className="h-24 w-full bg-slate-100 rounded-lg" />
                              </div>
                            ) : analysisError ? (
                              <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 flex items-start justify-between gap-4">
                                <div className="flex items-start gap-2.5 text-xs text-amber-900">
                                  <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                                  <div>
                                    <div className="font-semibold">AI Bid Analysis Unavailable</div>
                                    <p className="mt-0.5 text-amber-800 leading-relaxed">
                                      {analysisError}
                                    </p>
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => onRunAnalysis(tender.id, true)}
                                  className="rounded-lg bg-amber-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-800 whitespace-nowrap shrink-0 cursor-pointer"
                                >
                                  Retry
                                </button>
                              </div>
                            ) : analysis ? (
                              <div className="space-y-5">
                                {/* Circular SVG Score Gauge & Executive Verdict */}
                                <div className="flex flex-col sm:flex-row sm:items-center gap-4 pb-4 border-b border-slate-100">
                                  <div className="relative flex items-center justify-center h-16 w-16 shrink-0">
                                    <svg
                                      viewBox="0 0 64 64"
                                      className="h-16 w-16 -rotate-90"
                                      aria-hidden="true"
                                    >
                                      <circle
                                        cx="32"
                                        cy="32"
                                        r="26"
                                        fill="none"
                                        stroke="#E2E8F0"
                                        strokeWidth="5"
                                      />
                                      <circle
                                        cx="32"
                                        cy="32"
                                        r="26"
                                        fill="none"
                                        stroke={
                                          scoreVal >= 85
                                            ? '#059669'
                                            : scoreVal >= 75
                                              ? '#4F46E5'
                                              : '#D97706'
                                        }
                                        strokeWidth="5"
                                        strokeLinecap="round"
                                        strokeDasharray={circumference}
                                        strokeDashoffset={strokeOffset}
                                      />
                                    </svg>
                                    <div className="absolute inset-0 flex flex-col items-center justify-center">
                                      <span className="font-mono text-sm font-bold text-slate-900 tabular-nums leading-none">
                                        {scoreVal}%
                                      </span>
                                      <span className="text-[9px] text-slate-500 mt-0.5">
                                        FIT
                                      </span>
                                    </div>
                                  </div>

                                  <div className="min-w-0">
                                    <div className="text-sm font-bold text-slate-900">
                                      {analysis.fitVerdict}
                                    </div>
                                    <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                                      {analysis.executiveSummary}
                                    </p>
                                  </div>
                                </div>

                                {/* Why PCMR Qualifies */}
                                <div>
                                  <h4 className="text-xs font-bold text-slate-900 mb-2.5 flex items-center gap-1.5">
                                    <ShieldCheck className="h-4 w-4 text-emerald-600" />
                                    <span>PCMR Qualification &amp; Regional Alignment</span>
                                  </h4>
                                  <ul className="space-y-2">
                                    {analysis.qualificationReasons.map((reason, i) => (
                                      <li
                                        key={i}
                                        className="flex items-start gap-2 text-xs text-slate-700 leading-relaxed"
                                      >
                                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0 mt-0.5" />
                                        <span>{reason}</span>
                                      </li>
                                    ))}
                                  </ul>
                                </div>

                                {/* Bid Strategy Recommendation */}
                                <div className="rounded-lg bg-indigo-50/60 border border-indigo-100 p-3.5">
                                  <div className="text-[11px] font-bold text-indigo-900 mb-1">
                                    Commercial Bidding Strategy
                                  </div>
                                  <p className="text-xs text-indigo-950/90 leading-relaxed">
                                    {analysis.bidStrategyRecommendation}
                                  </p>
                                </div>
                              </div>
                            ) : null}
                          </div>
                        </div>

                        {/* Interactive State-Specific EMD / PBG / ASD Calculator */}
                        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <div className="flex items-center gap-2">
                              <Calculator className="h-4 w-4 text-slate-700" />
                              <h3 className="text-xs font-bold text-slate-900">
                                State-Specific EMD, PBG &amp; ASD Financial Calculator
                              </h3>
                            </div>
                            <span className="font-mono text-[11px] text-slate-500">
                              {tender.jurisdiction === 'TS'
                                ? 'Telangana G.O. ASD Rules'
                                : tender.jurisdiction === 'AP'
                                  ? 'Andhra Pradesh eProc ASD Rules'
                                  : 'Central PSU / CPWD Security Norms'}
                            </span>
                          </div>

                          {/* One-Click Quote Presets + Interactive Slider */}
                          <div className="rounded-lg bg-slate-50 border border-slate-200/80 p-3.5 space-y-3">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {QUOTE_PRESETS.map((preset) => {
                                const isActive = Math.abs(quoteDeltaPercent - preset.value) < 0.01;
                                return (
                                  <button
                                    key={preset.label}
                                    type="button"
                                    onClick={() => setQuoteDeltaPercent(preset.value)}
                                    className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border transition-colors cursor-pointer whitespace-nowrap ${
                                      isActive
                                        ? 'bg-slate-900 text-white border-slate-900'
                                        : 'bg-white text-slate-600 border-slate-200 hover:border-slate-300 hover:text-slate-900'
                                    }`}
                                  >
                                    {preset.label}
                                  </button>
                                );
                              })}
                            </div>

                            <div>
                              <div className="flex items-center justify-between text-xs mb-1.5">
                                <label
                                  htmlFor="bid-quote-slider"
                                  className="font-semibold text-slate-700"
                                >
                                  Simulated Quote vs. Estimate
                                </label>
                                <span
                                  className={`font-mono font-bold tabular-nums ${
                                    quoteDeltaPercent < -10
                                      ? 'text-amber-700'
                                      : quoteDeltaPercent <= 0
                                        ? 'text-emerald-700'
                                        : 'text-slate-800'
                                  }`}
                                >
                                  {quoteDeltaPercent > 0
                                    ? `+${quoteDeltaPercent}%`
                                    : `${quoteDeltaPercent}%`}{' '}
                                  ({formatLakhs(financials.quotedLakhs)})
                                </span>
                              </div>
                              <input
                                id="bid-quote-slider"
                                type="range"
                                min={-20}
                                max={5}
                                step={0.5}
                                value={quoteDeltaPercent}
                                onChange={(e) =>
                                  setQuoteDeltaPercent(parseFloat(e.target.value))
                                }
                                className="w-full accent-indigo-600 cursor-pointer"
                              />
                              <div className="flex justify-between font-mono text-[10px] text-slate-400 mt-1 tabular-nums">
                                <span>-20% (High ASD)</span>
                                <span className="text-amber-700 font-semibold">
                                  -10% ASD Cliff
                                </span>
                                <span>0% (At Par)</span>
                                <span>+5% Excess</span>
                              </div>
                            </div>
                          </div>

                          {/* Computed Financial Figures Grid */}
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200/70">
                              <div className="text-[11px] text-slate-500">EMD (1.5%)</div>
                              <div className="mt-1 font-mono text-sm font-bold text-slate-900 tabular-nums">
                                {formatLakhs(financials.emdLakhs)}
                              </div>
                            </div>
                            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200/70">
                              <div className="text-[11px] text-slate-500">PBG (5.0%)</div>
                              <div className="mt-1 font-mono text-sm font-bold text-slate-900 tabular-nums">
                                {formatLakhs(financials.pbgLakhs)}
                              </div>
                            </div>
                            <div
                              className={`p-3 rounded-lg border ${
                                financials.asdTriggered
                                  ? 'bg-amber-50 border-amber-200'
                                  : 'bg-emerald-50/60 border-emerald-200/70'
                              }`}
                            >
                              <div className="text-[11px] text-slate-600">
                                ASD ({financials.asdPercent}%)
                              </div>
                              <div
                                className={`mt-1 font-mono text-sm font-bold tabular-nums ${
                                  financials.asdTriggered
                                    ? 'text-amber-800'
                                    : 'text-emerald-800'
                                }`}
                              >
                                {formatLakhs(financials.asdLakhs)}
                              </div>
                            </div>
                            <div className="p-3 rounded-lg bg-slate-900 text-white">
                              <div className="text-[11px] text-slate-400">Total BG / Cash</div>
                              <div className="mt-1 font-mono text-sm font-bold text-white tabular-nums">
                                {formatLakhs(financials.totalUpfrontGuaranteeLakhs)}
                              </div>
                            </div>
                          </div>

                          {/* ASD Advisory Banner */}
                          <div
                            className={`rounded-lg p-3 text-xs leading-relaxed border ${
                              financials.asdTriggered
                                ? 'bg-amber-50 border-amber-200 text-amber-900'
                                : 'bg-slate-50 border-slate-200 text-slate-700'
                            }`}
                          >
                            <div className="font-semibold flex items-center gap-1.5">
                              {financials.asdTriggered && (
                                <AlertTriangle className="h-3.5 w-3.5 text-amber-600 shrink-0" />
                              )}
                              <span>
                                {analysis?.financialSummary.asdRuleHeadline ||
                                  financials.asdLabel}
                              </span>
                            </div>
                            <p className="mt-1 text-[11px] leading-relaxed">
                              {analysis?.financialSummary.asdRuleDetails ||
                                'In Telangana and Andhra Pradesh state eProcurement tenders, quoting more than 10% below estimate triggers an Additional Security Deposit (ASD) payable prior to agreement execution.'}
                            </p>
                          </div>
                        </div>

                        {/* Required ISI/BIS Bulk Materials Table */}
                        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                          <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between gap-3">
                            <div className="flex items-center gap-2">
                              <Package className="h-4 w-4 text-slate-700" />
                              <h3 className="text-xs font-bold text-slate-900">
                                Key ISI / BIS Bulk Materials Required
                              </h3>
                            </div>
                            <button
                              type="button"
                              onClick={() => setActiveTab('VENDOR_RFQ')}
                              className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:text-emerald-900 cursor-pointer whitespace-nowrap"
                            >
                              <span>Source in {tender.district}</span>
                              <ArrowRight className="h-3.5 w-3.5" />
                            </button>
                          </div>
                          <div className="overflow-x-auto">
                            <table className="w-full text-left text-xs border-collapse">
                              <thead>
                                <tr className="bg-slate-50/70 border-b border-slate-100 text-[11px] font-semibold text-slate-500">
                                  <th className="py-2.5 pl-5 pr-3">Material</th>
                                  <th className="py-2.5 px-3">Technical Specification</th>
                                  <th className="py-2.5 px-3">Est. Qty</th>
                                  <th className="py-2.5 pl-3 pr-5 text-right">IS / IRC Code</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100">
                                {analysis && analysis.bulkMaterials.length > 0
                                  ? analysis.bulkMaterials.map((item, idx) => (
                                      <tr key={idx}>
                                        <td className="py-2.5 pl-5 pr-3 font-semibold text-slate-900">
                                          {item.material}
                                        </td>
                                        <td className="py-2.5 px-3 text-slate-600">
                                          {item.specification}
                                        </td>
                                        <td className="py-2.5 px-3 font-mono text-slate-800 tabular-nums whitespace-nowrap">
                                          {item.estimatedQuantity}
                                        </td>
                                        <td className="py-2.5 pl-3 pr-5 text-right font-mono text-[11px] text-indigo-700 font-medium whitespace-nowrap">
                                          {item.standardCode}
                                        </td>
                                      </tr>
                                    ))
                                  : tender.keyMaterials.map((mat, idx) => (
                                      <tr key={idx}>
                                        <td className="py-2.5 pl-5 pr-3 font-semibold text-slate-900">
                                          {mat}
                                        </td>
                                        <td className="py-2.5 px-3 text-slate-500">
                                          Per {tender.authorityShort} BOQ specifications
                                        </td>
                                        <td className="py-2.5 px-3 font-mono text-slate-500">
                                          As per NIT
                                        </td>
                                        <td className="py-2.5 pl-3 pr-5 text-right font-mono text-[11px] text-slate-500">
                                          BIS Certified
                                        </td>
                                      </tr>
                                    ))}
                              </tbody>
                            </table>
                          </div>
                        </div>

                        {/* Interactive Checkable State-Specific Site & Approval Checklist */}
                        {analysis && analysis.siteAndApprovalChecklist.length > 0 && (
                          <div className="bg-white border border-slate-200 rounded-xl p-5">
                            <div className="flex items-center justify-between gap-3 mb-3">
                              <div className="flex items-center gap-2">
                                <ClipboardCheck className="h-4 w-4 text-slate-700" />
                                <h3 className="text-xs font-bold text-slate-900">
                                  State-Specific Site &amp; Approval Checklist (
                                  {tender.authorityShort} · {tender.locationState})
                                </h3>
                              </div>
                              <span className="font-mono text-[11px] font-semibold text-emerald-700 tabular-nums whitespace-nowrap">
                                {checklistDone} / {checklistTotal} Verified
                              </span>
                            </div>
                            <div className="divide-y divide-slate-100">
                              {analysis.siteAndApprovalChecklist.map((entry, idx) => {
                                const isChecked = Boolean(checklistMap[idx]);
                                return (
                                  <label
                                    key={idx}
                                    className="py-2.5 first:pt-0 last:pb-0 flex items-start justify-between gap-3 text-xs cursor-pointer group"
                                  >
                                    <div className="flex items-start gap-2.5 min-w-0">
                                      <input
                                        type="checkbox"
                                        checked={isChecked}
                                        onChange={() =>
                                          handleToggleChecklistItem(tender.id, idx)
                                        }
                                        className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer shrink-0"
                                      />
                                      <div className="min-w-0">
                                        <div
                                          className={`font-medium leading-snug transition-colors ${
                                            isChecked
                                              ? 'line-through text-slate-400'
                                              : 'text-slate-800 group-hover:text-slate-950'
                                          }`}
                                        >
                                          {entry.item}
                                        </div>
                                        <div className="text-[11px] text-slate-500 mt-0.5">
                                          Approving Body: {entry.authority}
                                        </div>
                                      </div>
                                    </div>
                                    <span
                                      className={`text-[10px] font-bold uppercase tracking-wide whitespace-nowrap shrink-0 px-2 py-0.5 rounded ${
                                        entry.priority === 'Mandatory'
                                          ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                          : entry.priority === 'Pre-Bid'
                                            ? 'bg-amber-50 text-amber-800 border border-amber-200'
                                            : 'bg-slate-100 text-slate-700 border border-slate-200'
                                      }`}
                                    >
                                      {entry.priority}
                                    </span>
                                  </label>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </>
                    ) : (
                      /* ================= TAB 2: STATE-MATCHED PRE-BID VENDOR RFQ ================= */
                      <div className="space-y-5">
                        {/* Auto-Match Header */}
                        <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
                          <div>
                            <div className="text-xs font-bold text-slate-900">
                              Auto-Matched Empaneled Suppliers — {tender.district},{' '}
                              {tender.locationState}
                            </div>
                            <p className="text-[11px] text-slate-500 mt-0.5">
                              Filtered automatically by tender state &amp; district for fastest landed material pricing.
                            </p>
                          </div>
                          <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={includeCrossState}
                              onChange={(e) => setIncludeCrossState(e.target.checked)}
                              className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                            />
                            <span>Include cross-state TS/AP hubs</span>
                          </label>
                        </div>

                        {/* Dispatch Confirmation Receipt */}
                        {lastDispatch && (
                          <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-4 flex items-start justify-between gap-4">
                            <div className="flex items-start gap-2.5 text-xs text-emerald-950">
                              <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
                              <div>
                                <div className="font-bold">
                                  Pre-Bid RFQ Dispatched ({lastDispatch.id})
                                </div>
                                <p className="mt-0.5 text-emerald-800">
                                  Sent via{' '}
                                  <strong className="uppercase">{lastDispatch.channel}</strong>{' '}
                                  to <strong>{lastDispatch.vendors.length}</strong> empaneled{' '}
                                  {lastDispatch.vendors.length === 1 ? 'supplier' : 'suppliers'}{' '}
                                  in {tender.locationState}.
                                </p>
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                onClose();
                                onViewRfqLog();
                              }}
                              className="rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              View Log
                            </button>
                          </div>
                        )}

                        {/* Vendor Selection Checklist */}
                        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                          <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between bg-slate-50/70">
                            <span className="text-xs font-semibold text-slate-700">
                              Selected Vendors:{' '}
                              <span className="font-mono font-bold text-slate-900 tabular-nums">
                                {selectedVendorIds.size}
                              </span>{' '}
                              / {matchedVendors.length}
                            </span>
                            <button
                              type="button"
                              onClick={handleSelectAllVisible}
                              className="text-xs font-semibold text-indigo-700 hover:text-indigo-900 cursor-pointer"
                            >
                              {selectedVendorIds.size === matchedVendors.length
                                ? 'Deselect All'
                                : 'Select All Matched'}
                            </button>
                          </div>

                          <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
                            {matchedVendors.map((vendor) => {
                              const checked = selectedVendorIds.has(vendor.id);
                              const isExactDistrict =
                                vendor.district.toLowerCase() ===
                                tender.district.toLowerCase();
                              return (
                                <label
                                  key={vendor.id}
                                  className={`flex items-start gap-3 px-4 py-3 cursor-pointer transition-colors ${
                                    checked ? 'bg-indigo-50/40' : 'hover:bg-slate-50'
                                  }`}
                                >
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() => toggleVendor(vendor.id)}
                                    className="mt-1 h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer"
                                  />
                                  <div className="flex-1 min-w-0">
                                    <div className="flex items-center justify-between gap-2">
                                      <span className="text-xs font-bold text-slate-900 truncate">
                                        {vendor.name}
                                      </span>
                                      <span
                                        className={`text-[10px] font-semibold whitespace-nowrap shrink-0 ${
                                          isExactDistrict
                                            ? 'text-emerald-700'
                                            : 'text-slate-500'
                                        }`}
                                      >
                                        {isExactDistrict
                                          ? `Exact Match · ${vendor.district}`
                                          : `${vendor.district}, ${vendor.state}`}
                                      </span>
                                    </div>
                                    <div className="mt-0.5 text-[11px] text-slate-600">
                                      {vendor.specialties.join(' · ')}
                                    </div>
                                    <div className="mt-1 flex items-center flex-wrap gap-x-2.5 gap-y-0.5 text-[11px] text-slate-500 font-mono">
                                      <span>{vendor.contactPerson}</span>
                                      <span aria-hidden="true">·</span>
                                      <span>{vendor.phone}</span>
                                      <span aria-hidden="true">·</span>
                                      <span>Lead: {vendor.avgLeadTimeDays}d</span>
                                      <span aria-hidden="true">·</span>
                                      <span>GSTIN: {vendor.gstin}</span>
                                    </div>
                                  </div>
                                </label>
                              );
                            })}
                          </div>
                        </div>

                        {/* Channel Selector & Message Composer */}
                        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-xs font-bold text-slate-900">
                              Dispatch Channel &amp; Rate Inquiry Draft
                            </span>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => void handleCopyRfq()}
                                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:text-slate-900 hover:bg-slate-50 transition-colors cursor-pointer"
                              >
                                <Copy className="h-3 w-3" />
                                <span>Copy</span>
                              </button>
                              <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-100 border border-slate-200/80">
                                {(
                                  [
                                    { id: 'both', label: 'WhatsApp + Email', icon: Check },
                                    { id: 'whatsapp', label: 'WhatsApp', icon: MessageSquare },
                                    { id: 'email', label: 'Email', icon: Mail },
                                  ] as const
                                ).map((opt) => {
                                  const Icon = opt.icon;
                                  const active = rfqChannel === opt.id;
                                  return (
                                    <button
                                      key={opt.id}
                                      type="button"
                                      onClick={() => setRfqChannel(opt.id)}
                                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                                        active
                                          ? 'bg-white text-slate-900 shadow-xs'
                                          : 'text-slate-600 hover:text-slate-900'
                                      }`}
                                    >
                                      <Icon className="h-3 w-3" />
                                      <span>{opt.label}</span>
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          </div>

                          <textarea
                            value={rfqMessage}
                            onChange={(e) => setRfqMessage(e.target.value)}
                            rows={7}
                            aria-label="Pre-bid rate inquiry message"
                            className="w-full rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-xs text-slate-800 font-mono leading-relaxed focus:bg-white focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/15"
                          />

                          {rfqError && (
                            <div className="text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                              {rfqError}
                            </div>
                          )}

                          <div className="flex items-center justify-between gap-3 pt-1">
                            <span className="text-[11px] text-slate-500">
                              Instant simulated pre-bid dispatch logged to PCMR Procurement Desk.
                            </span>
                            <button
                              type="button"
                              onClick={handleDispatchRfq}
                              disabled={rfqSending || selectedVendorIds.size === 0}
                              className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer shadow-xs"
                            >
                              <Send className="h-3.5 w-3.5" />
                              <span>
                                {rfqSending
                                  ? 'Dispatching...'
                                  : `Send Pre-Bid RFQ (${selectedVendorIds.size})`}
                              </span>
                            </button>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                </>
              );
            })()}
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
