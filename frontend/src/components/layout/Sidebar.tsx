import React, { useState } from 'react';
import { NavLink } from 'react-router-dom';
import {
  Activity,
  BarChart3,
  Bell,
  Bot,
  BrainCircuit,
  CandlestickChart,
  ChevronDown,
  ChevronRight,
  Cpu,
  FileSpreadsheet,
  FlaskConical,
  History,
  KeyRound,
  LayoutDashboard,
  Layers,
  ListOrdered,
  LogIn,
  ShieldAlert,
  Target,
  Trophy,
  Wallet,
  Wrench,
} from 'lucide-react';

interface NavItem {
  to: string;
  label: string;
  icon: React.ReactNode;
}

const PRIMARY_NAV: NavItem[] = [
  { to: '/', label: 'Overview', icon: <LayoutDashboard className="h-4 w-4" /> },
  { to: '/terminal', label: 'Trade Terminal', icon: <CandlestickChart className="h-4 w-4" /> },
  { to: '/marketplace', label: 'Autotrade Strategies', icon: <Target className="h-4 w-4" /> },
  { to: '/positions', label: 'Positions & Orders', icon: <Layers className="h-4 w-4" /> },
  { to: '/risk', label: 'Risk Guard (₹800)', icon: <ShieldAlert className="h-4 w-4" /> },
  { to: '/backtest', label: 'Backtest & Reports', icon: <FileSpreadsheet className="h-4 w-4" /> },
];

const MORE_NAV: NavItem[] = [
  { to: '/builder', label: 'Edit Strategy Rules', icon: <Wrench className="h-4 w-4" /> },
  { to: '/market-intelligence', label: 'Market Intelligence', icon: <BrainCircuit className="h-4 w-4" /> },
  { to: '/capital', label: 'Capital & Charges', icon: <Wallet className="h-4 w-4" /> },
  { to: '/orders', label: 'Order Book', icon: <ListOrdered className="h-4 w-4" /> },
  { to: '/history', label: 'Trade History', icon: <History className="h-4 w-4" /> },
  { to: '/analytics', label: 'Performance Analytics', icon: <BarChart3 className="h-4 w-4" /> },
  { to: '/ai-analyst', label: 'AI Trading Analyst', icon: <Bot className="h-4 w-4" /> },
  { to: '/paper-trading', label: 'Paper Trading', icon: <FlaskConical className="h-4 w-4" /> },
  { to: '/auto-selector', label: 'Auto Selector', icon: <Cpu className="h-4 w-4" /> },
  { to: '/leaderboard', label: 'Leaderboard', icon: <Trophy className="h-4 w-4" /> },
  { to: '/notifications', label: 'Notifications', icon: <Bell className="h-4 w-4" /> },
  { to: '/settings', label: 'Angel One API Setup', icon: <KeyRound className="h-4 w-4" /> },
  { to: '/system-health', label: 'System Health', icon: <Activity className="h-4 w-4" /> },
  { to: '/login', label: 'Account & Login', icon: <LogIn className="h-4 w-4" /> },
];

export const Sidebar: React.FC = () => {
  const [moreOpen, setMoreOpen] = useState(false);

  return (
    <aside className="flex h-screen w-64 shrink-0 flex-col border-r border-slate-800/80 bg-[#0b101b]">
      {/* Brand */}
      <div className="flex h-16 items-center gap-3 border-b border-slate-800/80 px-5">
        <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-cyan-500/15 font-mono text-sm font-bold text-cyan-400 ring-1 ring-cyan-500/30">
          AX
        </div>
        <div>
          <div className="text-sm font-bold tracking-tight text-slate-100">APEX NSE</div>
          <div className="text-[11px] text-slate-400">VWAP → 1-Hr Breakout</div>
        </div>
      </div>

      {/* Navigation */}
      <nav className="flex-1 overflow-y-auto px-3 py-5">
        <div className="mb-2 px-3 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
          Main Menu
        </div>
        <div className="space-y-1">
          {PRIMARY_NAV.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/'}
              className={({ isActive }) =>
                `flex items-center gap-3 rounded-lg px-3 py-2.5 text-[13px] font-medium transition ${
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
        </div>

        {/* Collapsible Advanced / Secondary Pages */}
        <div className="mt-6 border-t border-slate-800/80 pt-4">
          <button
            type="button"
            onClick={() => setMoreOpen((v) => !v)}
            className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-xs font-semibold text-slate-400 hover:bg-slate-800/50 hover:text-slate-200"
          >
            <span>More Tools & Settings</span>
            {moreOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
          </button>

          {moreOpen && (
            <div className="mt-1.5 space-y-0.5 pl-1">
              {MORE_NAV.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  className={({ isActive }) =>
                    `flex items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium transition ${
                      isActive
                        ? 'bg-cyan-500/15 text-cyan-300'
                        : 'text-slate-400 hover:bg-slate-800/50 hover:text-slate-200'
                    }`
                  }
                >
                  {item.icon}
                  <span className="truncate">{item.label}</span>
                </NavLink>
              ))}
            </div>
          )}
        </div>
      </nav>

      {/* Quick Broker Link */}
      <div className="border-t border-slate-800/80 p-3.5">
        <NavLink
          to="/settings"
          className="flex items-center justify-between rounded-lg border border-slate-800 bg-[#0f1523] px-3 py-2 text-xs text-slate-300 hover:border-slate-700"
        >
          <span>Angel One Setup</span>
          <span className="font-mono text-[10px] text-cyan-400">API →</span>
        </NavLink>
      </div>
    </aside>
  );
};
