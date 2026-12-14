import React from 'react';
import { Link } from 'react-router-dom';
import { ShieldCheck } from 'lucide-react';
import { usePlatform } from '../context/PlatformContext';
import { StatusBadge } from '../components/common/StatusBadge';

export const PositionsPage: React.FC = () => {
  const { positions, closePosition, environment } = usePlatform();

  const totalDelta = positions.reduce((a, p) => a + p.delta * p.lots, 0);
  const totalTheta = positions.reduce((a, p) => a + p.theta * p.lots, 0);
  const totalVega = positions.reduce((a, p) => a + p.vega * p.lots, 0);
  const totalMtm = positions.reduce((a, p) => a + p.unrealizedPnlInr, 0);

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-800 pb-3 text-xs">
        <span className="rounded-lg bg-cyan-500/15 px-3 py-1.5 font-semibold text-cyan-300">Open Positions</span>
        <Link to="/orders" className="rounded-lg px-3 py-1.5 text-slate-400 hover:bg-slate-800/60 hover:text-slate-200">
          Order Book & 18-Step Pipeline
        </Link>
        <Link to="/history" className="rounded-lg px-3 py-1.5 text-slate-400 hover:bg-slate-800/60 hover:text-slate-200">
          Trade History
        </Link>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-slate-100">Open Positions & Portfolio Greeks</h1>
          <p className="text-xs text-slate-400">
            Combined portfolio exposure across active strategies ({environment} ledger).
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
          <StatusBadge label={`Net Delta: ${totalDelta.toFixed(2)}`} variant="cyan" />
          <StatusBadge label={`Net Theta: ${totalTheta.toFixed(1)}`} variant="rose" />
          <StatusBadge label={`Net Vega: ${totalVega.toFixed(1)}`} variant="purple" />
          <StatusBadge
            label={`MTM: ${totalMtm >= 0 ? '+' : ''}₹${totalMtm.toFixed(2)}`}
            variant={totalMtm >= 0 ? 'emerald' : 'rose'}
          />
        </div>
      </div>

      <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-4">
        {positions.length === 0 ? (
          <div className="py-12 text-center text-xs text-slate-500">
            No open positions in {environment} mode.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 text-[11px] uppercase text-slate-400">
                <tr>
                  <th className="py-2 pr-3">Symbol</th>
                  <th className="py-2 pr-3">Strategy</th>
                  <th className="py-2 pr-3">Qty</th>
                  <th className="py-2 pr-3">Entry</th>
                  <th className="py-2 pr-3">LTP</th>
                  <th className="py-2 pr-3">SL / Target</th>
                  <th className="py-2 pr-3">Greeks (Δ/Θ/ν)</th>
                  <th className="py-2 pr-3">Unrealized P&L</th>
                  <th className="py-2 pr-3">Reconciliation</th>
                  <th className="py-2 text-right">Manage</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 font-mono">
                {positions.map((pos) => (
                  <tr key={pos.id}>
                    <td className="py-3 pr-3 font-semibold text-slate-100">{pos.symbol}</td>
                    <td className="py-3 pr-3 font-sans text-slate-300">{pos.strategyName}</td>
                    <td className="py-3 pr-3">{pos.quantity}</td>
                    <td className="py-3 pr-3">₹{pos.entryPremium.toFixed(2)}</td>
                    <td className="py-3 pr-3 text-cyan-300">₹{pos.currentPremium.toFixed(2)}</td>
                    <td className="py-3 pr-3">
                      <span className="text-rose-400">₹{pos.stopLossPrice}</span> /{' '}
                      <span className="text-emerald-400">₹{pos.targetPrice}</span>
                    </td>
                    <td className="py-3 pr-3 text-slate-400">
                      {pos.delta} / {pos.theta} / {pos.vega}
                    </td>
                    <td
                      className={`py-3 pr-3 font-semibold ${
                        pos.unrealizedPnlInr >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {pos.unrealizedPnlInr >= 0 ? '+' : ''}₹{pos.unrealizedPnlInr.toFixed(2)}
                    </td>
                    <td className="py-3 pr-3">
                      <span className="inline-flex items-center gap-1 text-emerald-400">
                        <ShieldCheck className="h-3.5 w-3.5" /> Verified
                      </span>
                    </td>
                    <td className="py-3 text-right">
                      <button
                        onClick={() => closePosition(pos.id)}
                        className="rounded border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 font-sans text-[11px] font-medium text-rose-300 hover:bg-rose-500/20"
                      >
                        Square Off
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
