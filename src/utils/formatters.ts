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

export function getJurisdictionMeta(jurisdiction: Jurisdiction): {
  code: string;
  label: string;
  badgeClass: string;
} {
  switch (jurisdiction) {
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
  }
}

export function computeBidFinancials(
  estimatedValueCr: number,
  quoteDeltaPercent: number,
  jurisdiction: Jurisdiction
) {
  const estimateLakhs = estimatedValueCr * 100;
  const quotedLakhs = estimateLakhs * (1 + quoteDeltaPercent / 100);
  const emdLakhs = estimateLakhs * 0.015; // 1.5% EMD on estimate
  const pbgLakhs = quotedLakhs * 0.05; // 5% PBG on quoted value

  // TS & AP State G.O. ASD rule: quoting >10% below estimate triggers Additional Security Deposit
  // equal to the % excess beyond -10% applied on the estimate value.
  // For Central PSUs, quoting >10% below triggers Abnormally Low Bid (ALB) additional security (~3%–5%).
  const belowPercent = quoteDeltaPercent < 0 ? Math.abs(quoteDeltaPercent) : 0;
  let asdPercent = 0;
  let asdTriggered = false;
  let asdLabel = 'No ASD Applicable';

  if (belowPercent > 10) {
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
    pbgLakhs,
    asdPercent,
    asdLakhs,
    asdTriggered,
    asdLabel,
    totalUpfrontGuaranteeLakhs,
  };
}
