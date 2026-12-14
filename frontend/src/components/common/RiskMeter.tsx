import React from 'react';
import { AlertTriangle, ShieldCheck, ShieldOff } from 'lucide-react';
import { CentralRiskState } from '../../types/trading';

interface RiskMeterProps {
  riskState: CentralRiskState;
  compact?: boolean;
}

export const RiskMeter: React.FC<RiskMeterProps> = ({ riskState, compact = false }) => {
  const netRealizedLoss = Math.max(0, -riskState.realizedPnlInr);
  const netUnrealizedLoss = Math.max(0, -riskState.unrealizedPnlInr);
  const consumedLossInr = netRealizedLoss + netUnrealizedLoss + riskState.estimatedChargesInr;
  const activeExposureInr = riskState.openPositionExposureInr + riskState.pendingOrderExposureInr;

  const lossPct = Math.min(100, (consumedLossInr / riskState.dailyMaxLossInr) * 100);
  const exposurePct = Math.min(100 - lossPct, (activeExposureInr / riskState.dailyMaxLossInr) * 100);
  const remainingBudget = Math.max(0, riskState.dailyMaxLossInr - consumedLossInr);

  return (
    <div className="rounded-lg border border-slate-800 bg-[#0f1523] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {riskState.emergencyShutdownActive ? (
            <ShieldOff className="h-4 w-4 text-rose-400" />
          ) : (
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
          )}
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-200">
            Centralized ₹{riskState.dailyMaxLossInr} Daily Risk Guard
          </span>
        </div>
        <span className="font-mono text-xs text-slate-300">
          Remaining Budget:{' '}
          <strong className={remainingBudget <= 200 ? 'text-rose-400' : 'text-emerald-400'}>
            ₹{remainingBudget.toFixed(0)}
          </strong>{' '}
          / ₹{riskState.dailyMaxLossInr}
        </span>
      </div>

      {/* Segmented Meter */}
      <div className="mt-3 h-3 w-full overflow-hidden rounded-full bg-slate-800/90 p-0.5">
        <div className="flex h-full w-full overflow-hidden rounded-full">
          <div
            style={{ width: `${lossPct}%` }}
            className="bg-rose-500 transition-all duration-300"
            title={`Loss + Charges Consumed: ₹${consumedLossInr.toFixed(0)}`}
          />
          <div
            style={{ width: `${exposurePct}%` }}
            className="bg-amber-400 transition-all duration-300"
            title={`Open + Pending Planned Exposure: ₹${activeExposureInr.toFixed(0)}`}
          />
        </div>
      </div>

      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
        <div className="flex items-center gap-3">
          <span className="flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-rose-500" /> Loss+Charges: ₹{consumedLossInr.toFixed(0)}
          </span>
          <span className="flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-amber-400" /> Open Planned Risk: ₹{activeExposureInr.toFixed(0)}
          </span>
        </div>
        {!compact && (
          <div className="font-mono text-slate-400">
            Per-Trade ₹{riskState.initialRiskPerTradeInr} · Max Concurrent ₹{riskState.maxConcurrentPlannedRiskInr} ·
            Reserve ₹{riskState.remainingRiskReserveInr}
          </div>
        )}
      </div>

      {riskState.emergencyShutdownActive && (
        <div className="mt-3 flex items-center gap-2 rounded border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>
            <strong>SESSION ENTRIES LOCKED:</strong> {riskState.shutdownReason}
          </span>
        </div>
      )}

      <p className="mt-2 text-[10px] leading-relaxed text-slate-500">
        Software risk cap across all strategies combined. Market gaps, extreme slippage, illiquidity, rejected orders, or
        broker disconnects can cause actual losses to exceed ₹{riskState.dailyMaxLossInr}.
      </p>
    </div>
  );
};
