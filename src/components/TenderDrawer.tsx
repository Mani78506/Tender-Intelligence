import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Bookmark, ChevronLeft, ChevronRight, ExternalLink, Send, ShieldCheck, Sparkles, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type { DrawerTab, RfqDispatchRecord, SidebarView, Tender, TenderAIAnalysis, Vendor } from '../types/tender';
import type { CompanyData } from './CompanyWorkspace';
import {
  cleanTenderText,
  formatClosingParts,
  formatTenderAmount,
  getCountdownMeta,
  getEligibilityMeta,
  getJurisdictionMeta,
  portalLinkHelp,
} from '../utils/formatters';
import { PqTab } from './drawer/PqTab';
import { AiSummaryTab } from './drawer/AiSummaryTab';
import { RfqTab } from './drawer/RfqTab';

interface TenderDrawerProps {
  tender: Tender | null;
  initialTab: DrawerTab;
  onClose: () => void;
  canStepPrev: boolean;
  canStepNext: boolean;
  stepPositionLabel: string;
  onStepPrev: () => void;
  onStepNext: () => void;
  vendors: Vendor[];
  company: CompanyData;
  analysis: TenderAIAnalysis | null;
  analysisLoading: boolean;
  analysisError: string | null;
  onRunAnalysis: (tenderId: string, force?: boolean) => void;
  isShortlisted: boolean;
  onToggleShortlist: (tenderId: string) => void;
  onRfqDispatched: (record: RfqDispatchRecord) => void;
  onViewRfqLog: () => void;
  onOpenPq: (tender: Tender) => void;
  onNavigate: (view: SidebarView) => void;
  onNotify: (message: string, tone?: 'success' | 'info') => void;
  /** Remove an estimator-added (IREPS) tender. */
  onRemoveManual: (tender: Tender) => void;
  /** Admin: may remove estimator-added / imported IREPS entries. */
  canManage: boolean;
}

const STATE_PILL: Record<Tender['jurisdiction'], string> = {
  TS: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  AP: 'bg-sky-50 text-sky-700 ring-sky-200',
  CENTRAL: 'bg-indigo-50 text-indigo-700 ring-indigo-200',
  IREPS: 'bg-indigo-600 text-white ring-indigo-700',
  STATE: 'bg-amber-50 text-amber-800 ring-amber-200',
  GEM: 'bg-orange-50 text-orange-800 ring-orange-200',
};

export function TenderDrawer(props: TenderDrawerProps) {
  const {
    tender, initialTab, onClose, canStepPrev, canStepNext, stepPositionLabel, onStepPrev, onStepNext, vendors, company,
    analysis, analysisLoading, analysisError, onRunAnalysis, isShortlisted, onToggleShortlist, onRfqDispatched,
    onViewRfqLog, onOpenPq, onNavigate, onNotify, onRemoveManual, canManage,
  } = props;

  const [activeTab, setActiveTab] = useState<DrawerTab>(initialTab);
  const [matchedCount, setMatchedCount] = useState(0);
  const handleMatchedCount = useCallback((n: number) => setMatchedCount(n), []);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [tender?.id, initialTab]);

  // Escape closes; ←/→ steps tenders when not typing
  useEffect(() => {
    if (!tender) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'ArrowLeft' && canStepPrev) onStepPrev();
      else if (e.key === 'ArrowRight' && canStepNext) onStepNext();
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [tender, onClose, canStepPrev, canStepNext, onStepPrev, onStepNext]);

  // Listing-only tenders without value/location cannot be analysed by the backend (HTTP 422)
  const incomplete = !!tender && tender.sourceMode === 'live_html' && tender.matchScoreAvailable === false;

  // Trigger Gemini analysis automatically for uncached tenders
  useEffect(() => {
    if (tender && !incomplete && !analysis && !analysisLoading && !analysisError) {
      onRunAnalysis(tender.id, false);
    }
  }, [tender, incomplete, analysis, analysisLoading, analysisError, onRunAnalysis]);

  return (
    <AnimatePresence>
      {tender && (
        <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-labelledby="drawer-tender-title">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="fixed inset-0 bg-slate-950/40"
            onClick={onClose}
            aria-hidden="true"
          />
          <motion.div
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
            className="relative z-10 flex h-full w-full max-w-[720px] flex-col border-l border-slate-200 bg-white shadow-2xl"
          >
            <DrawerHeader
              tender={tender}
              stepPositionLabel={stepPositionLabel}
              canStepPrev={canStepPrev}
              canStepNext={canStepNext}
              onStepPrev={onStepPrev}
              onStepNext={onStepNext}
              isShortlisted={isShortlisted}
              onToggleShortlist={onToggleShortlist}
              onClose={onClose}
              onRemoveManual={onRemoveManual}
              canManage={canManage}
            />

            {/* Tabs */}
            <div role="tablist" aria-label="Analyze workspace" className="flex shrink-0 items-end gap-1 border-b border-slate-200 px-5">
              {(
                [
                  { id: 'PQ', label: 'PQ Eligibility', icon: ShieldCheck, badge: undefined },
                  { id: 'AI_SUMMARY', label: 'AI Bid Summary', icon: Sparkles, badge: analysisLoading ? '…' : undefined },
                  { id: 'VENDOR_RFQ', label: 'Pre-Bid RFQ', icon: Send, badge: matchedCount ? String(matchedCount) : undefined },
                ] as const
              ).map((t) => {
                const active = activeTab === t.id;
                const Icon = t.icon;
                return (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setActiveTab(t.id)}
                    className={`relative -mb-px inline-flex h-10 items-center gap-1.5 border-b-2 px-2.5 text-[12.5px] font-medium transition-colors ${
                      active ? 'border-indigo-600 text-slate-900' : 'border-transparent text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    <Icon className={`h-3.5 w-3.5 ${active ? 'text-indigo-600' : ''}`} />
                    {t.label}
                    {t.badge && <span className="rounded bg-slate-100 px-1 font-mono text-[10px] tabular-nums text-slate-500">{t.badge}</span>}
                  </button>
                );
              })}
            </div>

            {/* Body: all tabs stay mounted so inputs survive tab switches */}
            <div className="min-h-0 flex-1 overflow-y-auto bg-slate-50/70 px-5 py-4 [scrollbar-width:thin]">
              <div role="tabpanel" hidden={activeTab !== 'PQ'}>
                <PqTab
                  tender={tender}
                  company={company}
                  analysis={analysis}
                  onNavigate={(view) => {
                    onClose();
                    onNavigate(view);
                  }}
                  onOpenPq={onOpenPq}
                />
              </div>
              <div role="tabpanel" hidden={activeTab !== 'AI_SUMMARY'}>
                <AiSummaryTab
                  tender={tender}
                  analysis={analysis}
                  analysisLoading={analysisLoading}
                  analysisError={analysisError}
                  incomplete={incomplete}
                  onRunAnalysis={onRunAnalysis}
                  onGoToRfq={() => setActiveTab('VENDOR_RFQ')}
                />
              </div>
              <div role="tabpanel" hidden={activeTab !== 'VENDOR_RFQ'}>
                <RfqTab
                  tender={tender}
                  vendors={vendors}
                  analysis={analysis}
                  onRfqDispatched={onRfqDispatched}
                  onViewRfqLog={() => {
                    onClose();
                    onViewRfqLog();
                  }}
                  onNotify={onNotify}
                  onMatchedCount={handleMatchedCount}
                />
              </div>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}

function DrawerHeader({
  tender, stepPositionLabel, canStepPrev, canStepNext, onStepPrev, onStepNext, isShortlisted, onToggleShortlist, onClose, onRemoveManual, canManage,
}: {
  tender: Tender;
  stepPositionLabel: string;
  canStepPrev: boolean;
  canStepNext: boolean;
  onStepPrev: () => void;
  onStepNext: () => void;
  isShortlisted: boolean;
  onToggleShortlist: (id: string) => void;
  onClose: () => void;
  canManage: boolean;
  onRemoveManual: (tender: Tender) => void;
}) {
  const [confirmRemove, setConfirmRemove] = useState(false);
  const rawUrl = tender.verifyUrl || tender.portalUrl;
  const portalUrl = /^https?:\/\//i.test(rawUrl) ? rawUrl : undefined;
  const eligibility = getEligibilityMeta(tender.eligibility);
  const closing = formatClosingParts(tender.closingDate);
  const countdown = getCountdownMeta(tender.daysRemaining);
  const district = cleanTenderText(tender.district);
  const iconBtn =
    'grid h-7 w-7 place-items-center rounded-md border border-slate-200 text-slate-500 hover:bg-slate-50 hover:text-slate-900 disabled:opacity-35 transition-colors';

  return (
    <div className="shrink-0 px-5 pt-3 pb-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <button type="button" onClick={onStepPrev} disabled={!canStepPrev} aria-label="Previous tender" title="Previous (←)" className={iconBtn}>
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button type="button" onClick={onStepNext} disabled={!canStepNext} aria-label="Next tender" title="Next (→)" className={iconBtn}>
            <ChevronRight className="h-4 w-4" />
          </button>
          <span className="ml-1.5 font-mono text-[11px] tabular-nums text-slate-400">{stepPositionLabel}</span>
        </div>
        <div className="flex items-center gap-1.5">
          {canManage && (tender.sourceMode === 'manual' || tender.sourceMode === 'ireps_session') &&
            (confirmRemove ? (
              <button type="button" onClick={() => onRemoveManual(tender)} onBlur={() => setConfirmRemove(false)} className="h-7 rounded-md bg-red-600 px-2 text-[11.5px] font-semibold text-white hover:bg-red-700">
                Confirm remove
              </button>
            ) : (
              <button type="button" onClick={() => setConfirmRemove(true)} title="Remove this estimator-added tender" className="h-7 rounded-md border border-slate-200 px-2 text-[11.5px] font-medium text-slate-500 hover:text-red-600">
                Remove entry
              </button>
            ))}
          <button
            type="button"
            onClick={() => onToggleShortlist(tender.id)}
            aria-pressed={isShortlisted}
            className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11.5px] font-medium transition-colors ${
              isShortlisted ? 'border-indigo-200 bg-indigo-50 text-indigo-700' : 'border-slate-200 text-slate-600 hover:text-slate-900'
            }`}
          >
            <Bookmark className={`h-3.5 w-3.5 ${isShortlisted ? 'fill-indigo-600' : ''}`} />
            {isShortlisted ? 'Shortlisted' : 'Shortlist'}
          </button>
          {portalUrl && (
            <a
              href={portalUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => portalLinkHelp(tender).onOpen?.()}
              title={portalLinkHelp(tender).title}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-200 px-2 text-[11.5px] font-medium text-slate-600 hover:text-slate-900"
            >
              Portal <ExternalLink className="h-3 w-3" />
            </a>
          )}
          <button type="button" onClick={onClose} aria-label="Close drawer" title="Close (Esc)" className={iconBtn}>
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        <span className={`rounded px-1 py-px text-[9.5px] font-bold tracking-wide ring-1 ring-inset ${STATE_PILL[tender.jurisdiction]}`}>
          {getJurisdictionMeta(tender.jurisdiction, tender.locationState).code}
        </span>
        <span className="font-mono text-[12px] font-semibold text-slate-800">{tender.tenderNumber}</span>
        {tender.eligibility !== 'UNKNOWN' && (
          <span className={`rounded px-1.5 py-px text-[10px] font-semibold ${eligibility.badgeClass}`}>{eligibility.shortLabel}</span>
        )}
        {(tender.sourceMode === 'manual' || tender.sourceMode === 'ireps_session') && (
          <span
            title={tender.sourceMode === 'ireps_session' ? 'Imported from an IREPS session a PCMR user logged into — verify the NIT on IREPS' : 'IREPS search is CAPTCHA + OTP gated; this tender was entered by an estimator — verify the NIT on IREPS'}
            className="rounded bg-slate-100 px-1.5 py-px text-[10px] font-medium text-slate-600"
          >
            {tender.sourceMode === 'ireps_session' ? 'Imported from IREPS login' : 'Entered from IREPS'}
          </span>
        )}
      </div>
      <h2 id="drawer-tender-title" className="mt-1.5 text-[15px] font-semibold leading-snug text-slate-900">
        {cleanTenderText(tender.title) || 'Untitled tender — refer NIT'}
      </h2>

      <dl className="mt-2.5 grid grid-cols-2 gap-px overflow-hidden rounded-md border border-slate-200 bg-slate-200 sm:grid-cols-[1.7fr_1fr_0.9fr_1.2fr]">
        <Meta label="Department" value={cleanTenderText(tender.authority) || tender.portalName} />
        <Meta label={tender.railwayDivision ? 'Railway division' : 'Location'} value={tender.railwayDivision ?? [district, tender.locationState].filter(Boolean).join(', ')} />
        <Meta label="Amount" value={formatTenderAmount(tender.estimatedValueCr)} mono />
        <Meta
          label="Closing"
          value={
            <span className="inline-flex items-center gap-1.5">
              {closing.date}
              <span className={`rounded px-1 py-px text-[9.5px] font-semibold ${countdown.className}`}>{countdown.label}</span>
            </span>
          }
        />
      </dl>
    </div>
  );
}

function Meta({ label, value, mono }: { label: string; value: ReactNode; mono?: boolean }) {
  return (
    <div className="min-w-0 bg-white px-2.5 py-1.5">
      <dt className="text-[10px] font-medium uppercase tracking-wide text-slate-400">{label}</dt>
      <dd title={typeof value === 'string' ? value : undefined} className={`line-clamp-2 text-[12px] leading-snug text-slate-800 ${mono ? 'font-mono font-semibold tabular-nums' : ''}`}>{value}</dd>
    </div>
  );
}
