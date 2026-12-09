/**
 * Quick PQ verdict for the tender list: the tender's NIT reading (background-read on the server)
 * tested against PCMR's company data — the same rules as the Full PQ workspace, with its defaults.
 */
import type { CompanyData } from '../components/CompanyWorkspace';
import type { NitSummary } from '../types/nit';
import type { Tender } from '../types/tender';
import { hasPublishedValue } from './formatters';
import { evaluatePq, type PqCheck, type PqInputs } from './pq';

export type PqMatchStatus = 'eligible' | 'short' | 'check';
export type PqFilter = 'ALL' | 'ELIGIBLE' | 'SHORT' | 'CHECK' | 'NIT_READ';

export interface PqMatch {
  status: PqMatchStatus;
  /** Badge text, e.g. "Short: Turnover". */
  label: string;
  /** One line per criterion for the tooltip. */
  lines: string[];
  short: PqCheck[];
  pending: PqCheck[];
}

/** Same defaults as the Full PQ workspace (NIT values first, then listing, then the usual norms). */
export function pqInputsFromNit(tender: Tender, nit: NitSummary): PqInputs {
  const pct = tender.jurisdiction === 'IREPS' ? 150 : tender.jurisdiction === 'CENTRAL' ? 30 : 50;
  return {
    ecvCr: hasPublishedValue(tender.estimatedValueCr) ? tender.estimatedValueCr : null,
    periodMonths: nit.periodMonths ?? (tender.completionPeriodMonths > 0 ? tender.completionPeriodMonths : null),
    turnoverPct: pct,
    lookbackYears: nit.experienceYears ?? 7,
    requiredQty: nit.requiredQty,
    capacityMultiplier: nit.bidCapacityMultiplier,
    similarValueCr: nit.similarWorkValueCr,
    turnoverRequiredCr: nit.turnoverRequirementCr,
  };
}

const SHORT_NAME: Record<PqCheck['key'], string> = {
  turnover: 'Turnover',
  experience: 'Experience',
  capacity: 'Capacity',
  quantities: 'Quantities',
  similar: 'Work type',
};

export function matchTender(tender: Tender, company: CompanyData, nit: NitSummary): PqMatch | null {
  if (nit.status !== 'ready') return null;
  const inputs = pqInputsFromNit(tender, nit);
  // A NIT without minimum quantities has nothing to test there — leave that criterion out of the verdict
  const checks = evaluatePq(tender, company, inputs).checks.filter((c) => !(c.key === 'quantities' && !Object.keys(inputs.requiredQty).length));
  const short = checks.filter((c) => c.status === 'fail');
  const pending = checks.filter((c) => c.status === 'pending');
  const status: PqMatchStatus = short.length ? 'short' : pending.length ? 'check' : 'eligible';
  const label =
    status === 'eligible'
      ? 'PQ met'
      : status === 'short'
        ? `Short: ${SHORT_NAME[short[0].key]}${short.length > 1 ? ` +${short.length - 1}` : ''}`
        : `Check ${pending.length}`;
  const mark = { pass: '✓', fail: '✗', pending: '?' } as const;
  const lines = checks.map((c) => `${mark[c.status]} ${c.title}: ${c.value}`);
  return { status, label, lines, short, pending };
}

export function pqFilterMatches(filter: PqFilter, match: PqMatch | undefined, read: boolean): boolean {
  switch (filter) {
    case 'ALL':
      return true;
    case 'NIT_READ':
      return read;
    case 'ELIGIBLE':
      return match?.status === 'eligible';
    case 'SHORT':
      return match?.status === 'short';
    case 'CHECK':
      return match?.status === 'check';
  }
}
