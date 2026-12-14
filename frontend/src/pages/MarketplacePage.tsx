import React from 'react';
import { Link } from 'react-router-dom';
import { Pause, Play, Plus, Trash2, Upload } from 'lucide-react';
import { usePlatform } from '../context/PlatformContext';
import { StatusBadge } from '../components/common/StatusBadge';

export const MarketplacePage: React.FC = () => {
  const { strategies, toggleStrategyStatus, setStrategyExecutionMode, deleteStrategy } = usePlatform();

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-slate-100">Autotrading Strategies (NIFTY 50 & SENSEX Only)</h1>
          <p className="text-xs text-slate-400">
            Configured exclusively for NIFTY 50 (NSE/NFO) & SENSEX (BSE/BFO). Runs Strategy 1 (VWAP Pullback) first
            and automatically fails over to Strategy 2 (1-Hour Breakout) if no valid trade exists.
          </p>
        </div>
        <Link
          to="/builder"
          className="flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-cyan-500"
        >
          <Plus className="h-4 w-4" /> Add / Configure Strategy
        </Link>
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        {strategies.map((s) => (
          <div key={s.id} className="flex flex-col justify-between rounded-xl border border-slate-800 bg-[#0f1523] p-5">
            <div>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-base font-bold text-slate-100">{s.name}</h2>
                    <StatusBadge
                      label={s.rulesConfigured ? 'RULES READY' : 'AWAITING USER RULES'}
                      variant={s.rulesConfigured ? 'emerald' : 'amber'}
                    />
                    <StatusBadge
                      label={s.status}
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
                  <p className="mt-1.5 text-xs leading-relaxed text-slate-400">{s.description}</p>
                </div>
              </div>

              <div className="mt-4 grid grid-cols-2 gap-2.5 rounded-lg border border-slate-800/80 bg-[#090d16] p-3 text-xs sm:grid-cols-3">
                <div>
                  <span className="text-[10px] uppercase text-slate-500">Segment</span>
                  <div className="font-mono text-slate-200">{s.segment}</div>
                </div>
                <div>
                  <span className="text-[10px] uppercase text-slate-500">Req Capital / Margin</span>
                  <div className="font-mono text-slate-200">
                    ₹{s.requiredCapitalInr.toLocaleString('en-IN')} / ₹{s.marginRequiredInr.toLocaleString('en-IN')}
                  </div>
                </div>
                <div>
                  <span className="text-[10px] uppercase text-slate-500">Risk / Trade</span>
                  <div className="font-mono text-amber-300">₹{s.riskPerTradeInr}</div>
                </div>
                <div>
                  <span className="text-[10px] uppercase text-slate-500">Stop Loss</span>
                  <div className="text-slate-300">{s.stopLossConfig}</div>
                </div>
                <div>
                  <span className="text-[10px] uppercase text-slate-500">Target</span>
                  <div className="text-slate-300">{s.targetConfig}</div>
                </div>
                <div>
                  <span className="text-[10px] uppercase text-slate-500">Instrument Policy</span>
                  <div className="truncate text-slate-300" title={s.rules.instrumentSelection}>
                    {s.rules.instrumentSelection}
                  </div>
                </div>
              </div>

              {/* Entry / Exit Rules */}
              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div className="rounded-lg border border-slate-800/80 bg-[#0b101b] p-3 text-xs">
                  <div className="mb-1 font-semibold text-slate-300">Entry Conditions</div>
                  {s.rules.entryConditions.length === 0 ? (
                    <span className="text-amber-400/90">No rules uploaded yet.</span>
                  ) : (
                    <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-slate-400">
                      {s.rules.entryConditions.map((c, idx) => (
                        <li key={idx}>{c}</li>
                      ))}
                    </ul>
                  )}
                </div>
                <div className="rounded-lg border border-slate-800/80 bg-[#0b101b] p-3 text-xs">
                  <div className="mb-1 font-semibold text-slate-300">Exit Conditions</div>
                  {s.rules.exitConditions.length === 0 ? (
                    <span className="text-amber-400/90">No rules uploaded yet.</span>
                  ) : (
                    <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-slate-400">
                      {s.rules.exitConditions.map((c, idx) => (
                        <li key={idx}>{c}</li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              {/* Performance Strip */}
              <div className="mt-3 grid grid-cols-4 gap-2 rounded-lg border border-slate-800/80 bg-[#090d16] p-2.5 font-mono text-[11px] sm:grid-cols-8">
                <div>
                  <div className="text-[10px] text-slate-500">Trades</div>
                  <div>{s.metrics.sampleSize}</div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500">Win%</div>
                  <div>{s.metrics.winRatePct}%</div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500">PF</div>
                  <div>{s.metrics.profitFactor}</div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500">Max DD</div>
                  <div className="text-rose-400">₹{s.metrics.maxDrawdownInr}</div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500">Avg Win</div>
                  <div className="text-emerald-400">₹{s.metrics.avgProfitInr}</div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500">Avg Loss</div>
                  <div className="text-rose-400">₹{s.metrics.avgLossInr}</div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500">Backtest</div>
                  <div>{s.metrics.backtestReturnPct}%</div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500">Paper P&L</div>
                  <div className="text-cyan-400">₹{s.metrics.paperPnlInr}</div>
                </div>
              </div>
            </div>

            {/* Action Bar */}
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-3">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={() => {
                    setStrategyExecutionMode(s.id, 'PAPER');
                    toggleStrategyStatus(s.id, 'PAPER');
                  }}
                  className="flex items-center gap-1 rounded border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1 text-xs font-medium text-cyan-300 hover:bg-cyan-500/20"
                >
                  <Play className="h-3 w-3" /> Run Paper
                </button>
                <button
                  onClick={() => {
                    setStrategyExecutionMode(s.id, 'LIVE');
                    toggleStrategyStatus(s.id, 'ACTIVE');
                  }}
                  className="flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20"
                >
                  <Play className="h-3 w-3" /> Activate Live
                </button>
                <button
                  onClick={() => toggleStrategyStatus(s.id, 'PAUSED')}
                  className="flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-700"
                >
                  <Pause className="h-3 w-3" /> Pause
                </button>
              </div>

              <div className="flex items-center gap-2">
                <Link
                  to={`/builder?edit=${s.id}`}
                  className="flex items-center gap-1 rounded border border-slate-700 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-800"
                >
                  <Upload className="h-3 w-3" /> {s.rulesConfigured ? 'Edit Rules' : 'Upload / Define Rules'}
                </Link>
                {!s.isCoreSlot && (
                  <button
                    onClick={() => deleteStrategy(s.id)}
                    className="rounded border border-rose-500/30 p-1.5 text-rose-400 hover:bg-rose-500/15"
                    title="Delete custom strategy"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
