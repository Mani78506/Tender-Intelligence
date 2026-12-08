import { useState, type ComponentType, type ReactNode } from 'react';
import {
  AlarmClock,
  Award,
  Bookmark,
  Building2,
  ChevronDown,
  ChevronsLeft,
  ChevronsRight,
  Folder,
  FolderOpen,
  KeyRound,
  LogOut,
  RotateCw,
  HardHat,
  IndianRupee,
  LayoutList,
  Receipt,
  Scale,
  Send,
  ShieldCheck,
  Sparkles,
  Star,
  Store,
  X,
} from 'lucide-react';
import type { SidebarView } from '../types/tender';

interface Props {
  activeView: SidebarView;
  onSelectView: (view: SidebarView) => void;
  totalTendersCount: number;
  preferredCount: number;
  closingCount: number;
  newCount: number;
  shortlistedCount: number;
  vendorsCount: number;
  rfqCount: number;
  certificateCount: number;
  annualTurnover: string;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  /** Signed-in admin: shows the Admin folder (Sync Center). */
  isAdmin: boolean;
  /** Local server without ADMIN_PASSWORD: admin without signing in. */
  adminDevMode: boolean;
  /** Daily portals due for a sync (Sync Center badge). */
  syncDueCount: number;
  onAdminSignIn: () => void;
  onAdminSignOut: () => void;
}

type NavItem = { id: SidebarView; label: string; icon: ComponentType<{ className?: string }>; count?: number; tone?: 'live' | 'warn' | 'new' };
type NavGroup = { id: string; name: string; items: NavItem[] };

export function Sidebar({
  activeView, onSelectView, totalTendersCount, preferredCount, closingCount, newCount, shortlistedCount, vendorsCount, rfqCount,
  certificateCount, annualTurnover, mobileOpen, onCloseMobile, collapsed, onToggleCollapsed,
  isAdmin, adminDevMode, syncDueCount, onAdminSignIn, onAdminSignOut,
}: Props) {
  const [open, setOpen] = useState<Record<string, boolean>>({ tender: true, admin: true });

  const groups: NavGroup[] = [
    {
      id: 'tender', name: 'Tender Folder', items: [
        { id: 'INTELLIGENCE', label: 'All Live Tenders', icon: LayoutList, count: totalTendersCount, tone: 'live' },
        { id: 'PREFERRED_TENDERS', label: 'Preferred for PCMR', icon: Star, count: preferredCount },
        { id: 'CLOSING_TENDERS', label: 'Closing Within 7 Days', icon: AlarmClock, count: closingCount, tone: 'warn' },
        { id: 'NEW_TENDERS', label: 'New in Last 24 Hours', icon: Sparkles, count: newCount, tone: 'new' },
      ],
    },
    {
      id: 'bid', name: 'Bid Management', items: [
        { id: 'SHORTLIST', label: 'Shortlisted Bids', icon: Bookmark, count: shortlistedCount },
        { id: 'PQ_CHECK', label: 'PQ & Bid Capacity Check', icon: ShieldCheck },
        { id: 'BID_TRACKER', label: 'Submitted & EMD Tracker', icon: Receipt },
      ],
    },
    {
      id: 'rfq', name: 'RFQ & Vendor Folder', items: [
        { id: 'VENDORS', label: 'Empaneled Vendors (TS & AP)', icon: Store, count: vendorsCount },
        { id: 'RFQ_LOG', label: 'RFQ Dispatch Log', icon: Send, count: rfqCount },
        { id: 'QUOTE_COMPARISON', label: 'Quote Comparison (CS)', icon: Scale },
      ],
    },
    {
      id: 'company', name: 'Company Experience', items: [
        { id: 'CERTIFICATES', label: 'Experience Certificates', icon: Award, count: certificateCount },
        { id: 'QUANTITIES', label: 'Past Works & Peak Quantities', icon: HardHat },
        { id: 'FINANCIALS', label: 'Financials & Ongoing Works', icon: IndianRupee },
      ],
    },
    ...(isAdmin
      ? [{ id: 'admin', name: 'Admin', items: [{ id: 'SYNC_CENTER' as SidebarView, label: 'Sync Center', icon: RotateCw, count: syncDueCount, tone: 'warn' as const }] }]
      : []),
  ];

  const turnoverNum = Number(annualTurnover);
  const turnoverLabel = annualTurnover.trim() && Number.isFinite(turnoverNum) ? `₹${turnoverNum.toFixed(2)} Cr` : '₹— Cr';

  const navigate = (view: SidebarView) => {
    onSelectView(view);
    onCloseMobile();
  };

  const openFinancials = () => {
    setOpen((v) => ({ ...v, company: true }));
    navigate('FINANCIALS');
  };

  const badgeClass = (item: NavItem, active: boolean) =>
    item.tone === 'live'
      ? 'bg-emerald-500/15 text-emerald-300'
      : item.tone === 'warn' && (item.count ?? 0) > 0
        ? 'bg-amber-500/15 text-amber-300'
        : item.tone === 'new' && (item.count ?? 0) > 0
          ? 'bg-sky-500/20 text-sky-300'
        : active
          ? 'bg-slate-700 text-slate-100'
          : 'bg-slate-800/80 text-slate-400';

  /* ---------- 60px icon rail ---------- */
  const rail = (
    <div className="flex h-full flex-col bg-slate-950 text-slate-100 border-r border-slate-800/80">
      <div className="flex h-14 shrink-0 items-center justify-center border-b border-slate-800/80">
        <button
          type="button"
          onClick={onToggleCollapsed}
          aria-label="Expand sidebar"
          className="group relative grid h-8 w-8 place-items-center rounded-md bg-emerald-600 text-white hover:bg-emerald-500 transition-colors"
        >
          <Building2 className="h-4 w-4 group-hover:hidden" />
          <ChevronsRight className="hidden h-4 w-4 group-hover:block" />
          <Tip>Expand · PCMR Infrastructure</Tip>
        </button>
      </div>
      <nav aria-label="Workspace folders" className="flex-1 py-2">
        {groups.map((group, gi) => (
          <div key={group.id} className={gi > 0 ? 'mt-1.5 border-t border-slate-800/80 pt-1.5' : ''}>
            {group.items.map((item) => {
              const active = activeView === item.id;
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => navigate(item.id)}
                  aria-label={item.label}
                  aria-current={active ? 'page' : undefined}
                  className={`group relative mx-auto my-0.5 grid h-9 w-9 place-items-center rounded-md transition-colors ${
                    active ? 'bg-slate-800 text-white' : 'text-slate-400 hover:bg-slate-800/70 hover:text-white'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  {active && <span className="absolute -left-[11px] top-1.5 bottom-1.5 w-0.5 rounded-r bg-emerald-400" />}
                  {(item.tone === 'warn' || item.tone === 'new') && (item.count ?? 0) > 0 && (
                    <span className={`absolute right-1 top-1 h-1.5 w-1.5 rounded-full ${item.tone === 'new' ? 'bg-sky-400' : 'bg-amber-400'}`} />
                  )}
                  <Tip>
                    <span className="text-slate-400">{group.name} /</span> {item.label}
                    {item.count !== undefined && <span className="ml-1.5 font-mono text-emerald-300">{item.count.toLocaleString('en-IN')}</span>}
                  </Tip>
                </button>
              );
            })}
          </div>
        ))}
      </nav>
      {!adminDevMode && (
        <button
          type="button"
          onClick={isAdmin ? onAdminSignOut : onAdminSignIn}
          aria-label={isAdmin ? 'Sign out of admin' : 'Admin sign in'}
          className="group relative mx-auto mb-1.5 grid h-8 w-8 place-items-center rounded-md text-slate-500 hover:bg-slate-800/70 hover:text-white"
        >
          {isAdmin ? <LogOut className="h-3.5 w-3.5" /> : <KeyRound className="h-3.5 w-3.5" />}
          <Tip>{isAdmin ? 'Signed in as admin · Sign out' : 'Admin sign in'}</Tip>
        </button>
      )}
      <button
        type="button"
        onClick={openFinancials}
        aria-label="Open Financials & Ongoing Works"
        className="group relative mx-auto mb-3 grid h-9 w-9 place-items-center rounded-md border border-slate-800 font-mono text-[9px] font-semibold text-slate-400 hover:border-emerald-600 hover:text-emerald-300"
      >
        NIC
        <Tip>NIC 4540 · {turnoverLabel} · CIN: U45400TG2007PTC055154</Tip>
      </button>
    </div>
  );

  /* ---------- Full drawer ---------- */
  const full = (mobile: boolean) => (
    <div className="flex h-full flex-col bg-slate-950 text-slate-100 border-r border-slate-800/80">
      <div className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-slate-800/80 pl-3.5 pr-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-emerald-600">
            <Building2 className="h-4 w-4" />
          </span>
          <div className="min-w-0 leading-tight">
            <div className="truncate text-[13px] font-semibold tracking-tight text-white">PCMR Infrastructure</div>
            <div className="truncate text-[10.5px] text-slate-500">Tender Intelligence · Hyderabad</div>
          </div>
        </div>
        <button
          type="button"
          onClick={mobile ? onCloseMobile : onToggleCollapsed}
          aria-label={mobile ? 'Close sidebar' : 'Collapse sidebar'}
          title={mobile ? 'Close' : 'Collapse sidebar'}
          className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-slate-500 hover:bg-slate-800 hover:text-white transition-colors"
        >
          {mobile ? <X className="h-4 w-4" /> : <ChevronsLeft className="h-4 w-4" />}
        </button>
      </div>

      <nav aria-label="Workspace folders" className="flex-1 overflow-y-auto px-2 py-2.5 space-y-0.5 [scrollbar-width:thin]">
        {groups.map((group) => {
          const isOpen = !!open[group.id];
          const FolderIcon = isOpen ? FolderOpen : Folder;
          const hasActive = group.items.some((i) => i.id === activeView);
          return (
            <div key={group.id}>
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => setOpen((v) => ({ ...v, [group.id]: !v[group.id] }))}
                className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-[12px] font-semibold text-slate-300 hover:bg-slate-900 hover:text-white transition-colors"
              >
                <FolderIcon className={`h-3.5 w-3.5 shrink-0 ${hasActive ? 'text-emerald-400' : 'text-slate-500'}`} />
                <span className="flex-1 truncate text-left">{group.name}</span>
                <ChevronDown className={`h-3.5 w-3.5 text-slate-600 transition-transform duration-200 ${isOpen ? '' : '-rotate-90'}`} />
              </button>
              <div className={`grid transition-[grid-template-rows] duration-200 ease-out ${isOpen ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'}`}>
                <div className="overflow-hidden" inert={!isOpen}>
                  <div className="ml-[15px] mb-1 border-l border-slate-800 pl-1.5 pt-0.5 space-y-px">
                    {group.items.map((item) => {
                      const active = activeView === item.id;
                      const Icon = item.icon;
                      return (
                        <button
                          type="button"
                          key={item.id}
                          onClick={() => navigate(item.id)}
                          aria-current={active ? 'page' : undefined}
                          className={`relative flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[12px] transition-colors ${
                            active ? 'bg-slate-800/90 font-medium text-white' : 'text-slate-400 hover:bg-slate-900 hover:text-slate-100'
                          }`}
                        >
                          {active && <span className="absolute -left-[7px] top-1.5 bottom-1.5 w-0.5 rounded-r bg-emerald-400" />}
                          <Icon className={`h-3.5 w-3.5 shrink-0 ${active ? 'text-emerald-400' : 'text-slate-500'}`} />
                          <span className="flex-1 truncate">{item.label}</span>
                          {item.count !== undefined && (
                            <span className={`rounded px-1.5 py-px font-mono text-[10px] tabular-nums ${badgeClass(item, active)}`}>
                              {item.count.toLocaleString('en-IN')}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </nav>

      {!adminDevMode && (
        <div className="mx-2 mb-1.5 flex items-center justify-between gap-2 px-2 text-[11px]">
          {isAdmin ? (
            <>
              <span className="inline-flex items-center gap-1.5 text-slate-300">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" /> Admin
              </span>
              <button type="button" onClick={onAdminSignOut} className="inline-flex items-center gap-1 text-slate-500 hover:text-white">
                <LogOut className="h-3 w-3" /> Sign out
              </button>
            </>
          ) : (
            <button type="button" onClick={onAdminSignIn} className="inline-flex items-center gap-1.5 text-slate-500 hover:text-white">
              <KeyRound className="h-3 w-3" /> Admin sign in
            </button>
          )}
        </div>
      )}
      <button
        type="button"
        onClick={openFinancials}
        title="Open Financials & Ongoing Works"
        className={`mx-2 mb-2 rounded-md border px-2.5 py-2 text-left transition-colors ${
          activeView === 'FINANCIALS' ? 'border-emerald-700/70 bg-emerald-950/30' : 'border-slate-800 bg-slate-900/60 hover:border-slate-700'
        }`}
      >
        <div className="flex items-center gap-1.5 font-mono text-[10.5px] tabular-nums text-slate-300">
          <span>NIC 4540</span>
          <span className="text-slate-600">|</span>
          <span className="text-emerald-400">{turnoverLabel}</span>
        </div>
        <div className="mt-0.5 truncate font-mono text-[9.5px] text-slate-500">CIN: U45400TG2007PTC055154</div>
      </button>
    </div>
  );

  return (
    <>
      <aside
        className={`hidden lg:block shrink-0 h-screen sticky top-0 z-40 transition-[width] duration-200 ease-out ${collapsed ? 'w-[60px]' : 'w-64'}`}
      >
        {collapsed ? rail : full(false)}
      </aside>
      <div className={`fixed inset-0 z-50 lg:hidden ${mobileOpen ? '' : 'pointer-events-none'}`} inert={!mobileOpen}>
        <button
          type="button"
          aria-label="Close sidebar"
          className={`absolute inset-0 bg-slate-950/60 transition-opacity duration-200 ${mobileOpen ? 'opacity-100' : 'opacity-0'}`}
          onClick={onCloseMobile}
        />
        <aside
          className={`relative h-full w-72 max-w-[85vw] shadow-2xl transition-transform duration-200 ease-out ${mobileOpen ? 'translate-x-0' : '-translate-x-full'}`}
        >
          {full(true)}
        </aside>
      </div>
    </>
  );
}

function Tip({ children }: { children: ReactNode }) {
  return (
    <span
      role="tooltip"
      className="pointer-events-none absolute left-full top-1/2 z-50 ml-3 -translate-y-1/2 whitespace-nowrap rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] font-medium text-slate-100 opacity-0 shadow-lg transition-opacity duration-100 group-hover:opacity-100 group-focus-visible:opacity-100"
    >
      {children}
    </span>
  );
}
