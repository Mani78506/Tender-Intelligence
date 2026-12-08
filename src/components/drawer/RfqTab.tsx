import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Copy, Mail, MessageCircle, Send } from 'lucide-react';
import type { RfqDispatchRecord, Tender, TenderAIAnalysis, Vendor } from '../../types/tender';
import { cleanTenderText, formatDateShort, formatTenderAmount } from '../../utils/formatters';

type Hub = 'Telangana' | 'Andhra Pradesh' | 'BOTH';

const HUBS: Array<{ id: Hub; label: string }> = [
  { id: 'Telangana', label: 'Hyderabad · TS' },
  { id: 'Andhra Pradesh', label: 'Visakhapatnam · AP' },
  { id: 'BOTH', label: 'Both' },
];

interface Props {
  tender: Tender;
  vendors: Vendor[];
  analysis: TenderAIAnalysis | null;
  onRfqDispatched: (record: RfqDispatchRecord) => void;
  onViewRfqLog: () => void;
  onNotify: (message: string, tone?: 'success' | 'info') => void;
  onMatchedCount: (count: number) => void;
}

export function RfqTab({ tender, vendors, analysis, onRfqDispatched, onViewRfqLog, onNotify, onMatchedCount }: Props) {
  const hubFor = (state: string): Hub => (state === 'Telangana' || state === 'Andhra Pradesh' ? state : 'BOTH');
  const [hub, setHub] = useState<Hub>(hubFor(tender.locationState));
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [channel, setChannel] = useState<'whatsapp' | 'email' | 'both'>('both');
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastDispatch, setLastDispatch] = useState<RfqDispatchRecord | null>(null);

  useEffect(() => {
    setHub(hubFor(tender.locationState));
    setLastDispatch(null);
    setError(null);
  }, [tender.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const district = tender.district.toLowerCase();
  const matched = useMemo(() => {
    const base = hub === 'BOTH' ? vendors : vendors.filter((v) => v.state === hub);
    return [...base].sort((a, b) => {
      const d = Number(b.district.toLowerCase() === district) - Number(a.district.toLowerCase() === district);
      if (d) return d;
      const s = Number(b.state === tender.locationState) - Number(a.state === tender.locationState);
      if (s) return s;
      const c = Number(b.categories.includes(tender.category)) - Number(a.categories.includes(tender.category));
      if (c) return c;
      return b.rating - a.rating;
    });
  }, [vendors, hub, district, tender.locationState, tender.category]);

  useEffect(() => onMatchedCount(matched.length), [matched.length, onMatchedCount]);

  // Preselect top 3 district/category-matched vendors in the tender's state
  useEffect(() => {
    const pre = vendors
      .filter((v) => v.state === tender.locationState && (v.district.toLowerCase() === district || v.categories.includes(tender.category)))
      .sort((a, b) => b.rating - a.rating)
      .slice(0, 3)
      .map((v) => v.id);
    setSelectedIds(new Set(pre));
  }, [tender.id, vendors.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // Draft the inquiry automatically
  useEffect(() => {
    const items =
      analysis && analysis.bulkMaterials.length > 0
        ? analysis.bulkMaterials.map((m) => `• ${m.material} (${m.standardCode}) — Est. ${m.estimatedQuantity}`).join('\n')
        : tender.keyMaterials.map((m) => `• ${m}`).join('\n') || '• As per BOQ (to be shared)';
    const districtName = cleanTenderText(tender.district);
    const site = districtName || tender.locationState;
    const place = [districtName, tender.locationState].filter(Boolean).join(', ');
    setMessage(
      `Pre-Bid Rate Inquiry — PCMR Infrastructure Pvt Ltd (CIN: U45400TG2007PTC055154)\n\n` +
        `Tender Ref: ${tender.tenderNumber}\n` +
        `Authority: ${cleanTenderText(tender.authority)} (${place})\n` +
        `Est. Value: ${formatTenderAmount(tender.estimatedValueCr)} | Bid Closing: ${formatDateShort(tender.closingDate)}\n\n` +
        `Please share your best landed quotation (GST extra, FOR ${site} site) within 48 hours for:\n` +
        `${items}\n\n` +
        `Regards,\nProcurement & Bidding Desk, PCMR Infrastructure Pvt Ltd`
    );
  }, [tender, analysis]);

  const toggle = (id: string) =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const allSelected = matched.length > 0 && matched.every((v) => selectedIds.has(v.id));

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(message);
      onNotify('RFQ message copied to clipboard.');
    } catch {
      onNotify('Copy unavailable in this browser context.', 'info');
    }
  };

  const handleDispatch = async () => {
    if (selectedIds.size === 0) {
      setError('Select at least one empaneled vendor.');
      return;
    }
    setSending(true);
    setError(null);
    try {
      const response = await fetch('/api/rfq/dispatch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tenderId: tender.id, vendorIds: Array.from(selectedIds), channel, message }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not dispatch pre-bid RFQ.');
      setLastDispatch(data.record);
      onRfqDispatched(data.record);
      onNotify(`RFQ ${data.record.id} logged for ${data.record.vendors.length} vendor(s).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to dispatch RFQ.');
    } finally {
      setSending(false);
    }
  };

  const waLink = (phone: string) => `https://wa.me/${phone.replace(/\D/g, '')}?text=${encodeURIComponent(message)}`;
  const mailLink = (email: string) =>
    `mailto:${email}?subject=${encodeURIComponent(`Pre-Bid RFQ — ${tender.tenderNumber}`)}&body=${encodeURIComponent(message)}`;

  return (
    <div className="space-y-4">
      {lastDispatch && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-[12px] text-emerald-900">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
            <span>
              <strong>{lastDispatch.id}</strong> logged via <span className="uppercase">{lastDispatch.channel}</span> to {lastDispatch.vendors.length} vendor(s).
            </span>
          </div>
          <button type="button" onClick={onViewRfqLog} className="shrink-0 rounded bg-emerald-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-800">
            View log
          </button>
        </div>
      )}

      <section className="overflow-hidden rounded-lg border border-slate-200 bg-white">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-2.5">
          <div>
            <h3 className="text-[12px] font-semibold text-slate-900">Empaneled suppliers</h3>
            <p className="text-[10.5px] text-slate-500">
              Site: {[cleanTenderText(tender.district), tender.locationState].filter(Boolean).join(', ')}
            </p>
          </div>
          <div role="radiogroup" aria-label="Vendor hub" className="flex items-center rounded-md border border-slate-200 bg-slate-50 p-0.5">
            {HUBS.map((h) => (
              <button
                key={h.id}
                type="button"
                role="radio"
                aria-checked={hub === h.id}
                onClick={() => setHub(h.id)}
                className={`h-6 rounded px-2 text-[11px] font-medium whitespace-nowrap ${
                  hub === h.id ? 'bg-white text-slate-900 ring-1 ring-slate-200' : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                {h.label}
              </button>
            ))}
          </div>
        </header>
        <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50/70 px-4 py-1.5 text-[11px]">
          <span className="text-slate-600">
            Selected <span className="font-mono font-semibold tabular-nums text-slate-900">{selectedIds.size}</span> / {matched.length}
          </span>
          <button
            type="button"
            onClick={() => setSelectedIds(allSelected ? new Set() : new Set(matched.map((v) => v.id)))}
            className="font-medium text-indigo-600 hover:text-indigo-800"
          >
            {allSelected ? 'Deselect all' : 'Select all'}
          </button>
        </div>
        <div className="max-h-72 divide-y divide-slate-100 overflow-y-auto">
          {matched.length === 0 && <div className="px-4 py-4 text-[12px] text-slate-500">No empaneled vendors in this hub.</div>}
          {matched.map((v) => {
            const checked = selectedIds.has(v.id);
            const exact = v.district.toLowerCase() === district;
            return (
              <div key={v.id} className={`flex items-start gap-3 px-4 py-2 ${checked ? 'bg-indigo-50/40' : 'hover:bg-slate-50'}`}>
                <input
                  id={`v-${v.id}`}
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggle(v.id)}
                  className="mt-1 h-3.5 w-3.5 shrink-0 rounded border-slate-300 accent-indigo-600"
                />
                <label htmlFor={`v-${v.id}`} className="min-w-0 flex-1 cursor-pointer">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-[12px] font-semibold text-slate-900">{v.name}</span>
                    {v.empanelmentTier === 'Tier-1 Preferred' && (
                      <span className="shrink-0 rounded bg-slate-900 px-1 py-px text-[9px] font-bold uppercase tracking-wide text-white">Tier-1</span>
                    )}
                  </div>
                  <div className="truncate text-[11px] text-slate-500">{v.specialties.join(' · ')}</div>
                  <div className="mt-0.5 flex flex-wrap gap-x-2 font-mono text-[10.5px] text-slate-400">
                    <span className={exact ? 'font-semibold text-emerald-700' : ''}>
                      {v.district}
                      {exact ? ' ✓' : ''}
                    </span>
                    <span>★ {v.rating.toFixed(1)}</span>
                    <span>{v.avgLeadTimeDays}d lead</span>
                    <span>{v.contactPerson}</span>
                  </div>
                </label>
                <div className="flex shrink-0 items-center gap-0.5">
                  <a
                    href={waLink(v.phone)}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={`WhatsApp ${v.phone}`}
                    aria-label={`WhatsApp ${v.name}`}
                    className="grid h-6 w-6 place-items-center rounded text-emerald-600 hover:bg-emerald-50"
                  >
                    <MessageCircle className="h-3.5 w-3.5" />
                  </a>
                  <a
                    href={mailLink(v.email)}
                    title={v.email}
                    aria-label={`Email ${v.name}`}
                    className="grid h-6 w-6 place-items-center rounded text-slate-500 hover:bg-slate-100"
                  >
                    <Mail className="h-3.5 w-3.5" />
                  </a>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <section className="rounded-lg border border-slate-200 bg-white">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-2.5">
          <h3 className="text-[12px] font-semibold text-slate-900">Material inquiry</h3>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="inline-flex h-6 items-center gap-1 rounded px-2 text-[11px] font-medium text-slate-600 ring-1 ring-inset ring-slate-200 hover:bg-slate-50"
            >
              <Copy className="h-3 w-3" /> Copy
            </button>
            <div className="flex items-center rounded-md border border-slate-200 bg-slate-50 p-0.5">
              {(
                [
                  ['both', 'WhatsApp + Email'],
                  ['whatsapp', 'WhatsApp'],
                  ['email', 'Email'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setChannel(id)}
                  className={`h-6 rounded px-2 text-[11px] font-medium whitespace-nowrap ${
                    channel === id ? 'bg-white text-slate-900 ring-1 ring-slate-200' : 'text-slate-500 hover:text-slate-900'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </header>
        <div className="space-y-2.5 px-4 py-3">
          <textarea
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            rows={8}
            aria-label="Pre-bid rate inquiry message"
            className="w-full rounded-md border border-slate-200 bg-slate-50/70 p-2.5 font-mono text-[11.5px] leading-relaxed text-slate-800 focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/15"
          />
          {error && <div className="rounded bg-red-50 px-3 py-1.5 text-[11.5px] font-medium text-red-700">{error}</div>}
          <div className="flex items-center justify-between gap-3">
            <span className="text-[10.5px] text-slate-400">Logs to the RFQ Dispatch Log. Use the per-vendor icons to send directly.</span>
            <button
              type="button"
              onClick={() => void handleDispatch()}
              disabled={sending || selectedIds.size === 0}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md bg-emerald-600 px-3 text-[12px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              {sending ? 'Dispatching…' : `Dispatch RFQ (${selectedIds.size})`}
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
