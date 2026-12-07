import { useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Cpu, FileText, Image as ImageIcon, Loader2, RotateCcw, Sparkles, Trash2, UploadCloud } from 'lucide-react';
import type { DocRecord } from './CompanyWorkspace';
import { DOC_TYPE_LABEL } from '../types/documents';
import { openStoredFile } from '../utils/fileStore';

interface Props {
  title: string;
  subtitle: string;
  documents: DocRecord[];
  onUpload: (files: File[]) => void;
  onRetry: (doc: DocRecord) => void;
  onRemove: (doc: DocRecord) => void;
}

const ACCEPT = 'application/pdf,image/png,image/jpeg,image/webp';

export function DocumentUploader({ title, subtitle, documents, onUpload, onRetry, onRemove }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const processing = documents.filter((d) => d.status === 'processing').length;

  const take = (list: FileList | null) => {
    if (list?.length) onUpload(Array.from(list));
  };

  return (
    <section className="overflow-hidden rounded-lg border border-slate-200 bg-white">
      <header className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-2.5">
        <div className="flex items-center gap-2">
          <Sparkles className="h-3.5 w-3.5 text-indigo-500" />
          <h2 className="text-[12.5px] font-semibold text-slate-900">{title}</h2>
        </div>
        {processing > 0 && (
          <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-indigo-600">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Reading {processing} document{processing > 1 ? 's' : ''}…
          </span>
        )}
      </header>

      <div className="p-4">
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            take(e.dataTransfer.files);
          }}
          className={`flex w-full flex-col items-center justify-center gap-1.5 rounded-lg border-2 border-dashed px-4 py-6 text-center transition-colors ${
            drag ? 'border-indigo-400 bg-indigo-50/70' : 'border-slate-200 bg-slate-50/60 hover:border-slate-300 hover:bg-slate-50'
          }`}
        >
          <UploadCloud className={`h-7 w-7 ${drag ? 'text-indigo-500' : 'text-slate-400'}`} />
          <span className="text-[13px] font-semibold text-slate-800">Drop documents here or click to upload</span>
          <span className="max-w-lg text-[11.5px] leading-snug text-slate-500">{subtitle}</span>
          <span className="mt-1 text-[10.5px] text-slate-400">PDF, JPG, PNG · up to 12 MB each · multiple files allowed</span>
        </button>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={ACCEPT}
          className="sr-only"
          onChange={(e) => {
            take(e.target.files);
            e.target.value = '';
          }}
        />
      </div>

      {documents.length > 0 && (
        <ul className="divide-y divide-slate-100 border-t border-slate-100">
          {documents.map((d) => {
            const isImg = d.mimeType.startsWith('image/');
            const Icon = isImg ? ImageIcon : FileText;
            return (
              <li key={d.id} className="flex items-start gap-3 px-4 py-2.5">
                <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-md border border-slate-200 bg-slate-50 text-slate-500">
                  <Icon className="h-4 w-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <button
                      type="button"
                      onClick={() => void openStoredFile(d.id)}
                      className="truncate text-[12.5px] font-medium text-slate-900 hover:text-indigo-700 hover:underline"
                      title="Open document"
                    >
                      {d.fileName}
                    </button>
                    {d.docType && (
                      <span className="rounded bg-slate-100 px-1.5 py-px text-[10.5px] font-medium text-slate-600">{DOC_TYPE_LABEL[d.docType]}</span>
                    )}
                    {d.engine && (
                      <span
                        title={d.engine === 'gemini' ? 'Read by Gemini AI (works on scans)' : 'Read from the PDF text layer (no AI)'}
                        className="inline-flex items-center gap-0.5 text-[10px] text-slate-400"
                      >
                        {d.engine === 'gemini' ? <Sparkles className="h-2.5 w-2.5" /> : <Cpu className="h-2.5 w-2.5" />}
                        {d.engine === 'gemini' ? 'AI' : 'PDF text'}
                      </span>
                    )}
                  </div>

                  {d.status === 'processing' && (
                    <div className="mt-1 flex items-center gap-1.5 text-[11.5px] text-indigo-600">
                      <Loader2 className="h-3 w-3 animate-spin" /> Extracting client, value, year, quantities and turnover…
                    </div>
                  )}
                  {d.status === 'done' && (
                    <div className="mt-0.5 space-y-0.5 text-[11.5px] text-slate-600">
                      <div className="flex items-start gap-1.5">
                        <CheckCircle2 className="mt-0.5 h-3 w-3 shrink-0 text-emerald-600" />
                        <span>{d.outcome || d.summary}</span>
                      </div>
                      {d.warnings && d.warnings.length > 0 && (
                        <div className="flex items-start gap-1.5 text-amber-700">
                          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                          <span>{d.warnings.join(' · ')}</span>
                        </div>
                      )}
                    </div>
                  )}
                  {d.status === 'error' && (
                    <div className="mt-0.5 flex items-start gap-1.5 text-[11.5px] text-red-700">
                      <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                      <span>{d.error}</span>
                    </div>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  {d.status === 'error' && d.errorCode !== 'UNSUPPORTED' && d.errorCode !== 'TOO_LARGE' && (
                    <button
                      type="button"
                      onClick={() => onRetry(d)}
                      className="inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11px] font-medium text-slate-600 hover:bg-slate-100"
                    >
                      <RotateCcw className="h-3 w-3" /> Retry
                    </button>
                  )}
                  {confirmId === d.id ? (
                    <span className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmId(null);
                          onRemove(d);
                        }}
                        className="h-6 rounded bg-red-600 px-2 text-[11px] font-semibold text-white hover:bg-red-700"
                      >
                        Delete + its data
                      </button>
                      <button type="button" onClick={() => setConfirmId(null)} className="h-6 rounded px-1.5 text-[11px] text-slate-500 hover:bg-slate-100">
                        Cancel
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={d.status === 'processing'}
                      aria-label={`Delete ${d.fileName}`}
                      onClick={() => setConfirmId(d.id)}
                      className="grid h-6 w-6 place-items-center rounded text-slate-400 hover:bg-red-50 hover:text-red-600 disabled:opacity-30"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
