import React from 'react';
import { usePlatform } from '../context/PlatformContext';
import { EquityCurveChart } from '../components/charts/EquityCurveChart';
import { DEMO_EQUITY_CURVE } from '../data/demoData';
import { StatCard } from '../components/common/StatCard';

export const AnalyticsPage: React.FC = () => {
  const { environment, strategies } = usePlatform();

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-lg font-bold text-slate-100">Performance Analytics & Attribution ({environment})</h1>
        <p className="text-xs text-slate-400">
          Transparent risk-adjusted attribution, transaction cost drag, and strategy correlation analysis.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard
          label="Demo Portfolio Sharpe"
          value={environment === 'DEMO' ? '1.38' : '0.00'}
          tone="accent"
          subvalue="Risk-adjusted return metric"
        />
        <StatCard
          label="Cost Drag (% Gross)"
          value={environment === 'DEMO' ? '18.4%' : '0.0%'}
          tone="warning"
          subvalue="Brokerage + STT + GST + Exchange"
        />
        <StatCard
          label="Portfolio Profit Factor"
          value={environment === 'DEMO' ? '1.58' : '0.00'}
          tone="positive"
        />
        <StatCard
          label="Configured Strategies"
          value={`${strategies.filter((s) => s.rulesConfigured).length} / ${strategies.length}`}
          subvalue="Core slots awaiting user rules"
        />
      </div>

      <EquityCurveChart
        data={environment === 'DEMO' ? DEMO_EQUITY_CURVE : [{ time: '2026-12-09', value: 100000 }]}
        height={280}
        title={`${environment} Cumulative Equity Curve`}
      />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 text-xs">
        <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-4">
          <h2 className="mb-3 font-semibold uppercase tracking-wider text-slate-300">
            Market Regime Performance Attribution
          </h2>
          <div className="space-y-2 font-mono">
            <div className="flex justify-between rounded bg-[#090d16] px-3 py-2">
              <span className="font-sans text-slate-300">TRENDING_BULLISH</span>
              <span className="text-emerald-400">{environment === 'DEMO' ? '+₹2,410 (61% WR)' : '₹0'}</span>
            </div>
            <div className="flex justify-between rounded bg-[#090d16] px-3 py-2">
              <span className="font-sans text-slate-300">SIDEWAYS_RANGE</span>
              <span className="text-amber-300">{environment === 'DEMO' ? '+₹710 (55% WR)' : '₹0'}</span>
            </div>
            <div className="flex justify-between rounded bg-[#090d16] px-3 py-2">
              <span className="font-sans text-slate-300">VOLATILITY_EXPANSION</span>
              <span className="text-slate-400">Entries Filtered (0 trades)</span>
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-4">
          <h2 className="mb-3 font-semibold uppercase tracking-wider text-slate-300">
            Strategy Return Correlation Guard
          </h2>
          <p className="text-slate-400">
            Monitors co-movement between active strategies to prevent simultaneous bullish NIFTY options from
            concentrating portfolio delta beyond ₹400 planned concurrent risk.
          </p>
          <div className="mt-3 rounded border border-slate-800 bg-[#090d16] p-3 font-mono text-[11px] text-cyan-300">
            Pairwise Demo Correlation (VWAP Breakout vs Bull Put Spread): ρ = 0.24 (Low Overlap)
          </div>
        </div>
      </div>
    </div>
  );
};
