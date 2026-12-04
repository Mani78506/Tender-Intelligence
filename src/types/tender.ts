export type Jurisdiction = 'TS' | 'AP' | 'CENTRAL';

export type EligibilityStatus =
  | 'DIRECT_ELIGIBLE'
  | 'JV_RECOMMENDED'
  | 'UNKNOWN'
  | 'OUT_OF_RANGE';

export type TenderCategory =
  | 'Water & UGD'
  | 'Drains & Roads'
  | 'Buildings & Interiors';

export type StateScopeFilter = 'ALL' | 'TS' | 'AP' | 'CENTRAL';

export type WorkspaceTab =
  | 'PREFERRED'
  | 'TS'
  | 'AP'
  | 'CENTRAL'
  | 'ALL';

export type SidebarView =
  | 'INTELLIGENCE'
  | 'SHORTLIST'
  | 'VENDORS'
  | 'RFQ_LOG';

export type SyncMode = 'live_grounded' | 'live' | 'cached';

export interface GroundingSource {
  title: string;
  uri: string;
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
  locationState: 'Telangana' | 'Andhra Pradesh';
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
  sourceMode: 'live_grounded' | 'live_html' | 'cached';
}

export interface PortalSyncStatus {
  portal: string;
  jurisdiction: Jurisdiction | 'GROUNDING';
  domain: string;
  status: 'live' | 'fallback';
  fetchedCount: number;
  note: string;
  checkedAt: string;
}

export interface LiveTendersResponse {
  refreshing?: boolean;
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
