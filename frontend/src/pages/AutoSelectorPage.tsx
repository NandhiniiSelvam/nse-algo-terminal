import React from 'react';
import { CheckCircle2, Cpu, ShieldAlert, Sliders } from 'lucide-react';
import { usePlatform } from '../context/PlatformContext';
import { AutoSelectorMode } from '../types/trading';
import { StatusBadge } from '../components/common/StatusBadge';

const MODE_DETAILS: Record<
  AutoSelectorMode,
  { title: string; subtitle: string; maxConcurrent: number; minSample: number; minQuality: number }
> = {
  CONSERVATIVE: {
    title: 'Conservative',
    subtitle: 'Prioritizes capital protection, lowest historical drawdown, tightest liquidity & spread filters.',
    maxConcurrent: 1,
    minSample: 40,
    minQuality: 75,
  },
  BALANCED: {
    title: 'Balanced',
    subtitle: 'Balances risk-adjusted profit factor with controlled ₹400 concurrent planned risk.',
    maxConcurrent: 2,
    minSample: 30,
    minQuality: 65,
  },
  AGGRESSIVE: {
    title: 'Aggressive (Within ₹800 Cap)',
    subtitle: 'Allows higher configurable risk allocation while strictly obeying the ₹800 daily maximum loss limit.',
    maxConcurrent: 3,
    minSample: 20,
    minQuality: 60,
  },
};

export const AutoSelectorPage: React.FC = () => {
  const {
    autoSelectorMode,
    setAutoSelectorMode,
    autoSelectorEnabled,
    setAutoSelectorEnabled,
    manualOverrideActive,
    setManualOverrideActive,
    recommendations,
    strategies,
    riskState,
  } = usePlatform();

  const activeModeSpec = MODE_DETAILS[autoSelectorMode];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-slate-100">Auto Strategy Selector</h1>
          <p className="text-xs text-slate-400">
            Evaluates eligible configured strategies without bypassing the ₹{riskState.dailyMaxLossInr} daily loss limit
            or user permission.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 rounded-lg border border-slate-800 bg-[#0f1523] px-3 py-1.5 text-xs">
            <input
              type="checkbox"
              checked={manualOverrideActive}
              onChange={(e) => setManualOverrideActive(e.target.checked)}
            />
            <span className="text-slate-200">Manual Override Enabled</span>
          </label>
          <button
            onClick={() => setAutoSelectorEnabled(!autoSelectorEnabled)}
            className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
              autoSelectorEnabled
                ? 'bg-emerald-600 text-white hover:bg-emerald-500'
                : 'border border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700'
            }`}
          >
            {autoSelectorEnabled ? 'Auto-Selector: ARMED (With Permission)' : 'Auto-Selector: ADVISORY ONLY'}
          </button>
        </div>
      </div>

      {/* Mode Selection */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {(Object.keys(MODE_DETAILS) as AutoSelectorMode[]).map((mode) => {
          const spec = MODE_DETAILS[mode];
          const selected = autoSelectorMode === mode;
          return (
            <button
              key={mode}
              onClick={() => setAutoSelectorMode(mode)}
              className={`rounded-xl border p-4 text-left transition ${
                selected
                  ? 'border-cyan-500/60 bg-cyan-500/10 ring-1 ring-cyan-500/30'
                  : 'border-slate-800 bg-[#0f1523] hover:border-slate-700'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-sm font-bold text-slate-100">{spec.title}</span>
                {selected && <CheckCircle2 className="h-4 w-4 text-cyan-400" />}
              </div>
              <p className="mt-1.5 text-xs text-slate-400">{spec.subtitle}</p>
              <div className="mt-3 flex flex-wrap gap-2 font-mono text-[10px] text-slate-300">
                <span className="rounded bg-slate-800 px-2 py-0.5">Max Concurrent: {spec.maxConcurrent}</span>
                <span className="rounded bg-slate-800 px-2 py-0.5">Min Sample: {spec.minSample}</span>
                <span className="rounded bg-slate-800 px-2 py-0.5">Min Quality: {spec.minQuality}</span>
              </div>
            </button>
          );
        })}
      </div>

      {/* Selection Criteria Matrix */}
      <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-5">
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Sliders className="h-4 w-4 text-cyan-400" />
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
              Multi-Factor Selection & Confidence Breakdown ({activeModeSpec.title})
            </h2>
          </div>
          <StatusBadge label="HARD CAP: ₹800 DAILY LOSS" variant="rose" />
        </div>

        <div className="space-y-3">
          {recommendations.map((rec) => {
            const strat = strategies.find((s) => s.id === rec.strategyId);
            const eligible = Boolean(strat?.rulesConfigured) && rec.confidenceScore >= activeModeSpec.minQuality;
            return (
              <div key={rec.strategyId} className="rounded-lg border border-slate-800 bg-[#090d16] p-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Cpu className="h-4 w-4 text-cyan-400" />
                    <span className="text-sm font-semibold text-slate-100">{rec.strategyName}</span>
                    <StatusBadge
                      label={eligible ? 'ELIGIBLE FOR SELECTION' : 'FILTERED OUT'}
                      variant={eligible ? 'emerald' : 'amber'}
                    />
                  </div>
                  <div className="font-mono text-xs text-slate-300">
                    Confidence: <strong>{rec.confidenceScore}/100</strong> · Capital Req: ₹
                    {rec.capitalRequiredInr.toLocaleString('en-IN')} · Planned Risk: ₹{rec.expectedRiskInr}
                  </div>
                </div>

                <div className="mt-3 grid grid-cols-2 gap-2 font-mono text-[11px] sm:grid-cols-5">
                  <div className="rounded bg-[#0f1523] p-2">
                    <div className="text-slate-500">Regime Fit</div>
                    <div className="text-cyan-300">{rec.confidenceBreakdown.regimeMatch}%</div>
                  </div>
                  <div className="rounded bg-[#0f1523] p-2">
                    <div className="text-slate-500">Stat Sample</div>
                    <div className="text-slate-200">{rec.confidenceBreakdown.statisticalSampleScore}%</div>
                  </div>
                  <div className="rounded bg-[#0f1523] p-2">
                    <div className="text-slate-500">Vol Safety</div>
                    <div className="text-emerald-300">{rec.confidenceBreakdown.volatilitySafety}%</div>
                  </div>
                  <div className="rounded bg-[#0f1523] p-2">
                    <div className="text-slate-500">Liquidity/Cost</div>
                    <div className="text-slate-200">{rec.confidenceBreakdown.liquidityAndCostFit}%</div>
                  </div>
                  <div className="rounded bg-[#0f1523] p-2">
                    <div className="text-slate-500">DD Health</div>
                    <div className="text-slate-200">{rec.confidenceBreakdown.drawdownHealth}%</div>
                  </div>
                </div>

                <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div className="text-[11px] text-slate-400">
                    <strong className="text-slate-300">Why Recommended:</strong>{' '}
                    {rec.reasons.length ? rec.reasons.join(' ') : 'Awaiting strategy rule configuration.'}
                  </div>
                  <div className="text-[11px] text-amber-300/90">
                    <strong>Disadvantages / Warnings:</strong> {rec.disadvantagesAndWarnings.join(' ')}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        <div className="mt-4 flex items-center gap-2 rounded-lg border border-slate-800 bg-[#0b101b] p-3 text-[11px] text-slate-400">
          <ShieldAlert className="h-4 w-4 shrink-0 text-amber-400" />
          <span>
            AI-assisted confidence is derived from regime fit, sample size, drawdown, and spread/cost metrics. It never
            replaces out-of-sample statistical validation and never activates a live strategy without user consent.
          </span>
        </div>
      </div>
    </div>
  );
};
