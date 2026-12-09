/**
 * Turn a NIC GePNIC "tender details" response (tender-info-details + view-more JSON) into PortalDetails.
 * Field names differ slightly between portal versions, so this walks the JSON generically: every
 * labelled primitive becomes a fact, then EMD / fee / period / location / pre-bid / equipment /
 * documents are picked out by key name.
 */
import type { PortalDetails } from '../src/types/tender.ts';

type Json = unknown;

const SKIP_KEY = /(^id$|Id$|^ids?$|encrypt|token|url|path|link|captcha|flag|show|enable|is[A-Z]|status[cC]ode|hash|base64|image|logo|icon|color)/;
const MAX_FACTS = 60;

/** "bidSubmissionEndDate" → "Bid Submission End Date" */
function label(key: string): string {
  const spaced = key
    .replace(/_/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

const clean = (v: unknown) => String(v).replace(/\s+/g, ' ').trim();

function walk(node: Json, path: string[], out: Array<{ key: string; path: string; value: string }>, depth = 0) {
  if (depth > 5 || node === null || node === undefined) return;
  if (Array.isArray(node)) {
    node.slice(0, 50).forEach((n, i) => walk(n, [...path, String(i)], out, depth + 1));
    return;
  }
  if (typeof node === 'object') {
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (SKIP_KEY.test(k)) continue;
      if (v !== null && typeof v === 'object') walk(v, [...path, k], out, depth + 1);
      else if (v !== null && v !== undefined && v !== '') {
        const value = clean(v);
        if (!value || value.length > 400 || value === 'null' || value === 'NA' || value === '-') continue;
        out.push({ key: k, path: [...path, k].join('.'), value });
      }
    }
  }
}

const money = (v: string): number | null => {
  const n = Number(v.replace(/[^\d.]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
};

/** Arrays of objects anywhere in the JSON (equipment tables, document lists). */
function arrays(node: Json, depth = 0, found: Array<{ key: string; items: Record<string, unknown>[] }> = [], key = ''): typeof found {
  if (depth > 5 || !node || typeof node !== 'object') return found;
  if (Array.isArray(node)) {
    const objs = node.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x));
    if (objs.length) found.push({ key, items: objs });
    node.forEach((n) => arrays(n, depth + 1, found, key));
    return found;
  }
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) arrays(v, depth + 1, found, k);
  return found;
}

export function parsePortalDetails(...responses: Json[]): PortalDetails {
  const flat: Array<{ key: string; path: string; value: string }> = [];
  for (const r of responses) walk(r, [], flat);

  const find = (re: RegExp, valueRe?: RegExp) => flat.find((f) => re.test(f.key) && (!valueRe || valueRe.test(f.value)))?.value ?? null;

  // EMD and tender fee (amounts in rupees)
  const emdText = find(/emd.*(amount|fee|value)|^emd$/i, /\d/);
  const feeText = find(/tender.*fee.*(amount)?$|^tenderFee|feeAmount/i, /\d/);

  // Period of work: days or months
  let periodMonths: number | null = null;
  const periodFact = flat.find((f) => /period|duration|completion|workDays|contractPeriod/i.test(f.key) && /\d/.test(f.value));
  if (periodFact) {
    const n = Number(periodFact.value.replace(/[^\d.]/g, ''));
    if (Number.isFinite(n) && n > 0) {
      const days = /day/i.test(periodFact.key) || /day/i.test(periodFact.value);
      const years = /year/i.test(periodFact.value);
      periodMonths = Number((days ? n / 30 : years ? n * 12 : n).toFixed(1));
      if (periodMonths > 240) periodMonths = null;
    }
  }

  const location = [find(/^location$|workLocation|locationOfWork/i), find(/pin.?code/i)].filter(Boolean).join(' · ') || null;
  const preBid = [find(/pre.?bid.*(date|time)/i), find(/pre.?bid.*(address|place|venue)/i)].filter(Boolean).join(' · ') || null;

  // Equipment table: rows with a resource/equipment name and a capacity / quantity
  const equipment: PortalDetails['equipment'] = [];
  for (const { items } of arrays(responses)) {
    for (const it of items) {
      const keys = Object.keys(it);
      const nameKey = keys.find((k) => /resource|equipment|machinery|plant/i.test(k) && /name/i.test(k));
      if (!nameKey) continue;
      const qtyKey = keys.find((k) => /total.*required|required.*capacity|quantity|numbers?|count|capacity/i.test(k) && k !== nameKey);
      const unitKey = keys.find((k) => /unit/i.test(k));
      const item = clean(it[nameKey] ?? '');
      if (!item) continue;
      const qty = [qtyKey ? clean(it[qtyKey] ?? '') : '', unitKey ? clean(it[unitKey] ?? '') : ''].filter(Boolean).join(' ');
      if (!equipment.some((e) => e.item === item)) equipment.push({ item: item.slice(0, 120), qty: qty.slice(0, 40) });
    }
  }

  // Documents listed for the tender (names only; downloading needs the portal's CAPTCHA)
  const documents = [
    ...new Set(
      flat
        .filter((f) => /document.?name|zipDocumentName|fileName/i.test(f.key) && /\.[a-z0-9]{2,5}\b|\w/i.test(f.value))
        .map((f) => f.value.slice(0, 140))
    ),
  ].slice(0, 30);

  // Readable facts: first occurrence of each label, skipping internals and very long text
  const facts: PortalDetails['facts'] = [];
  const seen = new Set<string>();
  for (const f of flat) {
    if (/document.?name|fileName|docCode|packet|serial|^s\.?no$|^sno$|order|sequence/i.test(f.key)) continue;
    const l = label(f.key);
    if (seen.has(l) || f.value.length > 200) continue;
    seen.add(l);
    facts.push({ label: l, value: f.value });
    if (facts.length >= MAX_FACTS) break;
  }

  return {
    readAt: new Date().toISOString(),
    facts,
    emdRupees: emdText ? money(emdText) : null,
    tenderFeeRupees: feeText ? money(feeText) : null,
    periodMonths,
    location,
    preBidMeeting: preBid,
    equipment: equipment.slice(0, 30),
    documents,
  };
}
