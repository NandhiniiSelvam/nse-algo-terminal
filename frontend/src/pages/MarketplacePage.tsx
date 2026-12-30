import React from 'react';
import { Link } from 'react-router-dom';
import { Pause, Play, SlidersHorizontal } from 'lucide-react';
import { usePlatform } from '../context/PlatformContext';
import { StatusBadge } from '../components/common/StatusBadge';

export const MarketplacePage: React.FC = () => {
  const { strategies, toggleStrategyStatus, setStrategyExecutionMode } = usePlatform();

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-100">Active Strategies</h1>
          <p className="mt-1 text-sm text-slate-400">
            The bot runs <strong className="text-slate-200">VWAP Pullback</strong> first on NIFTY 50 &amp; SENSEX, and
            automatically switches to <strong className="text-slate-200">1-Hour Breakout</strong> if needed.
          </p>
        </div>
        <Link
          to="/terminal"
          className="rounded-xl border border-slate-700 bg-slate-800 px-4 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-700"
        >
          View Live Bot →
        </Link>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {strategies.map((s) => (
          <div key={s.id} className="flex flex-col justify-between rounded-2xl border border-slate-800/80 bg-[#0f1523] p-6">
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-bold text-slate-100">{s.name}</h2>
                <StatusBadge
                  label={
                    s.status === 'ACTIVE'
                      ? 'Live Ready'
                      : s.status === 'PAPER'
                        ? 'Paper Ready'
                        : s.status === 'STOPPED_BY_RISK'
                          ? 'Stopped by Risk'
                          : 'Paused'
                  }
                  variant={
                    s.status === 'ACTIVE'
                      ? 'emerald'
                      : s.status === 'PAPER'
                        ? 'cyan'
                        : s.status === 'STOPPED_BY_RISK'
                          ? 'rose'
                          : 'slate'
                  }
                />
              </div>

              <p className="mt-2 text-xs leading-relaxed text-slate-400">{s.description}</p>

              {/* Simple Summary Grid */}
              <div className="mt-4 grid grid-cols-2 gap-3 rounded-xl border border-slate-800 bg-[#090d16] p-3.5 text-xs">
                <div>
                  <span className="text-[11px] text-slate-400">Stop-Loss Rule</span>
                  <div className="mt-0.5 font-medium text-rose-300">{s.stopLossConfig}</div>
                </div>
                <div>
                  <span className="text-[11px] text-slate-400">Target Rule</span>
                  <div className="mt-0.5 font-medium text-emerald-300">{s.targetConfig}</div>
                </div>
              </div>

              {/* Plain Rules */}
              <div className="mt-4 space-y-3 text-xs">
                <div className="rounded-xl border border-slate-800/80 bg-[#0b101b] p-3.5">
                  <div className="mb-1.5 font-semibold text-slate-200">When It Enters</div>
                  <ul className="list-disc space-y-1 pl-4 text-slate-400">
                    {s.rules.entryConditions.map((c, idx) => (
                      <li key={idx}>{c}</li>
                    ))}
                  </ul>
                </div>
                <div className="rounded-xl border border-slate-800/80 bg-[#0b101b] p-3.5">
                  <div className="mb-1.5 font-semibold text-slate-200">When It Exits</div>
                  <ul className="list-disc space-y-1 pl-4 text-slate-400">
                    {s.rules.exitConditions.map((c, idx) => (
                      <li key={idx}>{c}</li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>

            {/* Clean Action Row */}
            <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-4">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={() => {
                    setStrategyExecutionMode(s.id, 'PAPER');
                    toggleStrategyStatus(s.id, 'PAPER');
                  }}
                  className="flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 text-xs font-medium text-cyan-300 hover:bg-cyan-500/20"
                >
                  <Play className="h-3.5 w-3.5" /> Paper Mode
                </button>
                <button
                  onClick={() => {
                    setStrategyExecutionMode(s.id, 'LIVE');
                    toggleStrategyStatus(s.id, 'ACTIVE');
                  }}
                  className="flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20"
                >
                  <Play className="h-3.5 w-3.5" /> Live Mode
                </button>
                <button
                  onClick={() => toggleStrategyStatus(s.id, 'PAUSED')}
                  className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-700"
                >
                  <Pause className="h-3.5 w-3.5" /> Pause
                </button>
              </div>

              <Link
                to={`/builder?edit=${s.id}`}
                className="flex items-center gap-1.5 rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
              >
                <SlidersHorizontal className="h-3.5 w-3.5" /> Rules
              </Link>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
