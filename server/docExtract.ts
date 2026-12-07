/**
 * Company-document extraction: completion certificates, work orders, CA turnover certificates,
 * financial statements. Strategy:
 *   1. Gemini (multimodal) when GEMINI_API_KEY is configured — reads scans, photos and PDFs.
 *   2. Built-in PDF text extraction + rules for digital PDFs when Gemini is unavailable/fails.
 */
import { GoogleGenAI, Type } from '@google/genai';
import type { DocumentExtraction, DomainTag, ExtractedDocType, ExtractedWork } from '../src/types/documents.ts';
import { DOMAIN_TAGS } from '../src/types/documents.ts';
import { extractPdfText } from './pdfText.ts';
import { classifyDomain, extractWithRules, normalizeFy } from './docRules.ts';

import { generateWithFallback } from './geminiConfig.ts';
const DOC_TYPES: ExtractedDocType[] = ['COMPLETION_CERTIFICATE', 'WORK_ORDER', 'TURNOVER_CERTIFICATE', 'FINANCIAL_STATEMENT', 'OTHER'];
export const MAX_DOC_BYTES = 12 * 1024 * 1024;
export const ALLOWED_MIME = /^(application\/pdf|image\/(png|jpe?g|webp|heic|heif))$/;

export class ExtractionError extends Error {
  constructor(message: string, public code: 'UNSUPPORTED' | 'TOO_LARGE' | 'NEEDS_AI' | 'NO_DATA' | 'AI_FAILED', public status = 422) {
    super(message);
  }
}

function geminiKey(): string | null {
  const k = process.env.GEMINI_API_KEY;
  return k && k.trim() && k !== 'MY_GEMINI_API_KEY' ? k : null;
}

const PROMPT = `You extract pre-qualification (PQ) evidence for an Indian civil EPC contractor (PCMR Infrastructure Pvt Ltd, Hyderabad) from ONE uploaded document.

Identify documentType:
- COMPLETION_CERTIFICATE: completion / work-done / experience / performance certificate issued by a client department.
- WORK_ORDER: work order, LOA, agreement (not proof of completion).
- TURNOVER_CERTIFICATE: Chartered Accountant certificate listing turnover by financial year.
- FINANCIAL_STATEMENT: audited balance sheet / P&L / ITR.
- OTHER: anything else.

For certificates / work orders, list each distinct work in "works" (usually one):
- client: issuing department or organisation, short form if well known (e.g. HMWSSB, GHMC, HMDA, GVMC, BARC, Visakhapatnam Port Authority, APCRDA, R&B Department).
- project: the "Name of work" exactly as written.
- location: town/district if stated.
- valueCr: VALUE OF WORK DONE / EXECUTED if given, else agreement/contract value. Convert to ₹ CRORE (1 crore = 100 lakh = 10,000,000 rupees). Example: "Rs. 9,84,50,000" → 9.845; "Rs. 402.15 lakhs" → 4.0215.
- completionYear: calendar year of actual completion (4 digits).
- domain: one of ${DOMAIN_TAGS.join(' | ')} (UGD/sewerage/water supply/WTP/STP/pipelines → "Water & UGD"; storm-water drains/roads/culverts → "Drains & Roads"; buildings/halls/interiors → "Buildings & Interiors").
- quantities executed (totals, null if not stated): concreteCum (all concrete grades, cubic metres), steelMt (reinforcement steel, metric tonnes), pipesRmt (pipes laid, running metres; km × 1000), earthworkCum (excavation/earthwork, cubic metres).

For turnover certificates / financial statements, fill "financials":
- turnover: one entry per financial year, fy formatted "YYYY-YY" (e.g. "2024-25"), amountCr in ₹ crore (respect "Rs. in lakhs" column headers).
- worksInHandCr: value of works in hand / balance works if stated, in ₹ crore.

Rules: never invent values — use null when absent. summary: one short line. confidence: high only if every key field was clearly legible. warnings: list anything unclear, illegible or missing.`;

const SCHEMA = {
  type: Type.OBJECT,
  properties: {
    documentType: { type: Type.STRING, enum: DOC_TYPES },
    summary: { type: Type.STRING },
    confidence: { type: Type.STRING, enum: ['high', 'medium', 'low'] },
    warnings: { type: Type.ARRAY, items: { type: Type.STRING } },
    works: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          client: { type: Type.STRING, nullable: true },
          project: { type: Type.STRING, nullable: true },
          location: { type: Type.STRING, nullable: true },
          valueCr: { type: Type.NUMBER, nullable: true },
          completionYear: { type: Type.INTEGER, nullable: true },
          domain: { type: Type.STRING, enum: DOMAIN_TAGS },
          quantities: {
            type: Type.OBJECT,
            properties: {
              concreteCum: { type: Type.NUMBER, nullable: true },
              steelMt: { type: Type.NUMBER, nullable: true },
              pipesRmt: { type: Type.NUMBER, nullable: true },
              earthworkCum: { type: Type.NUMBER, nullable: true },
            },
          },
        },
        required: ['domain'],
      },
    },
    financials: {
      type: Type.OBJECT,
      nullable: true,
      properties: {
        turnover: {
          type: Type.ARRAY,
          items: { type: Type.OBJECT, properties: { fy: { type: Type.STRING }, amountCr: { type: Type.NUMBER } }, required: ['fy', 'amountCr'] },
        },
        worksInHandCr: { type: Type.NUMBER, nullable: true },
      },
    },
  },
  required: ['documentType', 'summary', 'confidence', 'works'],
};

const posNum = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
const str = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

/** Validate / clamp model output so the client can trust the shape. */
function sanitize(raw: any, engine: DocumentExtraction['engine']): DocumentExtraction {
  const now = new Date().getFullYear();
  const works: ExtractedWork[] = (Array.isArray(raw?.works) ? raw.works : []).slice(0, 20).map((w: any) => {
    const project = str(w?.project, 240);
    const year = Number.isInteger(w?.completionYear) && w.completionYear >= 1980 && w.completionYear <= now ? w.completionYear : null;
    const domain: DomainTag = DOMAIN_TAGS.includes(w?.domain) ? w.domain : classifyDomain(project ?? '');
    return {
      client: str(w?.client, 120),
      project,
      location: str(w?.location, 80),
      valueCr: posNum(w?.valueCr) && w.valueCr < 100000 ? Number(w.valueCr.toFixed(4)) : null,
      completionYear: year,
      domain,
      quantities: {
        concreteCum: posNum(w?.quantities?.concreteCum),
        steelMt: posNum(w?.quantities?.steelMt),
        pipesRmt: posNum(w?.quantities?.pipesRmt),
        earthworkCum: posNum(w?.quantities?.earthworkCum),
      },
    };
  }).filter((w: ExtractedWork) => w.project || w.valueCr);

  let financials: DocumentExtraction['financials'] = null;
  if (raw?.financials && Array.isArray(raw.financials.turnover)) {
    const seen = new Map<string, number>();
    for (const t of raw.financials.turnover) {
      const m = /(\d{4})\s*[-–/]\s*(\d{2,4})/.exec(String(t?.fy ?? ''));
      const fy = m ? normalizeFy(m[1], m[2]) : null;
      const amt = posNum(t?.amountCr);
      if (fy && amt && amt < 100000 && !seen.has(fy)) seen.set(fy, Number(amt.toFixed(4)));
    }
    financials = {
      turnover: [...seen.entries()].map(([fy, amountCr]) => ({ fy, amountCr })).sort((a, b) => a.fy.localeCompare(b.fy)),
      worksInHandCr: posNum(raw.financials.worksInHandCr),
    };
    if (!financials.turnover.length && !financials.worksInHandCr) financials = null;
  }

  return {
    documentType: DOC_TYPES.includes(raw?.documentType) ? raw.documentType : 'OTHER',
    summary: str(raw?.summary, 200) ?? '',
    works,
    financials,
    confidence: ['high', 'medium', 'low'].includes(raw?.confidence) ? raw.confidence : 'low',
    warnings: (Array.isArray(raw?.warnings) ? raw.warnings : []).map((w: unknown) => str(w, 200)).filter(Boolean).slice(0, 8) as string[],
    engine,
  };
}

async function extractWithGemini(buf: Buffer, mimeType: string, key: string): Promise<DocumentExtraction> {
  const ai = new GoogleGenAI({ apiKey: key, httpOptions: { headers: { 'User-Agent': 'aistudio-build' } } });
  const { response } = await generateWithFallback(ai, {
    contents: [{ role: 'user', parts: [{ inlineData: { mimeType, data: buf.toString('base64') } }, { text: PROMPT }] }],
    config: { responseMimeType: 'application/json', responseSchema: SCHEMA, temperature: 0 },
  }, 90_000); // multi-page scanned certificates take longer
  const text = response.text;
  if (!text) throw new ExtractionError('Gemini returned no data.', 'AI_FAILED', 502);
  return sanitize(JSON.parse(text), 'gemini');
}

export async function extractDocument(buf: Buffer, mimeType: string): Promise<DocumentExtraction> {
  if (!ALLOWED_MIME.test(mimeType)) throw new ExtractionError('Upload a PDF or an image (JPG, PNG, WEBP).', 'UNSUPPORTED', 415);
  if (buf.length > MAX_DOC_BYTES) throw new ExtractionError('File is larger than 12 MB.', 'TOO_LARGE', 413);

  const key = geminiKey();
  let aiError: string | null = null;
  if (key) {
    try {
      return await extractWithGemini(buf, mimeType, key);
    } catch (err) {
      aiError = err instanceof Error ? err.message : String(err);
      console.error('Gemini document extraction failed, falling back:', aiError);
    }
  }

  if (mimeType !== 'application/pdf') {
    throw new ExtractionError(
      key ? 'AI could not read this image. Try a clearer scan or a PDF.' : 'Scanned images need AI reading. Configure GEMINI_API_KEY on the server, or upload the digital PDF.',
      key ? 'AI_FAILED' : 'NEEDS_AI'
    );
  }

  let text = '';
  try {
    text = extractPdfText(buf).text;
  } catch (err) {
    console.error('PDF text extraction failed:', err);
  }
  if (text.replace(/\s/g, '').length < 40) {
    throw new ExtractionError(
      key ? 'This PDF is a scan and AI reading failed. Please retry.' : 'This PDF is a scanned image (no text layer). Configure GEMINI_API_KEY on the server to read scans.',
      key ? 'AI_FAILED' : 'NEEDS_AI'
    );
  }
  const result = extractWithRules(text);
  if (aiError) result.warnings.unshift('AI reading failed; extracted from PDF text instead.');
  if (!result.works.length && !result.financials) {
    throw new ExtractionError('No certificate or turnover details were recognised in this document.', 'NO_DATA');
  }
  return result;
}
