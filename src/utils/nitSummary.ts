/** Shared by server + client: NIT reading → compact summary used by the list's PQ badge. */
import type { NitDetails, NitSummary } from '../types/nit';

/** NIT requirement summed per PCMR bucket (several NIT concrete items → one Concrete requirement). */
export function requirementsFromNit(nit: Pick<NitDetails, 'minQuantities'> | null): Record<string, string> {
  const req: Record<string, number> = {};
  for (const q of nit?.minQuantities ?? []) if (q.mapsTo && q.normalizedQty) req[q.mapsTo] = (req[q.mapsTo] ?? 0) + q.normalizedQty;
  return Object.fromEntries(Object.entries(req).map(([k, v]) => [k, String(Number(v.toFixed(2)))]));
}

export function summarizeNit(d: NitDetails): NitSummary {
  return {
    tenderId: d.tenderId,
    fetchedAt: d.fetchedAt,
    status: d.status,
    engine: d.engine,
    aiPending: d.aiPending || undefined,
    docsRead: d.documents.filter((x) => x.read !== 'unreadable').length,
    periodMonths: d.periodMonths,
    emdRupees: d.emdRupees,
    experienceYears: d.experienceYears,
    similarWorkValueCr: d.similarWorkValueCr,
    similarWorkClause: d.similarWorkClause,
    turnoverRequirementCr: d.turnoverRequirementCr,
    liquidAssetsCr: d.liquidAssetsCr,
    bidCapacityMultiplier: d.bidCapacityMultiplier,
    requiredQty: requirementsFromNit(d),
  };
}
