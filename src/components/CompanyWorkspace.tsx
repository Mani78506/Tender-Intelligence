import { Fragment, useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { AlertTriangle, Award, BadgeCheck, ChevronRight, FileText, HardHat, IndianRupee, Plus, Receipt, Scale, ShieldCheck, Trash2 } from 'lucide-react';
import type { SidebarView, Tender } from '../types/tender';
import { DOMAIN_TAGS, type DocumentExtraction, type ExtractedDocType, type ExtractedQuantities } from '../types/documents';
import { DocumentUploader } from './DocumentUploader';
import { PqWorkspace } from './PqWorkspace';
import { fileStore, openStoredFile } from '../utils/fileStore';
import { QUANTITY_KEYS, applyExtraction, derivePeaks, effectiveQuantities, fyLabel, removeDocumentData } from '../utils/company';

export type Certificate = {
  id: string;
  client: string;
  project: string;
  value: number;
  year: number;
  domain: string;
  location?: string;
  quantities?: ExtractedQuantities;
  /** Uploaded document this record was extracted from (file kept in IndexedDB). */
  docId?: string;
  fileName?: string;
  /** Legacy inline attachment (older manual entries). */
  fileData?: string;
  source?: 'upload' | 'manual';
  needsReview?: boolean;
  reviewNotes?: string[];
};

export type DocRecord = {
  id: string;
  fileName: string;
  mimeType: string;
  size: number;
  uploadedAt: string;
  status: 'processing' | 'done' | 'error';
  docType?: ExtractedDocType;
  summary?: string;
  /** Human description of what was applied to the company profile. */
  outcome?: string;
  engine?: DocumentExtraction['engine'];
  confidence?: DocumentExtraction['confidence'];
  warnings?: string[];
  error?: string;
  errorCode?: string;
};

type Bid = { id: string; title: string; emd: string; pbg: string; status: string };
type Quote = { id: string; tender: string; vendor: string; item: string; unit: string; rate: number };
export type CompanyData = {
  certificates: Certificate[];
  /** Manual overrides for peak quantities ('' = use value derived from certificates). */
  quantities: Record<string, string>;
  turnover: string[];
  /** Document id that supplied each turnover slot (null = manual / empty). */
  turnoverSources?: Array<string | null>;
  ongoing: string;
  ongoingSource?: string | null;
  documents: DocRecord[];
  bids: Bid[];
  quotes: Quote[];
};

const initial: CompanyData = {
  certificates: [],
  quantities: { 'Concrete (CUM)': '', 'TMT Steel (MT)': '', 'DI/RCC Pipes (RMT)': '', 'Earthwork (CUM)': '' },
  turnover: ['28.10', '', '', '', ''],
  turnoverSources: [null, null, null, null, null],
  ongoing: '',
  ongoingSource: null,
  documents: [],
  bids: [],
  quotes: [],
};
const STORAGE_KEY = 'pcmr_company_workspace_v1';
const MAX_BYTES = 12 * 1024 * 1024;
const ACCEPTED = /^(application\/pdf|image\/(png|jpe?g|webp))$/;

const newId = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;

function loadData(): CompanyData {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return initial;
    const parsed = { ...initial, ...JSON.parse(raw) } as CompanyData;
    // Uploads interrupted by a page reload can't resume — mark them for retry
    parsed.documents = (parsed.documents ?? []).map((d) =>
      d.status === 'processing' ? { ...d, status: 'error', error: 'Interrupted by page reload — retry to extract.', errorCode: 'INTERRUPTED' } : d
    );
    return parsed;
  } catch {
    return initial;
  }
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

const crFmt = (v: number) => `₹${v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Cr`;

function describeOutcome(result: DocumentExtraction, out: ReturnType<typeof applyExtraction>): string {
  const parts: string[] = [];
  if (out.certificateIds.length) {
    const w = result.works[0];
    const q = w ? Object.values(w.quantities).filter((v) => v !== null).length : 0;
    parts.push(
      out.certificateIds.length === 1 && w
        ? `Added certificate: ${w.client ?? 'client ?'} · ${w.valueCr ? crFmt(w.valueCr) : 'value ?'} · ${w.completionYear ?? 'year ?'} · ${w.domain}${q ? ` · ${q} quantit${q > 1 ? 'ies' : 'y'}` : ''}`
        : `Added ${out.certificateIds.length} certificates`
    );
  }
  if (out.duplicates) parts.push(`${out.duplicates} already on file (skipped)`);
  if (out.appliedFys.length) parts.push(`Turnover filled for FY ${out.appliedFys.join(', ')}`);
  if (out.worksInHand && result.financials?.worksInHandCr) parts.push(`works in hand ${crFmt(result.financials.worksInHandCr)}`);
  if (out.skippedFys.length) parts.push(`older than 5 yrs ignored: ${out.skippedFys.join(', ')}`);
  return parts.join(' · ') || result.summary || 'No usable details found.';
}

export function useCompanyData() {
  const [data, setData] = useState<CompanyData>(loadData);
  const [storageError, setStorageError] = useState('');
  const dataRef = useRef(data);
  const queue = useRef<Promise<void>>(Promise.resolve());

  /** Functional update — safe for concurrent async document processing. */
  const update = useCallback((fn: (prev: CompanyData) => CompanyData): boolean => {
    const next = fn(dataRef.current);
    dataRef.current = next;
    setData(next);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      setStorageError('');
      return true;
    } catch {
      setStorageError('Could not save: browser storage is full or unavailable.');
      return false;
    }
  }, []);

  const save = useCallback((next: CompanyData) => update(() => next), [update]);

  const patchDoc = useCallback(
    (id: string, patch: Partial<DocRecord>) => update((prev) => ({ ...prev, documents: prev.documents.map((d) => (d.id === id ? { ...d, ...patch } : d)) })),
    [update]
  );

  const process = useCallback(
    async (doc: DocRecord, blob: Blob) => {
      try {
        const res = await fetch('/api/documents/extract', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fileName: doc.fileName, mimeType: doc.mimeType, data: await blobToBase64(blob) }),
          signal: AbortSignal.timeout(180000),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) throw Object.assign(new Error(json.error || `Extraction failed (HTTP ${res.status}).`), { code: json.code });
        const result = json as DocumentExtraction;
        update((prev) => {
          const out = applyExtraction(prev, doc.id, doc.fileName, result);
          return {
            ...out.data,
            documents: out.data.documents.map((d) =>
              d.id === doc.id
                ? { ...d, status: 'done', docType: result.documentType, summary: result.summary, outcome: describeOutcome(result, out), engine: result.engine, confidence: result.confidence, warnings: result.warnings, error: undefined, errorCode: undefined }
                : d
            ),
          };
        });
      } catch (err) {
        const e = err as Error & { code?: string };
        patchDoc(doc.id, {
          status: 'error',
          error: e.name === 'TimeoutError' ? 'Timed out while reading the document — retry.' : e.message || 'Extraction failed.',
          errorCode: e.code,
        });
      }
    },
    [update, patchDoc]
  );

  const enqueue = useCallback(
    (doc: DocRecord, blob: Blob) => {
      queue.current = queue.current.then(() => process(doc, blob));
    },
    [process]
  );

  const uploadDocuments = useCallback(
    async (files: File[]) => {
      for (const file of files) {
        const doc: DocRecord = { id: newId(), fileName: file.name, mimeType: file.type || 'application/octet-stream', size: file.size, uploadedAt: new Date().toISOString(), status: 'processing' };
        if (!ACCEPTED.test(doc.mimeType)) {
          update((prev) => ({ ...prev, documents: [{ ...doc, status: 'error', error: 'Unsupported file type — upload a PDF, JPG or PNG.', errorCode: 'UNSUPPORTED' }, ...prev.documents] }));
          continue;
        }
        if (file.size > MAX_BYTES) {
          update((prev) => ({ ...prev, documents: [{ ...doc, status: 'error', error: 'File is larger than 12 MB.', errorCode: 'TOO_LARGE' }, ...prev.documents] }));
          continue;
        }
        update((prev) => ({ ...prev, documents: [doc, ...prev.documents] }));
        await fileStore.put(doc.id, file).catch(() => undefined);
        enqueue(doc, file);
      }
    },
    [update, enqueue]
  );

  const retryDocument = useCallback(
    async (doc: DocRecord) => {
      const blob = await fileStore.get(doc.id).catch(() => undefined);
      if (!blob) {
        patchDoc(doc.id, { status: 'error', error: 'Original file is no longer stored in this browser — please upload it again.', errorCode: 'MISSING' });
        return;
      }
      patchDoc(doc.id, { status: 'processing', error: undefined, errorCode: undefined });
      enqueue({ ...doc, status: 'processing' }, blob);
    },
    [patchDoc, enqueue]
  );

  const removeDocument = useCallback(
    (doc: DocRecord) => {
      update((prev) => removeDocumentData(prev, doc));
      void fileStore.remove(doc.id).catch(() => undefined);
    },
    [update]
  );

  return { data, save, update, storageError, uploadDocuments, retryDocument, removeDocument };
}

export type CompanyStore = ReturnType<typeof useCompanyData>;

/* ---------- shared styles ---------- */
const field =
  'h-8 w-full rounded-md border border-slate-200 bg-white px-2.5 text-[12.5px] text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/15';
const numField = `${field} font-mono tabular-nums`;
const cell =
  'h-7 w-full rounded border border-transparent bg-transparent px-1.5 text-[12.5px] text-slate-900 hover:border-slate-200 focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/15';
const label = 'block space-y-1 text-[11px] font-medium text-slate-500';
const button = 'inline-flex h-8 items-center justify-center gap-1.5 rounded-md bg-slate-900 px-3 text-[12px] font-semibold text-white hover:bg-slate-800 disabled:opacity-50';
const remove = 'grid h-6 w-6 place-items-center rounded text-slate-400 hover:bg-red-50 hover:text-red-600';
const TH = 'px-3 py-2 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-slate-500 bg-slate-50 border-b border-slate-200';
const TD = 'px-3 py-2 border-b border-slate-100 align-middle';

const CLIENT_SUGGESTIONS = ['HMDA', 'HMWSSB', 'GHMC', 'BARC', 'Visakhapatnam Port Authority', 'GVMC', 'APCRDA', 'TSEWIDC', 'MES', 'CPWD'];

const parsed = (value: string) => (value.trim() === '' ? null : Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null);

const META: Partial<Record<SidebarView, { title: string; subtitle: string; icon: typeof Award }>> = {
  CERTIFICATES: { title: 'Experience Certificates', subtitle: 'Upload completion certificates — client, value, year, domain and quantities are extracted automatically', icon: Award },
  QUANTITIES: { title: 'Past Works & Peak Quantities', subtitle: 'Calculated automatically from quantities in uploaded completion certificates', icon: HardHat },
  FINANCIALS: { title: 'Financials & Ongoing Works', subtitle: 'Upload CA turnover certificates / audited statements — turnover (A) and works in hand (B) fill automatically', icon: IndianRupee },
  PQ_CHECK: { title: 'PQ & Bid Capacity Check', subtitle: 'Compare company evidence with the requirements in the official tender documents', icon: ShieldCheck },
  BID_TRACKER: { title: 'Submitted & EMD Tracker', subtitle: 'Track submitted bids, EMD and PBG instruments', icon: Receipt },
  QUOTE_COMPARISON: { title: 'Quote Comparison (CS)', subtitle: 'Comparative statement of vendor rates', icon: Scale },
};

function Panel({ title, right, children, className = '' }: { title?: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`overflow-hidden rounded-lg border border-slate-200 bg-white ${className}`}>
      {title && (
        <header className="flex items-center justify-between gap-2 border-b border-slate-100 px-4 py-2.5">
          <h2 className="text-[12.5px] font-semibold text-slate-900">{title}</h2>
          {right}
        </header>
      )}
      {children}
    </section>
  );
}

const CERT_DOC_TYPES: Array<ExtractedDocType | undefined> = ['COMPLETION_CERTIFICATE', 'WORK_ORDER', 'OTHER', undefined];
const FIN_DOC_TYPES: Array<ExtractedDocType | undefined> = ['TURNOVER_CERTIFICATE', 'FINANCIAL_STATEMENT', undefined];

export function CompanyWorkspace({
  view, store, selectedTender, onNavigate,
}: {
  view: SidebarView;
  store: CompanyStore;
  selectedTender: Tender | null;
  onNavigate: (view: SidebarView) => void;
}) {
  const { data, save, update, storageError, uploadDocuments, retryDocument, removeDocument } = store;
  const [manualOpen, setManualOpen] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [cert, setCert] = useState({ client: '', project: '', value: '', year: '', domain: DOMAIN_TAGS[0] as string });
  const [error, setError] = useState('');
  const [bid, setBid] = useState({ title: '', emd: '', pbg: '', status: 'Submitted' });
  const [quote, setQuote] = useState({ tender: '', vendor: '', item: '', unit: '', rate: '' });
  useEffect(() => setError(''), [view]);

  const effQty = effectiveQuantities(data);
  const peaks = derivePeaks(data.certificates);
  const turnovers = data.turnover.map(parsed).filter((x): x is number => x !== null);
  const highest = turnovers.length ? Math.max(...turnovers) : null;
  const average = turnovers.length ? turnovers.reduce((a, b) => a + b, 0) / turnovers.length : null;
  const ongoing = parsed(data.ongoing);
  const quoteVendors = [...new Set(data.quotes.map((q) => q.vendor))];
  const quoteGroups = [...new Map(data.quotes.map((q) => [JSON.stringify([q.tender, q.item, q.unit]), { tender: q.tender, item: q.item, unit: q.unit }])).values()];

  const meta = META[view];
  const Icon = meta?.icon ?? Award;
  const certTotal = data.certificates.reduce((a, c) => a + (c.value || 0), 0);
  const reviewCount = data.certificates.filter((c) => c.needsReview).length;
  const docName = (id?: string | null) => (id ? data.documents.find((d) => d.id === id)?.fileName : undefined);

  const patchCert = (id: string, patch: Partial<Certificate>) =>
    update((prev) => ({ ...prev, certificates: prev.certificates.map((c) => (c.id === id ? { ...c, ...patch } : c)) }));

  const addManual = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const value = parsed(cert.value), year = parsed(cert.year);
    if (!cert.client.trim() || !cert.project.trim() || value === null || value <= 0 || year === null || year < 1900 || year > new Date().getFullYear()) {
      setError('Enter a client, project, positive work value and valid completion year.');
      return;
    }
    if (!update((prev) => ({ ...prev, certificates: [...prev.certificates, { id: newId(), client: cert.client.trim(), project: cert.project.trim(), value, year, domain: cert.domain, source: 'manual' }] }))) return;
    setCert({ client: '', project: '', value: '', year: '', domain: cert.domain });
    setError('');
  };

  const viewLegacy = (c: Certificate) => {
    const [header, payload] = c.fileData!.split(',');
    const mime = header.match(/^data:([^;]+);base64$/)?.[1];
    if (!mime || !/^(application\/pdf|image\/)/.test(mime)) return;
    const bytes = Uint8Array.from(atob(payload), (char) => char.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    window.open(url, '_blank', 'noopener,noreferrer');
    window.setTimeout(() => URL.revokeObjectURL(url), 60000);
  };

  const certDocs = data.documents.filter((d) => CERT_DOC_TYPES.includes(d.docType) || d.status !== 'done');
  const finDocs = data.documents.filter((d) => FIN_DOC_TYPES.includes(d.docType) || d.status !== 'done');

  return (
    <div className="mx-auto max-w-6xl space-y-3 pb-10">
      <div className="flex flex-wrap items-center justify-between gap-2 px-0.5 pt-0.5">
        <div className="flex items-center gap-2.5">
          <span className="grid h-8 w-8 place-items-center rounded-md border border-slate-200 bg-white text-slate-600">
            <Icon className="h-4 w-4" />
          </span>
          <div>
            <h1 className="text-[15px] font-semibold text-slate-900">{meta?.title}</h1>
            <p className="text-[11.5px] text-slate-500">{meta?.subtitle}</p>
          </div>
        </div>
        <span className="rounded border border-slate-200 bg-white px-2 py-1 text-[10.5px] text-slate-500">Saved in this browser only · not synced to server</span>
      </div>

      {(storageError || error) && (
        <div role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700">
          {storageError || error}
        </div>
      )}

      {/* ---------------- Experience certificates ---------------- */}
      {view === 'CERTIFICATES' && (
        <>
          <DocumentUploader
            title="Upload completion / experience certificates"
            subtitle="Client, name of work, value of work done, completion year, domain and executed quantities (concrete, steel, pipes, earthwork) are read automatically. Turnover certificates uploaded here go to Financials."
            documents={certDocs}
            onUpload={(files) => void uploadDocuments(files)}
            onRetry={(d) => void retryDocument(d)}
            onRemove={removeDocument}
          />

          <Panel
            title={`Certificates on file (${data.certificates.length})`}
            right={
              <span className="flex items-center gap-3 text-[11px]">
                {reviewCount > 0 && (
                  <span className="inline-flex items-center gap-1 font-medium text-amber-700">
                    <AlertTriangle className="h-3 w-3" /> {reviewCount} to review
                  </span>
                )}
                <span className="font-mono tabular-nums text-slate-500">Total {crFmt(certTotal)}</span>
              </span>
            }
          >
            {!data.certificates.length ? (
              <p className="px-4 py-8 text-center text-[12px] text-slate-500">Upload certificates above — they appear here automatically and feed the 3-2-1, similar-nature and quantity checks in every Analyze drawer.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[900px] border-separate border-spacing-0 text-left text-[12.5px]">
                  <thead>
                    <tr>
                      <th className={`${TH} w-8`} />
                      <th className={`${TH} w-40`}>Client</th>
                      <th className={TH}>Name of work</th>
                      <th className={`${TH} w-28 text-right`}>Value (₹ Cr)</th>
                      <th className={`${TH} w-24`}>Year</th>
                      <th className={`${TH} w-44`}>Domain</th>
                      <th className={`${TH} w-32`}>Source</th>
                      <th className={`${TH} w-24`} />
                    </tr>
                  </thead>
                  <tbody>
                    {[...data.certificates].sort((a, b) => Number(!!b.needsReview) - Number(!!a.needsReview) || b.year - a.year).map((c) => {
                      const qCount = c.quantities ? Object.values(c.quantities).filter((v) => v !== null && v > 0).length : 0;
                      const isOpen = expanded === c.id;
                      return (
                        <Fragment key={c.id}>
                          <tr className={c.needsReview ? 'bg-amber-50/40' : 'hover:bg-slate-50'}>
                            <td className={`${TD} pr-0`}>
                              <button
                                type="button"
                                aria-label={isOpen ? 'Hide details' : 'Show quantities & details'}
                                onClick={() => setExpanded(isOpen ? null : c.id)}
                                className="grid h-6 w-6 place-items-center rounded text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                              >
                                <ChevronRight className={`h-3.5 w-3.5 transition-transform ${isOpen ? 'rotate-90' : ''}`} />
                              </button>
                            </td>
                            <td className={TD}>
                              <input aria-label="Client" className={`${cell} font-medium`} value={c.client} placeholder="Client ?" onChange={(e) => patchCert(c.id, { client: e.target.value })} />
                            </td>
                            <td className={TD}>
                              <input aria-label="Name of work" className={cell} value={c.project} placeholder="Name of work ?" title={c.project} onChange={(e) => patchCert(c.id, { project: e.target.value })} />
                              {c.needsReview && c.reviewNotes && c.reviewNotes.length > 0 && <div className="px-1.5 text-[10.5px] text-amber-700">{c.reviewNotes.join(' · ')}</div>}
                            </td>
                            <td className={TD}>
                              <input
                                aria-label="Value in crore"
                                type="number"
                                min="0"
                                step="any"
                                className={`${cell} text-right font-mono tabular-nums ${!c.value ? 'border-amber-300 bg-white' : ''}`}
                                value={c.value || ''}
                                placeholder="?"
                                onChange={(e) => patchCert(c.id, { value: Number(e.target.value) || 0 })}
                              />
                            </td>
                            <td className={TD}>
                              <input
                                aria-label="Completion year"
                                type="number"
                                className={`${cell} font-mono tabular-nums ${!c.year ? 'border-amber-300 bg-white' : ''}`}
                                value={c.year || ''}
                                placeholder="?"
                                onChange={(e) => patchCert(c.id, { year: Number(e.target.value) || 0 })}
                              />
                            </td>
                            <td className={TD}>
                              <select aria-label="Domain" className={cell} value={c.domain} onChange={(e) => patchCert(c.id, { domain: e.target.value })}>
                                {[...new Set([...DOMAIN_TAGS, c.domain])].map((d) => <option key={d}>{d}</option>)}
                              </select>
                            </td>
                            <td className={TD}>
                              {c.docId ? (
                                <button type="button" onClick={() => void openStoredFile(c.docId!)} className="inline-flex max-w-full items-center gap-1 text-[11.5px] font-medium text-indigo-600 hover:underline" title={c.fileName}>
                                  <FileText className="h-3 w-3 shrink-0" />
                                  <span className="truncate">{c.fileName ?? 'Document'}</span>
                                </button>
                              ) : c.fileData ? (
                                <button type="button" onClick={() => viewLegacy(c)} className="inline-flex items-center gap-1 text-[11.5px] font-medium text-indigo-600 hover:underline">
                                  <FileText className="h-3 w-3" /> Attachment
                                </button>
                              ) : (
                                <span className="text-[11px] text-slate-400">Manual entry</span>
                              )}
                              {qCount > 0 && <div className="text-[10.5px] text-slate-400">{qCount} quantit{qCount > 1 ? 'ies' : 'y'}</div>}
                            </td>
                            <td className={`${TD} text-right`}>
                              <span className="inline-flex items-center gap-1">
                                {c.needsReview ? (
                                  <button
                                    type="button"
                                    onClick={() => patchCert(c.id, { needsReview: false, reviewNotes: [] })}
                                    disabled={!c.client || !c.project || !c.value || !c.year}
                                    title={!c.client || !c.project || !c.value || !c.year ? 'Fill the missing fields first' : 'Mark as verified'}
                                    className="inline-flex h-6 items-center gap-1 rounded bg-amber-600 px-2 text-[11px] font-semibold text-white hover:bg-amber-700 disabled:opacity-40"
                                  >
                                    Verify
                                  </button>
                                ) : (
                                  <span title="Verified" className="text-emerald-600"><BadgeCheck className="h-4 w-4" /></span>
                                )}
                                <button
                                  type="button"
                                  aria-label={`Delete certificate ${c.project}`}
                                  className={remove}
                                  onClick={() => {
                                    if (window.confirm(`Delete certificate for ${c.project || 'this work'}?`)) update((prev) => ({ ...prev, certificates: prev.certificates.filter((x) => x.id !== c.id) }));
                                  }}
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </span>
                            </td>
                          </tr>
                          {isOpen && (
                            <tr>
                              <td />
                              <td colSpan={7} className="border-b border-slate-100 bg-slate-50/60 px-3 py-3">
                                <div className="grid gap-3 sm:grid-cols-5">
                                  <label className={label}>
                                    Location
                                    <input className={field} value={c.location ?? ''} onChange={(e) => patchCert(c.id, { location: e.target.value })} />
                                  </label>
                                  {QUANTITY_KEYS.map((q) => (
                                    <label key={q.field} className={label}>
                                      {q.item} ({q.unit})
                                      <input
                                        type="number"
                                        min="0"
                                        step="any"
                                        className={`${numField} text-right`}
                                        value={c.quantities?.[q.field] ?? ''}
                                        placeholder="—"
                                        onChange={(e) =>
                                          patchCert(c.id, {
                                            quantities: { concreteCum: null, steelMt: null, pipesRmt: null, earthworkCum: null, ...c.quantities, [q.field]: e.target.value === '' ? null : Number(e.target.value) },
                                          })
                                        }
                                      />
                                    </label>
                                  ))}
                                </div>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>

          <Panel>
            <button type="button" onClick={() => setManualOpen((v) => !v)} className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-[12px] font-medium text-slate-600 hover:bg-slate-50">
              <Plus className={`h-3.5 w-3.5 transition-transform ${manualOpen ? 'rotate-45' : ''}`} />
              Add a work without a document
            </button>
            {manualOpen && (
              <form className="grid gap-3 border-t border-slate-100 p-4 sm:grid-cols-2 lg:grid-cols-6" onSubmit={addManual}>
                <label className={label}>
                  Client
                  <input className={field} list="pcmr-clients" value={cert.client} onChange={(e) => setCert({ ...cert, client: e.target.value })} />
                  <datalist id="pcmr-clients">{CLIENT_SUGGESTIONS.map((c) => <option key={c} value={c} />)}</datalist>
                </label>
                <label className={`${label} lg:col-span-2`}>
                  Name of work
                  <input className={field} value={cert.project} onChange={(e) => setCert({ ...cert, project: e.target.value })} />
                </label>
                <label className={label}>
                  Value (₹ Cr)
                  <input className={numField} type="number" min="0" step="any" value={cert.value} onChange={(e) => setCert({ ...cert, value: e.target.value })} />
                </label>
                <label className={label}>
                  Completion year
                  <input className={numField} type="number" value={cert.year} onChange={(e) => setCert({ ...cert, year: e.target.value })} />
                </label>
                <label className={label}>
                  Domain
                  <select className={field} value={cert.domain} onChange={(e) => setCert({ ...cert, domain: e.target.value })}>
                    {DOMAIN_TAGS.map((d) => <option key={d}>{d}</option>)}
                  </select>
                </label>
                <div className="sm:col-span-2 lg:col-span-6">
                  <button className={button}>Add work</button>
                </div>
              </form>
            )}
          </Panel>
        </>
      )}

      {/* ---------------- Peak quantities (derived) ---------------- */}
      {view === 'QUANTITIES' && (
        <Panel title="Peak executed quantities" right={<span className="text-[11px] text-slate-500">Highest single-year total, grouped by completion year</span>}>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] border-separate border-spacing-0 text-left text-[12.5px]">
              <thead>
                <tr>
                  <th className={TH}>Item</th>
                  <th className={`${TH} w-16`}>Unit</th>
                  <th className={`${TH} w-44 text-right`}>From certificates</th>
                  <th className={TH}>Source works</th>
                  <th className={`${TH} w-40`}>Manual override</th>
                  <th className={`${TH} w-32 text-right`}>Used in PQ</th>
                </tr>
              </thead>
              <tbody>
                {QUANTITY_KEYS.map(({ key, item, unit }) => {
                  const p = peaks[key];
                  const manual = data.quantities[key] ?? '';
                  return (
                    <tr key={key}>
                      <td className={`${TD} font-medium text-slate-900`}>{item}</td>
                      <td className={`${TD} font-mono text-slate-500`}>{unit}</td>
                      <td className={`${TD} text-right font-mono tabular-nums`}>
                        {p ? (
                          <>
                            {p.value.toLocaleString('en-IN')}
                            <div className="font-sans text-[10.5px] text-slate-400">{p.year ? `in ${p.year}` : 'year unknown'}</div>
                          </>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className={`${TD} text-[11.5px] text-slate-600`}>
                        {p ? p.sources.map((s) => `${s.label} (${s.qty.toLocaleString('en-IN')})`).join(' + ') : <span className="text-slate-400">Not found in uploaded certificates</span>}
                      </td>
                      <td className={TD}>
                        <input
                          aria-label={`${item} manual override`}
                          type="number"
                          min="0"
                          step="any"
                          className={`${numField} text-right`}
                          value={manual}
                          placeholder="Optional"
                          onChange={(e) => update((prev) => ({ ...prev, quantities: { ...prev.quantities, [key]: e.target.value } }))}
                        />
                      </td>
                      <td className={`${TD} text-right font-mono font-semibold tabular-nums text-slate-900`}>
                        {effQty[key] ? Number(effQty[key]).toLocaleString('en-IN') : '—'}
                        {manual.trim() !== '' && <div className="font-sans text-[10px] font-normal text-indigo-600">manual</div>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="px-4 py-2.5 text-[11px] text-slate-500">
            Quantities come from the “quantities executed” sections of uploaded certificates. Add or correct a work’s quantities from Experience Certificates (expand the row); use an override only when you have a better documented figure.
          </p>
        </Panel>
      )}

      {/* ---------------- Financials ---------------- */}
      {view === 'FINANCIALS' && (
        <>
          <DocumentUploader
            title="Upload turnover certificates / audited financials"
            subtitle="CA turnover certificates, audited P&L or balance sheets. Year-wise turnover and value of works in hand are read automatically (lakhs / crores converted)."
            documents={finDocs}
            onUpload={(files) => void uploadDocuments(files)}
            onRetry={(d) => void retryDocument(d)}
            onRemove={removeDocument}
          />
          <div className="grid gap-3 lg:grid-cols-[1fr_320px]">
            <Panel title="Annual turnover (₹ Cr, audited)" right={<span className="text-[11px] text-slate-500">Latest year first</span>}>
              <table className="w-full border-separate border-spacing-0 text-left text-[12.5px]">
                <tbody>
                  {data.turnover.map((value, index) => {
                    const src = docName(data.turnoverSources?.[index]);
                    return (
                      <tr key={index}>
                        <td className={`${TD} w-32 font-mono text-slate-600`}>{fyLabel(index)}</td>
                        <td className={TD}>
                          <input
                            aria-label={`${fyLabel(index)} turnover`}
                            type="number"
                            min="0"
                            step="any"
                            className={`${numField} text-right`}
                            value={value}
                            placeholder="Upload or enter"
                            onChange={(e) =>
                              update((prev) => ({
                                ...prev,
                                turnover: prev.turnover.map((v, i) => (i === index ? e.target.value : v)),
                                turnoverSources: (prev.turnoverSources ?? []).map((s, i) => (i === index ? null : s)),
                              }))
                            }
                          />
                        </td>
                        <td className={`${TD} w-48`}>
                          {src ? (
                            <button type="button" onClick={() => void openStoredFile(data.turnoverSources![index]!)} className="inline-flex max-w-full items-center gap-1 text-[11px] font-medium text-indigo-600 hover:underline" title={src}>
                              <FileText className="h-3 w-3 shrink-0" />
                              <span className="truncate">{src}</span>
                            </button>
                          ) : (
                            <span className="text-[11px] text-slate-400">{value ? 'Manual' : '—'}</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  <tr>
                    <td className={`${TD} font-medium text-slate-900`}>Works in hand (B)</td>
                    <td className={TD}>
                      <input
                        aria-label="Works in hand B"
                        type="number"
                        min="0"
                        step="any"
                        className={`${numField} text-right`}
                        value={data.ongoing}
                        placeholder="0.00"
                        onChange={(e) => update((prev) => ({ ...prev, ongoing: e.target.value, ongoingSource: null }))}
                      />
                    </td>
                    <td className={TD}>
                      {docName(data.ongoingSource) ? (
                        <span className="inline-flex max-w-full items-center gap-1 text-[11px] text-indigo-600" title={docName(data.ongoingSource)}>
                          <FileText className="h-3 w-3 shrink-0" />
                          <span className="truncate">{docName(data.ongoingSource)}</span>
                        </span>
                      ) : (
                        <span className="text-[11px] text-slate-400">{data.ongoing ? 'Manual' : '—'}</span>
                      )}
                    </td>
                  </tr>
                </tbody>
              </table>
              <p className="px-4 py-2.5 text-[11px] text-slate-500">Values filled from a document are linked to it; editing a value marks it manual. Deleting a document clears what it supplied.</p>
            </Panel>

            <Panel title="Bid capacity preview">
              <dl className="divide-y divide-slate-100 text-[12.5px]">
                <Row label="A · best annual turnover" value={highest !== null ? crFmt(highest) : '—'} />
                <Row label="Average turnover" value={average !== null ? crFmt(average) : '—'} />
                <Row label="B · works in hand" value={crFmt(ongoing ?? 0)} />
                {[1, 1.5, 2].map((n) => (
                  <Row key={n} label={`(A×${n}×2)−B · N=${n} yr`} value={highest !== null ? crFmt(highest * n * 2 - (ongoing ?? 0)) : '—'} strong />
                ))}
              </dl>
            </Panel>
          </div>
        </>
      )}

      {/* ---------------- PQ check (per tender, filled from the NIT) ---------------- */}
      {view === 'PQ_CHECK' &&
        (selectedTender ? (
          <PqWorkspace tender={selectedTender} company={data} onNavigate={onNavigate} />
        ) : (
          <Panel>
            <div className="px-6 py-10 text-center">
              <ShieldCheck className="mx-auto h-8 w-8 text-slate-300" />
              <h2 className="mt-2 text-[14px] font-semibold text-slate-900">Pick a tender to check</h2>
              <p className="mx-auto mt-1 max-w-md text-[12.5px] text-slate-500">
                Open any tender, click <span className="font-medium text-slate-700">Analyze</span> and then <span className="font-medium text-slate-700">Full PQ workspace</span>. Its NIT is read automatically and every PQ
                criterion is checked against your uploaded certificates and financials.
              </p>
              <button type="button" onClick={() => onNavigate('INTELLIGENCE')} className={`${button} mt-4`}>
                Browse tenders
              </button>
            </div>
          </Panel>
        ))}

      {/* ---------------- Bid tracker ---------------- */}
      {view === 'BID_TRACKER' && (
        <>
          <Panel title="Record a submitted bid">
            <form
              className="grid gap-3 p-4 sm:grid-cols-5"
              onSubmit={(e) => {
                e.preventDefault();
                if (!bid.title.trim()) return;
                if (save({ ...data, bids: [...data.bids, { ...bid, id: newId() }] })) setBid({ title: '', emd: '', pbg: '', status: 'Submitted' });
              }}
            >
              <label className={`${label} sm:col-span-2`}>
                Tender / ID
                <input className={field} value={bid.title} onChange={(e) => setBid({ ...bid, title: e.target.value })} required />
              </label>
              <label className={label}>
                EMD status
                <input className={field} value={bid.emd} onChange={(e) => setBid({ ...bid, emd: e.target.value })} placeholder="BG / online / ₹ amount" />
              </label>
              <label className={label}>
                PBG status
                <input className={field} value={bid.pbg} onChange={(e) => setBid({ ...bid, pbg: e.target.value })} />
              </label>
              <label className={label}>
                Bid status
                <select className={field} value={bid.status} onChange={(e) => setBid({ ...bid, status: e.target.value })}>
                  {['Submitted', 'Technical opened', 'Financial opened', 'L1', 'Awarded', 'Not qualified', 'EMD refunded'].map((s) => <option key={s}>{s}</option>)}
                </select>
              </label>
              <div className="sm:col-span-5">
                <button className={button}>Add bid</button>
              </div>
            </form>
          </Panel>
          <Panel title={`Bids (${data.bids.length})`}>
            {data.bids.length ? (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[600px] border-separate border-spacing-0 text-left text-[12.5px]">
                  <thead>
                    <tr>
                      <th className={TH}>Tender</th>
                      <th className={TH}>Status</th>
                      <th className={TH}>EMD</th>
                      <th className={TH}>PBG</th>
                      <th className={TH} />
                    </tr>
                  </thead>
                  <tbody>
                    {data.bids.map((b) => (
                      <tr key={b.id} className="hover:bg-slate-50">
                        <td className={`${TD} font-medium text-slate-900`}>{b.title}</td>
                        <td className={TD}>
                          <span className="rounded bg-slate-100 px-1.5 py-px text-[11px] font-medium text-slate-700">{b.status}</span>
                        </td>
                        <td className={`${TD} text-slate-600`}>{b.emd || '—'}</td>
                        <td className={`${TD} text-slate-600`}>{b.pbg || '—'}</td>
                        <td className={`${TD} w-10 text-right`}>
                          <button
                            type="button"
                            aria-label="Delete bid record"
                            className={remove}
                            onClick={() => {
                              if (window.confirm('Delete this bid record?')) save({ ...data, bids: data.bids.filter((x) => x.id !== b.id) });
                            }}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="px-4 py-6 text-center text-[12px] text-slate-500">No submitted bids recorded.</p>
            )}
          </Panel>
        </>
      )}

      {/* ---------------- Quote comparison ---------------- */}
      {view === 'QUOTE_COMPARISON' && (
        <>
          <Panel title="Add vendor quote">
            <form
              className="grid gap-3 p-4 sm:grid-cols-6"
              onSubmit={(e) => {
                e.preventDefault();
                const rate = parsed(quote.rate);
                if (!quote.tender.trim() || !quote.vendor.trim() || !quote.item.trim() || !quote.unit.trim() || rate === null) return;
                if (save({ ...data, quotes: [...data.quotes, { ...quote, rate, id: newId() }] })) setQuote({ tender: '', vendor: '', item: '', unit: '', rate: '' });
              }}
            >
              {(['tender', 'vendor', 'item', 'unit', 'rate'] as const).map((name) => (
                <label key={name} className={label}>
                  {name === 'rate' ? 'Rate (₹)' : name[0].toUpperCase() + name.slice(1)}
                  <input
                    className={name === 'rate' ? numField : field}
                    type={name === 'rate' ? 'number' : 'text'}
                    min={name === 'rate' ? '0' : undefined}
                    step={name === 'rate' ? 'any' : undefined}
                    required
                    value={quote[name]}
                    onChange={(e) => setQuote({ ...quote, [name]: e.target.value })}
                  />
                </label>
              ))}
              <div className="self-end">
                <button className={`${button} w-full`}>Add quote</button>
              </div>
            </form>
          </Panel>
          <Panel title="Comparative statement">
            {!data.quotes.length ? (
              <p className="px-4 py-6 text-center text-[12px] text-slate-500">Add vendor quotes for comparison.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[550px] border-separate border-spacing-0 text-left text-[12.5px]">
                  <thead>
                    <tr>
                      <th className={TH}>Tender · item · unit</th>
                      {quoteVendors.map((vendor) => (
                        <th key={vendor} className={`${TH} text-right`}>
                          {vendor}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {quoteGroups.map((group) => {
                      const rows = data.quotes.filter((q) => q.tender === group.tender && q.item === group.item && q.unit === group.unit);
                      const min = Math.min(...rows.map((q) => q.rate));
                      return (
                        <tr key={JSON.stringify(group)}>
                          <td className={TD}>
                            <div className="font-medium text-slate-900">{group.item}</div>
                            <div className="text-[11px] text-slate-500">
                              {group.tender} · per {group.unit}
                            </div>
                          </td>
                          {quoteVendors.map((vendor) => (
                            <td key={vendor} className={`${TD} text-right`}>
                              {rows
                                .filter((q) => q.vendor === vendor)
                                .map((q) => (
                                  <div key={q.id} className="inline-flex items-center gap-1">
                                    <span className={`font-mono tabular-nums ${q.rate === min ? 'font-semibold text-emerald-700' : 'text-slate-700'}`}>
                                      ₹{q.rate.toLocaleString('en-IN')}
                                      {q.rate === min && rows.length > 1 && <span className="ml-1 text-[10px]">L1</span>}
                                    </span>
                                    <button
                                      type="button"
                                      aria-label="Delete quote"
                                      className={remove}
                                      onClick={() => {
                                        if (window.confirm('Delete this quote?')) save({ ...data, quotes: data.quotes.filter((x) => x.id !== q.id) });
                                      }}
                                    >
                                      <Trash2 className="h-3 w-3" />
                                    </button>
                                  </div>
                                ))}
                            </td>
                          ))}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </>
      )}
    </div>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3 px-4 py-2">
      <dt className="text-slate-500">{label}</dt>
      <dd className={`font-mono tabular-nums ${strong ? 'font-semibold text-slate-900' : 'text-slate-700'}`}>{value}</dd>
    </div>
  );
}
