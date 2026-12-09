/**
 * Rule-based reader for TS / AP NIT clauses (Telangana & AP standard bidding documents).
 * Input: document text where table cells are joined with " | " (see officeText.ts / pdfText.ts).
 */
import type { NitDetails, NitQuantity, QuantityKey } from '../src/types/nit.ts';

type Clauses = { quantitiesWindowHasNumbers: boolean } & Pick<
  NitDetails,
  | 'quantitiesClausePresent'
  | 'minQuantities'
  | 'experienceYears'
  | 'similarWorkValueCr'
  | 'similarWorkClause'
  | 'turnoverRequirementCr'
  | 'liquidAssetsCr'
  | 'bidCapacityMultiplier'
  | 'bidCapacityFormula'
  | 'equipment'
>;

const WORD_NUM: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, fifteen: 15 };

export function toCr(num: string, unit?: string): number | null {
  const n = Number(num.replace(/,/g, ''));
  if (!Number.isFinite(n) || n <= 0) return null;
  const u = (unit || '').toLowerCase();
  if (u.startsWith('cr')) return n;
  if (u.startsWith('la') || u.startsWith('lk')) return n / 100;
  return n >= 100000 ? n / 1e7 : null; // bare rupees
}

export function mapQuantity(item: string, unit: string | null): QuantityKey | null {
  const spaced = `${item} ${unit ?? ''}`.toLowerCase();
  // also test with spaces removed — PDF text splits words ("reinfor cement", "Fe - 550D")
  const t = `${spaced} ${spaced.replace(/[\s-]+/g, '')}`;
  if (/earth\s*work|excavat|embankment|filling/.test(t)) return 'Earthwork (CUM)';
  if (/steel|tmt|reinforcement|hysd|fe\s?5\d0/.test(t)) return 'TMT Steel (MT)';
  if (/pipe|\bdi\b|d\.i\.|hdpe|hume|np[234]|sewer\s*line|pvc/.test(t)) return 'DI/RCC Pipes (RMT)';
  if (/concrete|\bcc\b|\brcc\b|\bpcc\b|\bvcc\b|m\s?-?\s?\d{2}\b/.test(t)) return 'Concrete (CUM)';
  return null;
}

const UNIT_RE = /\b(cum|cu\.?\s?m|m3|m³|cubic\s*met(?:er|re)s?|mt|m\.t\.?|tonnes?|tons?|rmt|r\.?m\.?|rm|metres?|meters?|mtrs?|km|kms|sqm|sq\.?\s?m|m2|nos?\.?|numbers?|each)\b/i;

/** Header of a quantities table → index of the "required" column when the table also lists estimate quantities. */
function requiredColumn(header: string): number | null {
  const cells = header.split('|').map((c) => c.trim()).filter(Boolean);
  if (cells.filter((c) => /quantit/i.test(c)).length < 2) return null;
  const i = cells.findIndex((c) => /(min(imum)?\.?\s*)?required|to\s+be\s+executed|qualif/i.test(c) && /quantit/i.test(c));
  return i >= 0 ? i : null;
}

function parseQuantityRow(line: string, reqCol: number | null = null): NitQuantity | null {
  const cells = line.split('|').map((c) => c.trim()).filter(Boolean);
  if (cells.length < 2) return null;
  if (/description|item|quantity|sl\.?\s*no/i.test(cells.join(' ')) && !/\d{2,}/.test(cells.join(' '))) return null;
  // Table lists "Estimated Quantity" and "Minimum Required Quantity": the requirement is the required column
  // (e.g. G.O.Ms.No.73 2nd-call tables, 50% of the 1st call). Taking the first number would overstate it.
  if (reqCol !== null && cells[reqCol] && /^[\d,]+(?:\.\d+)?/.test(cells[reqCol])) {
    const quantity = Number(/^[\d,]+(?:\.\d+)?/.exec(cells[reqCol])![0].replace(/,/g, ''));
    const unit = cells.find((c) => UNIT_RE.test(c) && c.length <= 12) ?? UNIT_RE.exec(cells[reqCol])?.[0] ?? null;
    const item = cells.filter((c, i) => i !== reqCol && !/^[\d,.]+$/.test(c) && c !== unit).sort((a, b) => b.length - a.length)[0] ?? '';
    if (item && Number.isFinite(quantity)) {
      const mapsTo = mapQuantity(item, unit);
      return { item: item.slice(0, 200), quantity, unit, mapsTo, normalizedQty: normalizeQty(quantity, unit, mapsTo) };
    }
  }
  // drop a leading serial number cell
  const body = /^\d{1,2}\.?$/.test(cells[0]) ? cells.slice(1) : cells;
  let quantity: number | null = null;
  let unit: string | null = null;
  let item = '';
  for (const c of body) {
    const m = /^([\d,]+(?:\.\d+)?)\s*(.*)$/.exec(c);
    if (m && quantity === null && !/[a-z]{4,}/i.test(m[2].replace(UNIT_RE, ''))) {
      quantity = Number(m[1].replace(/,/g, ''));
      unit = UNIT_RE.exec(m[2])?.[0] ?? unit;
    } else if (UNIT_RE.test(c) && c.length <= 12) {
      unit = c;
    } else if (c.length > item.length) {
      item = c;
    }
  }
  if (!item || quantity === null || !Number.isFinite(quantity)) return null;
  unit = unit ?? UNIT_RE.exec(item)?.[0] ?? null;
  const mapsTo = mapQuantity(item, unit);
  return { item: item.slice(0, 200), quantity, unit, mapsTo, normalizedQty: normalizeQty(quantity, unit, mapsTo) };
}

/** Convert to the unit of the PCMR bucket: km → RMT for pipes, tonnes → MT, cubic metres → CUM. */
export function normalizeQty(quantity: number | null, unit: string | null, mapsTo: QuantityKey | null): number | null {
  if (quantity === null || !mapsTo) return null;
  const u = (unit || '').toLowerCase();
  if (mapsTo === 'DI/RCC Pipes (RMT)' && /^km/.test(u)) return quantity * 1000;
  // Steel is often stated in kg or quintals in the NIT; PCMR's bucket is MT
  if (mapsTo === 'TMT Steel (MT)') {
    if (/^(kg|kilo)/.test(u)) return quantity / 1000;
    if (/^(qtl|quintal)/.test(u)) return quantity / 10;
  }
  return quantity;
}

export function parseNitClauses(text: string): Clauses {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  // Sentence clauses are matched on reflowed text: PDF extraction often breaks a sentence over many
  // short lines ("not less than" / "Rs." / "67.00 Lakhs"). Tables keep using `lines`.
  const flat = lines.join(' ');

  // ---- Minimum quantities in any one financial year
  const qi = lines.findIndex((l) => /minimum\s+quantit/i.test(l));
  const minQuantities: NitQuantity[] = [];
  if (qi >= 0) {
    let reqCol: number | null = null;
    for (const line of lines.slice(qi + 1, qi + 40)) {
      if (/^(note\b|\d+\.\s|[a-h]\)\s|financial requirement|bid capacity)/i.test(line) || (!line.includes('|') && line.length > 60)) break;
      if (line.includes('|') && /quantit/i.test(line) && !/\d{3,}/.test(line)) {
        reqCol = requiredColumn(line) ?? reqCol; // header row
        continue;
      }
      const q = parseQuantityRow(line, reqCol);
      if (q) minQuantities.push(q);
    }
  }

  // PDF fallback: table text is often fragmented ("1,341.40 ⏎ C ⏎ u ⏎ m"). Re-read the clause window as one
  // stream and pick "<description> <number> <unit>" triples; units may be split letter by letter.
  let quantitiesWindowHasNumbers = false;
  if (qi >= 0) {
    const windowText = lines.slice(qi + 1, qi + 120).join(' ');
    const stop = windowText.search(/\b(Note\s*[:\-]|Financial\s+Requirement|Bid\s+Capacity|similar\s+nature\s+of\s+works?\s+of\s+value)\b/i);
    const win = (stop > 0 ? windowText.slice(0, stop) : windowText.slice(0, 2500)).replace(/\s+/g, ' ');
    const SPACED_UNIT = String.raw`(c\s?u\s?\.?\s?m|m\s?\.?\s?t\b|r\s?\.?\s?m\s?\.?\s?t|s\s?q\s?\.?\s?m|k\s?m\b|n\s?o\s?s|m\s?3|m\s?2|cum|rmt|sqm)`;
    const re = new RegExp(String.raw`(\d{1,3}(?:,\d{2,3})+(?:\.\d+)?|\d+\.\d+|\d{3,})\s*` + SPACED_UNIT, 'gi');
    quantitiesWindowHasNumbers = re.test(win);
    re.lastIndex = 0;
    if (!minQuantities.length) {
      let prevEnd = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(win)) && minQuantities.length < 20) {
        const unit = m[2].replace(/[\s.]/g, '');
        let item = win
          .slice(prevEnd, m.index)
          .replace(/^.*?(?:Description\s+of\s+(?:work|item)s?\s+Quantity)/i, '')
          .replace(/^\s*(?:S\.?\s?N\s?o\.?|Sl\.?\s?No\.?)\s*/i, '')
          .replace(/^\s*\d{1,2}\s+/, '')
          .replace(/\s+/g, ' ')
          .trim();
        // Page footers / file numbers can sit between rows: the item starts after its own serial number
        const serial = [...item.matchAll(/(?:^|\s)\d{1,2}\s+(?=[A-Z])/g)].pop();
        if (serial) item = item.slice((serial.index ?? 0) + serial[0].length);
        // re-join letters split off by the PDF ("F looring" → "Flooring", "wit h" → "with")
        // (capital fragments only forward; never merge the real one-letter words "a" / "i")
        item = item.replace(/\b([A-Z]) (?=[a-z]{2,})/g, '$1').replace(/\b([a-z]{2,}) ([b-hj-z])\b/g, '$1$2').trim();
        prevEnd = m.index + m[0].length;
        const quantity = Number(m[1].replace(/,/g, ''));
        if (item.length < 4 || !Number.isFinite(quantity)) continue;
        const mapsTo = mapQuantity(item, unit);
        minQuantities.push({ item: item.slice(0, 200), quantity, unit, mapsTo, normalizedQty: normalizeQty(quantity, unit, mapsTo) });
      }
    }
  }

  // ---- Experience window ("during the last ten financial years")
  const exp = /during\s+the\s+last\s+(\w+)\s+(?:financial\s+)?years/i.exec(flat);
  const experienceYears = exp ? WORD_NUM[exp[1].toLowerCase()] ?? (Number(exp[1]) || null) : null;

  // ---- Similar works value
  let similarWorkValueCr: number | null = null;
  let similarWorkClause: Clauses['similarWorkClause'] = 'absent';
  const sim = /similar\s+nature\s+of\s+works?\s+of\s+value\s+not\s+(?:be\s+)?less\s+than\s*(?:Rs\.?|₹|INR)?\s*([\d,]+(?:\.\d+)?|_{2,}[\s_]*)\s*(lakhs?|lacs?|crores?|cr)?/i.exec(flat);
  if (sim) {
    similarWorkValueCr = /\d/.test(sim[1]) ? toCr(sim[1], sim[2] || 'lakhs') : null;
    similarWorkClause = similarWorkValueCr ? 'filled' : 'blank';
  }

  // ---- Turnover & liquid assets
  const amountAfter = (re: RegExp) => {
    const m = re.exec(flat);
    return m ? toCr(m[1], m[2]) : null;
  };
  // "not less than" / "should not be less than"
  const turnoverRequirementCr = amountAfter(/turnover[^\n]{0,180}?not\s+(?:be\s+)?less\s+than\s*(?:Rs\.?|₹|INR)?\s*([\d,]+(?:\.\d+)?)\s*(lakhs?|lacs?|crores?|cr)?/i);
  const liquidAssetsCr = amountAfter(/(?:liquid\s+assets|solvency|credit\s+facilit)[^\n]{0,220}?not\s+(?:be\s+)?less\s+than\s*(?:Rs\.?|₹|INR)?\s*([\d,]+(?:\.\d+)?)\s*(lakhs?|lacs?|crores?|cr)?/i);

  // ---- Bid capacity formula: "(3AN-B)", "2 A N - B", "A x N x 2 - B"
  let bidCapacityMultiplier: number | null = null;
  let bidCapacityFormula: string | null = null;
  const bc1 = /\(?\s*([23](?:\.5)?)\s*[x×*]?\s*A\s*[x×*]?\s*N\s*[-–]\s*B\s*\)?/.exec(flat);
  const bc2 = /A\s*[x×*]\s*N\s*[x×*]\s*([23](?:\.5)?)\s*[-–]\s*B/i.exec(flat);
  const bc = bc1 ?? bc2;
  if (bc) {
    bidCapacityMultiplier = Number(bc[1]);
    bidCapacityFormula = `(${bidCapacityMultiplier} × A × N) − B`;
  }

  // ---- Key equipment table
  const equipment: Array<{ item: string; qty: string }> = [];
  const ei = lines.findIndex((l) => /equipment\s+required/i.test(l));
  if (ei >= 0) {
    for (const line of lines.slice(ei + 1, ei + 30)) {
      const cells = line.split('|').map((c) => c.trim()).filter(Boolean);
      if (cells.length < 2) break;
      const body = /^\d{1,2}\.?$/.test(cells[0]) ? cells.slice(1) : cells;
      if (body.length < 2 || !/\d/.test(body[body.length - 1])) break;
      equipment.push({ item: body.slice(0, -1).join(' ').slice(0, 120), qty: body[body.length - 1].slice(0, 30) });
    }
  }

  return {
    quantitiesClausePresent: qi >= 0,
    quantitiesWindowHasNumbers,
    minQuantities,
    experienceYears,
    similarWorkValueCr,
    similarWorkClause,
    turnoverRequirementCr,
    liquidAssetsCr,
    bidCapacityMultiplier,
    bidCapacityFormula,
    equipment,
  };
}
