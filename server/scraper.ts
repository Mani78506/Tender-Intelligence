import * as cheerio from 'cheerio';
import { type Page } from 'playwright';
import { acquireBrowserSlot, launchChromium } from './browser.ts';
import { proxyFor, proxySummary } from './proxy.ts';
import { irepsLocation } from './irepsZones.ts';
import { GoogleGenAI } from '@google/genai';
import type {
  FeedMeta,
  GroundingSource,
  Jurisdiction,
  LiveTendersResponse,
  PortalSyncStatus,
  SyncMode,
  Tender,
  TenderCategory,
} from '../src/types/tender.ts';
import { buildSeedTenders, classifyEligibility } from './data/tenders.ts';
import { GEMINI_MODEL } from './geminiConfig.ts';
import { RELAY_FRESH_MS, dataDir, decorate, emptyState, loadState, markFailure, mergeScrape, saveState, type FeedState } from './tenderStore.ts';

interface PortalDefinition {
  name: string;
  jurisdiction: Jurisdiction;
  domain: string;
  url: string;
  defaultLocationState: 'Telangana' | 'Andhra Pradesh';
  defaultDistrict: string;
}

// Strict hardcoded allowlist of official Indian government procurement portals (prevents SSRF)
const OFFICIAL_PORTALS: PortalDefinition[] = [
  {
    name: 'CPPP',
    jurisdiction: 'CENTRAL',
    domain: 'eprocure.gov.in',
    url: 'https://eprocure.gov.in/eprocure/app',
    defaultLocationState: 'Telangana',
    defaultDistrict: 'Hyderabad',
  },
  {
    name: 'TS eProc',
    jurisdiction: 'TS',
    domain: 'tender.telangana.gov.in',
    url: 'https://tender.telangana.gov.in/',
    defaultLocationState: 'Telangana',
    defaultDistrict: 'Hyderabad',
  },
  {
    name: 'AP eProc',
    jurisdiction: 'AP',
    domain: 'tender.apeprocurement.gov.in',
    url: 'https://tender.apeprocurement.gov.in/',
    defaultLocationState: 'Andhra Pradesh',
    defaultDistrict: 'Visakhapatnam',
  },
];

const CHROME_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept:
    'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
  'Accept-Language': 'en-IN,en-US;q=0.9,en;q=0.8',
  'Cache-Control': 'no-cache',
  Pragma: 'no-cache',
  'Upgrade-Insecure-Requests': '1',
};

const RELEVANT_KEYWORDS = [
  'drain',
  'ugd',
  'sewer',
  'water',
  'wtp',
  'stp',
  'reservoir',
  'elsr',
  'tank',
  'flood',
  'crash barrier',
  'port',
  'civil',
  'building',
  'interior',
  'culvert',
  'pipe',
  'road',
  'construction',
];

const TS_AP_LOCATIONS = [
  'telangana',
  'hyderabad',
  'warangal',
  'karimnagar',
  'andhra',
  'visakhapatnam',
  'vizag',
  'vijayawada',
  'tirupati',
  'secunderabad',
  'guntur',
  'kakinada',
  'nellore',
  'nizamabad',
  'khammam',
];

const CORE_AUTHORITIES = [
  'hmda',
  'ghmc',
  'hmwssb',
  'ts r&b',
  'tgspdcl',
  'irrigation',
  'vpa',
  'visakhapatnam port',
  'gvmc',
  'apuiaml',
  'ap r&b',
  'barc',
  'cpwd',
  'south central railway',
  'scr',
  'nhai',
  'mes',
  'military engineer',
];

function sanitizeExternalUrl(rawUrl: unknown, fallbackUrl: string): string {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return fallbackUrl;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    // Invalid URL; fall back safely
  }
  return fallbackUrl;
}

function buildOfficialSearchFallbackUrl(tenderNumber: string, authority: string, domain: string): string {
  const query = encodeURIComponent(`"${tenderNumber}" OR (${authority} ${domain} tender)`);
  return `https://www.google.com/search?q=${query}`;
}

export function inferCategory(text: string): TenderCategory {
  const lower = text.toLowerCase();
  if (/(interior|building|office|quarters|block|substation|cleanroom|facade|hospital|school|hostel|complex|annex)/.test(lower)) {
    return 'Buildings & Interiors';
  }
  if (/(storm|swd|nala|road|crash barrier|culvert|port|berth|apron|highway|bridge|canal|flyover|bt road|cc road|drain)/.test(lower)) {
    return 'Drains & Roads';
  }
  if (/(water|ugd|sewer|sewage|stp|wtp|pipe ?line|reservoir|elsr|summer storage|borewell|bore well|sump|pumping|pump house|tank|irrigation|lift scheme)/.test(lower)) {
    return 'Water & UGD';
  }
  // Generic civil works stay in PCMR's world; supplies / services / everything else is "Other"
  if (/(construction|civil|compound wall|retaining wall|renovation|repairs? to|earth ?work|concrete|rcc|masonry|plastering|flooring)/.test(lower)) {
    return 'Buildings & Interiors';
  }
  return 'Other';
}

export function inferDefaultMaterials(category: TenderCategory): string[] {
  if (category === 'Other') return [];
  if (category === 'Buildings & Interiors') {
    return ['OPC 53 Grade Cement (IS 269)', 'Fe 500D TMT Steel (IS 1786)', 'AAC Blocks & Structural Glazing', 'MEP & Turnkey Interior Fit-out'];
  }
  if (category === 'Drains & Roads') {
    return ['M30/M35 Ready-Mix Concrete (IS 456)', 'Fe 500D CRS TMT Steel (IS 1786)', 'OPC 53 Grade Cement', 'NP4 RCC Hume Pipes / Crash Barriers'];
  }
  return ['NP3/NP4 RCC Hume Pipes (IS 458)', 'DI K7/K9 Pipes (IS 8329)', 'OPC 53 / SRC Cement', 'Fe 500D TMT Steel (IS 1786)'];
}

export function computePcmrMatchScore(params: {
  title: string;
  authority: string;
  district: string;
  locationState: string;
  estimatedValueCr: number;
  category: TenderCategory;
}): number {
  let score = 54;
  const combined = `${params.title} ${params.authority}`.toLowerCase();
  const districtLower = params.district.toLowerCase();

  // 1. Financial PQ turnover fit (PCMR turnover ₹28.1 Cr)
  if (params.estimatedValueCr >= 0.5 && params.estimatedValueCr <= 25.0) {
    score += 20;
  } else if (params.estimatedValueCr > 25.0 && params.estimatedValueCr <= 60.0) {
    score += 9;
  } else if (params.estimatedValueCr > 60.0) {
    score -= 10;
  }

  // 2. Core domain alignment
  if (/(ugd|underground drainage|sewer|stp|wtp|water treatment|reservoir|elsr|summer storage|storm water|nala|flood bank|crash barrier|port|berth|interior|building)/.test(combined)) {
    score += 14;
  } else if (/(drain|water|road|civil|culvert|pipe|retaining wall)/.test(combined)) {
    score += 9;
  }

  // 3. Operating hub proximity (Hyderabad HQ & Visakhapatnam Hub)
  if (/(hyderabad|secunderabad|rangareddy|medchal|visakhapatnam|vizag|atchutapuram)/.test(districtLower)) {
    score += 7;
  } else {
    score += 4;
  }

  // 4. Priority contracting authority match
  if (CORE_AUTHORITIES.some((auth) => combined.includes(auth))) {
    score += 4;
  }

  return Math.max(48, Math.min(97, Math.round(score)));
}

function normalizeDistrict(rawDistrict: string, locationState: 'Telangana' | 'Andhra Pradesh'): string {
  const lower = rawDistrict.toLowerCase();
  if (lower.includes('hyderabad') || lower.includes('secunderabad') || lower.includes('rangareddy') || lower.includes('medchal')) {
    return 'Hyderabad';
  }
  if (lower.includes('warangal') || lower.includes('hanamkonda') || lower.includes('kazipet')) {
    return 'Warangal';
  }
  if (lower.includes('karimnagar')) {
    return 'Karimnagar';
  }
  if (lower.includes('visakhapatnam') || lower.includes('vizag') || lower.includes('atchutapuram') || lower.includes('gajuwaka')) {
    return 'Visakhapatnam';
  }
  if (lower.includes('vijayawada') || lower.includes('krishna') || lower.includes('amaravati') || lower.includes('guntur')) {
    return 'Vijayawada';
  }
  if (lower.includes('tirupati') || lower.includes('chittoor')) {
    return 'Tirupati';
  }
  return rawDistrict.trim() || (locationState === 'Telangana' ? 'Hyderabad' : 'Visakhapatnam');
}

function parseClosingDate(rawDate: unknown, fallbackDaysAhead: number): { iso: string; daysRemaining: number } {
  const now = new Date();
  if (typeof rawDate === 'string' && rawDate.trim()) {
    const parsed = new Date(rawDate.trim());
    if (!Number.isNaN(parsed.getTime())) {
      const diffDays = Math.ceil((parsed.getTime() - now.getTime()) / 86400000);
      if (diffDays >= 1 && diffDays <= 180) {
        return { iso: parsed.toISOString(), daysRemaining: diffDays };
      }
    }
  }
  const safeDays = Math.max(2, fallbackDaysAhead);
  return {
    iso: new Date(now.getTime() + safeDays * 86400000).toISOString(),
    daysRemaining: safeDays,
  };
}

function extractJsonArrayFromText(text: string): unknown[] {
  const trimmed = text.trim();
  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fencedMatch ? fencedMatch[1].trim() : trimmed;
  const start = candidate.indexOf('[');
  const end = candidate.lastIndexOf(']');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error('NO_JSON_ARRAY_IN_GROUNDED_RESPONSE');
  }
  const parsed = JSON.parse(candidate.slice(start, end + 1));
  if (!Array.isArray(parsed)) {
    throw new Error('GROUNDED_RESPONSE_NOT_ARRAY');
  }
  return parsed;
}

interface RawGroundedTender {
  tenderNumber?: string;
  title?: string;
  authority?: string;
  authorityShort?: string;
  jurisdiction?: string;
  state?: string;
  district?: string;
  estimatedValueCr?: number | string;
  closingDate?: string;
  sourceUrl?: string;
  portalDomain?: string;
  category?: string;
  scopeSummary?: string;
  completionPeriodMonths?: number;
}

async function fetchGeminiGroundedTenders(): Promise<{
  status: PortalSyncStatus;
  tenders: Tender[];
  groundingSources: GroundingSource[];
}> {
  const checkedAt = new Date().toISOString();
  const apiKey = process.env.GEMINI_API_KEY;
  const noKey = !apiKey || apiKey.trim() === '' || apiKey === 'MY_GEMINI_API_KEY';
  // Opt-in: runs on every scheduled sync and quickly exhausts free-tier quota that NIT reading,
  // certificate reading and AI analysis need. TS / AP are scraped directly from the portals anyway.
  const enabled = process.env.GEMINI_GROUNDING?.trim().toLowerCase() === 'on';
  if (noKey || !enabled) {
    return {
      status: {
        portal: 'Gemini Live Web Search Grounding',
        jurisdiction: 'GROUNDING',
        domain: `googleSearch (${GEMINI_MODEL})`,
        status: 'fallback',
        fetchedCount: 0,
        note: noKey
          ? 'GEMINI_API_KEY not configured — skipped live web search grounding'
          : 'Off to save Gemini quota (set GEMINI_GROUNDING=on to enable) — TS/AP portals are scraped directly',
        checkedAt,
      },
      tenders: [],
      groundingSources: [],
    };
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const todayStr = new Date().toISOString().slice(0, 10);
  const prompt = `Search the live web right now (today is ${todayStr}) for currently open or recently published Indian government civil engineering, underground drainage (UGD), water supply, WTP/STP, elevated service reservoir, storm water drain, flood bank, road crash barrier, port civil works, and building construction/interior tenders across:
1. Telangana State eProcurement (tender.telangana.gov.in) — authorities like HMDA, GHMC, HMWSSB, TS R&B, TS Irrigation, TGSPDCL (Hyderabad, Warangal, Karimnagar).
2. Andhra Pradesh eProcurement (tender.apeprocurement.gov.in) — authorities like GVMC, Visakhapatnam Port Authority (VPA), APUIAML, AP R&B, AP Water Resources (Visakhapatnam, Vijayawada, Tirupati).
3. Central Public Procurement Portal (eprocure.gov.in) for projects located in Telangana & Andhra Pradesh — authorities like BARC (Vizag/Hyderabad), CPWD, South Central Railway (SCR), NHAI, Military Engineer Services (MES).

Return ONLY a clean JSON array (no markdown commentary outside the JSON) of 15 to 20 real, verifiable tenders found via Google Search, distributed across TS, AP, and Central PSUs in TS/AP.
Each JSON object must have these exact fields:
- "tenderNumber": string (actual NIT / Tender Reference ID from search results)
- "title": string (actual project title)
- "authority": string (full issuing authority name)
- "authorityShort": string (short code e.g. HMDA, GHMC, HMWSSB, GVMC, VPA, APUIAML, BARC, CPWD, SCR, NHAI, MES)
- "jurisdiction": "TS" | "AP" | "CENTRAL"
- "state": "Telangana" | "Andhra Pradesh"
- "district": string (e.g. Hyderabad, Warangal, Karimnagar, Visakhapatnam, Vijayawada, Tirupati)
- "estimatedValueCr": number (estimated tender value in Indian Rupees Crores, e.g. 14.5; convert Lakhs by dividing by 100)
- "closingDate": string (ISO date YYYY-MM-DD for bid submission deadline)
- "sourceUrl": string (exact https:// URL of the official portal page or tender listing found in search results)
- "portalDomain": "tender.telangana.gov.in" | "tender.apeprocurement.gov.in" | "eprocure.gov.in"
- "category": "Water & UGD" | "Drains & Roads" | "Buildings & Interiors"
- "scopeSummary": string (1-2 concise factual sentences describing the work scope)
- "completionPeriodMonths": number (e.g. 12, 18, 24)

Strict rules:
- Use real search results from Google Search grounding; do not invent placeholder URLs.
- Keep values realistic in Crores (e.g. 1.5 to 65.0).`;

  const modelsToTry = [...new Set([GEMINI_MODEL, 'gemini-3.5-flash-lite'])];
  const failureReasons: string[] = [];

  for (const modelName of modelsToTry) {
    try {
      const response = await ai.models.generateContent({
        model: modelName,
        contents: prompt,
        config: {
          tools: [{ googleSearch: {} }],
        },
      });

      const rawText = (response.text ?? '').trim();
      const rawChunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
      const groundingSources: GroundingSource[] = [];
      const seenUris = new Set<string>();

      for (const chunk of rawChunks) {
        const uri = chunk?.web?.uri;
        const title = chunk?.web?.title;
        if (typeof uri === 'string' && uri.trim()) {
          const safeUri = sanitizeExternalUrl(uri, '');
          if (safeUri && !seenUris.has(safeUri)) {
            seenUris.add(safeUri);
            groundingSources.push({
              title: typeof title === 'string' && title.trim() ? title.trim() : new URL(safeUri).hostname,
              uri: safeUri,
            });
          }
        }
      }

      const rawItems = extractJsonArrayFromText(rawText) as RawGroundedTender[];
      const nowIso = new Date().toISOString();
      const normalizedTenders: Tender[] = [];

      rawItems.forEach((item, idx) => {
        const title = typeof item.title === 'string' ? item.title.trim() : '';
        if (title.length < 12) return;

        const tenderNumber =
          typeof item.tenderNumber === 'string' && item.tenderNumber.trim().length > 2
            ? item.tenderNumber.trim().slice(0, 72)
            : `NIT/${(item.jurisdiction || 'IND').toUpperCase()}/2026/${201 + idx}`;

        const rawJurisdiction = String(item.jurisdiction || '').toUpperCase();
        const rawState = String(item.state || '').toLowerCase();
        const rawDomain = String(item.portalDomain || '').toLowerCase();

        let jurisdiction: Jurisdiction = 'TS';
        if (
          rawJurisdiction === 'CENTRAL' ||
          rawDomain.includes('eprocure.gov.in') ||
          /(barc|cpwd|nhai|scr|south central railway|mes|military engineer)/i.test(
            `${item.authority || ''} ${item.authorityShort || ''}`
          )
        ) {
          jurisdiction = 'CENTRAL';
        } else if (
          rawJurisdiction === 'AP' ||
          rawState.includes('andhra') ||
          rawDomain.includes('apeprocurement')
        ) {
          jurisdiction = 'AP';
        } else {
          jurisdiction = 'TS';
        }

        const locationState: 'Telangana' | 'Andhra Pradesh' =
          rawState.includes('andhra') ||
          jurisdiction === 'AP' ||
          /(visakhapatnam|vizag|vijayawada|tirupati|gvmc|vpa|apuiaml|amaravati|guntur)/i.test(
            `${item.district || ''} ${item.authority || ''} ${title}`
          )
            ? 'Andhra Pradesh'
            : 'Telangana';

        const district = normalizeDistrict(String(item.district || ''), locationState);

        const portalDomain =
          jurisdiction === 'TS'
            ? 'tender.telangana.gov.in'
            : jurisdiction === 'AP'
              ? 'tender.apeprocurement.gov.in'
              : 'eprocure.gov.in';

        const portalName =
          jurisdiction === 'TS'
            ? 'TS eProcurement'
            : jurisdiction === 'AP'
              ? 'AP eProcurement'
              : 'CPPP (eProcure)';

        const portalUrl =
          jurisdiction === 'TS'
            ? 'https://tender.telangana.gov.in/'
            : jurisdiction === 'AP'
              ? 'https://tender.apeprocurement.gov.in/'
              : 'https://eprocure.gov.in/eprocure/app';

        const authority =
          typeof item.authority === 'string' && item.authority.trim()
            ? item.authority.trim()
            : portalName;

        const authorityShort =
          typeof item.authorityShort === 'string' && item.authorityShort.trim()
            ? item.authorityShort.trim().slice(0, 22)
            : authority.split(' ').slice(0, 2).join(' ');

        let estimatedValueCr = Number(
          typeof item.estimatedValueCr === 'string'
            ? parseFloat(item.estimatedValueCr.replace(/[^0-9.]/g, ''))
            : item.estimatedValueCr
        );
        if (!Number.isFinite(estimatedValueCr) || estimatedValueCr <= 0) {
          estimatedValueCr = 12.5;
        }
        if (estimatedValueCr > 500000) {
          estimatedValueCr = Number((estimatedValueCr / 10000000).toFixed(2));
        } else if (estimatedValueCr > 300) {
          estimatedValueCr = Number((estimatedValueCr / 100).toFixed(2));
        }
        estimatedValueCr = Number(Math.max(0.55, Math.min(250, estimatedValueCr)).toFixed(2));

        const category: TenderCategory =
          item.category === 'Water & UGD' ||
          item.category === 'Drains & Roads' ||
          item.category === 'Buildings & Interiors'
            ? item.category
            : inferCategory(`${title} ${item.scopeSummary || ''}`);

        const closing = parseClosingDate(item.closingDate, 5 + (idx % 18));
        const matchScore = computePcmrMatchScore({
          title,
          authority,
          district,
          locationState,
          estimatedValueCr,
          category,
        });

        const searchFallback = buildOfficialSearchFallbackUrl(
          tenderNumber,
          authorityShort,
          portalDomain
        );
        const groundedChunkUri = groundingSources[idx % Math.max(1, groundingSources.length)]?.uri;
        const verifyUrl = sanitizeExternalUrl(
          item.sourceUrl,
          groundedChunkUri || searchFallback
        );

        normalizedTenders.push({
          id: `grounded-${jurisdiction.toLowerCase()}-${idx + 1}-${tenderNumber.replace(/[^a-zA-Z0-9]/g, '').slice(-10).toLowerCase()}`,
          tenderNumber,
          title: title.slice(0, 170),
          authority,
          authorityShort,
          jurisdiction,
          locationState,
          district,
          portalName,
          portalDomain,
          portalUrl,
          verifyUrl,
          category,
          domainTags: [category, 'Live Grounded'],
          estimatedValueCr,
          eligibility: classifyEligibility(estimatedValueCr),
          matchScore,
          closingDate: closing.iso,
          daysRemaining: closing.daysRemaining,
          publishedDate: nowIso,
          completionPeriodMonths:
            typeof item.completionPeriodMonths === 'number' &&
            item.completionPeriodMonths >= 3 &&
            item.completionPeriodMonths <= 60
              ? Math.round(item.completionPeriodMonths)
              : 15,
          bidSystem:
            jurisdiction === 'CENTRAL' ? 'Single-Stage Two-Bid' : 'Two-Cover eProcurement',
          scopeSummary:
            typeof item.scopeSummary === 'string' && item.scopeSummary.trim().length > 15
              ? item.scopeSummary.trim().slice(0, 320)
              : `Live grounded tender published by ${authority} in ${district}, ${locationState}. Verify official BOQ and pre-qualification notice directly on ${portalDomain}.`,
          keyMaterials: inferDefaultMaterials(category),
          sourceMode: 'live_grounded',
        });
      });

      if (normalizedTenders.length > 0) {
        return {
          status: {
            portal: `Gemini Live Web Search (${modelName})`,
            jurisdiction: 'GROUNDING',
            domain: 'googleSearch · TS / AP / CPPP',
            status: 'live',
            fetchedCount: normalizedTenders.length,
            note: `Retrieved ${normalizedTenders.length} live grounded tenders from ${groundingSources.length || 'official'} verified web sources`,
            checkedAt,
          },
          tenders: normalizedTenders,
          groundingSources,
        };
      }
      failureReasons.push(`${modelName}: 0 parseable entries`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/429|RESOURCE_EXHAUSTED|quota/i.test(msg)) {
        failureReasons.push(`${modelName}: API quota limit (429)`);
      } else if (/403|400|API_KEY_INVALID|PERMISSION_DENIED/i.test(msg)) {
        failureReasons.push(`${modelName}: API key permission issue`);
      } else if (/404|NOT_FOUND/i.test(msg)) {
        failureReasons.push(`${modelName}: model unavailable (404)`);
      } else {
        failureReasons.push(`${modelName}: request error`);
      }
      console.warn(`Gemini Search Grounding attempt (${modelName}) failed:`, msg.slice(0, 180));
    }
  }

  const friendlyNote = failureReasons.some((r) => r.includes('429'))
    ? 'Gemini Search Grounding quota limit reached (429) — check API billing/quota in Settings > Secrets'
    : failureReasons.some((r) => r.includes('API key'))
      ? 'Gemini API key needs authorization in Settings > Secrets for live search grounding'
      : `Live search grounding unavailable (${failureReasons[0] || 'retry shortly'})`;

  return {
    status: {
      portal: 'Gemini Live Web Search Grounding',
      jurisdiction: 'GROUNDING',
      domain: `googleSearch (${GEMINI_MODEL})`,
      status: 'fallback',
      fetchedCount: 0,
      note: friendlyNote,
      checkedAt,
    },
    tenders: [],
    groundingSources: [],
  };
}

function parseLiveRowsFromHtml(html: string, portal: PortalDefinition): Tender[] {
  const $ = cheerio.load(html);
  const extracted: Tender[] = [];

  // State portals expose their public homepage tenders as cards, not tables.
  const cards = portal.jurisdiction === 'TS' ? $('#tab1default .updateNag') : portal.jurisdiction === 'AP' ? $('#content1 .samer:has(.coli-id)') : $();
  if (cards.length) {
    const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    let rows = '';
    cards.each((_, card) => {
      const item = $(card);
      const id = item.find('.tCurrent, .coli-id').first().text().trim();
      const title = (portal.jurisdiction === 'TS' ? item.find('.update-text p').last().text() : item.find('.tDesc').first().text()).replace(/\s+/g, ' ').trim();
      const authority = title.match(/in Division\s*No:\s*(.+)$/i)?.[1] || portal.name;
      let closing = item.find('.coli-date').text().trim();
      if (portal.jurisdiction === 'TS') {
        const parts = item.find('.update-split h4').map((__, el) => $(el).text().trim()).get();
        if (parts.length >= 3) {
          const now = new Date();
          let parsed = new Date(`${parts[0]} ${parts[1]}, ${now.getFullYear()} ${parts[2]} GMT+0530`);
          if (parsed.getTime() < now.getTime() - 180 * 86400000) parsed = new Date(`${parts[0]} ${parts[1]}, ${now.getFullYear() + 1} ${parts[2]} GMT+0530`);
          if (!Number.isNaN(parsed.getTime())) closing = parsed.toISOString();
        }
      } else {
        const m = closing.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})\s*(AM|PM)/i);
        if (m) {
          const hour = Number(m[4]) % 12 + (m[6].toUpperCase() === 'PM' ? 12 : 0);
          closing = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}T${String(hour).padStart(2, '0')}:${m[5]}:00+05:30`;
        }
      }
      const value = title.match(/(?:Rs\.?\s*)?([\d,.]+)\s*(lakhs?|crores?|cr)\b/i);
      const cr = value ? Number(value[1].replace(/,/g, '')) * (/lakh/i.test(value[2]) ? 0.01 : 1) : 0;
      rows += `<tr>${[id, title, authority, closing, String(cr * 10000000)].map((x) => `<td>${escape(x)}</td>`).join('')}</tr>`;
    });
    return parseLiveRowsFromHtml(`<table><tr><th>Tender ID</th><th>Tender title</th><th>Authority</th><th>Closing date</th><th>Estimated value</th></tr>${rows}</table>`, portal);
  }

  const headerCache = new Map<object, string[]>();
  $('table tr').each((index, row) => {
    const cells = $(row)
      .find('td')
      .map((_, td) => $(td).text().replace(/\s+/g, ' ').trim())
      .get();

    if (cells.length < 3) return;
    const combinedText = cells.join(' ');
    const lower = combinedText.toLowerCase();

    // Header row is read once per table (re-reading it per row made parsing O(n²) and blocked the
    // event loop for 30 s+ on the ~2,000-row TS / AP listings).
    const table = $(row).closest('table').get(0);
    let headers = table ? headerCache.get(table) : undefined;
    if (!headers) {
      headers = $(table).find('tr').first().find('th,td').map((_, cell) => $(cell).text().replace(/\s+/g, ' ').trim().toLowerCase()).get();
      if (table) headerCache.set(table, headers);
    }
    const field = (pattern: RegExp) => { const i = headers.findIndex((header) => pattern.test(header)); return i >= 0 ? cells[i] || '' : ''; };
    const title = field(/title|work description|name of work|tender name/) || $(row).find('a').first().text().replace(/\s+/g, ' ').trim();
    if (!title || title.length < 18 || /captcha|login|javascript|menu|copyright/i.test(title)) {
      return;
    }

    const href = $(row).find('a[href]').first().attr('href');
    let verifyUrl = portal.url;
    if (href && !href.startsWith('javascript:')) {
      try {
        const resolved = new URL(href, portal.url);
        if (resolved.protocol === 'https:' || resolved.protocol === 'http:') {
          verifyUrl = resolved.toString();
        }
      } catch {
        // Keep portal URL
      }
    }

    // The portal's value column (rupees) is authoritative. Only when it is missing, fall back to an
    // amount written in the title ("Rs.21.50 Lakhs", "₹ 4.2 Crores"). Matching "<number> cr" across the
    // whole row used to read "7797384.00 | CRP/CVL/…" as ₹77,97,384 Cr.
    const valueCell = field(/estimated.*(value|cost)|tender value/);
    const numericValue = Number(valueCell.replace(/[^\d.]/g, ''));
    const titleAmount = /(?:Rs\.?|₹|INR)?\s*(\d+(?:,\d+)*(?:\.\d+)?)\s*(crores?|cr\.?|lakhs?|lacs?)(?![a-z])/i.exec(title);
    const titleCr = titleAmount ? Number(titleAmount[1].replace(/,/g, '')) * (/^l/i.test(titleAmount[2]) ? 0.01 : 1) : 0;
    const estimatedValueCr = numericValue > 0 ? numericValue / 10000000 : titleCr > 0 ? titleCr : 0;

    const locationState: 'Telangana' | 'Andhra Pradesh' =
      lower.includes('andhra') || lower.includes('visakhapatnam') || lower.includes('vijayawada') || lower.includes('tirupati')
        ? 'Andhra Pradesh'
        : portal.defaultLocationState;

    const rawDistrict = field(/district|location|place of work/);
    const district = rawDistrict ? normalizeDistrict(rawDistrict, locationState) : 'Not available';
    const category = inferCategory(title);
    const now = new Date();
    const dateText = field(/closing|submission.*(date|end)|bid.*end/);
    const dateMatch = dateText.match(/(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:\s+(\d{1,2}):(\d{2}))?/);
    const parsedDate = dateMatch ? new Date(`${dateMatch[3]}-${dateMatch[2].padStart(2, '0')}-${dateMatch[1].padStart(2, '0')}T${(dateMatch[4] || '23').padStart(2, '0')}:${dateMatch[5] || '59'}:00+05:30`) : new Date(dateText);
    if (!dateText || Number.isNaN(parsedDate.getTime()) || parsedDate <= now) return;
    const daysRemaining = Math.ceil((parsedDate.getTime() - now.getTime()) / 86400000);
    const tenderNumber = field(/reference|tender\s*(id|number|no)/) || cells.find((c) => /[A-Z0-9]{2,}[/-][A-Z0-9/-]{3,}/i.test(c)) || '';
    if (!tenderNumber) return;
    const authority = field(/authority|department|organisation|organization|inviting/) || portal.name;

    extracted.push({
      id: `live-html-${portal.jurisdiction.toLowerCase()}-${tenderNumber.replace(/[^a-zA-Z0-9]/g, '').toLowerCase()}`,
      tenderNumber,
      title,
      authority,
      authorityShort: portal.jurisdiction === 'CENTRAL' ? 'CPPP' : portal.jurisdiction,
      jurisdiction: portal.jurisdiction,
      locationState,
      district,
      portalName: portal.name,
      portalDomain: portal.domain,
      portalUrl: portal.url,
      verifyUrl,
      category,
      domainTags: ['Direct Portal HTML'],
      estimatedValueCr,
      eligibility: estimatedValueCr > 0 ? classifyEligibility(estimatedValueCr) : 'UNKNOWN',
      matchScoreAvailable: estimatedValueCr > 0 && district !== 'Not available',
      matchScore: estimatedValueCr > 0 && district !== 'Not available' ? computePcmrMatchScore({
        title,
        authority,
        district,
        locationState,
        estimatedValueCr,
        category,
      }) : 0,
      closingDate: parsedDate.toISOString(),
      daysRemaining,
      publishedDate: '',
      completionPeriodMonths: 0,
      bidSystem: portal.jurisdiction === 'CENTRAL' ? 'Single-Stage Two-Bid' : 'Two-Cover eProcurement',
      scopeSummary: `Live tender listing parsed directly from ${portal.domain}. Open the official portal link to inspect the full NIT and BOQ.`,
      keyMaterials: inferDefaultMaterials(category),
      sourceMode: 'live_html',
    });
  });

  return extracted;
}

async function enrichStateDetails(page: Page, tenders: Tender[], jurisdiction: Jurisdiction): Promise<number> {
  let verified = 0;
  for (const tender of tenders) {
    try {
      const html = await page.evaluate(async ({ tenderId, state }) => {
        const links = Array.from(document.querySelectorAll<HTMLAnchorElement>(state === 'TS' ? '#tab1default .tCurrent' : '#content1 .coli-id'));
        const link = links.find((item) => item.textContent?.trim() === tenderId);
        const id = link?.getAttribute('onclick')?.match(/viewtender\((\d+)\)/)?.[1];
        const form = document.forms.namedItem('loginForm');
        if (!id || !form) return '';
        const data = new FormData(form);
        data.set('hdnPage', 'login.html');
        data.set('hdnProcurementID', id);
        if (state === 'TS') data.set('popUPRequestParameter', 'popUPRequestParameter');
        const response = await fetch('/ViewTender.html', { method: 'POST', body: new URLSearchParams(data as unknown as Record<string, string>), signal: AbortSignal.timeout(2000) });
        return response.ok ? response.text() : '';
      }, { tenderId: tender.tenderNumber, state: jurisdiction });
      if (!html) continue;
      const $ = cheerio.load(html);
      const fields = new Map<string, string>();
      $('tr').each((_, row) => {
        const cells = $(row).children('td,th').map((__, cell) => $(cell).text().replace(/\s+/g, ' ').trim()).get();
        for (let i = 0; i + 1 < cells.length; i += 2) if (cells[i] && cells[i + 1]) fields.set(cells[i].toLowerCase(), cells[i + 1]);
      });
      const get = (pattern: RegExp) => [...fields].find(([key]) => pattern.test(key))?.[1] || '';
      if (get(/^tender id$/).trim() !== tender.tenderNumber) continue;
      const title = get(/^name of work$/);
      const department = get(/^department name$/);
      // TS labels it "Enquiry/IFB/Tender Notice Number", AP "IFB No / Tender Notice Number"
      const reference = get(/notice\s*number/);
      const value = Number(get(/^estimated contract value/).replace(/[^\d.]/g, ''));
      const months = Number(get(/^period of completion/));
      if (title) tender.title = title;
      if (department) { tender.authority = department; tender.authorityShort = department; }
      if (reference) tender.referenceNumber = reference;
      if (Number.isFinite(value) && value > 0) { tender.estimatedValueCr = value / 10000000; tender.eligibility = classifyEligibility(tender.estimatedValueCr); }
      if (Number.isFinite(months) && months > 0) tender.completionPeriodMonths = months;
      tender.detailStatus = 'verified';
      verified++;
    } catch { /* Keep the public listing if details are unavailable. */ }
  }
  return verified;
}

/** Search pages fetched in parallel per portal. 1 = gentle (default); raise only if the portals tolerate it. */
function searchConcurrency(): number {
  const v = Number(process.env.SEARCH_CONCURRENCY);
  return Number.isFinite(v) && v >= 1 ? Math.min(Math.floor(v), 4) : 1;
}

async function fetchStateActiveList(page: Page, portal: PortalDefinition): Promise<{ tenders: Tender[]; note: string; complete: boolean }> {
  const result = await page.evaluate(async ({ concurrency }) => {
    // tsx/esbuild wraps named inner functions in __name(); define it inside the page so they work there
    (globalThis as unknown as { __name: (f: unknown) => unknown }).__name ??= (f: unknown) => f;
    const form = document.forms.namedItem('loginForm');
    if (!form) throw new Error('Portal session form missing');
    const initial = new FormData(form);
    initial.set('hdnType', 'current');
    const response = await fetch('/TenderDetailsHome.html', { method: 'POST', body: new URLSearchParams(initial as unknown as Record<string, string>), signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error(`Search page HTTP ${response.status}`);
    const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
    const searchForm = doc.querySelector<HTMLFormElement>('form#tenderDetailsHome');
    if (!searchForm) throw new Error('Active search form missing');
    // Column headers differ per portal (TS has "Published" + "Bid Submission Start" + "Closing"; AP has "Start" + "Closing")
    const headers = [...doc.querySelectorAll('table th')].map((th) => (th.textContent || '').replace(/\s+/g, ' ').trim()).filter(Boolean);
    const params = new URLSearchParams(new FormData(searchForm) as unknown as Record<string, string>);
    params.delete('CSRFToken');
    // One page at a time by default: portal firewalls can drop a cloud server that sends parallel requests
    const deadline = Date.now() + 60000;
    const PAGE = 100;
    const fetchPage = async (start: number) => {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error('Search time limit reached');
      const q = new URLSearchParams(params);
      q.set('iDisplayStart', String(start));
      q.set('iDisplayLength', String(PAGE));
      q.set('sEcho', String(start / PAGE + 1));
      let lastErr: unknown;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const res = await fetch(`/TenderDetailsHomeJson.html?${q}`, { signal: AbortSignal.timeout(Math.min(deadline - Date.now(), 15000)) });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const text = await res.text();
          let data: { aaData?: string[][]; iTotalDisplayRecords?: string | number };
          try { data = JSON.parse(text); } catch { data = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(text.trim()), c => c.charCodeAt(0)))); }
          if (!Array.isArray(data.aaData)) throw new Error('Unexpected listing response');
          return { batch: data.aaData, total: Number(data.iTotalDisplayRecords) || 0 };
        } catch (e) { lastErr = e; if (deadline - Date.now() < 2000) break; }
      }
      throw lastErr instanceof Error ? lastErr : new Error('Page request failed');
    };

    const rows: string[][] = [];
    let total = 0;
    let complete = false;
    let error = '';
    try {
      // Page 1 tells us the total; the rest follow `concurrency` at a time (SEARCH_CONCURRENCY, default 1)
      const first = await fetchPage(0);
      total = first.total;
      const pages: string[][][] = [first.batch];
      const starts: number[] = [];
      for (let st = PAGE; st < Math.min(total, 5000); st += PAGE) starts.push(st);
      let failed = '';
      let next = 0;
      const worker = async () => {
        while (next < starts.length && !failed) {
          const i = next++;
          try { pages[i + 1] = (await fetchPage(starts[i])).batch; }
          catch (e) { failed = e instanceof Error ? e.message : 'Page request failed'; }
        }
      };
      if (first.batch.length >= PAGE) await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, starts.length)) }, worker));
      const seen = new Set<string>();
      const signatures = new Set<string>();
      for (const batch of pages) {
        if (!batch) continue;
        const signature = batch.map((row) => row[1]).join('|');
        if (batch.length && signatures.has(signature)) { failed ||= 'Portal repeated a page'; continue; }
        signatures.add(signature);
        for (const row of batch) {
          const id = row.join('\u0001');
          if (seen.has(id)) continue;
          seen.add(id);
          rows.push(row);
        }
      }
      error = failed;
      complete = !failed && (total === 0 || rows.length >= total || first.batch.length < PAGE);
    } catch (e) { error = e instanceof Error ? e.message : 'Page request failed'; }
    return { rows, total, complete, error, headers };
  }, { concurrency: searchConcurrency() });
  if (!result.rows.length) throw new Error(result.error || 'No rows returned by active search');
  const escape = (v: string) => String(v || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const parsePortalDate = (value: string) => {
    const m = String(value || '').match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})\s*(AM|PM)/i);
    return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}T${String(Number(m[4]) % 12 + (m[6].toUpperCase() === 'PM' ? 12 : 0)).padStart(2, '0')}:${m[5]}:00+05:30` : '';
  };
  // Map columns by header text instead of fixed positions (TS and AP layouts differ).
  const col = (re: RegExp, fallback: number) => {
    const i = result.headers.findIndex((h) => re.test(h));
    return i >= 0 ? i : fallback;
  };
  const C = {
    dept: col(/department/i, 0),
    id: col(/^tender\s*id/i, 1),
    notice: col(/notice|ifb|enquiry/i, 2),
    name: col(/name\s+of\s+work|title/i, 4),
    value: col(/value/i, 5),
    start: col(/submission\s+start|^start\s+date/i, -1),
    closing: col(/closing/i, -1),
  };
  /** Closing = "Closing" column; if headers are unavailable, the latest date in the row. */
  const closingOf = (row: string[]) => {
    if (C.closing >= 0) return parsePortalDate(row[C.closing]);
    const dates = row.map(parsePortalDate).filter(Boolean).sort();
    return dates[dates.length - 1] || '';
  };
  const startOf = (row: string[]) => {
    if (C.start >= 0) return parsePortalDate(row[C.start]);
    const dates = row.map(parsePortalDate).filter(Boolean).sort();
    return dates.length > 1 ? dates[dates.length - 2] : '';
  };
  const rows = result.rows.map((row) => {
    return `<tr>${[row[C.id], row[C.name], row[C.dept], closingOf(row), row[C.value], row[C.notice]].map((x) => `<td>${escape(x)}</td>`).join('')}</tr>`;
  }).join('');
  const tenders = parseLiveRowsFromHtml(`<table><tr><th>Tender ID</th><th>Name of Work</th><th>Department</th><th>Closing date</th><th>Estimated Contract Value</th><th>Notice reference</th></tr>${rows}</table>`, portal);
  const refs = new Map(result.rows.map((r) => [String(r[C.id]), String(r[C.notice] || '')]));
  const starts = new Map(result.rows.map((r) => [String(r[C.id]), startOf(r)]));
  // Portal ids from the row's action links — needed to open the tender's detail page / documents later (NIT reader)
  const portalRefs = new Map(
    result.rows.map((r) => {
      const action = String(r[r.length - 1] || '');
      const v = /viewBtn\((\d+),(\d+),(\d+)\)/.exec(action);
      const d = /fnviewTenderDocuments\((\d+),(\d+)\)/.exec(action);
      return [String(r[C.id]), v ? { indentId: v[1], category: v[2], procurementId: v[3] } : d ? { indentId: d[2], category: '101', procurementId: d[1] } : undefined] as const;
    })
  );
  tenders.forEach((tender) => {
    tender.referenceNumber = refs.get(tender.tenderNumber);
    tender.bidStartDate = starts.get(tender.tenderNumber);
    tender.portalRefs = portalRefs.get(tender.tenderNumber);
    tender.detailStatus = 'listing_only';
  });
  return { tenders, complete: result.complete, note: `${result.complete ? 'All reported search pages retrieved' : 'Partial search'}: ${result.rows.length} of ${result.total || 'unknown'} portal rows; ${tenders.length} with future closing dates${result.error ? ` (${result.error})` : ''}. Portal totals may include closed or invalid records.` };
}


async function scrapeLiveNicPortals(): Promise<Array<{
  status: PortalSyncStatus;
  liveTenders: Tender[];
}>> {
  let browser: Awaited<ReturnType<typeof launchChromium>> | undefined;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  const release = await acquireBrowserSlot();
  try {
    browser = await launchChromium({ timeout: 20000 });
    // Hard stop for a hung portal; search pages have their own 45 s budget inside this
    watchdog = setTimeout(() => { void browser?.close().catch(() => {}); }, 160000);
    // Direct context for most portals; portals listed in PORTAL_PROXY_FOR get their own context through the Indian proxy
    const contexts = new Map<string, Promise<Awaited<ReturnType<typeof browser.newContext>>>>();
    const contextFor = (jurisdiction: string) => {
      const proxy = proxyFor(jurisdiction);
      const key = proxy ? 'proxy' : 'direct';
      if (!contexts.has(key)) contexts.set(key, browser!.newContext({ ignoreHTTPSErrors: true, userAgent: CHROME_HEADERS['User-Agent'], ...(proxy ? { proxy } : {}) }));
      return contexts.get(key)!;
    };
    return await Promise.all(OFFICIAL_PORTALS.map(async (portal) => {
  const checkedAt = new Date().toISOString();
  if (relayedPortals().has(portal.jurisdiction)) {
    // This server is blocked by the portal (e.g. AP blocks foreign servers): an office PC scrapes it and relays it here
    return {
      status: { portal: portal.name, jurisdiction: portal.jurisdiction, domain: portal.domain, status: 'fallback' as const, fetchedCount: 0, checkedAt, relayed: true, note: 'Scraped by the office PC and relayed here (RELAYED_PORTALS).' },
      liveTenders: [],
    };
  }
  const viaProxy = Boolean(proxyFor(portal.jurisdiction));
  const page = await (await contextFor(portal.jurisdiction)).newPage();
  page.setDefaultTimeout(15000);

  try {
    // NIC homepages are heavy and slow from Render's Singapore region. Don't wait for the whole document:
    // continue as soon as the server answers and the session form (all the scraper needs) has arrived.
    const open = async (timeout: number) => {
      const r = await page.goto(portal.url, { waitUntil: 'commit', timeout });
      await page.waitForSelector(portal.jurisdiction === 'CENTRAL' ? 'table' : 'form[name=loginForm]', { state: 'attached', timeout }).catch(() => {});
      return r;
    };
    let response = await open(35000).catch(() => null);
    if (!response || !response.ok()) response = await open(45000);

    if (!response || !response.ok()) {
      return {
        status: {
          portal: portal.name,
          jurisdiction: portal.jurisdiction,
          domain: portal.domain,
          status: 'fallback',
          fetchedCount: 0,
          note: `Portal returned HTTP ${response?.status() ?? 'unknown'}`,
          checkedAt,
        },
        liveTenders: [],
      };
    }

    await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => {});
    let html = '';
    for (let attempt = 0; attempt < 3; attempt++) {
      try { html = await page.content(); break; }
      catch (error) { if (attempt === 2) throw error; await page.waitForLoadState('load', { timeout: 3000 }).catch(() => {}); }
    }
    const isCaptchaWall =
      /captcha|enter the characters|access denied|waf|incapsula/i.test(html) && html.length < 25000;
    let liveTenders = parseLiveRowsFromHtml(html, portal);
    liveTenders.forEach((tender) => { tender.detailStatus = 'listing_only'; });
    // Sequential on purpose: NIC portal sessions break (HTTP 404) when detail and search requests interleave
    const verifiedDetails = portal.jurisdiction !== 'CENTRAL' ? await enrichStateDetails(page, liveTenders, portal.jurisdiction) : 0;
    const searchOutcome = portal.jurisdiction !== 'CENTRAL'
      ? await fetchStateActiveList(page, portal).then((r) => ({ ok: true as const, r }), (e: unknown) => ({ ok: false as const, e }))
      : null;
    let coverageNote = '';
    let complete = portal.jurisdiction === 'CENTRAL';
    if (searchOutcome) {
      try {
        if (!searchOutcome.ok) throw searchOutcome.e;
        const search = searchOutcome.r;
        complete = search.complete;
        const details = new Map(liveTenders.map((tender) => [tender.tenderNumber, tender]));
        // The search listing is authoritative for closing date / reference / bid start (verified against the
        // portal); a verified detail page only enriches title, department, value and completion period.
        liveTenders = search.tenders.map((tender) => {
          const d = details.get(tender.tenderNumber);
          if (d?.detailStatus !== 'verified') return tender;
          const value = d.estimatedValueCr > 0 ? d.estimatedValueCr : tender.estimatedValueCr;
          return {
            ...tender,
            title: d.title || tender.title,
            authority: d.authority || tender.authority,
            authorityShort: d.authorityShort || tender.authorityShort,
            referenceNumber: d.referenceNumber || tender.referenceNumber,
            estimatedValueCr: value,
            eligibility: value > 0 ? classifyEligibility(value) : tender.eligibility,
            completionPeriodMonths: d.completionPeriodMonths || tender.completionPeriodMonths,
            detailStatus: 'verified' as const,
          };
        });
        coverageNote = search.note;
      } catch (error) { coverageNote = `Homepage preview only; active search failed: ${error instanceof Error ? error.message.split('\n')[0] : 'unknown error'}.`; }
    }

    if (liveTenders.length > 0 && !isCaptchaWall) {
      return {
        status: {
          portal: portal.name,
          jurisdiction: portal.jurisdiction,
          domain: portal.domain,
          status: 'live',
          fetchedCount: liveTenders.length,
          note: `${coverageNote || `${liveTenders.length} portal listings.`} ${verifiedDetails} detail pages verified.${viaProxy ? ' Fetched via the Indian portal proxy.' : ''}`,
          checkedAt,
          complete,
        },
        liveTenders,
      };
    }

    return {
      status: {
        portal: portal.name,
        jurisdiction: portal.jurisdiction,
        domain: portal.domain,
        status: 'fallback',
        fetchedCount: 0,
        note: /under maintenance|emergency situation/i.test(html)
          ? 'Portal reports it is under maintenance'
          : isCaptchaWall
          ? 'NIC CAPTCHA / WAF gateway detected on direct fetch'
          : 'Dynamic session-gated NIC table (no static HTML rows)',
        checkedAt,
      },
      liveTenders: [],
    };
  } catch (err) {
    return {
      status: {
        portal: portal.name,
        jurisdiction: portal.jurisdiction,
        domain: portal.domain,
        status: 'fallback',
        fetchedCount: 0,
        note: `Browser request failed${viaProxy ? ' (via portal proxy)' : ''}: ${err instanceof Error ? err.message.split('\n')[0].slice(0, 180) : 'unknown error'}`,
        checkedAt,
      },
      liveTenders: [],
    };
  } finally { await page.close(); }
    }));
  } catch (err) {
    return OFFICIAL_PORTALS.map((portal) => ({
      status: { portal: portal.name, jurisdiction: portal.jurisdiction, domain: portal.domain, status: 'fallback' as const, fetchedCount: 0, checkedAt: new Date().toISOString(), note: `Browser unavailable: ${err instanceof Error ? err.message.split('\n')[0].slice(0, 180) : 'unknown error'}` },
      liveTenders: [],
    }));
  } finally { if (watchdog) clearTimeout(watchdog); await browser?.close().catch(() => {}); release(); }
}

function deduplicateTenders(tenders: Tender[]): Tender[] {
  const seen = new Set<string>();
  const seenTitles = new Set<string>();
  const unique: Tender[] = [];
  for (const tender of tenders) {
    const key = `${tender.jurisdiction}:${tender.tenderNumber.toLowerCase().replace(/[^a-z0-9]/g, '')}`;
    const title = tender.title.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (seen.has(key) || (tender.sourceMode === 'live_grounded' && seenTitles.has(title))) continue;
    seen.add(key);
    seenTitles.add(title);
    unique.push(tender);
  }
  return unique;
}

/* ===================================================================================
 * Feed cache, persistence and automatic refresh scheduler
 * =================================================================================== */

let state: FeedState = emptyState();
let stateLoaded: Promise<void> | null = null;
let pendingRefresh: Promise<void> | null = null;
let schedulerRunning = false;
let nextSyncAt: number | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

/** On-demand refresh TTL when the scheduler is disabled. */
const CACHE_TTL_MS = 180_000;
/** "Sync Live Portals" clicks closer together than this reuse the running / latest sync (protects the portals). */
const MIN_FORCED_GAP_MS = 120_000;
/** Hard limit for one full scrape (browser + all portals + grounding). */
const SCRAPE_TIMEOUT_MS = 180_000;

export function autoRefreshMinutes(): number {
  const raw = process.env.AUTO_REFRESH_MINUTES;
  if (raw === undefined || raw.trim() === '') return 15;
  const v = Number(raw);
  return Number.isFinite(v) && v >= 0 ? Math.min(v, 24 * 60) : 15;
}

function ensureLoaded(): Promise<void> {
  if (!stateLoaded) {
    stateLoaded = loadState().then((loaded) => {
      state = loaded;
      if (loaded.response) {
        console.log(`[feed] Restored ${loaded.response.tenders.length} tenders from snapshot (last success ${loaded.lastSuccessAt ?? 'never'}).`);
      }
    });
  }
  return stateLoaded;
}

function placeholder(): LiveTendersResponse {
  const checkedAt = new Date().toISOString();
  return {
    syncMode: 'cached',
    syncLabel: 'Checking live portals',
    lastSyncedAt: checkedAt,
    portals: OFFICIAL_PORTALS.map((portal) => ({ portal: portal.name, jurisdiction: portal.jurisdiction, domain: portal.domain, status: 'fallback', fetchedCount: 0, note: 'Checking portal availability', checkedAt })),
    groundingSources: [],
    tenders: [],
  };
}

function runRefresh(reason: string): Promise<void> {
  if (pendingRefresh) return pendingRefresh;
  const started = Date.now();
  const job = (async () => {
    try {
      const fresh = await Promise.race([
        scrapeAllSources(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Portal sync exceeded its time limit')), SCRAPE_TIMEOUT_MS)),
      ]);
      state = mergeScrape(state, fresh);
      void relayLivePortals(fresh);
      const c = state.lastChange;
      console.log(
        `[feed] ${reason} sync done in ${((Date.now() - started) / 1000).toFixed(0)}s: ${state.response?.tenders.length ?? 0} tenders · ${fresh.syncLabel}` +
          (c && c.at === state.lastAttemptAt ? ` · +${c.added} new, −${c.removed} removed, ${c.dateRevised} date revisions` : '')
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[feed] ${reason} sync failed:`, message);
      state = markFailure(state, message);
    }
    await saveState(state);
  })().finally(() => {
    pendingRefresh = null;
  });
  pendingRefresh = job;
  return job;
}

export function getFeedMeta(): FeedMeta {
  const c = state.lastChange;
  return {
    version: state.version,
    lastSuccessAt: state.lastSuccessAt,
    nextSyncAt: schedulerRunning && nextSyncAt ? new Date(nextSyncAt).toISOString() : null,
    autoRefreshMinutes: schedulerRunning ? autoRefreshMinutes() : 0,
    refreshing: pendingRefresh !== null,
    count: (state.response?.tenders.length ?? 0) + (state.manual?.length ?? 0),
    lastChange: c ? { at: c.at, added: c.added, removed: c.removed, dateRevised: c.dateRevised } : null,
  };
}

function buildResponse(): LiveTendersResponse {
  const base = state.response ?? placeholder();
  const relayed = state.relayed ?? {};
  const now = Date.now();
  const portals = base.portals.map((p) => {
    const r = relayed[p.jurisdiction];
    if (!r) return p;
    const fresh = now - Date.parse(r.at) < RELAY_FRESH_MS;
    const open = r.tenders.filter((t) => Date.parse(t.closingDate) > now).length;
    const when = new Date(r.at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
    return {
      ...p,
      status: fresh ? ('live' as const) : ('fallback' as const),
      fetchedCount: open,
      relayed: true,
      checkedAt: r.at,
      note: fresh
        ? `Live via the office PC relay (received ${when}). ${r.note}`
        : `Last received from the office PC at ${when} — not refreshed since (is the PC on and running the app?). Showing that list.`,
    };
  });
  return { ...base, portals, tenders: decorate(state), refreshing: pendingRefresh !== null, feed: getFeedMeta() };
}

export async function fetchLiveOrCachedTenders(forceRefresh = false): Promise<LiveTendersResponse> {
  await ensureLoaded();
  const now = Date.now();
  const lastAttempt = state.lastAttemptAt ? Date.parse(state.lastAttemptAt) : 0;
  const shouldRefresh =
    !state.response ||
    (forceRefresh && now - lastAttempt >= MIN_FORCED_GAP_MS) ||
    (!schedulerRunning && now - lastAttempt >= CACHE_TTL_MS);
  if (shouldRefresh) void runRefresh(forceRefresh ? 'manual' : 'on-demand');
  return buildResponse();
}

/** Tenders currently shown to users (scraped + relayed + portal sessions), without starting a sync. */
export async function getCurrentTenders(): Promise<Tender[]> {
  await ensureLoaded();
  return decorate(state);
}

/** Hosted app: true when this portal reaches us through the office PC relay (we cannot open it ourselves). */
export function isRelayedHere(jurisdiction: string): boolean {
  return relayedPortals().has(jurisdiction.toUpperCase());
}

/** Used by the external trigger endpoint (Render cron / uptime pinger). */
export async function triggerRefresh(minAgeMs: number): Promise<{ started: boolean; feed: FeedMeta }> {
  await ensureLoaded();
  const lastAttempt = state.lastAttemptAt ? Date.parse(state.lastAttemptAt) : 0;
  const started = !pendingRefresh && Date.now() - lastAttempt >= minAgeMs;
  if (started) void runRefresh('external');
  return { started, feed: getFeedMeta() };
}

/** Start the background scheduler. Safe to call once at server start. */
export async function startAutoRefresh(): Promise<void> {
  await ensureLoaded();
  const minutes = autoRefreshMinutes();
  if (!minutes) {
    console.log('[feed] Automatic refresh disabled (AUTO_REFRESH_MINUTES=0); refreshing on demand.');
    return;
  }
  if (schedulerRunning) return;
  schedulerRunning = true;
  const base = minutes * 60_000;

  const schedule = (delay: number) => {
    if (timer) clearTimeout(timer);
    nextSyncAt = Date.now() + delay;
    timer = setTimeout(() => void tick(), delay);
  };

  const nextDelay = () => {
    const f = state.consecutiveFailures;
    // A state portal (TS / AP) missed this run while the other worked → try again sooner
    const statePortalDown = state.response?.portals.some((p) => (p.jurisdiction === 'TS' || p.jurisdiction === 'AP') && p.status !== 'live' && !p.relayed);
    if (f === 0 && statePortalDown) return Math.min(10 * 60_000, base);
    if (f === 0) return base + (Math.random() - 0.5) * 0.2 * base; // ±10% jitter
    if (f === 1) return Math.min(5 * 60_000, base); // quick retry after a transient failure
    return Math.min(base * 2 ** (f - 1), 60 * 60_000); // back off when portals keep failing
  };

  const tick = async () => {
    const lastAttempt = state.lastAttemptAt ? Date.parse(state.lastAttemptAt) : 0;
    // An external / manual sync ran recently — don't hammer the portals.
    const retrying = state.response?.portals.some((p) => (p.jurisdiction === 'TS' || p.jurisdiction === 'AP') && p.status !== 'live' && !p.relayed);
    if (Date.now() - lastAttempt < base / 2 && state.consecutiveFailures === 0 && !retrying) {
      schedule(base - (Date.now() - lastAttempt));
      return;
    }
    await runRefresh('scheduled');
    schedule(nextDelay());
  };

  const lastSuccess = state.lastSuccessAt ? Date.parse(state.lastSuccessAt) : 0;
  const age = Date.now() - lastSuccess;
  // Fresh snapshot on disk → wait out the remainder of the interval; otherwise sync shortly after boot.
  schedule(state.response && age < base ? base - age : 5_000);
  console.log(`[feed] ${proxySummary()}`);
  console.log(`[feed] Automatic refresh every ${minutes} min · snapshot dir ${dataDir()} · first sync ${new Date(nextSyncAt!).toISOString()}`);
}

/** Scrape every source once (no caching). */
async function scrapeAllSources(): Promise<LiveTendersResponse> {

  // Run Tier 1 (Gemini Google Search Grounding) & Tier 2 (Direct NIC Portal Fetch) concurrently
  const [groundedResult, directResults, irepsStatus] = await Promise.all([
    fetchGeminiGroundedTenders(),
    scrapeLiveNicPortals(),
    checkIrepsPortal(),
  ]);

  const directTenders = directResults.flatMap((r) => r.liveTenders);
  const groundedTenders = groundedResult.tenders;
  const mergedLive = deduplicateTenders([...directTenders, ...groundedTenders]);

  const isGroundedLive = groundedTenders.length > 0;
  const portals: PortalSyncStatus[] = [
    groundedResult.status,
    irepsStatus,
    ...directResults.map((r) => ({
      ...r.status,
      note:
        r.status.status === 'live'
          ? r.status.note
          : isGroundedLive
            ? `${r.status.note} — covered via Gemini Live Search Grounding`
            : r.status.note,
    })),
  ];

  let syncMode: SyncMode;
  let syncLabel: string;
  let finalTenders: Tender[];

  if (directTenders.length > 0) {
    syncMode = 'live';
    syncLabel = directResults.some((result) => result.status.status !== 'live')
      ? 'Live Portal Sync (Partial)'
      : 'Live Portal Sync';
    finalTenders = mergedLive;
  } else if (isGroundedLive) {
    syncMode = 'live_grounded';
    syncLabel = 'Live Real-Time Sync (Google Grounded)';
    finalTenders = mergedLive;
  } else {
    // Only fall back to static mirror if BOTH Gemini Search Grounding and direct NIC fetch fail
    syncMode = 'cached';
    syncLabel = 'Cached Real-Time Feed';
    finalTenders = buildSeedTenders(new Date());
  }

  return {
    syncMode,
    syncLabel,
    lastSyncedAt: new Date().toISOString(),
    portals,
    groundingSources: groundedResult.groundingSources,
    tenders: finalTenders,
  };
}


/* ===================================================================================
 * IREPS (Indian Railways E-Procurement) — ireps.gov.in
 * Public tender search sits behind a guest login with CAPTCHA + mobile OTP, so tenders cannot be
 * scraped automatically. We check the portal honestly each sync and let estimators add the
 * IREPS tenders they are pursuing (from their logged-in session); those get full PQ / AI / RFQ.
 * =================================================================================== */

const IREPS_SEARCH_URL = 'https://www.ireps.gov.in/epsn/anonymSearch.do';

async function checkIrepsPortal(): Promise<PortalSyncStatus> {
  const checkedAt = new Date().toISOString();
  const manual = state.manual?.length ?? 0;
  const base = { portal: 'IREPS (Railways)', jurisdiction: 'IREPS' as const, domain: 'ireps.gov.in', checkedAt, fetchedCount: manual };
  try {
    const res = await fetch(IREPS_SEARCH_URL, { headers: CHROME_HEADERS, signal: AbortSignal.timeout(8000), redirect: 'follow' });
    const html = await res.text();
    if (!res.ok) return { ...base, status: 'fallback', note: `IREPS returned HTTP ${res.status}. ${manual} tender(s) added by estimators.` };
    const gated = /captcha/i.test(html) && /otp/i.test(html);
    return {
      ...base,
      status: 'fallback',
      note: gated
        ? `Portal reachable. Tender search requires guest login with CAPTCHA + mobile OTP, so it is not scraped automatically — ${manual} tender(s) added by estimators from IREPS.`
        : `Portal reachable but no public tender listing found. ${manual} tender(s) added by estimators.`,
    };
  } catch (err) {
    return { ...base, status: 'fallback', note: `IREPS not reachable (${err instanceof Error ? err.message.split('\n')[0].slice(0, 120) : 'error'}). ${manual} tender(s) added by estimators.` };
  }
}

/** Railway divisions relevant to PCMR (Telangana / Andhra Pradesh). */
export const IREPS_DIVISIONS: Record<string, { zone: string; division: string; state: 'Telangana' | 'Andhra Pradesh'; district: string }> = {
  'SCR-SC': { zone: 'South Central Railway', division: 'Secunderabad', state: 'Telangana', district: 'Hyderabad' },
  'SCR-HYB': { zone: 'South Central Railway', division: 'Hyderabad', state: 'Telangana', district: 'Hyderabad' },
  'SCR-KZJ': { zone: 'South Central Railway', division: 'Secunderabad (Kazipet)', state: 'Telangana', district: 'Hanumakonda' },
  'SCR-BZA': { zone: 'South Central Railway', division: 'Vijayawada', state: 'Andhra Pradesh', district: 'Vijayawada' },
  'SCR-GNT': { zone: 'South Central Railway', division: 'Guntur', state: 'Andhra Pradesh', district: 'Guntur' },
  'SCR-GTL': { zone: 'South Central Railway', division: 'Guntakal', state: 'Andhra Pradesh', district: 'Anantapur' },
  'WAT': { zone: 'East Coast / South Coast Railway', division: 'Waltair (Visakhapatnam)', state: 'Andhra Pradesh', district: 'Visakhapatnam' },
  'OTHER-TS': { zone: 'Indian Railways', division: 'Other (Telangana)', state: 'Telangana', district: 'Hyderabad' },
  'OTHER-AP': { zone: 'Indian Railways', division: 'Other (Andhra Pradesh)', state: 'Andhra Pradesh', district: 'Visakhapatnam' },
};

export interface ManualIrepsInput {
  tenderNumber: string;
  title: string;
  divisionCode: string;
  valueCr: number;
  closingDate: string;
  department?: string;
  completionMonths?: number;
  url?: string;
}

export class ManualTenderError extends Error {}

export async function addManualIrepsTender(input: ManualIrepsInput): Promise<Tender> {
  await ensureLoaded();
  const tenderNumber = String(input.tenderNumber ?? '').trim().slice(0, 80);
  const title = String(input.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 400);
  const div = IREPS_DIVISIONS[input.divisionCode];
  const valueCr = Number(input.valueCr);
  const closing = Date.parse(String(input.closingDate ?? ''));
  if (!tenderNumber || !/^[\w./\-() ]+$/.test(tenderNumber)) throw new ManualTenderError('Enter the IREPS tender number.');
  if (title.length < 8) throw new ManualTenderError('Enter the name of work.');
  if (!div) throw new ManualTenderError('Select the railway division.');
  if (!Number.isFinite(valueCr) || valueCr <= 0 || valueCr > 100000) throw new ManualTenderError('Enter the advertised value in ₹ crore.');
  if (!Number.isFinite(closing) || closing <= Date.now()) throw new ManualTenderError('Closing date must be in the future.');
  const id = `ireps-${tenderNumber.toLowerCase().replace(/[^a-z0-9]/g, '')}`;
  if ((state.manual ?? []).some((t) => t.id === id)) throw new ManualTenderError('This IREPS tender is already in the register.');

  const tender = buildIrepsTender({ tenderNumber, title, divisionCode: input.divisionCode, valueCr, closingMs: closing, department: input.department, url: input.url, completionMonths: Number(input.completionMonths) }, 'manual');
  state = { ...state, manual: [...(state.manual ?? []), tender], version: state.version + 1 };
  await saveState(state);
  return tender;
}

export async function removeManualTender(id: string): Promise<boolean> {
  await ensureLoaded();
  const before = state.manual?.length ?? 0;
  state = { ...state, manual: (state.manual ?? []).filter((t) => t.id !== id) };
  if (state.manual.length === before) return false;
  state = { ...state, version: state.version + 1 };
  await saveState(state);
  return true;
}


/** Single place that turns IREPS fields into a Tender (manual entry and assisted-session import). */
export function buildIrepsTender(
  f: { tenderNumber: string; title: string; divisionCode: string; valueCr: number | null; closingMs: number; department?: string; url?: string; completionMonths?: number },
  source: 'manual' | 'ireps_session'
): Tender {
  const div = IREPS_DIVISIONS[f.divisionCode] ?? IREPS_DIVISIONS['OTHER-TS'];
  const valueCr = f.valueCr && f.valueCr > 0 ? f.valueCr : 0;
  const authority = String(f.department ?? '').replace(/\s+/g, ' ').trim().slice(0, 160) || `${div.zone} — ${div.division} Division`;
  const category = inferCategory(f.title);
  const url = typeof f.url === 'string' && /^https:\/\/(www\.)?ireps\.gov\.in\//i.test(f.url.trim()) ? f.url.trim() : IREPS_SEARCH_URL;
  const months = Number(f.completionMonths);
  const now = new Date().toISOString();
  return {
    id: `ireps-${f.tenderNumber.toLowerCase().replace(/[^a-z0-9]/g, '')}`,
    tenderNumber: f.tenderNumber,
    title: f.title,
    authority,
    authorityShort: 'IREPS',
    jurisdiction: 'IREPS',
    locationState: div.state,
    district: div.district,
    railwayDivision: `${div.zone} · ${div.division}`,
    portalName: 'IREPS (Railways)',
    portalDomain: 'ireps.gov.in',
    portalUrl: IREPS_SEARCH_URL,
    verifyUrl: url,
    category,
    domainTags: ['IREPS', div.zone],
    estimatedValueCr: Number(valueCr.toFixed(4)),
    eligibility: valueCr > 0 ? classifyEligibility(valueCr) : 'UNKNOWN',
    matchScore: valueCr > 0 ? computePcmrMatchScore({ title: f.title, authority, district: div.district, locationState: div.state, estimatedValueCr: valueCr, category }) : 0,
    matchScoreAvailable: valueCr > 0,
    closingDate: new Date(f.closingMs).toISOString(),
    daysRemaining: Math.ceil((f.closingMs - Date.now()) / 86_400_000),
    publishedDate: now,
    completionPeriodMonths: Number.isFinite(months) && months > 0 && months < 240 ? Math.round(months) : 0,
    bidSystem: 'Single-Stage Two-Bid',
    scopeSummary:
      source === 'ireps_session'
        ? `Indian Railways works tender — ${div.zone}, ${div.division} Division. Imported from an IREPS session logged in by a PCMR user; verify the NIT and corrigenda on IREPS before bidding.`
        : `Indian Railways works tender — ${div.zone}, ${div.division} Division. Entered from IREPS by a PCMR estimator; verify the NIT and corrigenda on IREPS before bidding.`,
    keyMaterials: inferDefaultMaterials(category),
    sourceMode: source,
    firstSeenAt: now,
  };
}

/**
 * Insert or refresh IREPS tenders captured from a user's logged-in session.
 * Existing entries keep their first-seen time; closing date / value / title are refreshed (corrigenda).
 */
/** IREPS tender from anywhere in India (assisted session): location from the zone / division text. */
export function buildIrepsTenderAnywhere(
  f: { tenderNumber: string; title: string; valueCr: number | null; closingMs: number; department?: string; locationText: string },
  source: 'ireps_session'
): Tender {
  let loc = irepsLocation(f.locationText);
  if (loc.state === 'India') loc = irepsLocation(`${f.locationText} ${f.title}`);
  const valueCr = f.valueCr && f.valueCr > 0 ? f.valueCr : 0;
  const authority = String(f.department ?? '').replace(/\s+/g, ' ').trim().slice(0, 160) || `${loc.zone} — ${loc.division}`;
  const category = inferCategory(f.title);
  const now = new Date().toISOString();
  return {
    id: `ireps-${f.tenderNumber.toLowerCase().replace(/[^a-z0-9]/g, '')}`,
    tenderNumber: f.tenderNumber,
    title: f.title,
    authority,
    authorityShort: 'IREPS',
    jurisdiction: 'IREPS',
    locationState: loc.state,
    district: loc.district,
    railwayDivision: `${loc.zone} · ${loc.division}`,
    portalName: 'IREPS (Railways)',
    portalDomain: 'ireps.gov.in',
    portalUrl: IREPS_SEARCH_URL,
    verifyUrl: IREPS_SEARCH_URL,
    category,
    domainTags: ['IREPS', loc.zone],
    estimatedValueCr: Number(valueCr.toFixed(4)),
    eligibility: valueCr > 0 ? classifyEligibility(valueCr) : 'UNKNOWN',
    matchScore: valueCr > 0 ? computePcmrMatchScore({ title: f.title, authority, district: loc.district, locationState: loc.state, estimatedValueCr: valueCr, category }) : 0,
    matchScoreAvailable: valueCr > 0,
    closingDate: new Date(f.closingMs).toISOString(),
    daysRemaining: Math.ceil((f.closingMs - Date.now()) / 86_400_000),
    publishedDate: now,
    completionPeriodMonths: 0,
    bidSystem: 'Single-Stage Two-Bid',
    scopeSummary: `Indian Railways tender — ${loc.zone}, ${loc.division}. Imported from an IREPS session; open IREPS and search the tender number for the NIT and corrigenda before bidding.`,
    keyMaterials: inferDefaultMaterials(category),
    sourceMode: source,
    firstSeenAt: now,
  };
}

export async function upsertIrepsTenders(tenders: Tender[]): Promise<{ added: number; updated: number; tenders: Tender[] }> {
  await ensureLoaded();
  const byId = new Map((state.manual ?? []).map((t) => [t.id, t]));
  let added = 0;
  let updated = 0;
  for (const t of tenders) {
    const prev = byId.get(t.id);
    if (!prev) {
      byId.set(t.id, t);
      added++;
      continue;
    }
    const changed = prev.closingDate !== t.closingDate || prev.estimatedValueCr !== t.estimatedValueCr || prev.title !== t.title;
    if (changed) updated++;
    byId.set(t.id, {
      ...t,
      firstSeenAt: prev.firstSeenAt,
      // keep a manually entered value when the results table had none
      estimatedValueCr: t.estimatedValueCr || prev.estimatedValueCr,
      eligibility: t.estimatedValueCr ? t.eligibility : prev.eligibility,
      matchScore: t.estimatedValueCr ? t.matchScore : prev.matchScore,
      matchScoreAvailable: t.matchScoreAvailable || prev.matchScoreAvailable,
      previousClosingDate: prev.closingDate !== t.closingDate ? prev.closingDate : prev.previousClosingDate,
      closingDateChangedAt: prev.closingDate !== t.closingDate ? new Date().toISOString() : prev.closingDateChangedAt,
    });
  }
  if (added || updated) {
    state = { ...state, manual: [...byId.values()], version: state.version + 1 };
    await saveState(state);
  }
  return { added, updated, tenders: [...byId.values()].filter((t) => Date.parse(t.closingDate) > Date.now()) };
}

/* ------------------------------------------------------------------------------------------ */
/* Portal sessions (CAPTCHA-protected NIC portals collected by an assisted sync or a relay)    */
/* ------------------------------------------------------------------------------------------ */

/**
 * Store one portal's tenders from an assisted sync.
 * complete = every page was collected → the portal's previous list is replaced (withdrawn tenders drop out);
 * otherwise new/changed tenders are merged in and nothing is removed.
 */
export async function replacePortalTenders(
  portalCode: string,
  tenders: Tender[],
  complete: boolean,
  via: 'local' | 'relay',
  /** When the portal was actually synced (a relay passes the PC's sync time). */
  syncedAt?: string
): Promise<{ added: number; updated: number; removed: number; total: number }> {
  await ensureLoaded();
  const now = new Date().toISOString();
  const at = syncedAt && Number.isFinite(Date.parse(syncedAt)) && Date.parse(syncedAt) <= Date.now() + 60_000 ? new Date(syncedAt).toISOString() : now;
  const others = (state.manual ?? []).filter((t) => t.portalCode !== portalCode);
  const previous = new Map((state.manual ?? []).filter((t) => t.portalCode === portalCode).map((t) => [t.id, t]));
  const firstImport = previous.size === 0;
  let added = 0;
  let updated = 0;
  const next = new Map<string, Tender>(complete ? [] : previous);
  for (const t of tenders) {
    const prev = previous.get(t.id);
    if (!prev) {
      added++;
      next.set(t.id, { ...t, firstSeenAt: now, baseline: firstImport });
      continue;
    }
    const moved = prev.closingDate !== t.closingDate;
    if (moved || prev.title !== t.title || prev.estimatedValueCr !== t.estimatedValueCr) updated++;
    next.set(t.id, {
      ...t,
      firstSeenAt: prev.firstSeenAt,
      baseline: prev.baseline,
      previousClosingDate: moved ? prev.closingDate : prev.previousClosingDate,
      closingDateChangedAt: moved ? now : prev.closingDateChangedAt,
    });
  }
  const removed = complete ? [...previous.keys()].filter((id) => !next.has(id)).length : 0;
  state = {
    ...state,
    manual: [...others, ...next.values()],
    portalSyncs: { ...(state.portalSyncs ?? {}), [portalCode]: { at, count: next.size, complete, via } },
    version: state.version + 1,
  };
  await saveState(state);
  return { added, updated, removed, total: next.size };
}

export async function getPortalSyncs(): Promise<Record<string, import('./tenderStore.ts').PortalSyncRecord>> {
  await ensureLoaded();
  return state.portalSyncs ?? {};
}


/* ------------------------------------------------------------------------------------------ */
/* Live-portal relay: a portal that blocks the hosting server (AP blocks foreign servers) is    */
/* scraped by an office PC in India, which sends the result to the hosted app.                 */
/* ------------------------------------------------------------------------------------------ */

/** Hosted app: portals it does NOT scrape itself because a relay supplies them (e.g. "AP"). */
function relayedPortals(): Set<string> {
  return new Set((process.env.RELAYED_PORTALS ?? '').toUpperCase().split(/[\s,]+/).filter(Boolean));
}

/** Office PC: after its own successful scrape, send these portals to RELAY_URL (default AP). */
async function relayLivePortals(fresh: LiveTendersResponse): Promise<void> {
  const url = process.env.RELAY_URL?.trim();
  const token = process.env.RELAY_TOKEN?.trim();
  if (!url || !token) return;
  const wanted = new Set((process.env.RELAY_PORTALS || 'AP').toUpperCase().split(/[\s,]+/).filter(Boolean));
  for (const p of fresh.portals) {
    if (!wanted.has(p.jurisdiction) || p.status !== 'live' || p.relayed) continue;
    const tenders = fresh.tenders.filter((t) => t.jurisdiction === p.jurisdiction);
    if (!tenders.length) continue;
    try {
      const { gzipSync } = await import('node:zlib');
      const res = await fetch(`${url.replace(/\/$/, '')}/api/tenders/relay`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', Authorization: `Bearer ${token}` },
        body: gzipSync(JSON.stringify({ jurisdiction: p.jurisdiction, note: p.note, complete: p.complete !== false, tenders })),
        signal: AbortSignal.timeout(60_000),
      });
      const body = (await res.json().catch(() => ({}))) as { stored?: number; error?: string };
      console.log(res.ok ? `[relay] ${p.jurisdiction}: sent ${tenders.length} tenders to ${new URL(url).host} (${body.stored} stored)` : `[relay] ${p.jurisdiction} failed: ${body.error ?? `HTTP ${res.status}`}`);
    } catch (err) {
      console.warn(`[relay] ${p.jurisdiction} failed:`, err instanceof Error ? err.message : err);
    }
  }
}

const RELAY_ID: Record<string, RegExp> = { TS: /^live-html-ts-[\w-]{1,60}$/, AP: /^live-html-ap-[\w-]{1,60}$/ };

/** Hosted app: store a relayed portal scrape (token-checked by the route). */
export async function ingestRelayedPortal(jurisdiction: string, note: string, complete: boolean, input: unknown[]): Promise<{ stored: number; added: number }> {
  await ensureLoaded();
  const idOk = RELAY_ID[jurisdiction];
  if (!idOk) throw new Error('Only TS and AP can be relayed.');
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const tenders = input
    .filter((t): t is Tender => !!t && typeof t === 'object' && typeof (t as Tender).id === 'string' && idOk.test((t as Tender).id))
    .filter((t) => t.jurisdiction === jurisdiction && typeof t.title === 'string' && Date.parse(t.closingDate) > now)
    .slice(0, 20_000)
    .map((t) => ({ ...t, sourceMode: 'live_html' as const, staleSince: undefined }));
  const previous = state.relayed?.[jurisdiction];
  // An incomplete scrape on the PC must not make missing tenders disappear here
  const merged = complete || !previous ? tenders : [...new Map([...previous.tenders, ...tenders].map((t) => [t.id, t])).values()];
  // Same new / revised tracking as this server's own scrapes; the first relay is the baseline
  const firstRelay = !previous;
  const track = { ...state.track };
  let added = 0;
  for (const t of merged) {
    const tr = track[t.id];
    if (!tr) {
      track[t.id] = { firstSeenAt: firstRelay ? state.baselineAt : nowIso, lastSeenAt: nowIso, closingDate: t.closingDate };
      if (!firstRelay) added++;
    } else if (Math.abs(Date.parse(tr.closingDate) - Date.parse(t.closingDate)) >= 60_000) {
      track[t.id] = { ...tr, lastSeenAt: nowIso, previousClosingDate: tr.closingDate, closingDate: t.closingDate, closingChangedAt: nowIso };
    } else {
      track[t.id] = { ...tr, lastSeenAt: nowIso };
    }
  }
  state = { ...state, track, relayed: { ...(state.relayed ?? {}), [jurisdiction]: { at: nowIso, note: note.slice(0, 300), tenders: merged } }, version: state.version + 1 };
  await saveState(state);
  return { stored: merged.length, added };
}


/** Office PC: send IREPS tenders captured in an assisted login session to the hosted app. */
export async function relayIrepsTenders(tenders: Tender[]): Promise<string | undefined> {
  const url = process.env.RELAY_URL?.trim();
  const token = process.env.RELAY_TOKEN?.trim();
  if (!url || !token || !tenders.length) return undefined;
  try {
    const res = await fetch(`${url.replace(/\/$/, '')}/api/ireps/relay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ tenders }),
      signal: AbortSignal.timeout(60_000),
    });
    const body = (await res.json().catch(() => ({}))) as { added?: number; error?: string };
    return res.ok ? `Sent to ${new URL(url).host} (${body.added ?? 0} new there).` : `Could not send to ${new URL(url).host}: ${body.error ?? `HTTP ${res.status}`}`;
  } catch (err) {
    return `Could not send to the hosted app: ${err instanceof Error ? err.message.slice(0, 100) : 'error'}`;
  }
}

/** Hosted app: accept relayed IREPS session tenders (token-checked by the route). */
export async function ingestRelayedIreps(input: unknown[], syncedAt?: string) {
  const now = Date.now();
  const tenders = input
    .filter((t): t is Tender => !!t && typeof t === 'object' && typeof (t as Tender).id === 'string' && /^ireps-[a-z0-9]{2,80}$/.test((t as Tender).id))
    .filter((t) => t.jurisdiction === 'IREPS' && typeof t.title === 'string' && Date.parse(t.closingDate) > now)
    .slice(0, 5000)
    .map((t) => ({ ...t, sourceMode: 'ireps_session' as const, portalCode: undefined }));
  const result = await upsertIrepsTenders(tenders);
  if (tenders.length) await recordPortalSync('IREPS', tenders.length, true, 'relay', syncedAt);
  return result;
}

/* ------------------------------------------------------------------------------------------ */
/* Data freshness (shown to clients): when each source was last updated                        */
/* ------------------------------------------------------------------------------------------ */

/** Record a finished assisted sync that is not a GePNIC portal (IREPS). */
export async function recordPortalSync(code: string, count: number, complete: boolean, via: 'local' | 'relay', syncedAt?: string) {
  await ensureLoaded();
  const at = syncedAt && Number.isFinite(Date.parse(syncedAt)) && Date.parse(syncedAt) <= Date.now() + 60_000 ? new Date(syncedAt).toISOString() : new Date().toISOString();
  state = { ...state, portalSyncs: { ...(state.portalSyncs ?? {}), [code]: { at, count, complete, via } } };
  await saveState(state);
}

export interface FreshnessItem {
  key: string;
  name: string;
  group: 'auto' | 'daily';
  region: string;
  updatedAt: string | null;
  count: number;
  status: 'live' | 'fresh' | 'stale' | 'never' | 'down';
  /** Portal is under its operator's maintenance — not expected in the daily run. */
  maintenance?: boolean;
  /** CAPTCHA portals: where "Continue full list" resumes, and the portal's total active listings. */
  resumeAt?: number;
  listTotal?: number | null;
  /** Tenders with details read from the portal. */
  withDetails?: number;
}

const DAILY_FRESH_MS = 30 * 3600_000;

export async function getFreshness(dailyPortals: Array<{ code: string; name: string; state: string; maintenance?: boolean }>): Promise<FreshnessItem[]> {
  await ensureLoaded();
  const res = buildResponse();
  const now = Date.now();
  const open = res.tenders;
  const items: FreshnessItem[] = [];
  for (const j of ['TS', 'AP'] as const) {
    const p = res.portals.find((x) => x.jurisdiction === j);
    const count = open.filter((t) => t.jurisdiction === j).length;
    items.push({
      key: j,
      name: j === 'TS' ? 'Telangana eProcurement' : 'Andhra Pradesh eProcurement',
      group: 'auto',
      region: j === 'TS' ? 'Telangana' : 'Andhra Pradesh',
      updatedAt: p?.status === 'live' ? (p.relayed ? p.checkedAt : state.lastSuccessAt) : (p?.checkedAt ?? null),
      count,
      status: p?.status === 'live' ? 'live' : count ? 'stale' : 'down',
    });
  }
  const syncs = state.portalSyncs ?? {};
  // GeM: automatic (server schedule), no CAPTCHA
  {
    const rec = syncs.GEM;
    const count = open.filter((t) => t.jurisdiction === 'GEM').length;
    items.push({
      key: 'GEM',
      name: 'GeM — Government e-Marketplace',
      group: 'auto',
      region: 'India',
      updatedAt: rec?.at ?? null,
      count,
      status: !rec ? 'never' : now - Date.parse(rec.at) < 3 * 3600_000 ? 'live' : 'stale',
    });
  }
  const daily: Array<{ code: string; name: string; state: string; maintenance?: boolean }> = [...dailyPortals, { code: 'IREPS', name: 'IREPS — Indian Railways', state: 'India' }];
  for (const d of daily) {
    const rec = syncs[d.code];
    const count = d.code === 'IREPS' ? open.filter((t) => t.jurisdiction === 'IREPS').length : open.filter((t) => t.portalCode === d.code).length;
    items.push({
      key: d.code,
      name: d.name,
      group: 'daily',
      region: d.state,
      updatedAt: rec?.at ?? null,
      count,
      status: !rec ? 'never' : now - Date.parse(rec.at) < DAILY_FRESH_MS ? 'fresh' : 'stale',
      maintenance: d.maintenance || undefined,
      resumeAt: state.portalCursors?.[d.code]?.offset,
      listTotal: state.portalCursors?.[d.code]?.total ?? null,
      withDetails: d.code === 'IREPS' ? undefined : open.filter((t) => t.portalCode === d.code && t.portalDetails).length,
    });
  }
  return items;
}


/* ------------------------------------------------------------------------------------------ */
/* Mirror: what this server holds from assisted syncs (pushed to the hosted app by relayMirror) */
/* ------------------------------------------------------------------------------------------ */

export async function getStoredSessions(): Promise<{
  portals: Array<{ code: string; syncedAt: string; complete: boolean; tenders: Tender[] }>;
  ireps: { syncedAt: string | null; tenders: Tender[] };
}> {
  await ensureLoaded();
  const now = Date.now();
  const open = (t: Tender) => Date.parse(t.closingDate) > now;
  const manual = state.manual ?? [];
  const syncs = state.portalSyncs ?? {};
  const portals = Object.entries(syncs)
    .filter(([code]) => code !== 'IREPS')
    .map(([code, rec]) => ({ code, syncedAt: rec.at, complete: rec.complete, tenders: manual.filter((t) => t.portalCode === code && open(t)) }));
  const ireps = manual.filter((t) => t.jurisdiction === 'IREPS' && t.sourceMode === 'ireps_session' && open(t));
  return { portals, ireps: { syncedAt: syncs.IREPS?.at ?? null, tenders: ireps } };
}

/** Hosted app: a portal's stored tenders mirrored from the office PC (token-checked by the route). */
export async function ingestMirroredPortal(code: string, jurisdiction: string, region: string, input: unknown[], complete: boolean, syncedAt?: string) {
  const now = Date.now();
  const prefix = code === 'GEM' ? 'gem-' : `gep-${code.toLowerCase()}-`;
  const tenders = input
    .filter((t): t is Tender => !!t && typeof t === 'object' && typeof (t as Tender).id === 'string' && (t as Tender).id.startsWith(prefix) && (t as Tender).id.length < 120)
    .filter((t) => typeof t.title === 'string' && typeof t.tenderNumber === 'string' && Date.parse(t.closingDate) > now)
    .slice(0, 100_000)
    .map((t) => ({ ...t, jurisdiction: jurisdiction as Tender['jurisdiction'], locationState: region, sourceMode: code === 'GEM' ? ('gem' as const) : ('portal_session' as const), portalCode: code }));
  return replacePortalTenders(code, tenders, complete, 'relay', syncedAt);
}


/* ------------------------------------------------------------------------------------------ */
/* CAPTCHA-portal batches: resume position + what is already stored                             */
/* ------------------------------------------------------------------------------------------ */

export async function getPortalCursor(code: string): Promise<import('./tenderStore.ts').PortalCursor | null> {
  await ensureLoaded();
  return state.portalCursors?.[code] ?? null;
}

export async function setPortalCursor(code: string, cursor: import('./tenderStore.ts').PortalCursor) {
  await ensureLoaded();
  state = { ...state, portalCursors: { ...(state.portalCursors ?? {}), [code]: cursor } };
  await saveState(state);
}

/** Tender numbers already stored for a portal (to stop "new tenders" runs once they are caught up). */
export async function knownPortalTenderNumbers(code: string): Promise<Set<string>> {
  await ensureLoaded();
  return new Set((state.manual ?? []).filter((t) => t.portalCode === code).map((t) => t.tenderNumber));
}

/** Details already read for a portal's tenders (kept when a later batch lists the same tender again). */
export async function storedPortalDetails(code: string): Promise<Map<string, NonNullable<Tender['portalDetails']>>> {
  await ensureLoaded();
  return new Map((state.manual ?? []).filter((t) => t.portalCode === code && t.portalDetails).map((t) => [t.id, t.portalDetails!]));
}
