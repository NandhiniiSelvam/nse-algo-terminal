import React, { useEffect, useState } from 'react';
import { Bell, Menu, ShieldAlert } from 'lucide-react';
import { Link } from 'react-router-dom';
import { usePlatform } from '../../context/PlatformContext';
import { ExecutionEnvironment } from '../../types/trading';
import { backendApi, isBackendConfigured } from '../../services/api';

interface TopBarProps {
  onOpenMenu?: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({ onOpenMenu }) => {
  const {
    environment,
    requestEnvironmentSwitch,
    marketIntel,
    riskState,
    triggerEmergencyShutdown,
    notifications,
  } = usePlatform();

  const [niftyQuote, setNiftyQuote] = useState<{ price: number; pct: number }>({
    price: marketIntel.niftySpot,
    pct: marketIntel.niftyChangePct,
  });
  const [sensexQuote, setSensexQuote] = useState<{ price: number; pct: number }>({
    price: 80450.25,
    pct: 0.52,
  });

  useEffect(() => {
    if (!isBackendConfigured()) return;
    let cancelled = false;
    const loadQuotes = async () => {
      try {
        const [n, s] = await Promise.all([
          backendApi.getMarketCandles('NIFTY 50', '5m', '1d'),
          backendApi.getMarketCandles('SENSEX', '5m', '1d'),
        ]);
        if (!cancelled) {
          setNiftyQuote({ price: n.latestPrice, pct: n.changePct });
          setSensexQuote({ price: s.latestPrice, pct: s.changePct });
        }
      } catch {
        // Keep last quote cleanly if backend is waking up
      }
    };
    loadQuotes();
    const timer = window.setInterval(loadQuotes, 300000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  const unreadCount = notifications.filter((n) => !n.read).length;

  const envButtons: { mode: ExecutionEnvironment; label: string; activeClass: string }[] = [
    { mode: 'DEMO', label: 'Demo', activeClass: 'bg-amber-500/20 text-amber-300 border-amber-500/40' },
    { mode: 'PAPER', label: 'Paper (Safe)', activeClass: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40' },
    { mode: 'LIVE', label: 'Live (Real)', activeClass: 'bg-rose-500/20 text-rose-300 border-rose-500/40' },
  ];

  return (
    <header className="flex h-16 shrink-0 items-center justify-between gap-3 border-b border-slate-800/70 bg-[#0f1523] px-4 lg:px-6">
      <div className="flex items-center gap-4 text-xs">
        {onOpenMenu && (
          <button
            type="button"
            onClick={onOpenMenu}
            className="rounded-lg border border-slate-800 bg-[#090d16] p-2 text-slate-300 hover:text-white lg:hidden"
            aria-label="Open navigation menu"
          >
            <Menu className="h-4 w-4" />
          </button>
        )}

        <div className="flex items-center gap-2">
          <span className="text-slate-400">NIFTY 50</span>
          <span className="font-mono text-sm font-semibold text-slate-100">
            {niftyQuote.price.toLocaleString('en-IN')}
          </span>
          <span className={`font-mono ${niftyQuote.pct >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
            {niftyQuote.pct >= 0 ? '+' : ''}
            {niftyQuote.pct}%
          </span>
        </div>

        <div className="hidden h-4 w-px bg-slate-800 sm:block" />

        <div className="hidden items-center gap-2 sm:flex">
          <span className="text-slate-400">SENSEX</span>
          <span className="font-mono text-sm font-semibold text-slate-100">
            {sensexQuote.price.toLocaleString('en-IN')}
          </span>
          <span className={`font-mono ${sensexQuote.pct >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
            {sensexQuote.pct >= 0 ? '+' : ''}
            {sensexQuote.pct}%
          </span>
        </div>
      </div>

      {/* Mode Switch + Stop All */}
      <div className="flex items-center gap-2.5">
        <div className="flex items-center rounded-lg border border-slate-800 bg-[#090d16] p-1">
          {envButtons.map((btn) => (
            <button
              key={btn.mode}
              onClick={() => requestEnvironmentSwitch(btn.mode)}
              className={`rounded-md border px-2.5 py-1 text-xs font-medium transition ${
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
          className="hidden items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-300 transition hover:bg-rose-500/25 disabled:opacity-40 sm:flex"
          title="Immediately pause all automatic trading"
        >
          <ShieldAlert className="h-3.5 w-3.5" />
          <span>Stop All</span>
        </button>

        <Link
          to="/notifications"
          className="relative rounded-lg border border-slate-800 bg-[#090d16] p-2 text-slate-300 hover:border-slate-700"
          title="Alerts"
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
