import {
  Bookmark,
  Building2,
  ClipboardList,
  LayoutDashboard,
  MapPin,
  Send,
  X,
} from 'lucide-react';
import type { SidebarView } from '../types/tender';

interface SidebarProps {
  activeView: SidebarView;
  onSelectView: (view: SidebarView) => void;
  totalTendersCount: number;
  shortlistedCount: number;
  vendorsCount: number;
  rfqCount: number;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

export function Sidebar({
  activeView,
  onSelectView,
  totalTendersCount,
  shortlistedCount,
  vendorsCount,
  rfqCount,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const navItems: Array<{
    id: SidebarView;
    label: string;
    count: number;
    icon: typeof LayoutDashboard;
  }> = [
    {
      id: 'INTELLIGENCE',
      label: 'Tender Intelligence',
      count: totalTendersCount,
      icon: LayoutDashboard,
    },
    {
      id: 'SHORTLIST',
      label: 'Shortlisted Bids',
      count: shortlistedCount,
      icon: Bookmark,
    },
    {
      id: 'VENDORS',
      label: 'Empaneled Vendors',
      count: vendorsCount,
      icon: Building2,
    },
    {
      id: 'RFQ_LOG',
      label: 'RFQ Dispatch Log',
      count: rfqCount,
      icon: Send,
    },
  ];

  const handleNavClick = (view: SidebarView) => {
    onSelectView(view);
    onCloseMobile();
  };

  const sidebarContent = (
    <div className="flex h-full flex-col bg-slate-900 text-slate-100 select-none">
      {/* Brand Header */}
      <div className="flex items-center justify-between px-5 py-5 border-b border-slate-800/90">
        <div className="flex items-center gap-3 min-w-0">
          {/* Custom Architectural Geometric Monogram for PCMR */}
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-emerald-500 to-emerald-700 text-white shadow-xs">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              className="h-5 w-5"
              aria-hidden="true"
            >
              <path
                d="M4 19V7.5L12 4L20 7.5V19"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path
                d="M9 19V11.5H15V19"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path
                d="M3 19H21"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              />
            </svg>
          </div>
          <div className="min-w-0">
            <div className="text-sm font-bold tracking-tight text-white truncate">
              PCMR Infrastructure
            </div>
            <div className="text-[11px] text-slate-400 truncate">
              Private Limited · Hyderabad
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close navigation menu"
          className="lg:hidden rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white transition-colors"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Navigation Links */}
      <nav
        className="flex-1 px-3 py-5 space-y-1 overflow-y-auto"
        aria-label="Workspace navigation"
      >
        <div className="px-3 pb-2 text-[11px] font-medium text-slate-400">
          Bidding Desk
        </div>
        {navItems.map((item) => {
          const Icon = item.icon;
          const isActive = activeView === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleNavClick(item.id)}
              className={`w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 ${
                isActive
                  ? 'bg-slate-800 text-white shadow-xs'
                  : 'text-slate-300 hover:bg-slate-800/60 hover:text-white'
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <Icon
                  className={`h-4 w-4 shrink-0 ${
                    isActive ? 'text-emerald-400' : 'text-slate-400'
                  }`}
                />
                <span className="truncate">{item.label}</span>
              </span>
              <span
                className={`font-mono text-xs tabular-nums ${
                  isActive ? 'text-emerald-400 font-semibold' : 'text-slate-400'
                }`}
              >
                {item.count}
              </span>
            </button>
          );
        })}

        {/* Operating Footprint Summary */}
        <div className="pt-6 px-3">
          <div className="text-[11px] font-medium text-slate-400 mb-3">
            Regional Execution Hubs
          </div>
          <div className="space-y-3 text-xs text-slate-300">
            <div className="flex items-start gap-2.5">
              <MapPin className="h-3.5 w-3.5 text-emerald-400 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold text-slate-100">Hyderabad HQ</div>
                <div className="text-[11px] text-slate-400 leading-relaxed">
                  HMDA · GHMC · HMWSSB · TS R&amp;B · Irrigation
                </div>
              </div>
            </div>
            <div className="flex items-start gap-2.5">
              <MapPin className="h-3.5 w-3.5 text-sky-400 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold text-slate-100">Visakhapatnam Hub</div>
                <div className="text-[11px] text-slate-400 leading-relaxed">
                  VPA Port · GVMC · APUIAML · BARC · MES
                </div>
              </div>
            </div>
          </div>
        </div>
      </nav>

      {/* Company PQ Profile Footer */}
      <div className="p-4 border-t border-slate-800 bg-slate-950/60 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-2 text-xs font-semibold text-slate-200">
            <ClipboardList className="h-3.5 w-3.5 text-indigo-400 shrink-0" />
            <span>PQ Qualification Profile</span>
          </span>
          <span className="font-mono text-[10px] text-slate-400">NIC 4540</span>
        </div>

        {/* Turnover vs Direct PQ Visual Scale */}
        <div>
          <div className="flex items-center justify-between text-[11px] mb-1">
            <span className="text-slate-400">Annual Turnover</span>
            <span className="font-mono font-semibold text-emerald-400 tabular-nums">
              ₹28.10 Cr
            </span>
          </div>
          <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden flex">
            <div
              className="h-full bg-emerald-500"
              style={{ width: '42%' }}
              title="Direct Eligible: ₹0.50–₹25 Cr"
            />
            <div
              className="h-full bg-amber-500/80"
              style={{ width: '58%' }}
              title="JV Band: ₹25–₹60 Cr"
            />
          </div>
          <div className="flex items-center justify-between text-[10px] text-slate-400 font-mono mt-1 tabular-nums">
            <span>Direct ≤₹25 Cr</span>
            <span>JV ≤₹60 Cr</span>
          </div>
        </div>

        <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between text-[11px]">
          <span className="text-slate-400">CIN</span>
          <span className="font-mono text-slate-300 tabular-nums">
            U45400TG2007PTC055154
          </span>
        </div>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop Fixed Sidebar */}
      <aside className="hidden lg:block lg:w-64 lg:shrink-0 lg:sticky lg:top-0 lg:h-screen border-r border-slate-800">
        {sidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/60 backdrop-blur-[1px]"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-72 max-w-[85vw] h-full shadow-2xl">
            {sidebarContent}
          </aside>
        </div>
      )}
    </>
  );
}
