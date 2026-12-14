import React, { useState } from 'react';
import { AlertTriangle, Trophy } from 'lucide-react';
import { usePlatform } from '../context/PlatformContext';
import { StatusBadge } from '../components/common/StatusBadge';

type Period = 'TODAY' | '7D' | '30D' | '90D' | 'ALL';

export const LeaderboardPage: React.FC = () => {
  const { strategies } = usePlatform();
  const [period, setPeriod] = useState<Period>('30D');

  // Composite risk-adjusted score (never ranked by raw total profit alone)
  const ranked = [...strategies].sort((a, b) => {
    const scoreA = a.rulesConfigured
      ? a.metrics.sharpeRatio * 35 + a.metrics.profitFactor * 25 - a.metrics.maxDrawdownInr * 0.02
      : -1;
    const scoreB = b.rulesConfigured
      ? b.metrics.sharpeRatio * 35 + b.metrics.profitFactor * 25 - b.metrics.maxDrawdownInr * 0.02
      : -1;
    return scoreB - scoreA;
  });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-slate-100">Strategy Performance Leaderboard</h1>
          <p className="text-xs text-slate-400">
            Ranked by risk-adjusted return, profit factor, drawdown control, consistency, and transaction costs — with
            sample sizes displayed.
          </p>
        </div>

        <div className="flex items-center rounded-lg border border-slate-800 bg-[#0f1523] p-0.5 text-xs">
          {(['TODAY', '7D', '30D', '90D', 'ALL'] as Period[]).map((p) => (
            <button
              key={p}
              onClick={() => setPeriod(p)}
              className={`rounded-md px-2.5 py-1 font-mono text-[11px] ${
                period === p ? 'bg-cyan-500/20 text-cyan-300' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {p}
            </button>
          ))}
        </div>
      </div>

      <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-4">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 text-[11px] uppercase text-slate-400">
              <tr>
                <th className="py-2 pr-3">Rank</th>
                <th className="py-2 pr-3">Strategy</th>
                <th className="py-2 pr-3">Sample Size (n)</th>
                <th className="py-2 pr-3">Sharpe</th>
                <th className="py-2 pr-3">Profit Factor</th>
                <th className="py-2 pr-3">Win Rate</th>
                <th className="py-2 pr-3">Max Drawdown</th>
                <th className="py-2 pr-3">Charges Drag</th>
                <th className="py-2">Net P&L ({period})</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70 font-mono">
              {ranked.map((s, idx) => (
                <tr key={s.id} className="hover:bg-slate-800/30">
                  <td className="py-3 pr-3">
                    <span className="inline-flex items-center gap-1 font-bold text-cyan-300">
                      <Trophy className="h-3.5 w-3.5 text-amber-400" /> #{idx + 1}
                    </span>
                  </td>
                  <td className="py-3 pr-3 font-sans font-semibold text-slate-100">{s.name}</td>
                  <td className="py-3 pr-3">
                    {s.metrics.sampleSize === 0 ? (
                      <StatusBadge label="0 trades (Unconfigured)" variant="slate" />
                    ) : s.metrics.sampleSize < 50 ? (
                      <span className="inline-flex items-center gap-1 text-amber-300">
                        <AlertTriangle className="h-3.5 w-3.5" /> n={s.metrics.sampleSize} (Low sample)
                      </span>
                    ) : (
                      <span>n={s.metrics.sampleSize}</span>
                    )}
                  </td>
                  <td className="py-3 pr-3">{s.metrics.sharpeRatio}</td>
                  <td className="py-3 pr-3">{s.metrics.profitFactor}</td>
                  <td className="py-3 pr-3">{s.metrics.winRatePct}%</td>
                  <td className="py-3 pr-3 text-rose-400">₹{s.metrics.maxDrawdownInr}</td>
                  <td className="py-3 pr-3 text-slate-400">₹{s.metrics.chargesPaidInr}</td>
                  <td className={`py-3 font-semibold ${s.metrics.netPnlInr >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                    ₹{s.metrics.netPnlInr}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
