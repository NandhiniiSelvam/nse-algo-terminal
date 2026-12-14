import React from 'react';
import { Bell, CheckCheck, FileText } from 'lucide-react';
import { usePlatform } from '../context/PlatformContext';
import { StatusBadge } from '../components/common/StatusBadge';

export const NotificationsPage: React.FC = () => {
  const { notifications, markAllNotificationsRead, riskState, tradeHistory, environment } = usePlatform();

  const wins = tradeHistory.filter((t) => t.netPnlInr > 0).length;
  const losses = tradeHistory.filter((t) => t.netPnlInr <= 0).length;
  const totalCharges = tradeHistory.reduce((a, t) => a + t.chargesInr, 0);
  const netSum = tradeHistory.reduce((a, t) => a + t.netPnlInr, 0);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-slate-100">Real-Time Notifications & Daily Trading Report</h1>
          <p className="text-xs text-slate-400">
            Alerts for entries, exits, SL/Target hits, ₹800 risk threshold, API disconnects, rejections, and margin.
          </p>
        </div>
        <button
          onClick={markAllNotificationsRead}
          className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
        >
          <CheckCheck className="h-3.5 w-3.5" /> Mark All Read
        </button>
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        {/* Feed */}
        <div className="space-y-2.5 xl:col-span-2">
          {notifications.map((n) => (
            <div
              key={n.id}
              className={`rounded-xl border p-4 text-xs ${
                n.read ? 'border-slate-800 bg-[#0f1523]/70' : 'border-cyan-500/40 bg-[#0f1523]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Bell className="h-3.5 w-3.5 text-cyan-400" />
                  <span className="font-semibold text-slate-100">{n.title}</span>
                  <StatusBadge
                    label={n.severity}
                    variant={
                      n.severity === 'CRITICAL'
                        ? 'rose'
                        : n.severity === 'WARNING'
                          ? 'amber'
                          : n.severity === 'SUCCESS'
                            ? 'emerald'
                            : 'cyan'
                    }
                  />
                </div>
                <span className="font-mono text-[11px] text-slate-500">{n.timestamp}</span>
              </div>
              <p className="mt-1.5 text-slate-400">{n.message}</p>
            </div>
          ))}
        </div>

        {/* Daily Report Card */}
        <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-4 text-xs h-fit">
          <div className="flex items-center gap-2 font-semibold uppercase tracking-wider text-slate-200">
            <FileText className="h-4 w-4 text-cyan-400" />
            Daily Trading Report ({environment})
          </div>
          <div className="mt-3 space-y-2 font-mono text-[11px]">
            <div className="flex justify-between border-b border-slate-800 pb-1.5">
              <span className="text-slate-400">Total Trades:</span>
              <span>{tradeHistory.length}</span>
            </div>
            <div className="flex justify-between border-b border-slate-800 pb-1.5">
              <span className="text-slate-400">Winning / Losing:</span>
              <span>
                <span className="text-emerald-400">{wins}W</span> / <span className="text-rose-400">{losses}L</span>
              </span>
            </div>
            <div className="flex justify-between border-b border-slate-800 pb-1.5">
              <span className="text-slate-400">Net P&L (Ledger):</span>
              <span className={netSum >= 0 ? 'text-emerald-400' : 'text-rose-400'}>₹{netSum.toFixed(2)}</span>
            </div>
            <div className="flex justify-between border-b border-slate-800 pb-1.5">
              <span className="text-slate-400">Charges Paid:</span>
              <span>₹{totalCharges.toFixed(2)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Daily Risk Cap Used:</span>
              <span>
                ₹{riskState.openPositionExposureInr} / ₹{riskState.dailyMaxLossInr}
              </span>
            </div>
          </div>
          <div className="mt-4 rounded-lg border border-slate-800 bg-[#090d16] p-3 text-[11px] text-slate-400">
            <strong className="text-slate-200">Mistake & Improvement Note:</strong> Avoid counter-regime entries during
            SIDEWAYS_RANGE windows; verify via out-of-sample backtest before rule changes.
          </div>
        </div>
      </div>
    </div>
  );
};
