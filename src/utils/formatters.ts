import type { EligibilityStatus, Jurisdiction } from '../types/tender';

export function formatCr(valueCr: number): string {
  if (!Number.isFinite(valueCr) || valueCr <= 0) return 'Not available';
  return `₹${valueCr.toFixed(2)} Cr`;
}

export function formatLakhs(valueLakhs: number): string {
  if (valueLakhs >= 100) {
    return `₹${(valueLakhs / 100).toFixed(2)} Cr`;
  }
  return `₹${valueLakhs.toFixed(2)} L`;
}

export function formatDateShort(isoDate: string): string {
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) return 'TBD';
  return date.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export function formatSyncTime(isoDate: string | null): string {
  if (!isoDate) return 'Syncing...';
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) return 'Just now';
  return date.toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  });
}

export function getEligibilityMeta(status: EligibilityStatus): {
  label: string;
  shortLabel: string;
  badgeClass: string;
  helper: string;
} {
  switch (status) {
    case 'UNKNOWN':
      return { label: 'NOT AVAILABLE', shortLabel: 'Not available', badgeClass: 'bg-slate-100 text-slate-600 border border-slate-200', helper: 'Tender value not provided; verify eligibility on the portal' };
    case 'DIRECT_ELIGIBLE':
      return {
        label: 'DIRECT ELIGIBLE',
        shortLabel: 'Direct Eligible',
        badgeClass: 'bg-emerald-50 text-emerald-700 border border-emerald-200',
        helper: 'Fits ₹28.1 Cr turnover PQ criteria',
      };
    case 'JV_RECOMMENDED':
      return {
        label: 'JV RECOMMENDED',
        shortLabel: 'JV Recommended',
        badgeClass: 'bg-amber-50 text-amber-800 border border-amber-200',
        helper: '₹25–₹60 Cr band · Requires JV partner',
      };
    case 'OUT_OF_RANGE':
      return {
        label: 'OUT OF TURNOVER RANGE',
        shortLabel: 'Out of Range',
        badgeClass: 'bg-slate-100 text-slate-600 border border-slate-200',
        helper: 'Outside the configured turnover range',
      };
  }
}

/** Two-letter vehicle-registration style codes for state portals. */
export const STATE_CODES: Record<string, string> = {
  'Andhra Pradesh': 'AP', 'Arunachal Pradesh': 'AR', Assam: 'AS', Bihar: 'BR', Chhattisgarh: 'CG', Delhi: 'DL', Goa: 'GA',
  Gujarat: 'GJ', Haryana: 'HR', 'Himachal Pradesh': 'HP', 'Jammu & Kashmir': 'JK', Jharkhand: 'JH', Karnataka: 'KA', Kerala: 'KL',
  Ladakh: 'LA', 'Madhya Pradesh': 'MP', Maharashtra: 'MH', Manipur: 'MN', Meghalaya: 'ML', Mizoram: 'MZ', Nagaland: 'NL',
  Odisha: 'OD', Puducherry: 'PY', Punjab: 'PB', Rajasthan: 'RJ', Sikkim: 'SK', 'Tamil Nadu': 'TN', Telangana: 'TS',
  Tripura: 'TR', 'Uttar Pradesh': 'UP', Uttarakhand: 'UK', 'West Bengal': 'WB', Chandigarh: 'CH',
};

export function getJurisdictionMeta(jurisdiction: Jurisdiction, state?: string): {
  code: string;
  label: string;
  badgeClass: string;
} {
  switch (jurisdiction) {
    case 'GEM':
      return {
        code: 'GeM',
        label: 'GeM — Government e-Marketplace',
        badgeClass: 'bg-orange-50 text-orange-800 border border-orange-200',
      };
    case 'STATE':
      return {
        code: (state && STATE_CODES[state]) || 'ST',
        label: state || 'Other state',
        badgeClass: 'bg-amber-50 text-amber-800 border border-amber-200',
      };
    case 'TS':
      return {
        code: 'TS',
        label: 'Telangana',
        badgeClass: 'bg-emerald-50 text-emerald-800 border border-emerald-200',
      };
    case 'AP':
      return {
        code: 'AP',
        label: 'Andhra Pradesh',
        badgeClass: 'bg-sky-50 text-sky-800 border border-sky-200',
      };
    case 'CENTRAL':
      return {
        code: 'CENTRAL',
        label: 'Central PSU',
        badgeClass: 'bg-indigo-50 text-indigo-800 border border-indigo-200',
      };
    case 'IREPS':
      return {
        code: 'IREPS',
        label: 'Indian Railways (IREPS)',
        badgeClass: 'bg-indigo-600 text-white border border-indigo-700',
      };
  }
}

export function computeBidFinancials(
  estimatedValueCr: number,
  quoteDeltaPercent: number,
  jurisdiction: Jurisdiction
) {
  const estimateLakhs = estimatedValueCr * 100;
  const quotedLakhs = estimateLakhs * (1 + quoteDeltaPercent / 100);
  const isRailway = jurisdiction === 'IREPS';
  // Railway works (IRS GCC): EMD 2% up to ₹1 Cr, then ₹2 L + 0.5% of the excess, capped at ₹1 Cr.
  // State / CPWD tenders: 1.5% of estimate.
  const emdLakhs = isRailway
    ? Math.min(estimateLakhs <= 100 ? estimateLakhs * 0.02 : 2 + (estimateLakhs - 100) * 0.005, 100)
    : estimateLakhs * 0.015;
  const emdLabel = isRailway ? 'EMD (Railway)' : 'EMD (1.5%)';
  const pbgLakhs = quotedLakhs * 0.05; // 5% performance guarantee on contract value

  // TS & AP State G.O. ASD rule: quoting >10% below estimate triggers Additional Security Deposit
  // equal to the % excess beyond -10% applied on the estimate value.
  // For Central PSUs, quoting >10% below triggers Abnormally Low Bid (ALB) additional security (~3%–5%).
  const belowPercent = quoteDeltaPercent < 0 ? Math.abs(quoteDeltaPercent) : 0;
  let asdPercent = 0;
  let asdTriggered = false;
  let asdLabel = 'No ASD Applicable';

  if (isRailway) {
    asdLabel = 'No ASD under Railway GCC — very low rates are examined by the Tender Committee for workability';
  } else if (belowPercent > 10) {
    asdTriggered = true;
    if (jurisdiction === 'TS' || jurisdiction === 'AP') {
      asdPercent = Number((belowPercent - 10).toFixed(2));
      asdLabel = `${jurisdiction} State ASD (${asdPercent}% of Estimate)`;
    } else {
      asdPercent = Number(Math.min(5, (belowPercent - 10) * 0.5 + 2).toFixed(2));
      asdLabel = `CPPP / PSU Abnormally Low Bid Security (~${asdPercent}%)`;
    }
  }

  const asdLakhs = estimateLakhs * (asdPercent / 100);
  const totalUpfrontGuaranteeLakhs = emdLakhs + pbgLakhs + asdLakhs;

  return {
    estimateLakhs,
    quotedLakhs,
    emdLakhs,
    emdLabel,
    pbgLakhs,
    asdPercent,
    asdLakhs,
    asdTriggered,
    asdLabel,
    totalUpfrontGuaranteeLakhs,
  };
}

/**
 * Indian-format tender amount for the register:
 * ≥ ₹1 Cr → "₹12.40 Cr", < ₹1 Cr → "₹14.50 Lakhs", tiny values → plain rupees,
 * missing/zero → "Refer NIT". Never renders "₹0.01 Cr".
 */
const INR_2DP = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const INR_0DP = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
const IST_DATE = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' });
const IST_TIME = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: true });

/** Listings sometimes carry placeholder values like ₹1; anything under ₹1,000 is treated as not published. */
export function hasPublishedValue(valueCr: number): boolean {
  return Number.isFinite(valueCr) && valueCr >= 0.0001;
}

export function formatTenderAmount(valueCr: number): string {
  if (!hasPublishedValue(valueCr)) return 'Refer NIT';
  if (valueCr >= 1) return `₹${INR_2DP.format(valueCr)} Cr`;
  const lakhs = valueCr * 100;
  if (lakhs >= 1) return `₹${INR_2DP.format(lakhs)} Lakhs`;
  return `₹${INR_0DP.format(Math.round(valueCr * 1e7))}`;
}

const FILLER_PATTERNS = [
  /\s*[-–—|·:(]*\s*homepage listing\s*[)]?/gi,
  /\s*[-–—|·:(]*\s*not available\s*[)]?/gi,
];

/** Strips scraper filler such as "Homepage listing" / "Not available" from display text. */
export function cleanTenderText(value: string | undefined | null): string {
  if (!value) return '';
  let out = value;
  for (const pattern of FILLER_PATTERNS) out = out.replace(pattern, ' ');
  return out.replace(/\s{2,}/g, ' ').replace(/^[\s\-–—|·,:]+|[\s\-–—|·,:]+$/g, '').trim();
}

/** Compact closing countdown label + tone. */
export function getCountdownMeta(daysRemaining: number): { label: string; className: string } {
  if (!Number.isFinite(daysRemaining)) return { label: '—', className: 'bg-slate-100 text-slate-500' };
  if (daysRemaining <= 0) return { label: 'Today', className: 'bg-red-50 text-red-700 ring-1 ring-inset ring-red-200' };
  if (daysRemaining <= 2) return { label: `${daysRemaining}d left`, className: 'bg-red-50 text-red-700 ring-1 ring-inset ring-red-200' };
  if (daysRemaining <= 7) return { label: `${daysRemaining}d left`, className: 'bg-amber-50 text-amber-800 ring-1 ring-inset ring-amber-200' };
  return { label: `${daysRemaining}d left`, className: 'bg-slate-100 text-slate-600 ring-1 ring-inset ring-slate-200' };
}

/** Closing date in IST, e.g. "12 Dec 2026". Time shown separately. */
const closingCache = new Map<string, { date: string; time: string }>();
export function formatClosingParts(iso: string): { date: string; time: string } {
  const hit = closingCache.get(iso);
  if (hit) return hit;
  const d = new Date(iso);
  const out = Number.isNaN(d.getTime()) ? { date: 'Refer NIT', time: '' } : { date: IST_DATE.format(d), time: IST_TIME.format(d) };
  if (closingCache.size > 5000) closingCache.clear();
  closingCache.set(iso, out);
  return out;
}

/** Which value band a tender's estimated value (₹ Cr) falls into. */
export function getValueBand(valueCr: number): Exclude<import('../types/tender').ValueBand, 'ALL'> {
  if (!hasPublishedValue(valueCr)) return 'NA';
  if (valueCr <= 1) return 'UPTO_1';
  if (valueCr <= 10) return 'B1_10';
  if (valueCr <= 50) return 'B10_50';
  return 'ABOVE_50';
}

/**
 * NIC portals behind a CAPTCHA cannot deep-link to one tender, so their "Portal" link opens the
 * Active Tenders page; copying the Tender ID lets the user paste it into the portal's Tender ID search.
 */
export function portalLinkHelp(tender: { sourceMode: string; tenderNumber: string }): { title: string; onOpen?: () => void } {
  if (tender.sourceMode !== 'portal_session') return { title: 'Open on the official portal' };
  return {
    title: `Opens the portal's Active Tenders page. Tender ID ${tender.tenderNumber} is copied — paste it in the portal's Tender ID search (the portal asks for its CAPTCHA).`,
    onOpen: () => void navigator.clipboard?.writeText(tender.tenderNumber).catch(() => {}),
  };
}
