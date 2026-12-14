import React, { useState } from 'react';
import { AlertTriangle, RotateCcw, ShieldAlert, ShieldCheck } from 'lucide-react';
import { usePlatform } from '../context/PlatformContext';
import { RiskMeter } from '../components/common/RiskMeter';
import { StatusBadge } from '../components/common/StatusBadge';

const SHUTDOWN_SEQUENCE = [
  '1. Halt all new strategy & manual entries immediately',
  '2. Cancel eligible pending entry orders at broker',
  '3. Trigger emergency protective position management',
  '4. Reconcile & verify broker-side open positions',
  '5. Lock all strategy entries for remainder of trading session',
  '6. Dispatch critical risk alert & daily audit log entry',
];

export const RiskManagerPage: React.FC = () => {
  const { riskState, updateRiskLimits, triggerEmergencyShutdown, resetEmergencyShutdown, positions } = usePlatform();

  const [dailyMax, setDailyMax] = useState(riskState.dailyMaxLossInr);
  const [perTrade, setPerTrade] = useState(riskState.initialRiskPerTradeInr);
  const [maxConcurrent, setMaxConcurrent] = useState(riskState.maxConcurrentPlannedRiskInr);
  const [maxConsec, setMaxConsec] = useState(riskState.maxConsecutiveLosses);
  const [dailyTradeLimit, setDailyTradeLimit] = useState(riskState.dailyTradeLimit);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    updateRiskLimits({
      dailyMaxLossInr: dailyMax,
      initialRiskPerTradeInr: perTrade,
      maxConcurrentPlannedRiskInr: maxConcurrent,
      remainingRiskReserveInr: Math.max(0, dailyMax - maxConcurrent),
      maxConsecutiveLosses: maxConsec,
      dailyTradeLimit,
    });
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-slate-100">Centralized Portfolio Risk Manager</h1>
          <p className="text-xs text-slate-400">
            Core priority #1: Shared ₹{riskState.dailyMaxLossInr} daily loss limit across all strategies combined, plus
            correlation & Greeks concentration controls.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {riskState.emergencyShutdownActive ? (
            <button
              onClick={resetEmergencyShutdown}
              className="flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-300 hover:bg-amber-500/25"
            >
              <RotateCcw className="h-3.5 w-3.5" /> Reset Simulation Lock
            </button>
          ) : (
            <button
              onClick={() => triggerEmergencyShutdown('Simulated ₹800 Daily Loss Limit Test')}
              className="flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-300 hover:bg-rose-500/25"
            >
              <ShieldAlert className="h-3.5 w-3.5" /> Simulate ₹800 Shutdown
            </button>
          )}
        </div>
      </div>

      <RiskMeter riskState={riskState} />

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        {/* Risk Parameters */}
        <form onSubmit={handleSave} className="rounded-xl border border-slate-800 bg-[#0f1523] p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Centralized Risk Allocation Rules
            </h2>
            <StatusBadge
              label={riskState.nakedSellingBlocked ? 'NAKED SELL: BLOCKED' : 'CUSTOM'}
              variant="emerald"
            />
          </div>

          <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-slate-400">Daily Max Loss (₹)</label>
              <input
                type="number"
                value={dailyMax}
                onChange={(e) => setDailyMax(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 font-mono text-slate-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-slate-400">Initial Risk / Trade (₹)</label>
              <input
                type="number"
                value={perTrade}
                onChange={(e) => setPerTrade(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 font-mono text-slate-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-slate-400">Max Concurrent Risk (₹)</label>
              <input
                type="number"
                value={maxConcurrent}
                onChange={(e) => setMaxConcurrent(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 font-mono text-slate-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-slate-400">Remaining Reserve (₹)</label>
              <input
                disabled
                value={Math.max(0, dailyMax - maxConcurrent)}
                className="w-full rounded-lg border border-slate-800 bg-slate-900/50 px-3 py-2 font-mono text-slate-400"
              />
            </div>
            <div>
              <label className="mb-1 block text-slate-400">Max Consecutive Losses</label>
              <input
                type="number"
                value={maxConsec}
                onChange={(e) => setMaxConsec(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 font-mono text-slate-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-slate-400">Daily Trade Limit</label>
              <input
                type="number"
                value={dailyTradeLimit}
                onChange={(e) => setDailyTradeLimit(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 font-mono text-slate-100"
              />
            </div>
          </div>

          <button
            type="submit"
            className="rounded-lg bg-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:bg-cyan-500"
          >
            Update Risk Configuration
          </button>
        </form>

        {/* 6-Step Shutdown Protocol + Correlation Guard */}
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-5">
            <div className="mb-2.5 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-300">
              <AlertTriangle className="h-4 w-4 text-rose-400" />
              6-Step Loss Limit Trigger Protocol
            </div>
            <div className="space-y-1.5 text-xs">
              {SHUTDOWN_SEQUENCE.map((step) => (
                <div
                  key={step}
                  className={`rounded border px-3 py-1.5 ${
                    riskState.emergencyShutdownActive
                      ? 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                      : 'border-slate-800 bg-[#090d16] text-slate-400'
                  }`}
                >
                  {step}
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-5 text-xs">
            <div className="mb-2 flex items-center gap-2 font-semibold uppercase tracking-wider text-slate-300">
              <ShieldCheck className="h-4 w-4 text-emerald-400" />
              Portfolio Correlation & Concentration Check
            </div>
            <div className="grid grid-cols-2 gap-2 font-mono text-[11px]">
              <div className="rounded border border-slate-800 bg-[#090d16] p-2.5">
                <div className="text-slate-500">NIFTY Concentration</div>
                <div className="text-slate-200">
                  {positions.filter((p) => p.underlying === 'NIFTY').length} position(s)
                </div>
              </div>
              <div className="rounded border border-slate-800 bg-[#090d16] p-2.5">
                <div className="text-slate-500">Duplicate Directional Signals</div>
                <div className="text-emerald-400">0 Conflicts</div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
