import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, Play } from 'lucide-react';
import { usePlatform } from '../context/PlatformContext';
import { EquityCurveChart } from '../components/charts/EquityCurveChart';
import { DEMO_EQUITY_CURVE, NIFTY_SENSEX_MARKETS } from '../data/demoData';
import { StatCard } from '../components/common/StatCard';
import { StatusBadge } from '../components/common/StatusBadge';
import { backendApi, isBackendConfigured, LiveBacktestReport } from '../services/api';
import { runClientAutotradeEngine } from '../services/autotradeEngine';

function buildOfflineSampleReport(symbol: 'NIFTY 50' | 'SENSEX', savedCapital: number): LiveBacktestReport {
  const base = symbol === 'NIFTY 50' ? 24310 : 80320;
  const r1 = runClientAutotradeEngine({
    symbol,
    savedCapital,
    candles: [
      { timestamp: '2026-12-11 09:15', open: base, high: base + 22, low: base - 12, close: base + 15, volume: 100000 },
      { timestamp: '2026-12-11 09:45', open: base + 15, high: base + 34, low: base + 10, close: base + 28, volume: 110000 },
      { timestamp: '2026-12-11 10:00', open: base + 28, high: base + 36, low: base + 18, close: base + 22, volume: 90000 },
      { timestamp: '2026-12-11 10:30', open: base + 22, high: base + 42, low: base + 19, close: base + 38, volume: 175000 },
    ],
    dailyTurnoverCr: 1500,
    majorNewsEvent: false,
    mode: 'PAPER',
  });
  const r2 = runClientAutotradeEngine({
    symbol,
    savedCapital,
    candles: [
      { timestamp: '2026-12-14 09:15', open: base, high: base + 45, low: base - 20, close: base + 20, volume: 100000 },
      { timestamp: '2026-12-14 10:00', open: base + 20, high: base + 55, low: base + 15, close: base + 40, volume: 105000 },
      { timestamp: '2026-12-14 12:00', open: base + 40, high: base + 95, low: base + 35, close: base + 85, volume: 130000 },
    ],
    dailyTurnoverCr: 1500,
    majorNewsEvent: false,
    mode: 'PAPER',
  });

  const trades = [r1, r2]
    .filter((r) => r.trade_valid)
    .map((r, idx) => {
      const exitPrice = idx === 0 ? r.target : Number((r.entry_price + 30).toFixed(2));
      const net = Number(((exitPrice - r.entry_price) * r.quantity - 48).toFixed(2));
      return {
        date: idx === 0 ? '2026-12-11' : '2026-12-14',
        symbol,
        strategy: r.strategy_used,
        direction: r.direction,
        entryTime: idx === 0 ? '2026-12-11 10:30' : '2026-12-14 12:00',
        exitTime: idx === 0 ? '2026-12-11 14:15' : '2026-12-14 15:15',
        entryPrice: r.entry_price,
        exitPrice,
        quantity: r.quantity,
        netPnlInr: net,
        exitReason: 'TARGET_HIT',
        failover: r.failover_triggered,
      };
    });

  const netSum = Number(trades.reduce((a, t) => a + t.netPnlInr, 0).toFixed(2));
  return {
    feedSource: 'OFFLINE DEMO SAMPLE (Start Backend in PowerShell for Real Historical Data)',
    symbol,
    initialCapitalInr: savedCapital,
    finalCapitalInr: Number((savedCapital + netSum).toFixed(2)),
    netProfitInr: netSum,
    totalReturnPct: Number(((netSum / Math.max(savedCapital, 1)) * 100).toFixed(2)),
    sampleSize: trades.length,
    winRatePct: trades.length ? 100 : 0,
    profitFactor: 99,
    maxDrawdownInr: 0,
    sharpeRatio: 1.5,
    trades,
    equityCurve: DEMO_EQUITY_CURVE,
    logs: [...r1.logs.slice(-2), ...r2.logs.slice(-2)],
    disclaimer: 'Offline sample simulation only. Start the backend server to replay real NIFTY/SENSEX history.',
  };
}

export const BacktestingPage: React.FC = () => {
  const { savedCapitalInr } = usePlatform();
  const [symbol, setSymbol] = useState<'NIFTY 50' | 'SENSEX'>('NIFTY 50');
  const [interval, setIntervalTf] = useState<'5m' | '15m'>('15m');
  const [rangeWindow, setRangeWindow] = useState<'5d' | '1mo'>('1mo');
  const [loading, setLoading] = useState(false);
  const [report, setReport] = useState<LiveBacktestReport>(() => buildOfflineSampleReport('NIFTY 50', savedCapitalInr));

  const onePctRisk = Number((savedCapitalInr * 0.01).toFixed(2));

  const handleRunBacktest = async () => {
    if (!isBackendConfigured()) {
      setReport(buildOfflineSampleReport(symbol, savedCapitalInr));
      return;
    }
    setLoading(true);
    try {
      const res = await backendApi.runLiveBacktest(symbol, interval, rangeWindow, savedCapitalInr);
      setReport(res);
    } catch {
      setReport(buildOfflineSampleReport(symbol, savedCapitalInr));
    } finally {
      setLoading(false);
    }
  };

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
          <h1 className="text-lg font-bold text-slate-100">NIFTY & SENSEX Historical Backtest</h1>
          <p className="text-xs text-slate-400">
            Replays Strategy 1 (VWAP Pullback, 1% of ₹{savedCapitalInr.toLocaleString('en-IN')} = ₹{onePctRisk} risk,
            1:2.5 target) + Strategy 2 Failover (1-Hour Breakout, 15/30 pts) with 3:15 PM square-off.
          </p>
        </div>
        <StatusBadge
          label={report.feedSource}
          variant={report.feedSource.includes('OFFLINE') ? 'amber' : 'emerald'}
        />
      </div>

      <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-800 bg-[#0f1523] p-4 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <label className="mb-1 block text-xs text-slate-400">Market</label>
          <select
            value={symbol}
            onChange={(e) => setSymbol(e.target.value as 'NIFTY 50' | 'SENSEX')}
            className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-2.5 py-2 font-mono text-xs text-slate-100"
          >
            {NIFTY_SENSEX_MARKETS.map((st) => (
              <option key={st.symbol} value={st.symbol}>
                {st.symbol} ({st.exchange})
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="mb-1 block text-xs text-slate-400">Candle Timeframe</label>
          <select
            value={interval}
            onChange={(e) => setIntervalTf(e.target.value as '5m' | '15m')}
            className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-2.5 py-2 font-mono text-xs text-slate-100"
          >
            <option value="5m">5 Minutes</option>
            <option value="15m">15 Minutes</option>
          </select>
        </div>
        <div>
          <label className="mb-1 block text-xs text-slate-400">Historical Window</label>
          <select
            value={rangeWindow}
            onChange={(e) => setRangeWindow(e.target.value as '5d' | '1mo')}
            className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-2.5 py-2 font-mono text-xs text-slate-100"
          >
            <option value="5d">Last 5 Trading Days</option>
            <option value="1mo">Last 1 Month</option>
          </select>
        </div>
        <div className="flex items-end">
          <button
            onClick={handleRunBacktest}
            disabled={loading}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-cyan-600 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" /> {loading ? 'Running Backtest...' : 'Run Backtest'}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <StatCard
          label="Total Return"
          value={`${report.totalReturnPct}%`}
          tone={report.netProfitInr >= 0 ? 'positive' : 'negative'}
        />
        <StatCard
          label="Net Profit"
          value={`${report.netProfitInr >= 0 ? '+' : ''}₹${report.netProfitInr}`}
          tone={report.netProfitInr >= 0 ? 'positive' : 'negative'}
        />
        <StatCard
          label={`Win Rate (n=${report.sampleSize})`}
          value={`${report.winRatePct}% / PF ${report.profitFactor}`}
        />
        <StatCard label="Max Drawdown" value={`₹${report.maxDrawdownInr}`} tone="negative" />
        <StatCard label="1% Trade Risk" value={`₹${onePctRisk}`} tone="accent" />
      </div>

      <EquityCurveChart
        data={report.equityCurve.length >= 2 ? report.equityCurve : DEMO_EQUITY_CURVE}
        height={260}
        title={`Backtest Equity Curve — ${report.symbol} (${report.candleCount ? `${report.candleCount} real candles` : 'Demo Sample'})`}
      />

      {/* Simulated Trades Table */}
      <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-4">
        <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-300">
          Backtest Trades Executed ({report.trades.length})
        </h2>
        {report.trades.length === 0 ? (
          <div className="py-6 text-center text-xs text-slate-400">
            No valid trades triggered under Strategy 1 (VWAP Pullback) or Strategy 2 (1-Hour Breakout) in this window.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left font-mono text-[11px]">
              <thead className="border-b border-slate-800 text-slate-400">
                <tr>
                  <th className="py-2 pr-3">Date</th>
                  <th className="py-2 pr-3">Strategy</th>
                  <th className="py-2 pr-3">Side</th>
                  <th className="py-2 pr-3">Entry → Exit</th>
                  <th className="py-2 pr-3">Qty</th>
                  <th className="py-2 pr-3">Reason</th>
                  <th className="py-2 text-right">Net P&L</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {report.trades.map((t, idx) => (
                  <tr key={idx}>
                    <td className="py-2 pr-3 text-slate-400">{t.date}</td>
                    <td className="py-2 pr-3 font-sans text-slate-200">{t.strategy}</td>
                    <td className="py-2 pr-3">
                      <StatusBadge label={t.direction} variant={t.direction === 'BUY' ? 'emerald' : 'rose'} />
                    </td>
                    <td className="py-2 pr-3">
                      {t.entryPrice} → {t.exitPrice}
                    </td>
                    <td className="py-2 pr-3">{t.quantity}</td>
                    <td className="py-2 pr-3 text-slate-400">{t.exitReason}</td>
                    <td className={`py-2 text-right font-semibold ${t.netPnlInr >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {t.netPnlInr >= 0 ? '+' : ''}₹{t.netPnlInr}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="flex items-center gap-2 rounded-xl border border-slate-800 bg-[#0b101b] p-4 text-xs text-slate-400">
        <AlertCircle className="h-4 w-4 shrink-0 text-amber-400" />
        <span>{report.disclaimer}</span>
      </div>
    </div>
  );
};
