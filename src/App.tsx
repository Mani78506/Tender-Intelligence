import { useCallback, useEffect, useMemo, useState } from 'react';
import { Sidebar } from './components/Sidebar';
import { TopHeader } from './components/TopHeader';
import { KpiRow, type KpiQuickFilter } from './components/KpiRow';
import { TenderTable, type SortOption } from './components/TenderTable';
import { TenderDrawer } from './components/TenderDrawer';
import { ToastStack, type ToastItem } from './components/Toast';
import {
  RfqLogView,
  ShortlistedView,
  VendorsDirectoryView,
} from './components/SecondaryViews';
import type {
  EligibilityStatus,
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
  Vendor,
  WorkspaceTab,
} from './types/tender';
import { formatDateShort, getEligibilityMeta } from './utils/formatters';

const SHORTLIST_STORAGE_KEY = 'pcmr_shortlisted_tender_ids_v1';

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

  // Vendors & RFQ history
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [rfqHistory, setRfqHistory] = useState<RfqDispatchRecord[]>([]);

  // Global State Switcher + Filter Controls
  const [stateScope, setStateScope] = useState<StateScopeFilter>('ALL');
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('PREFERRED');
  const [searchQuery, setSearchQuery] = useState('');
  const [districtFilter, setDistrictFilter] = useState('ALL');
  const [eligibilityFilter, setEligibilityFilter] = useState<'ALL' | EligibilityStatus>('ALL');
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | TenderCategory>('ALL');
  const [closingSoonOnly, setClosingSoonOnly] = useState(false);
  const [sortBy, setSortBy] = useState<SortOption>('NEWEST');

  // Shortlist persistence
  const [shortlistedIds, setShortlistedIds] = useState<Set<string>>(() => loadShortlist());

  // Slide-over drawer + AI Analysis cache
  const [selectedTender, setSelectedTender] = useState<Tender | null>(null);
  const [drawerInitialTab, setDrawerInitialTab] = useState<'AI_SUMMARY' | 'VENDOR_RFQ'>(
    'AI_SUMMARY'
  );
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
        setTenders(data.tenders);
        setPortals(data.portals);
        setGroundingSources(Array.isArray(data.groundingSources) ? data.groundingSources : []);
        setSyncMode(data.syncMode);
        setSyncLabel(data.syncLabel || 'Live Real-Time Sync (Google Grounded)');
        setLastSyncedAt(data.lastSyncedAt);
        if (data.refreshing) {
          if (forceRefresh) pushToast('Refresh started. Showing the previous results while portals respond.', 'info');
          void (async () => {
            for (let attempt = 0; attempt < 18; attempt++) {
              await new Promise((resolve) => window.setTimeout(resolve, 5000));
              try {
                const poll = await fetch('/api/tenders/live', { signal: AbortSignal.timeout(10000) });
                if (!poll.ok) continue;
                const next = (await poll.json()) as LiveTendersResponse;
                if (next.refreshing) continue;
                setTenders(next.tenders);
                setPortals(next.portals);
                setGroundingSources(Array.isArray(next.groundingSources) ? next.groundingSources : []);
                setSyncMode(next.syncMode);
                setSyncLabel(next.syncLabel);
                setLastSyncedAt(next.lastSyncedAt);
                if (forceRefresh) pushToast(`${next.syncLabel}: ${next.tenders.length} tenders available.`);
                return;
              } catch { /* Retry while the refresh is in progress. */ }
            }
            if (forceRefresh) pushToast('Refresh is taking longer than expected. Existing results remain visible.', 'info');
          })();
        } else if (forceRefresh) {
          pushToast(
            `${data.syncLabel}: ${data.tenders.length} tenders synced across TS, AP & Central.`
          );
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
    [pushToast]
  );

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
    } else {
      if (activeTab === 'TS' || activeTab === 'AP' || activeTab === 'CENTRAL') {
        setActiveTab('ALL');
      }
    }
  };

  const handleTabChange = (tab: WorkspaceTab) => {
    setActiveTab(tab);
    if (tab === 'TS' || tab === 'AP' || tab === 'CENTRAL') {
      setStateScope(tab);
    } else if (tab === 'ALL') {
      setStateScope('ALL');
    }
  };

  // Interactive KPI Card Quick-Filter Handler
  const handleKpiQuickFilter = (filter: KpiQuickFilter) => {
    if (filter === 'ALL') {
      setEligibilityFilter('ALL');
      setClosingSoonOnly(false);
      setActiveTab(stateScope === 'ALL' ? 'ALL' : stateScope);
    } else if (filter === 'PREFERRED') {
      setEligibilityFilter('ALL');
      setClosingSoonOnly(false);
      setActiveTab('PREFERRED');
    } else if (filter === 'DIRECT_ELIGIBLE') {
      setClosingSoonOnly(false);
      setEligibilityFilter((prev) =>
        prev === 'DIRECT_ELIGIBLE' ? 'ALL' : 'DIRECT_ELIGIBLE'
      );
      if (activeTab === 'PREFERRED') {
        setActiveTab(stateScope === 'ALL' ? 'ALL' : stateScope);
      }
    } else if (filter === 'CLOSING_7D') {
      setClosingSoonOnly((prev) => !prev);
      setSortBy('CLOSING_ASC');
      if (activeTab === 'PREFERRED') {
        setActiveTab(stateScope === 'ALL' ? 'ALL' : stateScope);
      }
    }
  };

  const activeKpiQuickFilter: KpiQuickFilter | null = useMemo(() => {
    if (closingSoonOnly) return 'CLOSING_7D';
    if (eligibilityFilter === 'DIRECT_ELIGIBLE') return 'DIRECT_ELIGIBLE';
    if (activeTab === 'PREFERRED') return 'PREFERRED';
    return 'ALL';
  }, [closingSoonOnly, eligibilityFilter, activeTab]);

  // Tenders scoped by Global State Quick-Switcher (feeds State-Aware KPI Cards)
  const stateScopedTenders = useMemo(() => {
    if (stateScope === 'ALL') return tenders;
    return tenders.filter((t) => t.jurisdiction === stateScope);
  }, [tenders, stateScope]);

  // Dynamic Tab Counts
  const tabCounts = useMemo<Record<WorkspaceTab, number>>(() => {
    return {
      PREFERRED: stateScopedTenders.filter((t) => t.matchScore > 80).length,
      TS: tenders.filter((t) => t.jurisdiction === 'TS').length,
      AP: tenders.filter((t) => t.jurisdiction === 'AP').length,
      CENTRAL: tenders.filter((t) => t.jurisdiction === 'CENTRAL').length,
      ALL: tenders.length,
    };
  }, [tenders, stateScopedTenders]);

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
    } else {
      list = stateScopedTenders;
    }

    if (districtFilter !== 'ALL') {
      list = list.filter((t) => t.district === districtFilter);
    }
    if (eligibilityFilter !== 'ALL') {
      list = list.filter((t) => t.eligibility === eligibilityFilter);
    }
    if (categoryFilter !== 'ALL') {
      list = list.filter((t) => t.category === categoryFilter);
    }
    if (closingSoonOnly) {
      list = list.filter((t) => t.daysRemaining <= 7);
    }

    const q = searchQuery.trim().toLowerCase();
    if (q) {
      list = list.filter((t) =>
        `${t.tenderNumber} ${t.title} ${t.authority} ${t.authorityShort} ${t.district} ${t.locationState} ${t.category} ${t.domainTags.join(' ')}`
          .toLowerCase()
          .includes(q)
      );
    }

    const sorted = [...list];
    switch (sortBy) {
      case 'NEWEST':
        sorted.sort((a, b) => {
          const startA = Date.parse(a.bidStartDate || '');
          const startB = Date.parse(b.bidStartDate || '');
          return (Number.isFinite(startB) ? startB : 0) - (Number.isFinite(startA) ? startA : 0);
        });
        break;
      case 'MATCH_DESC':
        sorted.sort((a, b) => b.matchScore - a.matchScore || a.daysRemaining - b.daysRemaining);
        break;
      case 'CLOSING_ASC':
        sorted.sort((a, b) => a.daysRemaining - b.daysRemaining || b.matchScore - a.matchScore);
        break;
      case 'VALUE_DESC':
        sorted.sort((a, b) => b.estimatedValueCr - a.estimatedValueCr);
        break;
      case 'VALUE_ASC':
        sorted.sort((a, b) => a.estimatedValueCr - b.estimatedValueCr);
        break;
    }
    return sorted;
  }, [
    tenders,
    stateScopedTenders,
    activeTab,
    districtFilter,
    eligibilityFilter,
    categoryFilter,
    closingSoonOnly,
    searchQuery,
    sortBy,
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

  const shortlistedTenders = useMemo(
    () => tenders.filter((t) => shortlistedIds.has(t.id)),
    [tenders, shortlistedIds]
  );

  const hasActiveFilters =
    districtFilter !== 'ALL' ||
    eligibilityFilter !== 'ALL' ||
    categoryFilter !== 'ALL' ||
    closingSoonOnly ||
    searchQuery.trim().length > 0;

  const handleResetFilters = () => {
    setDistrictFilter('ALL');
    setEligibilityFilter('ALL');
    setCategoryFilter('ALL');
    setClosingSoonOnly(false);
    setSearchQuery('');
    setStateScope('ALL');
    setActiveTab('ALL');
  };

  const handleToggleShortlist = (tenderId: string) => {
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
  };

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

  const handleOpenTender = (
    tender: Tender,
    tab: 'AI_SUMMARY' | 'VENDOR_RFQ' = 'AI_SUMMARY'
  ) => {
    setDrawerInitialTab(tab);
    setSelectedTender(tender);
  };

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

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900">
      {/* Executive Dark Sidebar */}
      <Sidebar
        activeView={activeView}
        onSelectView={setActiveView}
        totalTendersCount={tenders.length}
        shortlistedCount={shortlistedTenders.length}
        vendorsCount={vendors.length}
        rfqCount={rfqHistory.length}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      {/* Main Content Workspace */}
      <div className="flex-1 flex flex-col min-w-0">
        <TopHeader
          stateScope={stateScope}
          onChangeStateScope={(scope) => {
            handleGlobalStateChange(scope);
            if (activeView !== 'INTELLIGENCE') setActiveView('INTELLIGENCE');
          }}
          searchQuery={searchQuery}
          onSearchChange={(val) => {
            setSearchQuery(val);
            if (activeView !== 'INTELLIGENCE') setActiveView('INTELLIGENCE');
          }}
          syncMode={syncMode}
          syncLabel={syncLabel}
          lastSyncedAt={lastSyncedAt}
          portals={portals}
          groundingSources={groundingSources}
          isSyncing={isSyncing}
          onSyncNow={() => void loadTenders(true)}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
        />

        <main className="flex-1 px-4 sm:px-6 lg:px-8 py-6 max-w-[1600px] w-full mx-auto space-y-6">
          {feedError && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 flex items-center justify-between gap-3 text-xs text-red-900">
              <span>{feedError}</span>
              <button
                type="button"
                onClick={() => void loadTenders(true)}
                className="rounded-lg bg-red-700 px-3 py-1 font-semibold text-white hover:bg-red-800 cursor-pointer whitespace-nowrap"
              >
                Retry Sync
              </button>
            </div>
          )}

          {activeView === 'INTELLIGENCE' && (
            <>
              {/* Workspace Heading */}
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
                    Government Tender Intelligence &amp; Pre-Bid Matching
                  </h1>
                  <p className="text-xs text-slate-500 mt-1">
                    PCMR Infrastructure Private Limited · Turnover PQ Filter: ₹50L–₹25 Cr Direct · ₹25–₹60 Cr JV · Click any KPI card to quick-filter
                  </p>
                </div>
                <div className="text-xs text-slate-500 hidden md:flex items-center gap-2">
                  <span>Core Domains:</span>
                  <span className="font-medium text-slate-700">
                    UGD · WTP/STP · ELSR · RCC Storm Drains · Port Civil · Interiors
                  </span>
                </div>
              </div>

              {/* 4 Interactive State-Aware KPI Summary Cards */}
              <KpiRow
                scopedTenders={stateScopedTenders}
                stateScope={stateScope}
                loading={loadingTenders}
                activeQuickFilter={activeKpiQuickFilter}
                onSelectQuickFilter={handleKpiQuickFilter}
              />

              {/* Main Filterable Tender Intelligence Table */}
              <TenderTable
                tenders={filteredTenders}
                loading={loadingTenders}
                activeTab={activeTab}
                onTabChange={handleTabChange}
                tabCounts={tabCounts}
                availableDistricts={availableDistricts}
                districtFilter={districtFilter}
                onDistrictChange={setDistrictFilter}
                eligibilityFilter={eligibilityFilter}
                onEligibilityChange={setEligibilityFilter}
                categoryFilter={categoryFilter}
                onCategoryChange={setCategoryFilter}
                closingSoonOnly={closingSoonOnly}
                onToggleClosingSoon={() => setClosingSoonOnly((prev) => !prev)}
                sortBy={sortBy}
                onSortChange={setSortBy}
                hasActiveFilters={hasActiveFilters}
                onResetFilters={handleResetFilters}
                onExportCsv={handleExportCsv}
                shortlistedIds={shortlistedIds}
                onToggleShortlist={handleToggleShortlist}
                onOpenTender={handleOpenTender}
                selectedTenderId={selectedTender?.id ?? null}
              />
            </>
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
            <RfqLogView
              history={rfqHistory}
              onBackToIntelligence={() => setActiveView('INTELLIGENCE')}
            />
          )}
        </main>
      </div>

      {/* Animated Slide-Over AI Analysis & State-Matched Vendor RFQ Drawer */}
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
        analysis={selectedTender ? analysesById[selectedTender.id] ?? null : null}
        analysisLoading={selectedTender !== null && analysisLoadingId === selectedTender.id}
        analysisError={selectedTender ? analysisErrorsById[selectedTender.id] ?? null : null}
        onRunAnalysis={handleRunAnalysis}
        isShortlisted={selectedTender ? shortlistedIds.has(selectedTender.id) : false}
        onToggleShortlist={handleToggleShortlist}
        onRfqDispatched={handleRfqDispatched}
        onViewRfqLog={() => setActiveView('RFQ_LOG')}
        onNotify={pushToast}
      />

      {/* Action Confirmation Toast Stack */}
      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
