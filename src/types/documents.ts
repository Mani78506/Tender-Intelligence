/** Shared types for company-document upload & automatic extraction. */

export type DomainTag = 'Water & UGD' | 'Drains & Roads' | 'Buildings & Interiors' | 'Other Civil';
export const DOMAIN_TAGS: DomainTag[] = ['Water & UGD', 'Drains & Roads', 'Buildings & Interiors', 'Other Civil'];

export type ExtractedDocType =
  | 'COMPLETION_CERTIFICATE'
  | 'WORK_ORDER'
  | 'TURNOVER_CERTIFICATE'
  | 'FINANCIAL_STATEMENT'
  | 'OTHER';

export const DOC_TYPE_LABEL: Record<ExtractedDocType, string> = {
  COMPLETION_CERTIFICATE: 'Completion certificate',
  WORK_ORDER: 'Work order / agreement',
  TURNOVER_CERTIFICATE: 'Turnover certificate',
  FINANCIAL_STATEMENT: 'Financial statement',
  OTHER: 'Other document',
};

/** Physical quantities executed on a work (null = not stated). */
export interface ExtractedQuantities {
  concreteCum: number | null;
  steelMt: number | null;
  pipesRmt: number | null;
  earthworkCum: number | null;
}

export interface ExtractedWork {
  client: string | null;
  project: string | null;
  location: string | null;
  /** Executed / contract value in ₹ crore. */
  valueCr: number | null;
  completionYear: number | null;
  domain: DomainTag;
  quantities: ExtractedQuantities;
}

export interface ExtractedFinancials {
  /** Fiscal years as "2024-25". Amounts in ₹ crore. */
  turnover: Array<{ fy: string; amountCr: number }>;
  worksInHandCr: number | null;
}

export interface DocumentExtraction {
  documentType: ExtractedDocType;
  summary: string;
  works: ExtractedWork[];
  financials: ExtractedFinancials | null;
  confidence: 'high' | 'medium' | 'low';
  warnings: string[];
  engine: 'gemini' | 'pdf-text';
}

export interface ExtractRequestBody {
  fileName: string;
  mimeType: string;
  /** Base64 file content (no data: prefix). */
  data: string;
}
