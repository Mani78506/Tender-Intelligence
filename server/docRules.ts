/**
 * Rule-based extraction from document text (used when Gemini is unavailable).
 * Tuned for Indian govt completion certificates, work orders and CA turnover certificates.
 */
import type {
  DocumentExtraction,
  DomainTag,
  ExtractedDocType,
  ExtractedQuantities,
  ExtractedWork,
} from '../src/types/documents.ts';

type Unit = 'crore' | 'lakh' | 'rupee';

const FIELD_LABELS: Record<string, RegExp[]> = {
  contractor: [/name\s+of\s+(?:the\s+)?(?:contractor|agency|firm)/i],
  work: [/name\s+of\s+(?:the\s+)?(?:work|project)s?/i, /\bname\s+of\s+work/i, /\b(?:subject|work)\s*:/i],
  doneValue: [/(?:gross\s+)?value\s+of\s+(?:the\s+)?work\s+(?:done|executed|completed)/i, /(?:final|total)\s+bill\s+(?:value|amount)/i, /executed\s+value/i, /up\s*to\s*date\s+value/i],
  contractValue: [/agreement\s+(?:value|amount)/i, /contract\s+(?:value|amount|price)/i, /(?:estimated|tender(?:ed)?)\s+(?:cost|value|amount)/i, /work\s+order\s+(?:value|amount)/i, /value\s+of\s+(?:the\s+)?(?:contract|agreement)/i],
  completion: [/actual\s+date\s+of\s+completion/i, /date\s+of\s+(?:actual\s+)?completion/i, /completed\s+on/i, /completion\s+date/i],
  location: [/location(?:\s+of\s+(?:the\s+)?work)?/i, /place\s+of\s+work/i],
  client: [/name\s+of\s+(?:the\s+)?(?:client|employer|department|organi[sz]ation)/i],
};
const ALL_LABELS = Object.values(FIELD_LABELS).flat().concat([
  /agreement\s+no/i, /date\s+of\s+commencement/i, /stipulated\s+(?:date|period)/i, /major\s+quantities/i, /\bitem\b/i, /time\s+(?:allowed|period)/i, /remarks/i,
]);

/** Flexible label search across line breaks; returns the value text that follows. */
function field(text: string, key: keyof typeof FIELD_LABELS, maxLen = 260): string | null {
  for (const label of FIELD_LABELS[key]) {
    const re = new RegExp(label.source.replace(/\\s\+/g, '\\s+'), 'i');
    const m = re.exec(text);
    if (!m) continue;
    let rest = text.slice(m.index + m[0].length, m.index + m[0].length + maxLen);
    rest = rest.replace(/^[\s:.\-–—)]+/, '');
    let cut = rest.length;
    for (const l of ALL_LABELS) {
      const lm = l.exec(rest);
      if (lm && lm.index > 2 && lm.index < cut) cut = lm.index;
    }
    const para = rest.search(/\n\s*\n/);
    if (para > 0 && para < cut) cut = para;
    const value = rest.slice(0, cut).replace(/\s*\n\s*/g, ' ').trim();
    if (value) return value;
  }
  return null;
}

function unitHint(text: string): Unit {
  if (/\bin\s+(?:rs\.?\s*)?lakhs?\b|\(\s*(?:rs\.?|₹)\s*in\s+lakhs?\s*\)|lakhs?\s*\)/i.test(text)) return 'lakh';
  if (/\bin\s+(?:rs\.?\s*)?crores?\b|\(\s*(?:rs\.?|₹)\s*in\s+crores?\s*\)/i.test(text)) return 'crore';
  return 'rupee';
}

const toNum = (s: string) => Number(s.replace(/,/g, ''));

/** First money amount in a string → ₹ crore. */
export function parseAmountCr(s: string, hint: Unit = 'rupee'): number | null {
  const re = /(?:(rs\.?|inr|₹)\s*)?(\d{1,3}(?:,\d{2,3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*(?:\/-)?\s*(crores?|cr\.?|lakhs?|lacs?|lakh)?/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const n = toNum(m[2]);
    if (!Number.isFinite(n) || n <= 0) continue;
    const word = (m[3] || '').toLowerCase();
    const unit: Unit = word.startsWith('cr') ? 'crore' : word.startsWith('la') ? 'lakh' : hint;
    // skip bare small integers that look like years / serial numbers unless prefixed by Rs
    if (!m[1] && !word && (n < 100 || (/^\d{4}$/.test(m[2]) && n >= 1900 && n <= 2100))) continue;
    if (unit === 'crore') return n;
    if (unit === 'lakh') return n / 100;
    if (n < 10000) continue; // rupee amounts below ₹10,000 are not work values
    return n / 1e7;
  }
  return null;
}

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

export function parseYear(s: string): number | null {
  const now = new Date().getFullYear();
  const candidates: number[] = [];
  for (const m of s.matchAll(/\b(\d{1,2})[./-](\d{1,2})[./-](\d{4})\b/g)) candidates.push(Number(m[3]));
  for (const m of s.matchAll(/\b(?:\d{1,2}(?:st|nd|rd|th)?\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?,?\s+(?:\d{1,2},?\s+)?(\d{4})\b/gi)) {
    if (MONTHS[m[1].toLowerCase().slice(0, 3)]) candidates.push(Number(m[2]));
  }
  for (const m of s.matchAll(/\b(19[89]\d|20\d{2})\b/g)) candidates.push(Number(m[1]));
  const valid = candidates.filter((y) => y >= 1980 && y <= now);
  return valid.length ? valid[0] : null;
}

const CLIENTS: Array<[RegExp, string]> = [
  [/hyderabad\s+metropolitan\s+water\s+supply|hmwss?b/i, 'HMWSSB'],
  [/hyderabad\s+metropolitan\s+development|\bhmda\b/i, 'HMDA'],
  [/greater\s+hyderabad\s+municipal|\bghmc\b/i, 'GHMC'],
  [/greater\s+visakhapatnam\s+municipal|\bgvmc\b/i, 'GVMC'],
  [/visakhapatnam\s+port|\bvpa\b|vizag\s+port/i, 'Visakhapatnam Port Authority'],
  [/bhabha\s+atomic|\bbarc\b/i, 'BARC'],
  [/andhra\s+pradesh\s+capital\s+region|\bapcrda\b/i, 'APCRDA'],
  [/\btsewidc\b|education(?:al)?\s+(?:&|and)\s+welfare\s+infrastructure/i, 'TSEWIDC'],
  [/military\s+engineer|\bmes\b/i, 'MES'],
  [/central\s+public\s+works|\bcpwd\b/i, 'CPWD'],
  [/national\s+highways\s+authority|\bnhai\b/i, 'NHAI'],
  [/\btsiic\b|\bapiic\b/i, 'TSIIC / APIIC'],
  [/public\s+health\s+(?:&|and)\s+municipal\s+engineering|\bph\s*&\s*me\b|\bphmed\b/i, 'PH&ME Department'],
  [/panchayat\s+raj/i, 'Panchayat Raj Engineering Dept'],
  [/mission\s+bhagiratha/i, 'Mission Bhagiratha'],
  [/roads?\s+(?:&|and)\s+buildings|\br\s*&\s*b\b/i, 'R&B Department'],
  [/irrigation\s+(?:&|and)\s+cad|irrigation\s+department/i, 'Irrigation Department'],
];

function detectClient(text: string): string | null {
  const head = text.slice(0, 600);
  for (const [re, name] of CLIENTS) if (re.test(head)) return name;
  for (const [re, name] of CLIENTS) if (re.test(text)) return name;
  const line = head
    .split('\n')
    .map((l) => l.trim())
    .find((l) => /(board|corporation|authority|department|municipal|government|council|limited|ltd)/i.test(l) && !/pcmr/i.test(l) && l.length < 120);
  return line ?? null;
}

const DOMAIN_RULES: Array<[DomainTag, RegExp]> = [
  ['Water & UGD', /\b(ugd|under\s*ground\s+drainage|sewer(?:age)?|sewage|stp|wtp|water\s+supply|drinking\s+water|pipe\s*line|reservoir|elsr|glsr|ohsr|sump|intake|distribution\s+network|house\s+service\s+connections?)\b/gi],
  ['Drains & Roads', /\b(storm\s+water|swd|drains?|nala|culverts?|cc\s+roads?|bt\s+roads?|roads?|footpath|flood\s+bank|crash\s+barrier)\b/gi],
  ['Buildings & Interiors', /\b(buildings?|interiors?|hostel|school|hospital|quarters|office\s+complex|auditorium|community\s+hall|block)\b/gi],
];

export function classifyDomain(primary: string, secondary = ''): DomainTag {
  const score = (s: string, re: RegExp) => (s.match(re) ?? []).length;
  let best: DomainTag = 'Other Civil';
  let bestScore = 0;
  for (const [tag, re] of DOMAIN_RULES) {
    const sc = score(primary, re) * 3 + score(secondary, re);
    if (sc > bestScore) { best = tag; bestScore = sc; }
  }
  return best;
}

const Q_NUM = String.raw`(\d{1,3}(?:,\d{2,3})+(?:\.\d+)?|\d+(?:\.\d+)?)`;
const RE_CUM = new RegExp(`${Q_NUM}\\s*(?:cum|cu\\.?\\s*m(?:t|tr|eter|etre)?s?\\b|m3|m³|cubic\\s*met(?:er|re)s?)`, 'i');
const RE_MT = new RegExp(`${Q_NUM}\\s*(?:m\\.?\\s?t\\.?(?!r)\\b|metric\\s*tonn?es?|tonn?es?|tons?)`, 'i');
const RE_LEN = new RegExp(`${Q_NUM}\\s*(r\\.?\\s?m\\.?\\s?t?\\.?\\b|running\\s*met(?:er|re)s?|kms?\\b|kilomet(?:er|re)s?|met(?:er|re)s?\\b|mtrs?\\b)`, 'i');

export function extractQuantities(text: string): ExtractedQuantities {
  const q: ExtractedQuantities = { concreteCum: null, steelMt: null, pipesRmt: null, earthworkCum: null };
  const add = (k: keyof ExtractedQuantities, v: number) => { q[k] = Number(((q[k] ?? 0) + v).toFixed(2)); };
  // Re-join prose that wrapped mid-sentence ("… 9,800 cubic metres of\nearthwork …")
  const unwrapped = text.replace(/([^\n.:;])\n(?=[a-z])/g, '$1 ');
  const lines = unwrapped.split('\n').map((l) => l.trim()).filter(Boolean);
  const used = new Set<number>();
  lines.forEach((line, i) => {
    // value may sit on the same line as the item or on the next line (table cells)
    const prev = lines[i - 1];
    const prevIsItem = prev && !used.has(i - 1) && !RE_CUM.test(prev) && !RE_MT.test(prev) && !RE_LEN.test(prev);
    // Prose lines can list several quantities: split into clauses ("2,140 m3 of concrete, 186 tonnes of steel and …").
    // Thousands separators ("2,140") never have a space after the comma, so ", " is a safe clause break.
    const clauses = line.split(/,\s+|;\s*|\s+and\s+/i);
    const multi = clauses.length > 1;
    for (const clause of clauses) {
      const ctx = `${clause} ${!multi && prevIsItem ? prev : ''}`.toLowerCase();
      let m: RegExpExecArray | null;
      if ((m = RE_CUM.exec(clause))) {
        const v = toNum(m[1]);
        if (/earth|excavat|filling|embank|soil/.test(ctx)) { add('earthworkCum', v); used.add(i); }
        else if (/concrete|\brcc\b|\bpcc\b|\bm-?\s?\d{2}\b|vrcc|rmc/.test(ctx)) { add('concreteCum', v); used.add(i); }
      } else if ((m = RE_MT.exec(clause)) && /steel|tmt|reinforce|fe\s?-?\s?5\d0|rebar|hysd/.test(ctx)) {
        add('steelMt', toNum(m[1])); used.add(i);
      } else if ((m = RE_LEN.exec(clause)) && /pipe|\bdi\b|d\.i\.|hdpe|hume|np[234]|\bms\b|pvc|upvc|gi\b|sewer\s+line/.test(ctx)) {
        const unit = m[2].toLowerCase();
        add('pipesRmt', /^k/.test(unit) ? toNum(m[1]) * 1000 : toNum(m[1])); used.add(i);
      }
    }
  });
  return q;
}

export function normalizeFy(a: string, b: string): string | null {
  const start = Number(a);
  const endShort = b.length === 4 ? Number(b) % 100 : Number(b);
  if (start < 1990 || start > 2100 || (start + 1) % 100 !== endShort) return null;
  return `${start}-${String(endShort).padStart(2, '0')}`;
}

function extractFinancials(text: string) {
  const hint = unitHint(text);
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const turnover = new Map<string, number>();
  lines.forEach((line, i) => {
    const m = /^(?:f\.?\s?y\.?\s*)?(\d{4})\s*[-–/]\s*(\d{2,4})\b(.*)$/i.exec(line);
    if (!m) return;
    const fy = normalizeFy(m[1], m[2]);
    if (!fy || turnover.has(fy)) return;
    const rest = m[3].trim() || (lines[i + 1] && /^[₹rs.\s\d,]+(?:\/-)?\s*(?:lakhs?|crores?|cr)?\.?$/i.test(lines[i + 1]) ? lines[i + 1] : '');
    const amt = rest ? parseAmountCr(rest.replace(/^[^\d₹r]+/i, ''), hint) : null;
    if (amt && amt > 0 && amt < 100000) turnover.set(fy, Number(amt.toFixed(4)));
  });
  let worksInHandCr: number | null = null;
  const wih = /(?:value\s+of\s+)?(?:works?\s+in\s+hand|balance\s+(?:value\s+of\s+)?works?|ongoing\s+works?)[^\n]*/i.exec(text);
  if (wih) worksInHandCr = parseAmountCr(wih[0].replace(/as\s+on\s+[\d./-]+/i, ''), hint);
  return {
    turnover: [...turnover.entries()].map(([fy, amountCr]) => ({ fy, amountCr })).sort((a, b) => a.fy.localeCompare(b.fy)),
    worksInHandCr,
  };
}

function detectType(text: string): ExtractedDocType {
  const c = text.toLowerCase().replace(/\s+/g, '');
  if (/(completion|workdone|experience|performance|satisfactory)certificate|certificateofcompletion/.test(c)) return 'COMPLETION_CERTIFICATE';
  if (/turnovercertificate|certifiedturnover|charteredaccountant.*turnover|turnover.*charteredaccountant/.test(c)) return 'TURNOVER_CERTIFICATE';
  if (/balancesheet|profitandloss|statementofprofit|revenuefromoperations/.test(c)) return 'FINANCIAL_STATEMENT';
  if (/workorder|letterofacceptance|letterofintent|agreementvalue|contractagreement/.test(c)) return 'WORK_ORDER';
  return 'OTHER';
}

export function extractWithRules(text: string): DocumentExtraction {
  const documentType = detectType(text);
  const warnings: string[] = [];
  const works: ExtractedWork[] = [];
  let financials: DocumentExtraction['financials'] = null;

  if (documentType === 'TURNOVER_CERTIFICATE' || documentType === 'FINANCIAL_STATEMENT') {
    financials = extractFinancials(text);
    if (!financials.turnover.length) warnings.push('No fiscal-year turnover rows found.');
  } else {
    const hint = unitHint(text);
    const project = field(text, 'work');
    const doneRaw = field(text, 'doneValue', 140);
    const contractRaw = field(text, 'contractValue', 140);
    const valueCr = (doneRaw && parseAmountCr(doneRaw, hint)) ?? (contractRaw && parseAmountCr(contractRaw, hint)) ?? null;
    const completionRaw = field(text, 'completion', 80);
    const completionYear = (completionRaw && parseYear(completionRaw)) || (documentType === 'COMPLETION_CERTIFICATE' ? parseYear(text.slice(0, 400)) : null);
    const client = (field(text, 'client', 120) ?? null) || detectClient(text);
    const location = field(text, 'location', 80);
    if (project || valueCr) {
      works.push({
        client: client ? client.slice(0, 120) : null,
        project: project ? project.slice(0, 240) : null,
        location: location ? location.slice(0, 80) : null,
        valueCr: valueCr ? Number(valueCr.toFixed(4)) : null,
        completionYear,
        domain: classifyDomain(project ?? '', text),
        quantities: extractQuantities(text),
      });
    }
    if (!project) warnings.push('Name of work not found.');
    if (!valueCr) warnings.push('Work value not found.');
    if (!completionYear) warnings.push('Completion year not found.');
    if (!client) warnings.push('Client / department not found.');
    if (documentType === 'WORK_ORDER') warnings.push('Work order only — completion certificate is needed for PQ experience.');
  }

  const complete = works.length ? works.every((w) => w.client && w.project && w.valueCr && w.completionYear) : !!financials?.turnover.length;
  const w = works[0];
  const summary = financials
    ? `Turnover for ${financials.turnover.map((t) => t.fy).join(', ') || 'no years'}${financials.worksInHandCr ? `; works in hand ₹${financials.worksInHandCr.toFixed(2)} Cr` : ''}.`
    : w
      ? `${w.client ?? 'Unknown client'} · ${w.valueCr ? `₹${w.valueCr.toFixed(2)} Cr` : 'value ?'} · ${w.completionYear ?? 'year ?'}`
      : 'No certificate details recognised.';

  return { documentType, summary, works, financials, confidence: complete ? 'medium' : 'low', warnings, engine: 'pdf-text' };
}
