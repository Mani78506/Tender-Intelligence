import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bell, BellOff, BellRing, CheckCircle2, Clock, ExternalLink, Globe, IndianRupee, Layers, Loader2, MapPin, Menu, RefreshCw, Search, Server, Timer, X } from 'lucide-react';
import { alertsSupported, requestAlertPermission, type AlertMode } from '../utils/alerts';
import { Dropdown, type DropdownOption } from './Dropdown';
import { AnimatePresence, motion } from 'motion/react';
import type {
  GroundingSource,
  PortalSyncStatus,
  StateScopeFilter,
  SyncMode,
  FeedMeta,
  TenderCategory,
  ValueBand,
  WorkspaceTab,
} from '../types/tender';
import { formatSyncTime } from '../utils/formatters';
import { DataSourcesList, useFreshness } from './DataSources';

interface TopHeaderProps {
  stateScope: StateScopeFilter;
  onChangeStateScope: (scope: StateScopeFilter) => void;
  searchQuery: string;
  /** True while the deferred search is still catching up with typing. */
  searchPending: boolean;
  /** Rows matching the current filters + search. */
  resultCount: number;
  onSearchChange: (value: string) => void;
  syncMode: SyncMode;
  syncLabel: string;
  lastSyncedAt: string | null;
  portals: PortalSyncStatus[];
  groundingSources: GroundingSource[];
  isSyncing: boolean;
  onSyncNow: () => void;
  onOpenMobileMenu: () => void;
  tabCounts: Record<WorkspaceTab, number>;
  /** Other states' portals in the feed, with tender counts. */
  otherStates: Array<{ name: string; count: number }>;
  valueBand: ValueBand;
  valueBandCounts: Record<ValueBand, number>;
  onValueBandChange: (band: ValueBand) => void;
  categoryFilter: 'ALL' | TenderCategory;
  onCategoryChange: (value: 'ALL' | TenderCategory) => void;
  feedMeta: FeedMeta | null;
  alertMode: AlertMode;
  onAlertModeChange: (mode: AlertMode) => void;
  /** Signed-in admin: diagnostics, Sync Live Portals and the Sync Center link. Clients see data sources only. */
  isAdmin: boolean;
  onOpenSyncCenter: () => void;
}

const STATE_OPTIONS: Array<{ value: StateScopeFilter; label: string; short: string; hint: string; divider?: boolean }> = [
  { value: 'ALL', label: 'All portals', short: 'All portals', hint: 'Every state, central and railway portal' },
  { value: 'TS', label: 'Telangana', short: 'Telangana', hint: 'tender.telangana.gov.in' },
  { value: 'AP', label: 'Andhra Pradesh', short: 'Andhra Pradesh', hint: 'tender.apeprocurement.gov.in' },
  { value: 'CENTRAL', label: 'Central / PSU / Banks', short: 'Central', hint: 'CPPP · etenders.gov.in (ministries, PSUs, banks, BARC)' },
  { value: 'GEM', label: 'GeM (e-Marketplace)', short: 'GeM', hint: 'bidplus.gem.gov.in — ministries, PSUs, banks, states' },
  { value: 'IREPS', label: 'IREPS (Railways)', short: 'IREPS', hint: 'Indian Railways · SCR / Waltair — added by estimators', divider: true },
];

const VALUE_OPTIONS: Array<{ value: ValueBand; label: string; short: string; hint?: string; divider?: boolean }> = [
  { value: 'ALL', label: 'All values', short: 'All values' },
  { value: 'UPTO_1', label: 'Up to ₹1 Cr', short: '≤ ₹1 Cr', hint: 'Small works · direct' },
  { value: 'B1_10', label: '₹1 – 10 Cr', short: '₹1–10 Cr', hint: 'Within PCMR turnover' },
  { value: 'B10_50', label: '₹10 – 50 Cr', short: '₹10–50 Cr', hint: 'Check bid capacity / JV' },
  { value: 'ABOVE_50', label: 'Above ₹50 Cr', short: '> ₹50 Cr', hint: 'JV / consortium' },
  { value: 'NA', label: 'Value not published', short: 'Refer NIT', hint: 'Amount missing in listing', divider: true },
];

const DOMAIN_OPTIONS: DropdownOption<'ALL' | TenderCategory>[] = [
  { value: 'ALL', label: 'All domains' },
  { value: 'Water & UGD', label: 'Water & UGD', hint: 'Water supply, UGD, WTP / STP' },
  { value: 'Drains & Roads', label: 'Drains & Roads', hint: 'SWD, drains, CC / BT roads' },
  { value: 'Buildings & Interiors', label: 'Buildings & Interiors', hint: 'Buildings, halls, interiors' },
  { value: 'Other', label: 'Other / supplies', hint: 'Goods, services and non-civil works' },
];

export function TopHeader({
  stateScope, onChangeStateScope, otherStates, searchQuery, searchPending, resultCount, onSearchChange, syncMode, syncLabel, lastSyncedAt, portals,
  groundingSources, isSyncing, onSyncNow, onOpenMobileMenu, tabCounts, valueBand, valueBandCounts, onValueBandChange, categoryFilter, onCategoryChange, feedMeta, alertMode, onAlertModeChange, isAdmin, onOpenSyncCenter,
}: TopHeaderProps) {
  const [showPortalPopover, setShowPortalPopover] = useState(false);
  const { items: freshness } = useFreshness(showPortalPopover ? 30_000 : 300_000);
  const popoverRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    function handleOutsideClick(e: MouseEvent) {
      if (
        popoverRef.current &&
        !popoverRef.current.contains(e.target as Node) &&
        !(e.target as Element).closest('[data-portal-diagnostics]')
      ) {
        setShowPortalPopover(false);
      }
    }
    if (showPortalPopover) document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [showPortalPopover]);

  // Press '/' anywhere outside inputs to focus tender search
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      const tag = document.activeElement?.tagName;
      if (e.key === '/' && tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const isLive = syncMode === 'live_grounded' || syncMode === 'live';
  const syncedAt = lastSyncedAt && !Number.isNaN(new Date(lastSyncedAt).getTime())
    ? new Date(lastSyncedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true })
    : null;
  const control = 'h-9 rounded-lg border text-[13px] transition-colors';

  return (
    <header className="sticky top-0 z-30 h-14 shrink-0 border-b border-slate-200 bg-white">
      <div className="@container flex h-full items-center gap-2.5 px-3 sm:px-4">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          aria-label="Open navigation menu"
          className={`lg:hidden grid w-9 shrink-0 place-items-center border-slate-200 text-slate-600 hover:bg-slate-50 ${control}`}
        >
          <Menu className="h-4 w-4" />
        </button>

        {/* State + value band */}
        <Dropdown
          label="Filter by state"
          icon={MapPin}
          value={stateScope}
          defaultValue="ALL"
          menuWidth={250}
          onChange={onChangeStateScope}
          options={[
            ...STATE_OPTIONS.map((o) => ({ ...o, count: tabCounts[o.value as WorkspaceTab] ?? 0 })),
            ...(otherStates.length
              ? [
                  { value: 'STATE' as StateScopeFilter, label: 'All other states', short: 'Other states', hint: `${otherStates.length} state portal${otherStates.length > 1 ? 's' : ''}`, count: otherStates.reduce((a, s) => a + s.count, 0) },
                  ...otherStates.map((st) => ({ value: `STATE:${st.name}` as StateScopeFilter, label: st.name, short: st.name, hint: 'State eProcurement portal', count: st.count })),
                ]
              : []),
          ]}
          className="max-w-[220px] @max-4xl:[&_.dd-count]:hidden"
        />
        <Dropdown
          label="Filter by tender value"
          icon={IndianRupee}
          value={valueBand}
          defaultValue="ALL"
          menuWidth={250}
          onChange={onValueBandChange}
          options={VALUE_OPTIONS.map((o) => ({ ...o, count: valueBandCounts[o.value] }))}
          className="hidden @xl:inline-flex max-w-[200px] @max-4xl:[&_.dd-count]:hidden"
        />

        {/* Search */}
        <div
          className={`group relative flex min-w-0 flex-1 items-center gap-2 bg-white px-3 min-w-[150px] @5xl:min-w-[240px] max-w-[560px] focus-within:border-indigo-500 focus-within:ring-[3px] focus-within:ring-indigo-500/15 ${control} ${
            searchQuery ? 'border-indigo-300' : 'border-slate-200 hover:border-slate-300'
          }`}
        >
          {searchPending ? (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-indigo-500" />
          ) : (
            <Search className={`h-4 w-4 shrink-0 ${searchQuery ? 'text-indigo-500' : 'text-slate-400 group-focus-within:text-indigo-500'}`} />
          )}
          <input
            ref={searchInputRef}
            type="search"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                if (searchQuery) onSearchChange('');
                else e.currentTarget.blur();
              }
            }}
            placeholder="Search tender ID, name, department, district…"
            aria-label="Search tenders by ID, name, department or location"
            autoComplete="off"
            spellCheck={false}
            className="h-full min-w-0 flex-1 bg-transparent text-[13px] text-slate-900 placeholder:text-slate-400 focus:outline-none [&::-webkit-search-cancel-button]:hidden"
          />
          {searchQuery ? (
            <>
              <span
                aria-live="polite"
                className={`hidden shrink-0 rounded px-1.5 py-0.5 font-mono text-[11px] tabular-nums sm:inline ${
                  resultCount === 0 ? 'bg-red-50 text-red-600' : 'bg-indigo-50 text-indigo-700'
                }`}
              >
                {resultCount.toLocaleString('en-IN')} {resultCount === 1 ? 'match' : 'matches'}
              </span>
              <button
                type="button"
                onClick={() => {
                  onSearchChange('');
                  searchInputRef.current?.focus();
                }}
                aria-label="Clear search"
                title="Clear (Esc)"
                className="-mr-1 grid h-6 w-6 shrink-0 place-items-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </>
          ) : (
            <kbd className="pointer-events-none hidden h-5 shrink-0 items-center rounded border border-slate-200 bg-slate-50 px-1.5 font-mono text-[11px] text-slate-400 sm:inline-flex group-focus-within:hidden">
              /
            </kbd>
          )}
        </div>

        {/* Domain filter */}
        <Dropdown
          label="Filter by domain"
          icon={Layers}
          value={categoryFilter}
          defaultValue="ALL"
          menuWidth={250}
          onChange={onCategoryChange}
          options={DOMAIN_OPTIONS}
          className="hidden @4xl:inline-flex max-w-[210px]"
        />

        {/* New-tender alerts */}
        <AlertsButton mode={alertMode} onChange={onAlertModeChange} />

        {/* Live sync status */}
        <div className="relative ml-auto shrink-0" ref={popoverRef}>
          <button
            type="button"
            onClick={() => setShowPortalPopover((prev) => !prev)}
            aria-label={`Portal status: ${syncLabel}`}
            aria-expanded={showPortalPopover}
            title={`${syncLabel} — click for portal details`}
            className={`inline-flex items-center gap-2 px-3 font-medium whitespace-nowrap ${control} ${
              isLive ? 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100/70' : 'border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100/70'
            }`}
          >
            <span className={`h-2 w-2 shrink-0 rounded-full ${isSyncing ? 'animate-pulse' : ''} ${isLive ? 'bg-emerald-500' : 'bg-amber-500'}`} />
            <span className="hidden @4xl:inline">{isSyncing ? 'Syncing' : isLive ? 'Live' : 'Cached'}</span>
            {syncedAt && <span className="hidden @7xl:inline font-mono text-[11.5px] tabular-nums opacity-70">{syncedAt}</span>}
          </button>

          {createPortal(
            <AnimatePresence>
              {showPortalPopover && (
                <motion.div
                  initial={{ opacity: 0, y: 6, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 4, scale: 0.98 }}
                  transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                  data-portal-diagnostics
                  className="fixed right-3 top-[60px] z-50 max-h-[80vh] w-[min(420px,calc(100vw-24px))] overflow-y-auto rounded-lg border border-slate-200 bg-white p-4 shadow-xl"
                >
                  {isAdmin ? (
                    <>
                  <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-3">
                    <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
                      <Server className="h-3.5 w-3.5 text-slate-500" />
                      <span>Portal Feed Diagnostics</span>
                    </div>
                    <span className="font-mono text-[11px] tabular-nums text-slate-500">Synced {formatSyncTime(lastSyncedAt)}</span>
                  </div>
                  <div className="mt-2 text-[11px] text-slate-600">{syncLabel}</div>
                  <div className="mt-3 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
                    <div className="flex items-center gap-1.5 font-semibold text-slate-800">
                      <Timer className="h-3.5 w-3.5 text-slate-500" />
                      {feedMeta?.autoRefreshMinutes ? `Automatic refresh every ${feedMeta.autoRefreshMinutes} min` : 'Automatic refresh off — sync on demand'}
                    </div>
                    <div className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 font-mono tabular-nums">
                      <span className="font-sans text-slate-500">Last success</span>
                      <span>{feedMeta?.lastSuccessAt ? fmtTime(feedMeta.lastSuccessAt) : '—'}</span>
                      <span className="font-sans text-slate-500">Next sync</span>
                      <span>{feedMeta?.refreshing ? 'running now…' : feedMeta?.nextSyncAt ? fmtTime(feedMeta.nextSyncAt) : '—'}</span>
                      <span className="font-sans text-slate-500">Last change</span>
                      <span>
                        {feedMeta?.lastChange
                          ? `+${feedMeta.lastChange.added} new · ${feedMeta.lastChange.dateRevised} revised · −${feedMeta.lastChange.removed} (${fmtTime(feedMeta.lastChange.at)})`
                          : 'none since tracking began'}
                      </span>
                    </div>
                  </div>
                  <div className="mt-3 space-y-2.5">
                    {portals.map((portal) => (
                      <div
                        key={`${portal.jurisdiction}-${portal.domain}`}
                        className="flex items-start justify-between gap-3 border-b border-slate-100 pb-2.5 text-xs last:border-b-0 last:pb-0"
                      >
                        <div className="min-w-0">
                          <div className="truncate font-semibold text-slate-800">{portal.portal}</div>
                          <div className="truncate font-mono text-[11px] text-slate-500">{portal.domain}</div>
                          <div className="mt-0.5 text-[11px] leading-snug text-slate-600">{portal.note}</div>
                        </div>
                        <span
                          className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[11px] font-semibold ${
                            portal.status === 'live' ? 'text-emerald-700' : 'text-amber-700'
                          }`}
                        >
                          {portal.status === 'live' ? <CheckCircle2 className="h-3.5 w-3.5" /> : <Clock className="h-3.5 w-3.5" />}
                          {portal.status === 'live' ? `Live (${portal.fetchedCount})` : `Unavailable (${portal.fetchedCount})`}
                        </span>
                      </div>
                    ))}
                  </div>
                  <div className="mt-3 border-t border-slate-200 pt-3">
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <span className="text-[11px] font-bold text-slate-800">What clients see</span>
                      <button
                        type="button"
                        onClick={() => {
                          setShowPortalPopover(false);
                          onOpenSyncCenter();
                        }}
                        className="text-[11.5px] font-semibold text-indigo-600 hover:text-indigo-800"
                      >
                        Open Sync Center →
                      </button>
                    </div>
                    <DataSourcesList items={freshness} />
                  </div>
                    </>
                  ) : (
                    <>
                  <div className="flex items-center gap-2 border-b border-slate-100 pb-3 text-xs font-semibold text-slate-900">
                    <Server className="h-3.5 w-3.5 text-slate-500" />
                    Data sources
                  </div>
                  <p className="mt-2 mb-3 text-[11.5px] leading-snug text-slate-500">Where the tenders come from and when each source was last updated (IST).</p>
                  <DataSourcesList items={freshness} />
                    </>
                  )}
                  {isAdmin && groundingSources.length > 0 && (
                    <div className="mt-3 border-t border-slate-200 pt-3">
                      <div className="mb-2 flex items-center gap-1.5 text-[11px] font-bold text-slate-800">
                        <Globe className="h-3.5 w-3.5 text-emerald-600" />
                        <span>Grounding Sources ({groundingSources.length})</span>
                      </div>
                      <ul className="max-h-40 space-y-1 overflow-y-auto pr-1">
                        {groundingSources.slice(0, 10).map((src, idx) => (
                          <li key={idx}>
                            <a
                              href={src.uri}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="flex items-center justify-between gap-2 rounded px-2 py-1 text-[11px] text-indigo-700 hover:bg-indigo-50"
                            >
                              <span className="truncate font-medium">{src.title}</span>
                              <ExternalLink className="h-3 w-3 shrink-0" />
                            </a>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </motion.div>
              )}
            </AnimatePresence>,
            document.body
          )}
        </div>

        {/* Sync button (admin) */}
        {isAdmin && (
        <button
          type="button"
          onClick={onSyncNow}
          aria-label={isSyncing ? 'Syncing portals' : 'Sync live portals'}
          title="Sync Live Portals"
          disabled={isSyncing}
          className={`inline-flex shrink-0 items-center gap-2 border-slate-900 bg-slate-900 px-3 font-semibold text-white whitespace-nowrap hover:bg-slate-800 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-slate-900/25 ${control}`}
        >
          <RefreshCw className={`h-4 w-4 ${isSyncing ? 'animate-spin' : ''}`} />
          <span className="hidden @6xl:inline">{isSyncing ? 'Syncing…' : 'Sync Live Portals'}</span>
        </button>
        )}
      </div>
    </header>
  );
}

function fmtTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const sameDay = d.toDateString() === new Date().toDateString();
  return d.toLocaleString('en-IN', sameDay ? { hour: '2-digit', minute: '2-digit', hour12: true } : { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true });
}

const ALERT_OPTIONS: Array<{ value: AlertMode; label: string; hint: string }> = [
  { value: 'off', label: 'Off', hint: 'No alerts' },
  { value: 'preferred', label: 'PCMR-preferred only', hint: 'UGD, water, drains & buildings in TS / AP' },
  { value: 'all', label: 'All new tenders', hint: 'Every newly published tender' },
];

function AlertsButton({ mode, onChange }: { mode: AlertMode; onChange: (m: AlertMode) => void }) {
  const [open, setOpen] = useState(false);
  const [permission, setPermission] = useState<NotificationPermission | 'unsupported'>(() => (alertsSupported() ? Notification.permission : 'unsupported'));
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const choose = async (m: AlertMode) => {
    onChange(m);
    if (m !== 'off') setPermission(await requestAlertPermission());
  };

  const Icon = mode === 'off' ? BellOff : permission === 'granted' ? BellRing : Bell;
  return (
    <div ref={ref} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label="New tender alerts"
        aria-expanded={open}
        title={mode === 'off' ? 'New tender alerts: off' : `New tender alerts: ${mode === 'all' ? 'all new tenders' : 'PCMR-preferred'}`}
        className={`grid h-9 w-9 place-items-center rounded-lg border transition-colors ${
          mode === 'off' ? 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50' : 'border-indigo-300 bg-indigo-50 text-indigo-700 hover:bg-indigo-100'
        }`}
      >
        <Icon className="h-4 w-4" />
      </button>
      {open && (
        <div className="absolute right-0 top-11 z-50 w-72 rounded-lg border border-slate-200 bg-white p-1.5 shadow-[0_10px_30px_-8px_rgba(15,23,42,0.25)] animate-[dd-in_120ms_ease-out]">
          <div className="px-2.5 pb-1.5 pt-1">
            <div className="text-[12.5px] font-semibold text-slate-900">New tender alerts</div>
            <p className="mt-0.5 text-[11px] leading-snug text-slate-500">Desktop notification when the automatic sync finds newly published tenders.</p>
          </div>
          {ALERT_OPTIONS.map((o) => (
            <button
              key={o.value}
              type="button"
              role="menuitemradio"
              aria-checked={mode === o.value}
              onClick={() => void choose(o.value)}
              className={`flex w-full items-start gap-2 rounded-md px-2.5 py-1.5 text-left hover:bg-slate-100 ${mode === o.value ? 'bg-slate-50' : ''}`}
            >
              <span className={`mt-1 grid h-3.5 w-3.5 shrink-0 place-items-center rounded-full border ${mode === o.value ? 'border-indigo-600' : 'border-slate-300'}`}>
                {mode === o.value && <span className="h-1.5 w-1.5 rounded-full bg-indigo-600" />}
              </span>
              <span>
                <span className={`block text-[12.5px] ${mode === o.value ? 'font-semibold text-slate-900' : 'text-slate-700'}`}>{o.label}</span>
                <span className="block text-[11px] text-slate-400">{o.hint}</span>
              </span>
            </button>
          ))}
          {mode !== 'off' && permission !== 'granted' && (
            <div className="mx-1.5 mb-1 mt-1.5 rounded-md bg-amber-50 px-2.5 py-2 text-[11px] leading-snug text-amber-800">
              {permission === 'unsupported'
                ? 'This browser does not support desktop notifications — alerts appear inside the app.'
                : permission === 'denied'
                  ? 'Notifications are blocked for this site. Allow them in the browser’s site settings (lock icon) — until then alerts appear inside the app.'
                  : 'Allow notifications when the browser asks.'}
            </div>
          )}
          {mode !== 'off' && (
            <p className="px-2.5 pb-1 pt-1.5 text-[10.5px] leading-snug text-slate-400">Works while the app is open in a tab (it can be in the background).</p>
          )}
        </div>
      )}
    </div>
  );
}
