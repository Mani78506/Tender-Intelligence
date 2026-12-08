import type { Tender, TenderCategory } from '../types/tender';
import type { Certificate, CompanyData } from '../components/CompanyWorkspace';
import { formatTenderAmount } from './formatters';
import { effectiveQuantities } from './company';

export type PqStatus = 'pass' | 'fail' | 'pending';

/** What the user must do to resolve a pending / failing check. */
export type PqAction =
  | { kind: 'field'; field: 'ecv' | 'period' | 'quantities'; label: string }
  | { kind: 'view'; view: 'CERTIFICATES' | 'FINANCIALS' | 'QUANTITIES'; label: string };

export interface PqCheck {
  key: 'turnover' | 'experience' | 'capacity' | 'quantities' | 'similar';
  title: string;
  /** One-line rule being tested, e.g. "Best FY turnover ≥ 50% of ECV". */
  rule: string;
  status: PqStatus;
  /** Short result, e.g. "₹28.10 Cr vs ₹2.36 Cr". */
  value: string;
  detail: string;
  action?: PqAction;
}

export interface PqInputs {
  /** Estimated contract value (₹ Cr); null when the NIT does not publish it. */
  ecvCr: number | null;
  /** Completion period in months (N = months / 12). */
  periodMonths: number | null;
  /** Minimum turnover as % of ECV (TS/AP NITs commonly 50%, CPWD 30%). */
  turnoverPct: number;
  /** Experience lookback window in years (CPWD: 7). */
  lookbackYears: number;
  /** Required quantities from the NIT, keyed like CompanyData.quantities. */
  requiredQty: Record<string, string>;
  /** k in (k × A × N − B) from the NIT (TS/AP use 2 or 3). Defaults to 2. */
  capacityMultiplier?: number | null;
  /** NIT "similar works of value not less than Rs. X in any one FY" (₹ Cr) — replaces 3-2-1 when set. */
  similarValueCr?: number | null;
  /** Absolute minimum annual turnover stated in the NIT (₹ Cr) — beats the % of ECV norm when set. */
  turnoverRequiredCr?: number | null;
}

const CATEGORY_KEYWORDS: Record<TenderCategory, RegExp> = {
  'Water & UGD': /\b(water|ugd|sewer|sewage|sewerage|stp|wtp|pipe ?line|pipeline|reservoir|elsr|drinking|supply)\b/i,
  'Drains & Roads': /\b(drains?|drainage|swd|storm|nala|culverts?|roads?|cc road|bt road)\b/i,
  'Buildings & Interiors': /\b(buildings?|interiors?|hostel|school|hospital|quarters|office|complex|block)\b/i,
  // Never matches: supplies / services are not "similar work" for a civil contractor
  Other: /(?!)/,
};

export function isSimilarWork(cert: Certificate, category: TenderCategory): boolean {
  if (cert.domain.trim().toLowerCase() === category.toLowerCase()) return true;
  return CATEGORY_KEYWORDS[category].test(`${cert.domain} ${cert.project}`);
}

export function num(value: string | undefined | null): number | null {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

const cr = (v: number) => (v <= 0 ? '₹0' : formatTenderAmount(v));

const ACT = {
  ecv: { kind: 'field', field: 'ecv', label: 'Enter ECV' },
  period: { kind: 'field', field: 'period', label: 'Enter period' },
  qty: { kind: 'field', field: 'quantities', label: 'Enter NIT quantities' },
  certs: { kind: 'view', view: 'CERTIFICATES', label: 'Upload certificates' },
  fin: { kind: 'view', view: 'FINANCIALS', label: 'Upload turnover cert.' },
  peaks: { kind: 'view', view: 'CERTIFICATES', label: 'Upload certificates' },
} as const satisfies Record<string, PqAction>;

export function evaluatePq(tender: Tender, company: CompanyData, inputs: PqInputs) {
  const turnovers = company.turnover.map(num).filter((x): x is number => x !== null && x > 0);
  const A = turnovers.length ? Math.max(...turnovers) : null;
  const B = num(company.ongoing) ?? 0;
  const N = inputs.periodMonths && inputs.periodMonths > 0 ? inputs.periodMonths / 12 : null;
  const E = inputs.ecvCr && inputs.ecvCr > 0 ? inputs.ecvCr : null;
  const currentYear = new Date().getFullYear();

  const similar = company.certificates.filter((c) => isSimilarWork(c, tender.category));
  const recentSimilar = similar.filter((c) => c.year >= currentYear - inputs.lookbackYears);
  const checks: PqCheck[] = [];

  const railway = tender.jurisdiction === 'IREPS';

  // 1. Turnover
  if (railway) {
    // Indian Railways works: total contractual turnover of the last 3 FYs (+ current) ≥ 150% of advertised value
    const rule = `Last 3 FY turnover (total) ≥ ${inputs.turnoverPct}% of advertised value`;
    const last3 = company.turnover.slice(0, 3).map(num).filter((x): x is number => x !== null && x > 0);
    const total = last3.reduce((a, b) => a + b, 0);
    if (!last3.length) checks.push({ key: 'turnover', title: 'Contractual Turnover', rule, status: 'pending', value: 'No turnover on file', detail: 'Audited turnover is needed from Financials.', action: ACT.fin });
    else if (E === null) checks.push({ key: 'turnover', title: 'Contractual Turnover', rule, status: 'pending', value: `3 FY = ${cr(total)}`, detail: 'Enter the advertised value from the IREPS NIT.', action: ACT.ecv });
    else {
      const required = (E * inputs.turnoverPct) / 100;
      const ok = total >= required;
      checks.push({
        key: 'turnover', title: 'Contractual Turnover', rule, status: ok ? 'pass' : 'fail',
        value: `${cr(total)} vs ${cr(required)}`,
        detail: `${last3.length} FY summed${ok ? ` · headroom ${cr(total - required)}` : ` · short by ${cr(required - total)} — consider JV`}.`,
        action: ok ? undefined : ACT.fin,
      });
    }
  } else {
    const fixed = inputs.turnoverRequiredCr && inputs.turnoverRequiredCr > 0 ? inputs.turnoverRequiredCr : null;
    const rule = fixed ? `Best FY turnover ≥ ${cr(fixed)} — per NIT` : `Best FY turnover ≥ ${inputs.turnoverPct}% of ECV`;
    if (A === null) checks.push({ key: 'turnover', title: 'Annual Turnover', rule, status: 'pending', value: 'No turnover on file', detail: 'Audited turnover is needed from Financials.', action: ACT.fin });
    else if (fixed) {
      const ok = A >= fixed;
      checks.push({
        key: 'turnover', title: 'Annual Turnover', rule, status: ok ? 'pass' : 'fail',
        value: `${cr(A)} vs ${cr(fixed)}`,
        detail: ok ? `Headroom ${cr(A - fixed)} (${(A / fixed).toFixed(1)}× requirement).` : `Short by ${cr(fixed - A)} — JV partner required.`,
        action: ok ? undefined : ACT.fin,
      });
    } else if (E === null) checks.push({ key: 'turnover', title: 'Annual Turnover', rule, status: 'pending', value: `A = ${cr(A)}`, detail: 'Tender value (ECV) is not published in the listing.', action: ACT.ecv });
    else {
      const required = (E * inputs.turnoverPct) / 100;
      const ok = A >= required;
      checks.push({
        key: 'turnover', title: 'Annual Turnover', rule, status: ok ? 'pass' : 'fail',
        value: `${cr(A)} vs ${cr(required)}`,
        detail: ok ? `Headroom ${cr(A - required)} (${(A / required).toFixed(1)}× requirement).` : `Short by ${cr(required - A)} — JV partner required.`,
        action: ok ? undefined : ACT.fin,
      });
    }
  }

  // 2. Similar-work experience
  if (railway) {
    // Indian Railways works: one similar single work ≥ 35% of advertised value, completed in the lookback window
    const rule = `1 similar work ≥ 35% of advertised value (last ${inputs.lookbackYears} yrs)`;
    if (!company.certificates.length) {
      checks.push({ key: 'experience', title: 'Similar Work (35%)', rule, status: 'pending', value: 'No certificates', detail: 'Completion certificates are needed to test this rule.', action: ACT.certs });
    } else if (E === null) {
      checks.push({ key: 'experience', title: 'Similar Work (35%)', rule, status: 'pending', value: `${recentSimilar.length} similar cert(s)`, detail: 'Enter the advertised value to compute the threshold.', action: ACT.ecv });
    } else {
      const threshold = E * 0.35;
      const best = [...recentSimilar].sort((a, b) => b.value - a.value)[0];
      const ok = !!best && best.value >= threshold;
      checks.push({
        key: 'experience', title: 'Similar Work (35%)', rule, status: ok ? 'pass' : 'fail',
        value: ok ? `Met · ${cr(best!.value)}` : 'Not met',
        detail: `Needs one work ≥ ${cr(threshold)}. ${best ? `Largest similar: ${best.client} ${best.year} (${cr(best.value)})` : 'No similar work in window.'}`,
        action: ok ? undefined : ACT.certs,
      });
    }
  } else if (inputs.similarValueCr && inputs.similarValueCr > 0) {
    // TS / AP SBD: "completed similar nature of works of value not less than Rs. X in any one financial year"
    const X = inputs.similarValueCr;
    const rule = `Similar works ≥ ${cr(X)} in any one year (last ${inputs.lookbackYears} yrs) — per NIT`;
    if (!company.certificates.length) {
      checks.push({ key: 'experience', title: 'Similar Works Value', rule, status: 'pending', value: 'No certificates', detail: 'Completion certificates are needed to test this rule.', action: ACT.certs });
    } else {
      const byYear = new Map<number, number>();
      for (const c of recentSimilar) byYear.set(c.year, (byYear.get(c.year) ?? 0) + (c.value || 0));
      const [bestYear, bestValue] = [...byYear].sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
      const ok = bestValue >= X;
      checks.push({
        key: 'experience', title: 'Similar Works Value', rule, status: ok ? 'pass' : 'fail',
        value: `${cr(bestValue)} vs ${cr(X)}`,
        detail: bestYear ? `Best year ${bestYear}: ${cr(bestValue)} of similar works completed.` : 'No similar work in the window.',
        action: ok ? undefined : ACT.certs,
      });
    }
  } else {
    const rule = `1 work ≥ 80% · 2 ≥ 50% · 3 ≥ 40% of ECV (last ${inputs.lookbackYears} yrs)`;
    if (!company.certificates.length) {
      checks.push({ key: 'experience', title: '3-2-1 Experience', rule, status: 'pending', value: 'No certificates', detail: 'Completion certificates are needed to test this rule.', action: ACT.certs });
    } else if (E === null) {
      checks.push({ key: 'experience', title: '3-2-1 Experience', rule, status: 'pending', value: `${recentSimilar.length} similar cert(s)`, detail: 'Enter the ECV to compute the thresholds.', action: ACT.ecv });
    } else {
      const tiers = [
        { n: 1, pct: 80 },
        { n: 2, pct: 50 },
        { n: 3, pct: 40 },
      ].map((t) => ({ ...t, threshold: (E * t.pct) / 100, have: recentSimilar.filter((c) => c.value >= (E * t.pct) / 100).length }));
      const met = tiers.find((t) => t.have >= t.n);
      checks.push({
        key: 'experience', title: '3-2-1 Experience', rule, status: met ? 'pass' : 'fail',
        value: met ? `Met · ${met.n} × ≥${met.pct}%` : 'Not met',
        detail: tiers.map((t) => `${t.n}×≥${cr(t.threshold)}: ${t.have}`).join('   ·   '),
        action: met ? undefined : ACT.certs,
      });
    }
  }

  // 3. Bid capacity (A × N × 2) − B — not part of Railway works PQ
  if (railway) {
    checks.push({ key: 'capacity', title: 'Bid Capacity', rule: 'Not applied in Indian Railways works tenders', status: 'pass', value: 'Not applicable', detail: 'Railway GCC qualifies on turnover + similar work; no bid-capacity formula.' });
  } else {
    const k = inputs.capacityMultiplier && inputs.capacityMultiplier > 0 ? inputs.capacityMultiplier : 2;
    const rule = `(${k} × A × N) − B ≥ ECV${inputs.capacityMultiplier ? ' — per NIT' : ''}`;
    const missing = [A === null && 'turnover A', N === null && 'completion period N', E === null && 'ECV'].filter(Boolean) as string[];
    const capacity = A !== null && N !== null ? k * A * N - B : null;
    if (capacity === null || E === null) {
      checks.push({
        key: 'capacity', title: 'Bid Capacity', rule, status: 'pending',
        value: capacity !== null ? cr(capacity) : 'Needs data',
        detail: `Missing ${missing.join(', ')}.${A !== null ? ` A = ${cr(A)}, B = ${cr(B)}.` : ''}`,
        action: A === null ? ACT.fin : N === null ? ACT.period : ACT.ecv,
      });
    } else {
      const ok = capacity >= E;
      checks.push({
        key: 'capacity', title: 'Bid Capacity', rule, status: ok ? 'pass' : 'fail',
        value: `${cr(capacity)} vs ${cr(E)}`,
        detail: `A = ${cr(A!)} · N = ${N!.toFixed(2)} yrs · B = ${cr(B)}`,
        action: ok ? undefined : ACT.fin,
      });
    }
  }

  // 4. Peak physical quantities
  {
    const rule = 'Executed peak (single FY) ≥ NIT requirement';
    const peaks = effectiveQuantities(company);
    const compared = Object.entries(inputs.requiredQty)
      .map(([name, req]) => ({ name, req: num(req), have: num(peaks[name]) }))
      .filter((r) => r.req !== null && r.req > 0);
    if (!compared.length) {
      checks.push({ key: 'quantities', title: 'Peak Quantities', rule, status: 'pending', value: 'Not entered', detail: 'No minimum quantities stated in the NIT (or not entered).', action: ACT.qty });
    } else {
      const unknown = compared.filter((r) => r.have === null);
      const short = compared.filter((r) => r.have !== null && r.have < r.req!);
      if (!short.length && unknown.length) {
        checks.push({
          key: 'quantities', title: 'Peak Quantities', rule, status: 'pending',
          value: `${compared.length - unknown.length} / ${compared.length} known`,
          detail: `No executed quantity on file for ${unknown.map((s) => s.name.split(' (')[0]).join(', ')}.`,
          action: ACT.peaks,
        });
      } else {
        checks.push({
          key: 'quantities', title: 'Peak Quantities', rule, status: short.length ? 'fail' : 'pass',
          value: `${compared.length - short.length - unknown.length} / ${compared.length} met`,
          detail: short.length ? `Short: ${short.map((s) => s.name.split(' (')[0]).join(', ')}` : 'All NIT quantities are covered.',
          action: short.length ? ACT.peaks : undefined,
        });
      }
    }
  }

  // 5. Similar nature of work
  {
    const rule = `Completed work in ${tender.category}`;
    checks.push({
      key: 'similar', title: 'Similar Nature', rule,
      status: similar.length ? 'pass' : company.certificates.length ? 'fail' : 'pending',
      value: similar.length ? `${similar.length} matching` : company.certificates.length ? 'No match' : 'No certificates',
      detail: similar.length ? similar.slice(0, 3).map((c) => `${c.client} ${c.year}`).join(' · ') : 'No certificate tagged with this domain yet.',
      action: similar.length ? undefined : ACT.certs,
    });
  }

  const passCount = checks.filter((c) => c.status === 'pass').length;
  const failCount = checks.filter((c) => c.status === 'fail').length;
  const pendingCount = checks.length - passCount - failCount;
  return { checks, passCount, failCount, pendingCount, A, B, N, similar };
}
