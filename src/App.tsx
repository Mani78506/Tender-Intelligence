import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Sidebar } from './components/Sidebar';
import { TopHeader } from './components/TopHeader';
import { TenderTable, type SortOption } from './components/TenderTable';
import { TenderDrawer } from './components/TenderDrawer';
import { ToastStack, type ToastItem } from './components/Toast';
import {
  RfqLogView,
  ShortlistedView,
  VendorsDirectoryView,
} from './components/SecondaryViews';
import type {
  DrawerTab,
  EligibilityStatus,
  FeedMeta,
  GroundingSource,
  LiveTendersResponse,
  PortalSyncStatus,
  RfqDispatchRecord,
  SidebarView,
  StateScopeFilter,
  SyncMode,
  Tender,
  TenderAIAnalysis,
  TenderCategory,
  ValueBand,
  Vendor,
  WorkspaceTab,
} from './types/tender';
import { formatDateShort, getEligibilityMeta, getValueBand, hasPublishedValue } from './utils/formatters';
import { getTenderRelevance } from './utils/relevance';
import { buildSearchIndex, matchesQuery, parseQuery, scoreMatch, type SearchIndexEntry } from './utils/search';
import { CompanyWorkspace, useCompanyData } from './components/CompanyWorkspace';
import { IrepsSyncDialog } from './components/IrepsSyncDialog';
import { AdminSignIn, useAdmin } from './components/AdminAccess';
import { SyncCenter } from './components/SyncCenter';
import { isDue, useFreshness } from './components/DataSources';
import { loadAlertMode, notifyNewTenders, saveAlertMode, type AlertMode } from './utils/alerts';
import { AddIrepsTender } from './components/AddIrepsTender';
import { matchTender, pqFilterMatches, type PqFilter, type PqMatch } from './utils/pqMatch';
import { useNitSummaries } from './utils/useNitSummaries';
import { isAssistedActive, type AssistedStatus } from './types/ireps';

const SHORTLIST_STORAGE_KEY = 'pcmr_shortlisted_tender_ids_v1';
const SIDEBAR_STORAGE_KEY = 'pcmr_sidebar_collapsed_v1';

const VIEW_TITLES: Partial<Record<SidebarView, string>> = {
  INTELLIGENCE: 'All Live Tenders',
  PREFERRED_TENDERS: 'Preferred for PCMR',
  CLOSING_TENDERS: 'Closing Within 7 Days',
  NEW_TENDERS: 'New in Last 24 Hours',
};

const TENDER_VIEWS: SidebarView[] = ['INTELLIGENCE', 'PREFERRED_TENDERS', 'CLOSING_TENDERS', 'NEW_TENDERS'];

export interface PendingFeed {
  response: LiveTendersResponse;
  added: Tender[];
  revised: Tender[];
  removed: number;
}

/** What changed between the tenders on screen and a newer feed. */
function diffFeeds(current: Tender[], next: Tender[]) {
  const cur = new Map(current.map((t) => [t.id, t]));
  // A portal's first import (baseline) is not "new tenders" — no banner/alerts for thousands of existing listings
  const added = next.filter((t) => !cur.has(t.id) && !t.baseline);
  const revised = next.filter((t) => {
    const c = cur.get(t.id);
    return !!c && Math.abs(Date.parse(c.closingDate) - Date.parse(t.closingDate)) >= 60_000;
  });
  const nextIds = new Set(next.map((t) => t.id));
  return { added, revised, removed: current.filter((t) => !nextIds.has(t.id)).length };
}

const isPreferredForPcmr = (t: Tender) =>
  t.jurisdiction !== 'CENTRAL' && getTenderRelevance(t.title, t.authority) === 'High Fit';
const isClosingSoon = (t: Tender) => t.daysRemaining >= 0 && t.daysRemaining <= 7;

function loadShortlist(): Set<string> {
  try {
    const raw = window.localStorage.getItem(SHORTLIST_STORAGE_KEY);
    if (!raw) return new Set(['ts-hmda-01', 'ap-vpa-11', 'cen-barc-20']);
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return new Set(parsed.filter((item): item is string => typeof item === 'string'));
    }
  } catch {
    // Ignore storage read errors in restricted iframe environments
  }
  return new Set(['ts-hmda-01', 'ap-vpa-11', 'cen-barc-20']);
}

function escapeCsvCell(value: string | number): string {
  const str = String(value);
  if (/[",\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export default function App() {
  const [activeView, setActiveView] = useState<SidebarView>('INTELLIGENCE');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem(SIDEBAR_STORAGE_KEY, sidebarCollapsed ? '1' : '0');
    } catch {
      // Ignore storage write issues
    }
  }, [sidebarCollapsed]);
  const [pqTender, setPqTender] = useState<Tender | null>(null);
  const company = useCompanyData();

  // Live portal tender feed state
  const [tenders, setTenders] = useState<Tender[]>([]);
  const [portals, setPortals] = useState<PortalSyncStatus[]>([]);
  const [groundingSources, setGroundingSources] = useState<GroundingSource[]>([]);
  const [syncMode, setSyncMode] = useState<SyncMode>('cached');
  const [syncLabel, setSyncLabel] = useState<string>('Syncing Live Portals...');
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [loadingTenders, setLoadingTenders] = useState(true);
  const [isSyncing, setIsSyncing] = useState(false);
  const [feedError, setFeedError] = useState<string | null>(null);
  const [feedMeta, setFeedMeta] = useState<FeedMeta | null>(null);
  const [pendingFeed, setPendingFeed] = useState<PendingFeed | null>(null);
  const [irepsDialogOpen, setIrepsDialogOpen] = useState(false);
  const [assisted, setAssisted] = useState<AssistedStatus | null>(null);
  const [alertMode, setAlertModeState] = useState<AlertMode>(() => loadAlertMode());
  const appliedVersion = useRef<number | null>(null);
  const pendingVersion = useRef<number | null>(null);
  const tendersRef = useRef<Tender[]>([]);
  const alertModeRef = useRef(alertMode);
  useEffect(() => {
    alertModeRef.current = alertMode;
  }, [alertMode]);
  const setAlertMode = useCallback((mode: AlertMode) => {
    saveAlertMode(mode);
    setAlertModeState(mode);
  }, []);

  /** Put a feed response on screen (single place that applies server data). */
  const applyFeed = useCallback((data: LiveTendersResponse) => {
    setTenders(data.tenders);
    tendersRef.current = data.tenders;
    setPortals(data.portals);
    setGroundingSources(Array.isArray(data.groundingSources) ? data.groundingSources : []);
    setSyncMode(data.syncMode);
    setSyncLabel(data.syncLabel || 'Live Portal Sync');
    setLastSyncedAt(data.lastSyncedAt);
    if (data.feed) {
      setFeedMeta(data.feed);
      appliedVersion.current = data.feed.version;
    }
    pendingVersion.current = null;
    setPendingFeed(null);
  }, []);

  // Vendors & RFQ history
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [rfqHistory, setRfqHistory] = useState<RfqDispatchRecord[]>([]);

  // Global State Switcher + Filter Controls
  const [stateScope, setStateScope] = useState<StateScopeFilter>('ALL');
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('ALL');
  const [coreOnly, setCoreOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [valueBand, setValueBand] = useState<ValueBand>('ALL');
  const [districtFilter, setDistrictFilter] = useState('ALL');
  const [eligibilityFilter, setEligibilityFilter] = useState<'ALL' | EligibilityStatus>('ALL');
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | TenderCategory>('ALL');
  const [closingSoonOnly, setClosingSoonOnly] = useState(false);
  const [pqFilter, setPqFilter] = useState<PqFilter>('ALL');
  const [sortBy, setSortBy] = useState<SortOption>('NEWEST');

  // Shortlist persistence
  const [shortlistedIds, setShortlistedIds] = useState<Set<string>>(() => loadShortlist());

  // Slide-over drawer + AI Analysis cache
  const [selectedTender, setSelectedTender] = useState<Tender | null>(null);
  const [drawerInitialTab, setDrawerInitialTab] = useState<DrawerTab>('PQ');
  const [analysesById, setAnalysesById] = useState<Record<string, TenderAIAnalysis>>({});
  const [analysisLoadingId, setAnalysisLoadingId] = useState<string | null>(null);
  const [analysisErrorsById, setAnalysisErrorsById] = useState<Record<string, string>>({});

  // Toast notifications
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const pushToast = useCallback((message: string, tone: 'success' | 'info' = 'success') => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev.slice(-2), { id, message, tone }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3400);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  // Persist shortlist
  useEffect(() => {
    try {
      window.localStorage.setItem(
        SHORTLIST_STORAGE_KEY,
        JSON.stringify(Array.from(shortlistedIds))
      );
    } catch {
      // Ignore storage write issues
    }
  }, [shortlistedIds]);

  // Fetch tenders from /api/tenders/live
  const loadTenders = useCallback(
    async (forceRefresh = false) => {
      if (forceRefresh) {
        setIsSyncing(true);
      } else {
        setLoadingTenders(true);
      }
      setFeedError(null);

      try {
        const url = forceRefresh ? '/api/tenders/live?refresh=true' : '/api/tenders/live';
        const response = await fetch(url, { signal: AbortSignal.timeout(25000) });
        if (!response.ok) {
          throw new Error(`Sync failed with HTTP ${response.status}`);
        }
        const data = (await response.json()) as LiveTendersResponse;
        applyFeed(data);
        if (data.refreshing) {
          if (forceRefresh) pushToast('Refresh started. Showing the previous results while portals respond.', 'info');
          void (async () => {
            for (let attempt = 0; attempt < 26; attempt++) {
              await new Promise((resolve) => window.setTimeout(resolve, 5000));
              try {
                const poll = await fetch('/api/tenders/live', { signal: AbortSignal.timeout(10000) });
                if (!poll.ok) continue;
                const next = (await poll.json()) as LiveTendersResponse;
                if (next.refreshing) continue;
                applyFeed(next);
                if (forceRefresh) pushToast(`${next.syncLabel}: ${next.tenders.length} tenders available.`);
                return;
              } catch { /* Retry while the refresh is in progress. */ }
            }
            if (forceRefresh) pushToast('Refresh is taking longer than expected. Existing results remain visible.', 'info');
          })();
        } else if (forceRefresh) {
          const at = data.feed?.lastSuccessAt ? new Date(data.feed.lastSuccessAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : null;
          pushToast(at ? `Feed is up to date — portals were synced at ${at}.` : `${data.tenders.length} tenders available.`, 'info');
        }
      } catch (err) {
        setFeedError(
          err instanceof Error && err.name === 'TimeoutError'
            ? 'The tender feed is still loading. Please try again shortly.'
            : err instanceof Error
            ? err.message
            : 'Unable to fetch government tender feeds right now.'
        );
      } finally {
        setLoadingTenders(false);
        setIsSyncing(false);
      }
    },
    [pushToast, applyFeed]
  );

  const pendingFeedRef = useRef<PendingFeed | null>(null);
  useEffect(() => {
    pendingFeedRef.current = pendingFeed;
  }, [pendingFeed]);
  const applyPendingFeed = useCallback(() => {
    const p = pendingFeedRef.current;
    if (p) applyFeed(p.response);
  }, [applyFeed]);

  /*
   * Automatic updates: poll the cheap /status endpoint every minute. When the server's feed version
   * changes, fetch the new feed and compare with what is on screen. Unchanged → apply silently;
   * new / revised / removed tenders → show an "updates available" banner (never reshuffle mid-work)
   * and fire desktop alerts. Polls in background tabs only when alerts are enabled.
   */
  useEffect(() => {
    let stopped = false;
    let busy = false;
    const check = async () => {
      if (busy || (document.hidden && alertModeRef.current === 'off')) return;
      busy = true;
      try {
        const r = await fetch('/api/tenders/status', { cache: 'no-store', signal: AbortSignal.timeout(10000) });
        if (!r.ok) return;
        const meta = (await r.json()) as FeedMeta;
        if (stopped) return;
        setFeedMeta(meta);
        if (meta.refreshing || appliedVersion.current === null) return;
        if (meta.version === appliedVersion.current || meta.version === pendingVersion.current) return;
        const lr = await fetch('/api/tenders/live', { cache: 'no-store', signal: AbortSignal.timeout(25000) });
        if (!lr.ok || stopped) return;
        const next = (await lr.json()) as LiveTendersResponse;
        const d = diffFeeds(tendersRef.current, next.tenders);
        if (!tendersRef.current.length || (!d.added.length && !d.revised.length && !d.removed)) {
          applyFeed(next);
          return;
        }
        pendingVersion.current = next.feed?.version ?? meta.version;
        setPendingFeed({ response: next, ...d });
        const announced = notifyNewTenders(d.added, alertModeRef.current, isPreferredForPcmr, () => {
          applyFeed(next);
          setActiveView('NEW_TENDERS');
        });
        if (!document.hidden && d.added.length) {
          pushToast(
            announced.length
              ? `${announced.length} new ${alertModeRef.current === 'preferred' ? 'PCMR-preferred ' : ''}tender${announced.length > 1 ? 's' : ''} published — click "Show updates".`
              : `${d.added.length} new tender${d.added.length > 1 ? 's' : ''} available — click "Show updates".`,
            'info'
          );
        }
      } catch {
        /* network blip — try again next tick */
      } finally {
        busy = false;
      }
    };
    const id = window.setInterval(() => void check(), 60_000);
    const onVisible = () => {
      if (!document.hidden) void check();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [applyFeed, pushToast]);

  /* ---------- Assisted IREPS sync (user logs in; visible tenders are imported) ---------- */
  // IREPS sync with the login inside the app (CAPTCHA + mobile → OTP → every results page)
  const [irepsSyncOpen, setIrepsSyncOpen] = useState(false);
  // Clients browse; admins (signed in) run the daily portal sync
  const admin = useAdmin();
  const [adminSignInOpen, setAdminSignInOpen] = useState(false);
  const { items: freshness, reload: reloadFreshness } = useFreshness(300_000);
  const syncDueCount = admin.admin ? (freshness ?? []).filter(isDue).length : 0;
  const startAssistedSync = useCallback(async () => {
    try {
      const res = await fetch('/api/ireps/assisted-sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ timeoutSec: 120 }) });
      setAssisted((await res.json()) as AssistedStatus);
    } catch {
      setAssisted({ id: null, state: 'error', message: 'Could not reach the server to start the IREPS session.', startedAt: null, loginDeadline: null, captured: 0, skipped: 0, errorCode: 'BROWSER' });
    }
  }, []);
  const cancelAssistedSync = useCallback(async () => {
    await fetch('/api/ireps/assisted-sync/cancel', { method: 'POST' }).catch(() => {});
  }, []);

  // Resume the banner if a session is already running (e.g. page reloaded)
  useEffect(() => {
    fetch('/api/ireps/assisted-sync')
      .then((r) => (r.ok ? r.json() : null))
      .then((st: AssistedStatus | null) => st && isAssistedActive(st) && setAssisted(st))
      .catch(() => {});
  }, []);

  // Poll progress while a session is active; import into the register when it finishes
  const assistedActive = isAssistedActive(assisted);
  useEffect(() => {
    if (!assistedActive) return;
    const id = window.setInterval(async () => {
      try {
        const st = (await (await fetch('/api/ireps/assisted-sync', { cache: 'no-store' })).json()) as AssistedStatus;
        setAssisted(st);
        if (st.state === 'done') {
          pushToast(`IREPS: ${st.added ?? 0} new, ${st.updated ?? 0} refreshed tender(s) imported from your session.`);
          void loadTenders(false);
        }
      } catch {
        /* keep polling */
      }
    }, 1500);
    return () => window.clearInterval(id);
  }, [assistedActive, pushToast, loadTenders]);

  // Fetch initial tenders, vendors, and RFQ history
  useEffect(() => {
    void loadTenders(false);

    fetch('/api/vendors')
      .then((res) => (res.ok ? res.json() : { vendors: [] }))
      .then((data: { vendors?: Vendor[] }) => {
        if (Array.isArray(data.vendors)) setVendors(data.vendors);
      })
      .catch(() => {});

    fetch('/api/rfq/history')
      .then((res) => (res.ok ? res.json() : { history: [] }))
      .then((data: { history?: RfqDispatchRecord[] }) => {
        if (Array.isArray(data.history)) setRfqHistory(data.history);
      })
      .catch(() => {});
  }, [loadTenders]);

  // Trigger Gemini AI Analysis via /api/tenders/analyze
  const handleRunAnalysis = useCallback(async (tenderId: string, force = false) => {
    setAnalysisLoadingId(tenderId);
    setAnalysisErrorsById((prev) => {
      const next = { ...prev };
      delete next[tenderId];
      return next;
    });

    try {
      const response = await fetch('/api/tenders/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tenderId, force }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || 'Gemini AI bid analysis failed.');
      }
      setAnalysesById((prev) => ({
        ...prev,
        [tenderId]: data as TenderAIAnalysis,
      }));
    } catch (err) {
      setAnalysisErrorsById((prev) => ({
        ...prev,
        [tenderId]:
          err instanceof Error
            ? err.message
            : 'Unable to complete AI analysis. Please retry.',
      }));
    } finally {
      setAnalysisLoadingId((current) => (current === tenderId ? null : current));
    }
  }, []);

  // Coordinate Global State Switcher and Workspace Tabs seamlessly
  const handleGlobalStateChange = (scope: StateScopeFilter) => {
    setStateScope(scope);
    if (scope === 'TS') {
      if (activeTab !== 'PREFERRED') setActiveTab('TS');
    } else if (scope === 'AP') {
      if (activeTab !== 'PREFERRED') setActiveTab('AP');
    } else if (scope === 'CENTRAL') {
      if (activeTab !== 'PREFERRED') setActiveTab('CENTRAL');
    } else if (scope === 'IREPS') {
      if (activeTab !== 'PREFERRED') setActiveTab('IREPS');
    } else {
      if (activeTab === 'TS' || activeTab === 'AP' || activeTab === 'CENTRAL' || activeTab === 'IREPS') {
        setActiveTab('ALL');
      }
    }
  };

  // Search: index built once per feed refresh; query deferred so typing never blocks
  const deferredQuery = useDeferredValue(searchQuery);
  const parsedQuery = useMemo(() => parseQuery(deferredQuery), [deferredQuery]);
  const searchIndex = useMemo(() => {
    const map = new Map<string, SearchIndexEntry>();
    for (const t of tenders) map.set(t.id, buildSearchIndex(t));
    return map;
  }, [tenders]);
  const relevanceRank = useMemo(() => {
    const rank = { 'High Fit': 2, 'Civil Match': 1, General: 0 } as const;
    const map = new Map<string, number>();
    for (const t of tenders) map.set(t.id, rank[getTenderRelevance(t.title, t.authority)]);
    return map;
  }, [tenders]);

  // Tenders scoped by the toolbar state pills
  const stateScopedTenders = useMemo(() => {
    if (stateScope === 'ALL') return tenders;
    if (stateScope.startsWith('STATE:')) {
      const name = stateScope.slice(6);
      return tenders.filter((t) => t.jurisdiction === 'STATE' && t.locationState === name);
    }
    return tenders.filter((t) => t.jurisdiction === stateScope);
  }, [tenders, stateScope]);

  // Other states' portals present in the feed (state dropdown lists each with its count)
  const otherStates = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of tenders) if (t.jurisdiction === 'STATE') counts.set(t.locationState, (counts.get(t.locationState) ?? 0) + 1);
    return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name));
  }, [tenders]);

  // Dynamic Tab Counts
  const tabCounts = useMemo<Record<WorkspaceTab, number>>(() => {
    return {
      PREFERRED: stateScopedTenders.filter((t) => t.matchScore > 80).length,
      TS: tenders.filter((t) => t.jurisdiction === 'TS').length,
      AP: tenders.filter((t) => t.jurisdiction === 'AP').length,
      CENTRAL: tenders.filter((t) => t.jurisdiction === 'CENTRAL').length,
      IREPS: tenders.filter((t) => t.jurisdiction === 'IREPS').length,
      GEM: tenders.filter((t) => t.jurisdiction === 'GEM').length,
      ALL: tenders.length,
    };
  }, [tenders, stateScopedTenders]);

  // NIT readings (read in the background after each scrape) tested against PCMR's company data
  const nitSummaries = useNitSummaries(feedMeta?.version ?? null);
  const pqMatches = useMemo(() => {
    const out = new Map<string, PqMatch>();
    for (const t of tenders) {
      const s = nitSummaries.get(t.id);
      const m = s ? matchTender(t, company.data, s) : null;
      if (m) out.set(t.id, m);
    }
    return out;
  }, [tenders, nitSummaries, company.data]);
  const pqCounts = useMemo(() => {
    const c = { ELIGIBLE: 0, SHORT: 0, CHECK: 0, NIT_READ: 0 };
    for (const t of tenders) {
      if (!nitSummaries.has(t.id)) continue;
      c.NIT_READ++;
      const m = pqMatches.get(t.id);
      if (m) c[m.status === 'eligible' ? 'ELIGIBLE' : m.status === 'short' ? 'SHORT' : 'CHECK']++;
    }
    return c;
  }, [tenders, nitSummaries, pqMatches]);

  // Fully filtered + sorted rows for the Tender Table
  const filteredTenders = useMemo(() => {
    let list = tenders;

    if (activeTab === 'PREFERRED') {
      list = stateScopedTenders.filter((t) => t.matchScore > 80);
    } else if (activeTab === 'TS') {
      list = tenders.filter((t) => t.jurisdiction === 'TS');
    } else if (activeTab === 'AP') {
      list = tenders.filter((t) => t.jurisdiction === 'AP');
    } else if (activeTab === 'CENTRAL') {
      list = tenders.filter((t) => t.jurisdiction === 'CENTRAL');
    } else if (activeTab === 'IREPS') {
      list = tenders.filter((t) => t.jurisdiction === 'IREPS');
    } else {
      list = stateScopedTenders;
    }

    if (coreOnly) list = list.filter((t) => getTenderRelevance(t.title, t.authority) === 'High Fit');
    if (activeView === 'PREFERRED_TENDERS') list = list.filter(isPreferredForPcmr);
    if (activeView === 'CLOSING_TENDERS') list = list.filter(isClosingSoon);
    if (activeView === 'NEW_TENDERS') list = list.filter((t) => t.isNew);
    if (districtFilter !== 'ALL') {
      list = list.filter((t) => t.district === districtFilter);
    }
    if (eligibilityFilter !== 'ALL') {
      list = list.filter((t) => t.eligibility === eligibilityFilter);
    }
    if (valueBand !== 'ALL') {
      list = list.filter((t) => getValueBand(t.estimatedValueCr) === valueBand);
    }
    if (categoryFilter !== 'ALL') {
      list = list.filter((t) => t.category === categoryFilter);
    }
    if (closingSoonOnly) {
      list = list.filter((t) => t.daysRemaining <= 7);
    }
    if (pqFilter !== 'ALL') {
      list = list.filter((t) => pqFilterMatches(pqFilter, pqMatches.get(t.id), nitSummaries.has(t.id)));
    }

    if (parsedQuery.terms.length) {
      list = list.filter((t) => {
        const entry = searchIndex.get(t.id);
        return entry ? matchesQuery(entry, parsedQuery) : false;
      });
    }

    const sorted = [...list];
    switch (sortBy) {
      case 'NEWEST': {
        // Newest by bid start, falling back to published date; undated tenders last
        const ts = (t: Tender) => {
          const v = Date.parse(t.bidStartDate || t.publishedDate || '');
          return Number.isFinite(v) ? v : -Infinity;
        };
        sorted.sort((a, b) => ts(b) - ts(a) || a.daysRemaining - b.daysRemaining);
        break;
      }
      case 'BEST_MATCH': {
        const scores = new Map(sorted.map((t) => [t.id, parsedQuery.terms.length ? scoreMatch(searchIndex.get(t.id)!, t, parsedQuery) : 0]));
        sorted.sort((a, b) => scores.get(b.id)! - scores.get(a.id)! || a.daysRemaining - b.daysRemaining);
        break;
      }
      case 'MATCH_DESC':
        sorted.sort((a, b) => (relevanceRank.get(b.id) ?? 0) - (relevanceRank.get(a.id) ?? 0) || a.daysRemaining - b.daysRemaining);
        break;
      case 'CLOSING_ASC':
        sorted.sort((a, b) => a.daysRemaining - b.daysRemaining || b.matchScore - a.matchScore);
        break;
      case 'VALUE_DESC':
      case 'VALUE_ASC': {
        // Tenders without a published value ("Refer NIT") always go last
        const dir = sortBy === 'VALUE_DESC' ? -1 : 1;
        sorted.sort((a, b) => {
          const va = hasPublishedValue(a.estimatedValueCr) ? a.estimatedValueCr : null;
          const vb = hasPublishedValue(b.estimatedValueCr) ? b.estimatedValueCr : null;
          if (va === null || vb === null) return va === vb ? 0 : va === null ? 1 : -1;
          return (va - vb) * dir;
        });
        break;
      }
    }
    return sorted;
  }, [
    tenders,
    stateScopedTenders,
    activeTab,
    activeView,
    districtFilter,
    eligibilityFilter,
    categoryFilter,
    valueBand,
    closingSoonOnly,
    coreOnly,
    parsedQuery,
    searchIndex,
    relevanceRank,
    sortBy,
    pqFilter,
    pqMatches,
    nitSummaries,
  ]);

  const availableDistricts = useMemo(() => {
    const base = new Set([
      'Hyderabad',
      'Warangal',
      'Karimnagar',
      'Visakhapatnam',
      'Vijayawada',
      'Tirupati',
    ]);
    tenders.forEach((t) => {
      if (t.district && t.district.trim() && t.district !== 'Not available') base.add(t.district.trim());
    });
    return Array.from(base);
  }, [tenders]);

  const valueBandCounts = useMemo(() => {
    const c: Record<ValueBand, number> = { ALL: stateScopedTenders.length, UPTO_1: 0, B1_10: 0, B10_50: 0, ABOVE_50: 0, NA: 0 };
    for (const t of stateScopedTenders) c[getValueBand(t.estimatedValueCr)]++;
    return c;
  }, [stateScopedTenders]);

  // Typing a search switches to "Best match" ordering; clearing it restores the previous order
  const handleSearchChange = useCallback(
    (val: string) => {
      const had = searchQuery.trim().length > 0;
      const has = val.trim().length > 0;
      if (!had && has) setSortBy((s) => (s === 'NEWEST' ? 'BEST_MATCH' : s));
      if (had && !has) setSortBy((s) => (s === 'BEST_MATCH' ? 'NEWEST' : s));
      setSearchQuery(val);
    },
    [searchQuery]
  );

  const preferredCount = useMemo(() => tenders.filter(isPreferredForPcmr).length, [tenders]);
  const closingCount = useMemo(() => tenders.filter(isClosingSoon).length, [tenders]);
  const newCount = useMemo(() => tenders.filter((t) => t.isNew).length, [tenders]);

  const shortlistedTenders = useMemo(
    () => tenders.filter((t) => shortlistedIds.has(t.id)),
    [tenders, shortlistedIds]
  );

  const hasActiveFilters =
    coreOnly ||
    districtFilter !== 'ALL' ||
    eligibilityFilter !== 'ALL' ||
    categoryFilter !== 'ALL' ||
    valueBand !== 'ALL' ||
    closingSoonOnly ||
    pqFilter !== 'ALL' ||
    searchQuery.trim().length > 0;

  const handleResetFilters = () => {
    setCoreOnly(false);
    setDistrictFilter('ALL');
    setEligibilityFilter('ALL');
    setCategoryFilter('ALL');
    setClosingSoonOnly(false);
    setPqFilter('ALL');
    setSearchQuery('');
    setValueBand('ALL');
    setSortBy((s) => (s === 'BEST_MATCH' ? 'NEWEST' : s));
    setStateScope('ALL');
    setActiveTab('ALL');
  };

  const handleToggleShortlist = useCallback((tenderId: string) => {
    setShortlistedIds((prev) => {
      const next = new Set(prev);
      if (next.has(tenderId)) {
        next.delete(tenderId);
        pushToast('Removed tender from Shortlisted Bids.', 'info');
      } else {
        next.add(tenderId);
        pushToast('Added tender to Shortlisted Bids.');
      }
      return next;
    });
  }, [pushToast]);

  const handleExportCsv = () => {
    if (filteredTenders.length === 0) return;
    const headers = [
      'Match Score (%)',
      'Jurisdiction',
      'Portal',
      'Tender Number',
      'Authority',
      'Title',
      'District',
      'State',
      'Category',
      'Estimated Value (Cr)',
      'EMD 1.5% (Lakhs)',
      'Eligibility',
      'Closing Date',
      'Days Remaining',
      'Portal URL',
    ];
    const rows = filteredTenders.map((t) => [
      t.matchScoreAvailable === false ? 'Not available' : t.matchScore,
      t.jurisdiction,
      t.portalName,
      t.tenderNumber,
      t.authority,
      t.title,
      t.district,
      t.locationState,
      t.category,
      t.estimatedValueCr > 0 ? t.estimatedValueCr.toFixed(2) : 'Not available',
      t.estimatedValueCr > 0 ? (t.estimatedValueCr * 1.5).toFixed(2) : 'Not available',
      getEligibilityMeta(t.eligibility).label,
      formatDateShort(t.closingDate),
      t.daysRemaining,
      t.verifyUrl || t.portalUrl,
    ]);
    const csvContent = [
      headers.map(escapeCsvCell).join(','),
      ...rows.map((r) => r.map(escapeCsvCell).join(',')),
    ].join('\n');

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `PCMR-Tender-Register-${stateScope}-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    pushToast(`Exported ${filteredTenders.length} tenders to CSV bid register.`);
  };

  const handleOpenTender = useCallback((tender: Tender, tab: DrawerTab = 'PQ') => {
    setDrawerInitialTab(tab);
    setSelectedTender(tender);
  }, []);

  // Prev / Next stepping within currently visible tender list (or full list if opened from shortlist/vendors)
  const drawerStepList = useMemo(() => {
    if (activeView === 'SHORTLIST') return shortlistedTenders;
    if (selectedTender && filteredTenders.some((t) => t.id === selectedTender.id)) {
      return filteredTenders;
    }
    return tenders;
  }, [activeView, shortlistedTenders, filteredTenders, tenders, selectedTender]);

  const selectedIndex = selectedTender
    ? drawerStepList.findIndex((t) => t.id === selectedTender.id)
    : -1;

  const canStepPrev = selectedIndex > 0;
  const canStepNext = selectedIndex >= 0 && selectedIndex < drawerStepList.length - 1;
  const stepPositionLabel =
    selectedIndex >= 0 ? `Tender ${selectedIndex + 1} of ${drawerStepList.length}` : '';

  const handleStepPrev = () => {
    if (canStepPrev) {
      setSelectedTender(drawerStepList[selectedIndex - 1]);
    }
  };

  const handleStepNext = () => {
    if (canStepNext) {
      setSelectedTender(drawerStepList[selectedIndex + 1]);
    }
  };

  const handleRfqDispatched = (record: RfqDispatchRecord) => {
    setRfqHistory((prev) => [record, ...prev]);
  };

  const isTenderView = TENDER_VIEWS.includes(activeView);
  const viewBaseCount =
    activeView === 'PREFERRED_TENDERS' ? preferredCount : activeView === 'CLOSING_TENDERS' ? closingCount : activeView === 'NEW_TENDERS' ? newCount : tenders.length;

  return (
    <div className="flex h-screen overflow-hidden bg-slate-100/70 text-slate-900">
      {/* Collapsible folder sidebar */}
      <Sidebar
        activeView={activeView}
        onSelectView={(view) => {
          setActiveView(view);
          if (TENDER_VIEWS.includes(view)) {
            setStateScope('ALL');
            setActiveTab('ALL');
            setCoreOnly(false);
            setClosingSoonOnly(false);
          }
          if (view === 'PQ_CHECK') setPqTender(null);
        }}
        totalTendersCount={tenders.length}
        preferredCount={preferredCount}
        closingCount={closingCount}
        newCount={newCount}
        shortlistedCount={shortlistedTenders.length}
        vendorsCount={vendors.length}
        rfqCount={rfqHistory.length}
        certificateCount={company.data.certificates.length}
        annualTurnover={company.data.turnover[0] || ''}
        collapsed={sidebarCollapsed}
        onToggleCollapsed={() => setSidebarCollapsed((value) => !value)}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        isAdmin={admin.admin}
        adminDevMode={admin.devMode}
        syncDueCount={syncDueCount}
        onAdminSignIn={() => setAdminSignInOpen(true)}
        onAdminSignOut={() => {
          void admin.signOut();
          if (activeView === 'SYNC_CENTER') setActiveView('INTELLIGENCE');
        }}
      />

      {/* Main workspace */}
      <div className="flex min-w-0 flex-1 flex-col">
        <TopHeader
          stateScope={stateScope}
          onChangeStateScope={(scope) => {
            handleGlobalStateChange(scope);
            if (!isTenderView) setActiveView('INTELLIGENCE');
          }}
          searchQuery={searchQuery}
          searchPending={searchQuery !== deferredQuery}
          resultCount={filteredTenders.length}
          onSearchChange={(val) => {
            handleSearchChange(val);
            if (!isTenderView) setActiveView('INTELLIGENCE');
          }}
          syncMode={syncMode}
          syncLabel={syncLabel}
          lastSyncedAt={lastSyncedAt}
          portals={portals}
          groundingSources={groundingSources}
          isSyncing={isSyncing}
          onSyncNow={() => void loadTenders(true)}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          tabCounts={tabCounts}
          otherStates={otherStates}
          isAdmin={admin.admin}
          onOpenSyncCenter={() => setActiveView('SYNC_CENTER')}
          valueBand={valueBand}
          valueBandCounts={valueBandCounts}
          onValueBandChange={(band) => {
            setValueBand(band);
            if (!isTenderView) setActiveView('INTELLIGENCE');
          }}
          categoryFilter={categoryFilter}
          feedMeta={feedMeta}
          alertMode={alertMode}
          onAlertModeChange={setAlertMode}
          onCategoryChange={(value) => {
            setCategoryFilter(value);
            if (!isTenderView) setActiveView('INTELLIGENCE');
          }}
        />

        <main className={`min-h-0 flex-1 p-2.5 sm:p-3 ${isTenderView ? 'flex flex-col gap-2.5 overflow-hidden' : 'overflow-y-auto'}`}>
          {feedError && (
            <div className="flex shrink-0 items-center justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-900">
              <span>{feedError}</span>
              <button
                type="button"
                onClick={() => void loadTenders(true)}
                className="whitespace-nowrap rounded bg-red-700 px-2.5 py-1 font-semibold text-white hover:bg-red-800"
              >
                Retry sync
              </button>
            </div>
          )}

          {isTenderView && (
            <div className="min-h-0 flex-1">
              <TenderTable
                title={VIEW_TITLES[activeView] ?? 'Tenders'}
                totalCount={viewBaseCount}
                tenders={filteredTenders}
                loading={loadingTenders}
                sortBy={sortBy}
                onSortChange={setSortBy}
                isSearching={parsedQuery.terms.length > 0}
                hasActiveFilters={hasActiveFilters || stateScope !== 'ALL'}
                onResetFilters={handleResetFilters}
                onExportCsv={handleExportCsv}
                shortlistedIds={shortlistedIds}
                onToggleShortlist={handleToggleShortlist}
                onOpenTender={handleOpenTender}
                selectedTenderId={selectedTender?.id ?? null}
                irepsMode={stateScope === 'IREPS'}
                canManage={admin.admin}
                onAddIreps={() => setIrepsDialogOpen(true)}
                assisted={assisted}
                onAssistedSync={() => setIrepsSyncOpen(true)}
                onAssistedCancel={() => void cancelAssistedSync()}
                onAssistedDismiss={() => setAssisted(null)}
                pendingUpdate={pendingFeed ? { added: pendingFeed.added.length, revised: pendingFeed.revised.length, removed: pendingFeed.removed } : null}
                onApplyUpdate={applyPendingFeed}
                pqMatches={pqMatches}
                nitRead={nitSummaries}
                pqFilter={pqFilter}
                pqCounts={pqCounts}
                onPqFilterChange={setPqFilter}
                companyReady={company.data.turnover.some((v) => Number(v) > 0) || company.data.certificates.length > 0}
                highlight={parsedQuery.highlight}
                resultKey={`${activeView}|${stateScope}|${valueBand}|${categoryFilter}|${sortBy}|${pqFilter}|${parsedQuery.terms.join(' ')}`}
              />
            </div>
          )}

          {activeView === 'SHORTLIST' && (
            <ShortlistedView
              tenders={shortlistedTenders}
              onOpenTender={handleOpenTender}
              onRemoveShortlist={handleToggleShortlist}
              onBackToIntelligence={() => setActiveView('INTELLIGENCE')}
            />
          )}

          {activeView === 'VENDORS' && (
            <VendorsDirectoryView
              vendors={vendors}
              tenders={tenders}
              onOpenTenderRfq={(tender) => handleOpenTender(tender, 'VENDOR_RFQ')}
            />
          )}

          {activeView === 'RFQ_LOG' && (
            <RfqLogView history={rfqHistory} onBackToIntelligence={() => setActiveView('INTELLIGENCE')} />
          )}

          {activeView === 'SYNC_CENTER' &&
            (admin.admin ? (
              <SyncCenter
                onImported={() => {
                  void loadTenders(false);
                  void reloadFreshness();
                }}
                onOpenIreps={() => setIrepsSyncOpen(true)}
              />
            ) : (
              <div className="mx-auto mt-16 max-w-sm rounded-lg border border-slate-200 bg-white p-6 text-center">
                <div className="text-[14px] font-semibold text-slate-900">Admins only</div>
                <p className="mt-1 text-[12.5px] text-slate-500">Sign in as admin to run the daily portal sync.</p>
                <button type="button" onClick={() => setAdminSignInOpen(true)} className="mt-4 h-9 rounded-md bg-slate-900 px-4 text-[12.5px] font-semibold text-white hover:bg-slate-800">
                  Admin sign in
                </button>
              </div>
            ))}

          {(['PQ_CHECK', 'BID_TRACKER', 'QUOTE_COMPARISON', 'CERTIFICATES', 'QUANTITIES', 'FINANCIALS'] as SidebarView[]).includes(activeView) && (
            <CompanyWorkspace view={activeView} store={company} selectedTender={pqTender} onNavigate={setActiveView} />
          )}
        </main>
      </div>

      {/* Analyze slide-over drawer */}
      <AdminSignIn open={adminSignInOpen} onClose={() => setAdminSignInOpen(false)} onSignIn={admin.signIn} />
      <IrepsSyncDialog open={irepsSyncOpen} onClose={() => setIrepsSyncOpen(false)} onImported={() => {
          void loadTenders(false);
          void reloadFreshness();
        }} />
      <TenderDrawer
        tender={selectedTender}
        initialTab={drawerInitialTab}
        onClose={() => setSelectedTender(null)}
        canStepPrev={canStepPrev}
        canStepNext={canStepNext}
        stepPositionLabel={stepPositionLabel}
        onStepPrev={handleStepPrev}
        onStepNext={handleStepNext}
        vendors={vendors}
        company={company.data}
        analysis={selectedTender ? analysesById[selectedTender.id] ?? null : null}
        analysisLoading={selectedTender !== null && analysisLoadingId === selectedTender.id}
        analysisError={selectedTender ? analysisErrorsById[selectedTender.id] ?? null : null}
        onRunAnalysis={handleRunAnalysis}
        isShortlisted={selectedTender ? shortlistedIds.has(selectedTender.id) : false}
        onToggleShortlist={handleToggleShortlist}
        onRfqDispatched={handleRfqDispatched}
        onViewRfqLog={() => {
          setSelectedTender(null);
          setActiveView('RFQ_LOG');
        }}
        onOpenPq={(tender) => {
          setPqTender(tender);
          setSelectedTender(null);
          setActiveView('PQ_CHECK');
        }}
        onNavigate={(view) => {
          setSelectedTender(null);
          setActiveView(view);
        }}
        onNotify={pushToast}
        canManage={admin.admin}
        onRemoveManual={async (tender) => {
          const res = await fetch(`/api/tenders/manual/${encodeURIComponent(tender.id)}`, { method: 'DELETE' }).catch(() => null);
          if (!res || !res.ok) {
            pushToast('Could not remove the tender. Please retry.', 'info');
            return;
          }
          setSelectedTender(null);
          pushToast(`Removed ${tender.tenderNumber} from the register.`, 'info');
          void loadTenders(false);
        }}
      />

      <AddIrepsTender
        open={irepsDialogOpen}
        onClose={() => setIrepsDialogOpen(false)}
        onAdded={(tender) => {
          setIrepsDialogOpen(false);
          pushToast(`IREPS tender ${tender.tenderNumber} added to the register.`);
          void loadTenders(false);
          handleOpenTender(tender, 'PQ');
        }}
      />

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
