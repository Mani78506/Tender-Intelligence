import type { Tender } from '../types/tender';

/**
 * Tender search.
 * - Case-, accent- and punctuation-insensitive ("e1 mccpl" finds "E1/MCCPL/2026").
 * - Multi-word queries are AND-matched in any order ("choutuppal drainage").
 * - IDs also match with separators removed ("e1mccpl2026", "1011973").
 * - Quoted phrases match exactly: "community hall".
 * Searches tender ID, reference no., name, department, location, state, domain and portal.
 */

export interface SearchIndexEntry {
  /** Normalised words separated by single spaces, padded with spaces at both ends. */
  text: string;
  /** Tender ID + reference number with every non-alphanumeric removed. */
  ids: string;
}

export function normalize(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const compact = (value: string) => normalize(value).replace(/ /g, '');

export function buildSearchIndex(t: Tender): SearchIndexEntry {
  const fields = [
    t.tenderNumber,
    t.referenceNumber ?? '',
    t.title,
    t.authority,
    t.authorityShort,
    t.district,
    t.locationState,
    t.jurisdiction === 'CENTRAL' ? 'central cppp' : t.jurisdiction,
    t.category,
    t.portalName,
    t.domainTags.join(' '),
  ];
  return {
    text: ` ${normalize(fields.join(' '))} `,
    ids: `${compact(t.tenderNumber)} ${compact(t.referenceNumber ?? '')}`,
  };
}

export interface ParsedQuery {
  /** Normalised terms (single words or quoted phrases). */
  terms: string[];
  /** Raw words used for highlighting in the UI. */
  highlight: string[];
}

export function parseQuery(query: string): ParsedQuery {
  const terms: string[] = [];
  const phraseRe = /"([^"]+)"/g;
  let rest = query;
  let m: RegExpExecArray | null;
  while ((m = phraseRe.exec(query))) {
    const p = normalize(m[1]);
    if (p) terms.push(p);
  }
  rest = rest.replace(phraseRe, ' ');
  for (const w of normalize(rest).split(' ')) if (w) terms.push(w);
  const unique = [...new Set(terms)];
  return { terms: unique, highlight: unique.flatMap((t) => t.split(' ')).filter((w) => w.length > 0) };
}

export function matchesQuery(entry: SearchIndexEntry, query: ParsedQuery): boolean {
  for (const term of query.terms) {
    if (entry.text.includes(term)) continue;
    // ID-style match ignoring separators: "e1mccpl", "e1 mccpl 2026"
    const c = term.replace(/ /g, '');
    if (c.length >= 2 && /\d/.test(c) && entry.ids.includes(c)) continue;
    return false;
  }
  return true;
}

/** Rank: exact ID hit > ID prefix > word-start hits > plain substring. Higher is better. */
export function scoreMatch(entry: SearchIndexEntry, t: Tender, query: ParsedQuery): number {
  const idc = compact(t.tenderNumber);
  const joined = query.terms.join('').replace(/ /g, '');
  let score = 0;
  if (idc === joined) score += 1000;
  else if (idc.startsWith(joined)) score += 400;
  for (const term of query.terms) if (entry.text.includes(` ${term}`)) score += 10;
  return score;
}
