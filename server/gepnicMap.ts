/**
 * Turn one row of a GePNIC `active-tender-list` response into a Tender.
 * Used by the assisted sync on the PC and by the relay endpoint on the server, so the server
 * rebuilds tenders from raw portal rows instead of trusting finished objects.
 */
import type { Tender } from '../src/types/tender.ts';
import { classifyEligibility } from './data/tenders.ts';
import { activeTendersUrl, type GepnicPortal } from './gepnicPortals.ts';
import { parseIrepsDate } from './irepsAssisted.ts';
import { computePcmrMatchScore, inferCategory, inferDefaultMaterials } from './scraper.ts';

export type RawGepnicRow = Record<string, unknown>;

const str = (v: unknown, max = 500) => (typeof v === 'string' || typeof v === 'number' ? String(v).replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** Case-insensitive field lookup (field names vary slightly between portal versions). */
function field(row: RawGepnicRow, ...names: string[]): string {
  for (const n of names) {
    if (n in row) return str(row[n]);
    const k = Object.keys(row).find((key) => key.toLowerCase() === n.toLowerCase());
    if (k) return str(row[k]);
  }
  return '';
}

/** "12,34,567.00" (rupees) → crore; "NA" / blank → 0. */
function valueCr(text: string): number {
  const n = Number(text.replace(/[^\d.]/g, ''));
  return Number.isFinite(n) && n >= 1000 ? n / 1e7 : 0;
}

/** Organisation chain "Dept||Circle||Division" → first and last useful parts. */
function orgParts(chain: string): { authority: string; short: string } {
  const parts = chain.split(/\|\||\||>|::/).map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return { authority: 'Not stated', short: 'Not stated' };
  return { authority: parts.join(' › ').slice(0, 220), short: parts[0].slice(0, 80) };
}

export function mapGepnicRow(portal: GepnicPortal, row: RawGepnicRow, now = Date.now()): Tender | null {
  const tenderId = field(row, 'tenderId', 'tender_id');
  const title = field(row, 'tenderTitle', 'title', 'workName').slice(0, 400);
  const closingMs = parseIrepsDate(field(row, 'closingDate', 'bidSubmissionClosingDate', 'bidClosingDate'));
  if (!tenderId || title.length < 4 || !closingMs || closingMs <= now) return null;

  const { authority, short } = orgParts(field(row, 'orgChain', 'organisationChain', 'orgName'));
  const value = valueCr(field(row, 'tenderValue', 'ecv', 'estimatedCost'));
  const publishedMs = parseIrepsDate(field(row, 'publishDate', 'publishedDate', 'ePublishedDate'));
  const category = inferCategory(`${title} ${authority}`);
  const url = activeTendersUrl(portal);
  const host = new URL(portal.base).hostname;

  return {
    id: `gep-${portal.code.toLowerCase()}-${tenderId.toLowerCase().replace(/[^a-z0-9]/g, '')}`,
    tenderNumber: tenderId,
    referenceNumber: field(row, 'tenderRefNo', 'referenceNo', 'refNo').slice(0, 200) || undefined,
    detailStatus: 'listing_only',
    title,
    authority,
    authorityShort: short,
    jurisdiction: portal.jurisdiction,
    locationState: portal.state,
    district: 'Not available',
    portalName: portal.name,
    portalDomain: host,
    portalUrl: url,
    verifyUrl: url,
    category,
    domainTags: [portal.code],
    estimatedValueCr: Number(value.toFixed(4)),
    eligibility: value > 0 ? classifyEligibility(value) : 'UNKNOWN',
    matchScore: value > 0 ? computePcmrMatchScore({ title, authority, district: '', locationState: portal.state, estimatedValueCr: value, category }) : 0,
    matchScoreAvailable: value > 0,
    closingDate: new Date(closingMs).toISOString(),
    daysRemaining: Math.ceil((closingMs - now) / 86_400_000),
    publishedDate: publishedMs ? new Date(publishedMs).toISOString() : '',
    completionPeriodMonths: 0,
    bidSystem: 'Two-Cover eProcurement',
    scopeSummary: `Listed on ${portal.name}. Open ${host}, go to Active Tenders and search Tender ID ${tenderId} for the NIT, BOQ and corrigenda (the portal requires its CAPTCHA to view details).`,
    keyMaterials: inferDefaultMaterials(category),
    sourceMode: 'portal_session',
    portalCode: portal.code,
  };
}
