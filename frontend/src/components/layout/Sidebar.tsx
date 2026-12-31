import React from 'react';
import { NavLink } from 'react-router-dom';
import {
  CandlestickChart,
  FileSpreadsheet,
  LayoutDashboard,
  Settings,
  ShieldCheck,
  Target,
  X,
} from 'lucide-react';
import { usePlatform } from '../../context/PlatformContext';

interface NavItem {
  to: string;
  label: string;
  icon: React.ReactNode;
}

const NAV_ITEMS: NavItem[] = [
  { to: '/', label: 'Home', icon: <LayoutDashboard className="h-4 w-4" /> },
  { to: '/nifty', label: 'NIFTY 50', icon: <CandlestickChart className="h-4 w-4" /> },
  { to: '/sensex', label: 'SENSEX', icon: <CandlestickChart className="h-4 w-4" /> },
  { to: '/marketplace', label: 'Strategies', icon: <Target className="h-4 w-4" /> },
  { to: '/backtest', label: 'Backtest', icon: <FileSpreadsheet className="h-4 w-4" /> },
  { to: '/settings', label: 'Settings', icon: <Settings className="h-4 w-4" /> },
];

interface SidebarProps {
  mobileOpen?: boolean;
  onClose?: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({ mobileOpen = false, onClose }) => {
  const { riskState } = usePlatform();

  const content = (
    <aside className="flex h-full w-60 flex-col border-r border-slate-800/70 bg-[#0b101b]">
      {/* Brand */}
      <div className="flex h-16 items-center justify-between border-b border-slate-800/70 px-5">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-cyan-500/15 font-mono text-sm font-bold text-cyan-400 ring-1 ring-cyan-500/30">
            AX
          </div>
          <div>
            <div className="text-sm font-bold tracking-tight text-slate-100">APEX Trade</div>
            <div className="text-[11px] text-slate-400">NIFTY &amp; SENSEX Bot</div>
          </div>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white lg:hidden"
            aria-label="Close menu"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* 5 Clean Tabs */}
      <nav className="flex-1 space-y-1.5 px-3 py-6">
        {NAV_ITEMS.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.to === '/'}
            onClick={onClose}
            className={({ isActive }) =>
              `flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm font-medium transition ${
                isActive
                  ? 'bg-cyan-500/15 text-cyan-300 ring-1 ring-cyan-500/30'
                  : 'text-slate-300 hover:bg-slate-800/60 hover:text-white'
              }`
            }
          >
            {item.icon}
            <span>{item.label}</span>
          </NavLink>
        ))}
      </nav>

      {/* Clean Safety Status Footer */}
      <div className="border-t border-slate-800/70 p-4">
        <NavLink
          to="/risk"
          onClick={onClose}
          className="flex items-center justify-between rounded-xl border border-slate-800 bg-[#0f1523] px-3.5 py-2.5 text-xs transition hover:border-slate-700"
        >
          <div className="flex items-center gap-2 text-slate-200">
            <ShieldCheck className={`h-4 w-4 ${riskState.emergencyShutdownActive ? 'text-rose-400' : 'text-emerald-400'}`} />
            <div>
              <div className="font-medium">Safety Guard</div>
              <div className="text-[11px] text-slate-400">₹{riskState.dailyMaxLossInr} daily limit</div>
            </div>
          </div>
          <span className="text-[11px] text-cyan-400">View</span>
        </NavLink>
      </div>
    </aside>
  );

  return (
    <>
      {/* Desktop sidebar */}
      <div className="hidden h-screen shrink-0 lg:block">{content}</div>

      {/* Mobile slide-over drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div className="fixed inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
          <div className="relative z-10 h-full">{content}</div>
        </div>
      )}
    </>
  );
};
