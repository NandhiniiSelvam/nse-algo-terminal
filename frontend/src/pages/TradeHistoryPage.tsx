import React, { useState } from 'react';
import { Download } from 'lucide-react';
import { usePlatform } from '../context/PlatformContext';
import { StatusBadge } from '../components/common/StatusBadge';

export const TradeHistoryPage: React.FC = () => {
  const { tradeHistory, environment } = usePlatform();
  const [filterStrategy, setFilterStrategy] = useState('ALL');

  const filtered = tradeHistory.filter((t) => filterStrategy === 'ALL' || t.strategyName === filterStrategy);

  const exportCsv = () => {
    const header = 'ID,Date,Strategy,Symbol,Regime,Quality,Entry,Exit,Qty,Gross,Charges,Slippage,Net,Reason\n';
    const rows = filtered
      .map(
        (t) =>
          `${t.id},${t.date},"${t.strategyName}",${t.symbol},${t.regimeAtEntry},${t.qualityScore},${t.entryPrice},${t.exitPrice},${t.quantity},${t.grossPnlInr},${t.chargesInr},${t.slippageInr},${t.netPnlInr},${t.exitReason}`
      )
      .join('\n');
    const blob = new Blob([header + rows], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `trade-history-${environment.toLowerCase()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-slate-100">Trade History & Audit Ledger ({environment})</h1>
          <p className="text-xs text-slate-400">
            Includes Trade Quality Score, market regime at entry, slippage, brokerage/charges, and exit justification.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={filterStrategy}
            onChange={(e) => setFilterStrategy(e.target.value)}
            className="rounded-lg border border-slate-700 bg-[#0f1523] px-3 py-1.5 text-xs text-slate-200"
          >
            <option value="ALL">All Strategies</option>
            {Array.from(new Set(tradeHistory.map((t) => t.strategyName))).map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          <button
            onClick={exportCsv}
            className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
          >
            <Download className="h-3.5 w-3.5" /> Export CSV
          </button>
        </div>
      </div>

      <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-4">
        {filtered.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-500">
            No completed trades recorded in {environment} ledger.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 text-[11px] uppercase text-slate-400">
                <tr>
                  <th className="py-2 pr-3">Date</th>
                  <th className="py-2 pr-3">Strategy</th>
                  <th className="py-2 pr-3">Symbol</th>
                  <th className="py-2 pr-3">Regime</th>
                  <th className="py-2 pr-3">Score</th>
                  <th className="py-2 pr-3">Entry / Exit</th>
                  <th className="py-2 pr-3">Charges+Slip</th>
                  <th className="py-2 pr-3">Net P&L</th>
                  <th className="py-2 pr-3">Exit Reason</th>
                  <th className="py-2">Entry Justification</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 font-mono text-[11px]">
                {filtered.map((t) => (
                  <tr key={t.id} className="hover:bg-slate-800/30">
                    <td className="py-2.5 pr-3 text-slate-400">{t.date}</td>
                    <td className="py-2.5 pr-3 font-sans text-slate-200">{t.strategyName}</td>
                    <td className="py-2.5 pr-3 font-semibold text-slate-100">{t.symbol}</td>
                    <td className="py-2.5 pr-3">
                      <StatusBadge label={t.regimeAtEntry} variant="cyan" />
                    </td>
                    <td className="py-2.5 pr-3">{t.qualityScore}/100</td>
                    <td className="py-2.5 pr-3">
                      ₹{t.entryPrice} → ₹{t.exitPrice}
                    </td>
                    <td className="py-2.5 pr-3 text-amber-300">₹{t.chargesInr + t.slippageInr}</td>
                    <td className={`py-2.5 pr-3 font-semibold ${t.netPnlInr >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {t.netPnlInr >= 0 ? '+' : ''}₹{t.netPnlInr}
                    </td>
                    <td className="py-2.5 pr-3">
                      <StatusBadge label={t.exitReason} variant={t.netPnlInr >= 0 ? 'emerald' : 'rose'} />
                    </td>
                    <td className="py-2.5 font-sans text-slate-400">{t.entryJustification}</td>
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
