import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, Play } from 'lucide-react';
import { usePlatform } from '../context/PlatformContext';
import { EquityCurveChart } from '../components/charts/EquityCurveChart';
import { DEMO_EQUITY_CURVE, LIQUID_TURNOVER_STOCKS } from '../data/demoData';
import { StatCard } from '../components/common/StatCard';
import { StatusBadge } from '../components/common/StatusBadge';

export const BacktestingPage: React.FC = () => {
  const { strategies, savedCapitalInr, auditLogs } = usePlatform();
  const [selectedStrategy, setSelectedStrategy] = useState(strategies[0].id);
  const [symbol, setSymbol] = useState('RELIANCE-EQ');
  const [turnoverCr, setTurnoverCr] = useState(1840);
  const [failoverEnabled, setFailoverEnabled] = useState(true);
  const [ranSample, setRanSample] = useState(false);

  const strat = strategies.find((s) => s.id === selectedStrategy);
  const onePctRisk = Number((savedCapitalInr * 0.01).toFixed(2));

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-800 pb-3 text-xs">
        <span className="rounded-lg bg-cyan-500/15 px-3 py-1.5 font-semibold text-cyan-300">
          Autotrader Backtest
        </span>
        <Link to="/ai-analyst" className="rounded-lg px-3 py-1.5 text-slate-400 hover:bg-slate-800/60 hover:text-slate-200">
          AI Trading Analyst
        </Link>
        <Link to="/analytics" className="rounded-lg px-3 py-1.5 text-slate-400 hover:bg-slate-800/60 hover:text-slate-200">
          Performance Analytics
        </Link>
        <Link to="/history" className="rounded-lg px-3 py-1.5 text-slate-400 hover:bg-slate-800/60 hover:text-slate-200">
          Trade History
        </Link>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-slate-100">VWAP Pullback & 1-Hour Breakout Backtesting</h1>
          <p className="text-xs text-slate-400">
            Tests Strategy 1 (VWAP Pullback, 1% of ₹{savedCapitalInr.toLocaleString('en-IN')} = ₹{onePctRisk} risk,
            1:2.5 target) and failover to Strategy 2 (1-Hour Breakout, 15pt SL / 30pt Target).
          </p>
        </div>
        <StatusBadge label="BACKTEST != GUARANTEED FUTURE RETURNS" variant="amber" />
      </div>

      <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-800 bg-[#0f1523] p-4 sm:grid-cols-2 lg:grid-cols-5">
        <div>
          <label className="mb-1 block text-xs text-slate-400">Strategy</label>
          <select
            value={selectedStrategy}
            onChange={(e) => setSelectedStrategy(e.target.value)}
            className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-2.5 py-2 text-xs text-slate-100"
          >
            {strategies.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="mb-1 block text-xs text-slate-400">NSE Stock (&gt;= ₹50 Cr)</label>
          <select
            value={symbol}
            onChange={(e) => setSymbol(e.target.value)}
            className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-2.5 py-2 font-mono text-xs text-slate-100"
          >
            {LIQUID_TURNOVER_STOCKS.map((st) => (
              <option key={st.symbol} value={st.symbol}>
                {st.symbol} (₹{st.turnoverCr} Cr)
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="mb-1 block text-xs text-slate-400">Daily Turnover (Cr ₹)</label>
          <input
            type="number"
            min={10}
            value={turnoverCr}
            onChange={(e) => setTurnoverCr(Number(e.target.value))}
            className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 font-mono text-xs text-slate-100"
          />
        </div>
        <div className="flex items-end pb-2">
          <label className="flex items-center gap-2 text-xs text-slate-300">
            <input type="checkbox" checked={failoverEnabled} onChange={(e) => setFailoverEnabled(e.target.checked)} />
            <span>Auto Failover to 1-Hr Breakout</span>
          </label>
        </div>
        <div className="flex items-end">
          <button
            onClick={() => setRanSample(true)}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-cyan-600 py-2 text-xs font-semibold text-white hover:bg-cyan-500"
          >
            <Play className="h-3.5 w-3.5" /> Run Validation Preview
          </button>
        </div>
      </div>

      {strat && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <StatCard label="Sample Return (Demo)" value={`${strat.metrics.backtestReturnPct}%`} tone="positive" />
            <StatCard label="Net Profit (Demo)" value={`₹${strat.metrics.netPnlInr}`} tone="positive" />
            <StatCard
              label="Win Rate / PF"
              value={`${strat.metrics.winRatePct}% / ${strat.metrics.profitFactor}`}
            />
            <StatCard label="Max Drawdown" value={`₹${strat.metrics.maxDrawdownInr}`} tone="negative" />
            <StatCard label="1% Trade Risk" value={`₹${onePctRisk}`} tone="accent" />
          </div>

          <EquityCurveChart
            data={DEMO_EQUITY_CURVE}
            height={260}
            title={`${strat.name} Equity Curve — ${symbol} (Capital ₹${savedCapitalInr.toLocaleString('en-IN')})`}
          />

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3 text-xs">
            <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-4">
              <div className="font-semibold text-slate-200">Decision Audit Log</div>
              <div className="mt-2 space-y-1 font-mono text-[11px] text-slate-400">
                {auditLogs.slice(0, 3).map((l) => (
                  <div key={l.id} className="truncate" title={l.detail}>
                    [{l.action}] {l.detail}
                  </div>
                ))}
              </div>
            </div>
            <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-4">
              <div className="font-semibold text-slate-200">Failover & Square-Off Rules</div>
              <p className="mt-1.5 text-slate-400">
                Strategy 1 (9:45–11:30 AM) uses 1% risk & 1:2.5 Target; Strategy 2 (1-Hr Breakout) uses EMA5/12, RSI 14
                & fixed 15/30 pts; all positions auto square-off at 3:15 PM IST.
              </p>
            </div>
            <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-4">
              <div className="flex items-center gap-1.5 font-semibold text-amber-300">
                <AlertCircle className="h-4 w-4" /> Statistical Disclaimer
              </div>
              <p className="mt-1.5 text-slate-400">
                {ranSample ? `Backtest refreshed for ${symbol}. ` : ''}Historical simulation results do not guarantee
                future live performance.
              </p>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
