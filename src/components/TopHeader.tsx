import { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  ExternalLink,
  Globe,
  Menu,
  RefreshCw,
  Search,
  Server,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type {
  GroundingSource,
  PortalSyncStatus,
  StateScopeFilter,
  SyncMode,
} from '../types/tender';
import { formatSyncTime } from '../utils/formatters';

interface TopHeaderProps {
  stateScope: StateScopeFilter;
  onChangeStateScope: (scope: StateScopeFilter) => void;
  searchQuery: string;
  onSearchChange: (value: string) => void;
  syncMode: SyncMode;
  syncLabel: string;
  lastSyncedAt: string | null;
  portals: PortalSyncStatus[];
  groundingSources: GroundingSource[];
  isSyncing: boolean;
  onSyncNow: () => void;
  onOpenMobileMenu: () => void;
}

const STATE_OPTIONS: Array<{
  value: StateScopeFilter;
  label: string;
  shortLabel: string;
}> = [
  { value: 'ALL', label: 'All States (TS + AP + Central)', shortLabel: 'All States' },
  { value: 'TS', label: 'Telangana Only', shortLabel: 'Telangana' },
  { value: 'AP', label: 'Andhra Pradesh Only', shortLabel: 'Andhra Pradesh' },
  { value: 'CENTRAL', label: 'Central PSUs', shortLabel: 'Central PSUs' },
];

export function TopHeader({
  stateScope,
  onChangeStateScope,
  searchQuery,
  onSearchChange,
  syncMode,
  syncLabel,
  lastSyncedAt,
  portals,
  groundingSources,
  isSyncing,
  onSyncNow,
  onOpenMobileMenu,
}: TopHeaderProps) {
  const [showPortalPopover, setShowPortalPopover] = useState(false);
  const popoverRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    function handleOutsideClick(e: MouseEvent) {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setShowPortalPopover(false);
      }
    }
    if (showPortalPopover) {
      document.addEventListener('mousedown', handleOutsideClick);
    }
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [showPortalPopover]);

  // Press '/' anywhere outside inputs to focus tender search
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (
        e.key === '/' &&
        document.activeElement?.tagName !== 'INPUT' &&
        document.activeElement?.tagName !== 'TEXTAREA' &&
        document.activeElement?.tagName !== 'SELECT'
      ) {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const isLive = syncMode === 'live_grounded' || syncMode === 'live';

  return (
    <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-xs border-b border-slate-200">
      <div className="px-4 sm:px-6 lg:px-8 py-3 flex flex-wrap items-center justify-between gap-3">
        {/* Left Zone: Mobile Menu + Global State Quick-Switcher */}
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onOpenMobileMenu}
            aria-label="Open navigation menu"
            className="lg:hidden inline-flex items-center justify-center rounded-lg border border-slate-200 p-2 text-slate-600 hover:bg-slate-50 hover:text-slate-900 transition-colors"
          >
            <Menu className="h-4 w-4" />
          </button>

          <div
            role="group"
            aria-label="Global State Quick-Switcher"
            className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-100 border border-slate-200/80 overflow-x-auto max-w-full"
          >
            {STATE_OPTIONS.map((option) => {
              const active = stateScope === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => onChangeStateScope(option.value)}
                  className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-all whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 ${
                    active
                      ? 'bg-white text-slate-900 shadow-xs border border-slate-200/80'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <span className="hidden 2xl:inline">{option.label}</span>
                  <span className="2xl:hidden">{option.shortLabel}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right Zone: Search + Live Portal Status Pill + Sync Button */}
        <div className="flex items-center gap-2.5 flex-wrap sm:flex-nowrap ml-auto">
          {/* Quick Search with '/' shortcut hint */}
          <div className="relative w-full sm:w-52 xl:w-60">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Search tender, authority, city..."
              aria-label="Search tenders"
              className="w-full rounded-lg border border-slate-200 bg-slate-50/70 pl-8 pr-8 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/15 transition-colors"
            />
            {searchQuery ? (
              <button
                type="button"
                onClick={() => onSearchChange('')}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-0.5 cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            ) : (
              <kbd className="pointer-events-none hidden sm:inline-flex items-center justify-center absolute right-2 top-1/2 -translate-y-1/2 h-4 min-w-[18px] px-1 rounded border border-slate-200 bg-white font-mono text-[10px] text-slate-400">
                /
              </kbd>
            )}
          </div>

          {/* Live Portal Sync Status Pill */}
          <div className="relative" ref={popoverRef}>
            <button
              type="button"
              onClick={() => setShowPortalPopover((prev) => !prev)}
              className={`inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-semibold border transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40 ${
                isLive
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100/70'
                  : 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100/70'
              }`}
              title="Inspect live Google Search Grounding & NIC portal diagnostics"
            >
              <span
                className={`h-2 w-2 rounded-full shrink-0 ${
                  isLive ? 'bg-emerald-500' : 'bg-amber-500'
                }`}
              />
              <span>
                {syncLabel ||
                  (isLive
                    ? 'Live Real-Time Sync (Google Grounded)'
                    : 'Cached Real-Time Feed')}
              </span>
            </button>

            <AnimatePresence>
              {showPortalPopover && (
                <motion.div
                  initial={{ opacity: 0, y: 6, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 4, scale: 0.98 }}
                  transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                  className="absolute right-0 mt-2 w-80 sm:w-[430px] rounded-xl bg-white border border-slate-200 shadow-xl p-4 z-50 max-h-[80vh] overflow-y-auto"
                >
                  <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
                    <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
                      <Server className="h-3.5 w-3.5 text-slate-500" />
                      <span>Government Portal Feed Diagnostics</span>
                    </div>
                    <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                      Synced {formatSyncTime(lastSyncedAt)}
                    </span>
                  </div>

                  {/* Pipeline Tier Status */}
                  <div className="mt-3 space-y-2.5">
                    {portals.map((portal) => (
                      <div
                        key={`${portal.jurisdiction}-${portal.domain}`}
                        className="flex items-start justify-between gap-3 text-xs pb-2.5 border-b border-slate-100 last:border-b-0 last:pb-0"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-800 truncate">
                            {portal.portal}
                          </div>
                          <div className="font-mono text-[11px] text-slate-500 truncate">
                            {portal.domain}
                          </div>
                          <div className="text-[11px] text-slate-600 mt-0.5 leading-snug">
                            {portal.note}
                          </div>
                        </div>
                        <span
                          className={`inline-flex items-center gap-1 text-[11px] font-semibold whitespace-nowrap shrink-0 ${
                            portal.status === 'live' ? 'text-emerald-700' : 'text-amber-700'
                          }`}
                        >
                          {portal.status === 'live' ? (
                            <CheckCircle2 className="h-3.5 w-3.5" />
                          ) : (
                            <Clock className="h-3.5 w-3.5" />
                          )}
                          {portal.status === 'live'
                            ? `Live (${portal.fetchedCount})`
                            : `Unavailable (${portal.fetchedCount})`}
                        </span>
                      </div>
                    ))}
                  </div>

                  {/* Verified Grounding Source URLs */}
                  {groundingSources.length > 0 && (
                    <div className="mt-3 pt-3 border-t border-slate-200">
                      <div className="flex items-center gap-1.5 text-[11px] font-bold text-slate-800 mb-2">
                        <Globe className="h-3.5 w-3.5 text-emerald-600" />
                        <span>
                          Verified Google Grounding Sources ({groundingSources.length})
                        </span>
                      </div>
                      <ul className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                        {groundingSources.slice(0, 10).map((src, idx) => (
                          <li key={idx}>
                            <a
                              href={src.uri}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="flex items-center justify-between gap-2 rounded-md px-2 py-1 text-[11px] text-indigo-700 hover:bg-indigo-50 transition-colors"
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
            </AnimatePresence>
          </div>

          {/* Sync Live Portals Action Button */}
          <button
            type="button"
            onClick={onSyncNow}
            disabled={isSyncing}
            className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/40"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
            <span>{isSyncing ? 'Syncing...' : 'Sync Live Portals'}</span>
          </button>
        </div>
      </div>
    </header>
  );
}
