import React from 'react';
import { Bell, ShieldAlert } from 'lucide-react';
import { Link } from 'react-router-dom';
import { usePlatform } from '../../context/PlatformContext';
import { ExecutionEnvironment } from '../../types/trading';

export const TopBar: React.FC = () => {
  const {
    environment,
    requestEnvironmentSwitch,
    marketIntel,
    riskState,
    triggerEmergencyShutdown,
    notifications,
  } = usePlatform();

  const unreadCount = notifications.filter((n) => !n.read).length;

  const envButtons: { mode: ExecutionEnvironment; label: string; activeClass: string }[] = [
    { mode: 'DEMO', label: 'Demo', activeClass: 'bg-amber-500/20 text-amber-300 border-amber-500/40' },
    { mode: 'PAPER', label: 'Paper', activeClass: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40' },
    { mode: 'LIVE', label: 'Live', activeClass: 'bg-rose-500/20 text-rose-300 border-rose-500/40' },
  ];

  return (
    <header className="flex h-16 shrink-0 items-center justify-between gap-4 border-b border-slate-800/80 bg-[#0f1523] px-6">
      {/* Clean Market Ticker */}
      <div className="flex items-center gap-6 text-xs">
        <div className="flex items-center gap-2">
          <span className="text-slate-400">NIFTY 50</span>
          <span className="font-mono text-sm font-semibold text-slate-100">
            {marketIntel.niftySpot.toLocaleString('en-IN')}
          </span>
          <span className="font-mono text-emerald-400">+{marketIntel.niftyChangePct}%</span>
        </div>
        <div className="hidden h-4 w-px bg-slate-800 sm:block" />
        <div className="hidden items-center gap-2 sm:flex">
          <span className="text-slate-400">BANKNIFTY</span>
          <span className="font-mono text-sm font-semibold text-slate-100">
            {marketIntel.bankNiftySpot.toLocaleString('en-IN')}
          </span>
          <span className="font-mono text-emerald-400">+{marketIntel.bankNiftyChangePct}%</span>
        </div>
      </div>

      {/* Mode Switch + Emergency Stop */}
      <div className="flex items-center gap-3">
        <div className="flex items-center rounded-lg border border-slate-800 bg-[#090d16] p-1">
          {envButtons.map((btn) => (
            <button
              key={btn.mode}
              onClick={() => requestEnvironmentSwitch(btn.mode)}
              className={`rounded-md border px-3 py-1 text-xs font-medium transition ${
                environment === btn.mode
                  ? btn.activeClass
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              {btn.label}
            </button>
          ))}
        </div>

        <button
          onClick={() => triggerEmergencyShutdown('Manual Emergency Stop pressed by user')}
          disabled={riskState.emergencyShutdownActive}
          className="flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3.5 py-2 text-xs font-semibold text-rose-300 transition hover:bg-rose-500/25 disabled:opacity-40"
          title="Immediately stop all new trades"
        >
          <ShieldAlert className="h-4 w-4" />
          <span>Emergency Stop</span>
        </button>

        <Link
          to="/notifications"
          className="relative rounded-lg border border-slate-800 bg-[#090d16] p-2 text-slate-300 hover:border-slate-700"
          title="Notifications"
        >
          <Bell className="h-4 w-4" />
          {unreadCount > 0 && (
            <span className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full bg-rose-500 font-mono text-[10px] font-bold text-white">
              {unreadCount}
            </span>
          )}
        </Link>
      </div>
    </header>
  );
};
