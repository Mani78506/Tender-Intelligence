import type { Certificate, CompanyData, DocRecord } from '../components/CompanyWorkspace';
import type { DocumentExtraction, ExtractedQuantities } from '../types/documents';

/* ---------------- Financial years ---------------- */

/** End year of the last completed Indian FY (Apr–Mar). Dec 2026 → 2026 (FY 2025-26). */
export function lastFyEndYear(now = new Date()): number {
  return now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
}

/** Label for turnover slot i (0 = latest completed FY). */
export function fyLabel(index: number): string {
  const end = lastFyEndYear() - index;
  return `FY ${end - 1}-${String(end).slice(2)}`;
}

/** "2024-25" → slot index, or null when outside the 5-year window. */
export function fyToIndex(fy: string): number | null {
  const m = /^(\d{4})-(\d{2})$/.exec(fy);
  if (!m) return null;
  const idx = lastFyEndYear() - (Number(m[1]) + 1);
  return idx >= 0 && idx < 5 ? idx : null;
}

/* ---------------- Quantities ---------------- */

export const QUANTITY_KEYS: Array<{ key: string; field: keyof ExtractedQuantities; item: string; unit: string }> = [
  { key: 'Concrete (CUM)', field: 'concreteCum', item: 'Concrete (all grades)', unit: 'CUM' },
  { key: 'TMT Steel (MT)', field: 'steelMt', item: 'TMT / reinforcement steel', unit: 'MT' },
  { key: 'DI/RCC Pipes (RMT)', field: 'pipesRmt', item: 'DI / RCC / HDPE pipes', unit: 'RMT' },
  { key: 'Earthwork (CUM)', field: 'earthworkCum', item: 'Earthwork / excavation', unit: 'CUM' },
];

export interface DerivedPeak {
  value: number;
  year: number | null;
  sources: Array<{ certId: string; label: string; qty: number }>;
}

/**
 * Peak quantity executed in a single year, derived from certificates:
 * quantities are grouped by completion year and the highest yearly total is taken.
 */
export function derivePeaks(certs: Certificate[]): Record<string, DerivedPeak | null> {
  const out: Record<string, DerivedPeak | null> = {};
  for (const { key, field } of QUANTITY_KEYS) {
    const byYear = new Map<number, DerivedPeak>();
    for (const c of certs) {
      const q = c.quantities?.[field];
      if (!q || q <= 0) continue;
      const y = c.year || 0;
      const entry = byYear.get(y) ?? { value: 0, year: y || null, sources: [] };
      entry.value += q;
      entry.sources.push({ certId: c.id, label: `${c.client} ${c.year || ''}`.trim(), qty: q });
      byYear.set(y, entry);
    }
    out[key] = [...byYear.values()].sort((a, b) => b.value - a.value)[0] ?? null;
  }
  return out;
}

/** Manual override (if entered) else value derived from uploaded certificates. */
export function effectiveQuantities(data: CompanyData): Record<string, string> {
  const peaks = derivePeaks(data.certificates);
  const out: Record<string, string> = {};
  for (const { key } of QUANTITY_KEYS) {
    const manual = data.quantities[key];
    out[key] = manual && manual.trim() !== '' ? manual : peaks[key] ? String(Number(peaks[key]!.value.toFixed(2))) : '';
  }
  return out;
}

/* ---------------- Applying an extraction ---------------- */

const norm = (s: string | null | undefined) => (s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const newId = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;

export interface ApplyOutcome {
  data: CompanyData;
  certificateIds: string[];
  duplicates: number;
  appliedFys: string[];
  skippedFys: string[];
  worksInHand: boolean;
}

export function applyExtraction(data: CompanyData, docId: string, fileName: string, result: DocumentExtraction): ApplyOutcome {
  const certificates = [...data.certificates];
  const certificateIds: string[] = [];
  let duplicates = 0;

  for (const w of result.works) {
    const dup = certificates.some(
      (c) => norm(c.project) === norm(w.project) && (!w.valueCr || Math.abs(c.value - w.valueCr) < 0.01)
    );
    if (dup) {
      duplicates++;
      continue;
    }
    const notes: string[] = [];
    if (!w.client) notes.push('client');
    if (!w.project) notes.push('name of work');
    if (!w.valueCr) notes.push('value');
    if (!w.completionYear) notes.push('completion year');
    const id = newId();
    certificateIds.push(id);
    certificates.push({
      id,
      client: w.client ?? '',
      project: w.project ?? '',
      value: w.valueCr ?? 0,
      year: w.completionYear ?? 0,
      domain: w.domain,
      location: w.location ?? undefined,
      quantities: w.quantities,
      docId,
      fileName,
      source: 'upload',
      needsReview: notes.length > 0 || result.confidence === 'low' || result.documentType !== 'COMPLETION_CERTIFICATE',
      reviewNotes: [
        ...(notes.length ? [`Missing ${notes.join(', ')}`] : []),
        ...(result.documentType === 'WORK_ORDER' ? ['Work order — not proof of completion'] : []),
        ...(result.confidence === 'low' ? ['Low-confidence reading'] : []),
      ],
    });
  }

  const turnover = [...data.turnover];
  const turnoverSources = [...(data.turnoverSources ?? Array(turnover.length).fill(null))];
  const appliedFys: string[] = [];
  const skippedFys: string[] = [];
  for (const t of result.financials?.turnover ?? []) {
    const idx = fyToIndex(t.fy);
    if (idx === null) {
      skippedFys.push(t.fy);
      continue;
    }
    turnover[idx] = String(Number(t.amountCr.toFixed(2)));
    turnoverSources[idx] = docId;
    appliedFys.push(t.fy);
  }
  const wih = result.financials?.worksInHandCr;

  return {
    data: {
      ...data,
      certificates,
      turnover,
      turnoverSources,
      ongoing: wih ? String(Number(wih.toFixed(2))) : data.ongoing,
      ongoingSource: wih ? docId : data.ongoingSource ?? null,
    },
    certificateIds,
    duplicates,
    appliedFys,
    skippedFys,
    worksInHand: !!wih,
  };
}

/** Remove a document and everything that was extracted from it. */
export function removeDocumentData(data: CompanyData, doc: DocRecord): CompanyData {
  const sources = data.turnoverSources ?? [];
  return {
    ...data,
    documents: data.documents.filter((d) => d.id !== doc.id),
    certificates: data.certificates.filter((c) => c.docId !== doc.id),
    turnover: data.turnover.map((v, i) => (sources[i] === doc.id ? '' : v)),
    turnoverSources: sources.map((s) => (s === doc.id ? null : s)),
    ongoing: data.ongoingSource === doc.id ? '' : data.ongoing,
    ongoingSource: data.ongoingSource === doc.id ? null : data.ongoingSource,
  };
}
