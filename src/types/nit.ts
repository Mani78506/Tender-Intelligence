/** PQ parameters read from a tender's NIT / tender documents (shared by server + client). */

export type QuantityKey = 'Concrete (CUM)' | 'TMT Steel (MT)' | 'DI/RCC Pipes (RMT)' | 'Earthwork (CUM)';

export interface NitQuantity {
  item: string;
  quantity: number | null;
  unit: string | null;
  /** Which PCMR peak-quantity bucket this maps to (null = other item, shown but not auto-compared). */
  mapsTo: QuantityKey | null;
  /** Quantity converted to the bucket's unit (e.g. 8.5 km pipe → 8,500 RMT). */
  normalizedQty: number | null;
}

export interface NitDetails {
  tenderId: string;
  fetchedAt: string;
  status: 'ready' | 'unsupported' | 'error';
  /** How the clauses were read. */
  engine: 'gemini' | 'rules' | 'none' | 'portal';
  message?: string;
  /** Gemini was busy / unavailable — rule-based values shown; re-read automatically later. */
  aiPending?: boolean;
  documents: Array<{ name: string; bytes: number; read: 'text' | 'ai' | 'unreadable' }>;

  /* From the portal's tender detail page */
  periodMonths: number | null;
  emdRupees: number | null;
  formOfContract: string | null;
  jvAllowed: string | null;
  typeOfWork: string | null;

  /* From the NIT document */
  quantitiesClausePresent: boolean;
  minQuantities: NitQuantity[];
  experienceYears: number | null;
  similarWorkValueCr: number | null;
  /** 'blank' = the clause exists but the department left the amount empty (e.g. "Rs.______ Lakhs"). */
  similarWorkClause: 'filled' | 'blank' | 'absent';
  turnoverRequirementCr: number | null;
  liquidAssetsCr: number | null;
  /** k in (k × A × N − B); TS/AP NITs use 2 or 3. */
  bidCapacityMultiplier: number | null;
  bidCapacityFormula: string | null;
  equipment: Array<{ item: string; qty: string }>;
  notes: string[];
  /** CAPTCHA portals: every labelled value from the portal's details page. */
  portalFacts?: Array<{ label: string; value: string }>;
  /** CAPTCHA portals: document names; downloading them needs the portal's CAPTCHA. */
  portalDocuments?: string[];
}

/**
 * Compact NIT reading used for the eligibility badge in the tender list (one per read tender).
 * Built from NitDetails on the server; the client tests it against PCMR's company data.
 */
export interface NitSummary {
  tenderId: string;
  fetchedAt: string;
  status: NitDetails['status'];
  engine: NitDetails['engine'];
  aiPending?: boolean;
  /** Documents actually read (0 = detail page only). */
  docsRead: number;
  periodMonths: number | null;
  emdRupees: number | null;
  experienceYears: number | null;
  similarWorkValueCr: number | null;
  similarWorkClause: NitDetails['similarWorkClause'];
  turnoverRequirementCr: number | null;
  liquidAssetsCr: number | null;
  bidCapacityMultiplier: number | null;
  /** NIT minimum quantity per PCMR bucket, e.g. { "Concrete (CUM)": "1200" }. */
  requiredQty: Record<string, string>;
}
