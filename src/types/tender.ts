/** Portal family. STATE = other states' eProcurement portals (the state is in `locationState`). */
export type Jurisdiction = 'TS' | 'AP' | 'CENTRAL' | 'IREPS' | 'STATE' | 'GEM';

export type EligibilityStatus =
  | 'DIRECT_ELIGIBLE'
  | 'JV_RECOMMENDED'
  | 'UNKNOWN'
  | 'OUT_OF_RANGE';

export type TenderCategory =
  | 'Water & UGD'
  | 'Drains & Roads'
  | 'Buildings & Interiors'
  /** Supplies, services and works outside PCMR's three civil domains. */
  | 'Other';

/** 'STATE:<name>' selects one other state, e.g. 'STATE:Tamil Nadu'. */
export type StateScopeFilter = 'ALL' | 'TS' | 'AP' | 'CENTRAL' | 'IREPS' | 'GEM' | 'STATE' | `STATE:${string}`;

export type WorkspaceTab =
  | 'PREFERRED'
  | 'TS'
  | 'AP'
  | 'CENTRAL'
  | 'IREPS'
  | 'GEM'
  | 'ALL';

export type SidebarView =
  | 'INTELLIGENCE'
  | 'SHORTLIST'
  | 'VENDORS'
  | 'RFQ_LOG'
  | 'PREFERRED_TENDERS' | 'CLOSING_TENDERS' | 'NEW_TENDERS'
  | 'PQ_CHECK' | 'BID_TRACKER' | 'QUOTE_COMPARISON'
  | 'CERTIFICATES' | 'QUANTITIES' | 'FINANCIALS'
  | 'SYNC_CENTER';

export type SyncMode = 'live_grounded' | 'live' | 'cached';

export interface GroundingSource {
  title: string;
  uri: string;
}

/** Facts from a portal's tender details page (CAPTCHA portals): EMD, period, location, equipment, documents. */
export interface PortalDetails {
  readAt: string;
  /** Every labelled value the details page showed, in display order. */
  facts: Array<{ label: string; value: string }>;
  emdRupees: number | null;
  tenderFeeRupees: number | null;
  periodMonths: number | null;
  location: string | null;
  preBidMeeting: string | null;
  equipment: Array<{ item: string; qty: string }>;
  /** Names of the tender's documents on the portal (downloading needs the portal's CAPTCHA). */
  documents: string[];
}

export interface Tender {
  id: string;
  tenderNumber: string;
  referenceNumber?: string;
  detailStatus?: 'verified' | 'listing_only';
  title: string;
  authority: string;
  authorityShort: string;
  jurisdiction: Jurisdiction;
  /** State name ("Telangana", "Tamil Nadu", …); "India" for central portals. */
  locationState: string;
  /** Registry code of the portal session that imported it (e.g. 'CPPP', 'TN'). */
  portalCode?: string;
  /** Imported in a portal's first sync (its baseline) — never flagged as a new tender. */
  baseline?: boolean;
  /** Read from the portal's tender details page during a CAPTCHA session (no documents needed). */
  portalDetails?: PortalDetails;
  district: string;
  portalName: string;
  portalDomain: string;
  portalUrl: string;
  verifyUrl: string;
  category: TenderCategory;
  domainTags: string[];
  estimatedValueCr: number;
  eligibility: EligibilityStatus;
  matchScore: number;
  /** False when source fields are insufficient for a meaningful score. */
  matchScoreAvailable?: boolean;
  closingDate: string; // ISO date string
  daysRemaining: number;
  publishedDate: string;
  bidStartDate?: string;
  completionPeriodMonths: number;
  bidSystem: 'Two-Cover eProcurement' | 'Single-Stage Two-Bid' | 'EPC Turnkey';
  scopeSummary: string;
  keyMaterials: string[];
  /** 'manual' = entered by an estimator from a portal that cannot be scraped (e.g. IREPS: CAPTCHA + OTP login). */
  sourceMode: 'live_grounded' | 'live_html' | 'cached' | 'manual' | 'ireps_session' | 'portal_session' | 'gem';
  /** NIC eProcurement internal ids (TS / AP) used to open the tender's detail page and documents. */
  portalRefs?: { indentId: string; category: string; procurementId: string };
  /** Railway zone / division for IREPS tenders, e.g. "SCR · Secunderabad". */
  railwayDivision?: string;
  /* ---- Feed tracking (added by the server's auto-refresh store) ---- */
  /** Set when the portal failed in the latest sync and this row was kept from an earlier one. */
  staleSince?: string;
  firstSeenAt?: string;
  /** First appeared within the last 24 h (after tracking started). */
  isNew?: boolean;
  previousClosingDate?: string;
  closingDateChangedAt?: string;
  /** Closing date changed (corrigendum) within the last 7 days. */
  dateRevised?: boolean;
}

export interface PortalSyncStatus {
  portal: string;
  jurisdiction: Jurisdiction | 'GROUNDING';
  domain: string;
  status: 'live' | 'fallback';
  fetchedCount: number;
  note: string;
  checkedAt: string;
  /** False when the portal answered but not every search page could be read (rows missing this run). */
  complete?: boolean;
  /** This server does not scrape the portal itself (RELAYED_PORTALS); data comes from an office-PC relay. */
  relayed?: boolean;
}

export interface FeedMeta {
  /** Increments whenever the tender list changes — cheap change detection for clients. */
  version: number;
  lastSuccessAt: string | null;
  nextSyncAt: string | null;
  autoRefreshMinutes: number;
  refreshing: boolean;
  count: number;
  lastChange: { at: string; added: number; removed: number; dateRevised: number } | null;
}

export interface LiveTendersResponse {
  refreshing?: boolean;
  feed?: FeedMeta;
  syncMode: SyncMode;
  syncLabel: string;
  lastSyncedAt: string;
  portals: PortalSyncStatus[];
  groundingSources: GroundingSource[];
  tenders: Tender[];
}

export interface BulkMaterialItem {
  material: string;
  specification: string;
  estimatedQuantity: string;
  standardCode: string;
}

export interface SiteChecklistItem {
  item: string;
  authority: string;
  priority: 'Mandatory' | 'Pre-Bid' | 'Execution';
}

export interface TenderAIAnalysis {
  tenderId: string;
  analyzedAt: string;
  modelUsed: string;
  stateAndTechnicalFitScore: number;
  fitVerdict: string;
  executiveSummary: string;
  qualificationReasons: string[];
  financialSummary: {
    emdPercent: number;
    emdAmountLakhs: number;
    pbgPercent: number;
    pbgAmountLakhs: number;
    asdRuleHeadline: string;
    asdRuleDetails: string;
  };
  bulkMaterials: BulkMaterialItem[];
  siteAndApprovalChecklist: SiteChecklistItem[];
  bidStrategyRecommendation: string;
}

export interface Vendor {
  id: string;
  name: string;
  state: 'Telangana' | 'Andhra Pradesh';
  district: string;
  cityHub: string;
  categories: TenderCategory[];
  specialties: string[];
  gstin: string;
  contactPerson: string;
  phone: string;
  email: string;
  rating: number;
  avgLeadTimeDays: number;
  empanelmentTier: 'Tier-1 Preferred' | 'Approved Regional';
}

export interface RfqDispatchRecord {
  id: string;
  tenderId: string;
  tenderNumber: string;
  tenderTitle: string;
  district: string;
  state: 'Telangana' | 'Andhra Pradesh';
  channel: 'whatsapp' | 'email' | 'both';
  vendors: Array<{
    id: string;
    name: string;
    district: string;
    phone: string;
    email: string;
  }>;
  messagePreview: string;
  dispatchedAt: string;
  status: 'Dispatched' | 'Awaiting Quotes';
}

/** Tabs of the "Analyze" slide-over drawer. */
export type DrawerTab = 'PQ' | 'AI_SUMMARY' | 'VENDOR_RFQ';

/** Tender value band filter (₹ crore). */
export type ValueBand = 'ALL' | 'UPTO_1' | 'B1_10' | 'B10_50' | 'ABOVE_50' | 'NA';
