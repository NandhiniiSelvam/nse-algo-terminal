import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CandlestickChart,
  CheckCircle2,
  Cpu,
  Pencil,
  Play,
  RefreshCw,
  Save,
  ShieldCheck,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import { usePlatform } from '../context/PlatformContext';
import { RiskMeter } from '../components/common/RiskMeter';
import { StatusBadge } from '../components/common/StatusBadge';
import { CandlePoint, PriceChart } from '../components/charts/PriceChart';
import { DEMO_NIFTY_CANDLES } from '../data/demoData';
import { AutotradeResult, backendApi, isBackendConfigured } from '../services/api';
import { runClientAutotradeEngine, SimCandle } from '../services/autotradeEngine';

const SCENARIO_VWAP: SimCandle[] = [
  { timestamp: '2026-12-14 09:15', open: 1000, high: 1008, low: 998, close: 1005, volume: 100000 },
  { timestamp: '2026-12-14 09:30', open: 1005, high: 1012, low: 1003, close: 1010, volume: 100000 },
  { timestamp: '2026-12-14 09:45', open: 1010, high: 1016, low: 1008, close: 1014, volume: 100000 },
  { timestamp: '2026-12-14 10:00', open: 1014, high: 1018, low: 1010, close: 1012, volume: 95000 },
  { timestamp: '2026-12-14 10:15', open: 1012, high: 1015, low: 1007, close: 1011, volume: 90000 },
  { timestamp: '2026-12-14 10:30', open: 1011, high: 1016, low: 1008, close: 1015, volume: 180000 },
];

const SCENARIO_1H_BREAKOUT: SimCandle[] = [
  { timestamp: '2026-12-14 09:15', open: 1000, high: 1012, low: 996, close: 1008, volume: 100000 },
  { timestamp: '2026-12-14 09:30', open: 1008, high: 1016, low: 1004, close: 1014, volume: 100000 },
  { timestamp: '2026-12-14 10:00', open: 1014, high: 1020, low: 1010, close: 1018, volume: 100000 },
  { timestamp: '2026-12-14 10:30', open: 1018, high: 1025, low: 1016, close: 1024, volume: 110000 },
  { timestamp: '2026-12-14 12:00', open: 1024, high: 1034, low: 1022, close: 1032, volume: 120000 },
];

const SCENARIO_NO_TRADE: SimCandle[] = [
  { timestamp: '2026-12-14 09:15', open: 1000, high: 1025, low: 990, close: 1005, volume: 100000 },
  { timestamp: '2026-12-14 10:00', open: 1005, high: 1020, low: 995, close: 1008, volume: 100000 },
  { timestamp: '2026-12-14 12:00', open: 1008, high: 1015, low: 1002, close: 1010, volume: 90000 },
];

export const DashboardPage: React.FC = () => {
  const { savedCapitalInr, saveCapital, riskState, positions, environment, closePosition } = usePlatform();

  const [editingCapital, setEditingCapital] = useState(false);
  const [capitalInput, setCapitalInput] = useState(String(savedCapitalInr));
  const [chartSymbol, setChartSymbol] = useState('NIFTY 50');
  const [chartInterval, setChartInterval] = useState<'5m' | '15m' | '1h'>('5m');
  const [liveCandles, setLiveCandles] = useState<CandlePoint[]>(DEMO_NIFTY_CANDLES);
  const [feedLabel, setFeedLabel] = useState<string>('DEMO SAMPLE (Connect Backend for Live NSE)');
  const [livePriceInfo, setLivePriceInfo] = useState<{ price: number; changePct: number } | null>(null);
  const [loadingMarket, setLoadingMarket] = useState(false);

  const [engineResult, setEngineResult] = useState<AutotradeResult | null>(() =>
    runClientAutotradeEngine({
      symbol: 'RELIANCE-EQ',
      savedCapital: savedCapitalInr,
      candles: SCENARIO_VWAP,
      dailyTurnoverCr: 1840,
      majorNewsEvent: false,
      mode: environment,
    })
  );

  const loadRealNseChart = async (sym = chartSymbol, tf = chartInterval) => {
    if (!isBackendConfigured()) {
      setFeedLabel('DEMO SAMPLE (Set Backend URL in Angel One Setup for Real NSE)');
      return;
    }
    setLoadingMarket(true);
    try {
      const data = await backendApi.getMarketCandles(sym, tf, '5d');
      setLiveCandles(data.candles);
      setLivePriceInfo({ price: data.latestPrice, changePct: data.changePct });
      setFeedLabel(
        data.source === 'ANGELONE_SMARTAPI'
          ? 'ANGEL ONE REAL-TIME NSE FEED'
          : 'REAL NSE MARKET FEED (Public OHLCV)'
      );
    } catch {
      setFeedLabel('DEMO SAMPLE (Start Backend for Real NSE Data)');
      setLiveCandles(DEMO_NIFTY_CANDLES);
      setLivePriceInfo(null);
    } finally {
      setLoadingMarket(false);
    }
  };

  useEffect(() => {
    loadRealNseChart();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const runOnRealNseData = async () => {
    setLoadingMarket(true);
    try {
      const res = await backendApi.runAutotradeOnRealNse(
        chartSymbol,
        chartInterval === '1h' ? '15m' : chartInterval,
        environment === 'LIVE' ? 'LIVE' : 'PAPER'
      );
      setEngineResult(res.autotradeResult);
    } catch {
      // Fallback gracefully if backend offline
      executeScenario('VWAP');
    } finally {
      setLoadingMarket(false);
    }
  };

  const realized = environment === 'DEMO' ? riskState.realizedPnlInr : 0;
  const unrealized = positions.reduce((acc, p) => acc + p.unrealizedPnlInr, 0);
  const charges = environment === 'DEMO' ? riskState.estimatedChargesInr : 0;
  const netPnl = realized + unrealized - charges;
  const onePctRisk = Number((savedCapitalInr * 0.01).toFixed(2));

  const handleSaveCapital = async (e: React.FormEvent) => {
    e.preventDefault();
    const val = Number(capitalInput);
    if (val > 0) {
      await saveCapital(val);
      setEditingCapital(false);
      // Re-run current view with updated capital
      setEngineResult(
        runClientAutotradeEngine({
          symbol: 'RELIANCE-EQ',
          savedCapital: val,
          candles: SCENARIO_VWAP,
          dailyTurnoverCr: 1840,
          majorNewsEvent: false,
          mode: environment,
        })
      );
    }
  };

  const executeScenario = async (scenario: 'VWAP' | 'BREAKOUT' | 'NONE') => {
    const candles =
      scenario === 'VWAP' ? SCENARIO_VWAP : scenario === 'BREAKOUT' ? SCENARIO_1H_BREAKOUT : SCENARIO_NO_TRADE;
    const symbol = scenario === 'VWAP' ? 'RELIANCE-EQ' : 'INFY-EQ';
    const majorNewsEvent = scenario === 'NONE';

    if (isBackendConfigured() && environment !== 'DEMO') {
      try {
        const res = await backendApi.runAutotrade({
          symbol,
          candles,
          daily_turnover_inr: 1_840_000_000,
          major_news_event: majorNewsEvent,
          execution_mode: environment,
        });
        setEngineResult(res);
        return;
      } catch {
        // Fallback to local engine if backend unreachable
      }
    }

    setEngineResult(
      runClientAutotradeEngine({
        symbol,
        savedCapital: savedCapitalInr,
        candles,
        dailyTurnoverCr: 1840,
        majorNewsEvent,
        mode: environment,
      })
    );
  };

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-100">Autotrading Overview</h1>
          <p className="mt-0.5 text-sm text-slate-400">
            Primary: <strong className="text-cyan-300">VWAP Pullback</strong> → Automatic Failover:{' '}
            <strong className="text-slate-200">1-Hour Breakout</strong> · Always uses your latest saved capital.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Link
            to="/terminal"
            className="flex items-center gap-2 rounded-lg bg-cyan-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-cyan-500"
          >
            <CandlestickChart className="h-4 w-4" /> Open Trade Terminal
          </Link>
          <Link
            to="/marketplace"
            className="flex items-center gap-2 rounded-lg border border-slate-700 bg-[#0f1523] px-3.5 py-2 text-xs font-medium text-slate-200 hover:border-slate-600"
          >
            View Strategy Rules
          </Link>
        </div>
      </div>

      {/* 4 Spacious Hero Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {/* Editable Saved Capital Card */}
        <div className="rounded-xl border border-cyan-500/30 bg-[#0f1523] p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-400">
            <span>Saved Trading Capital</span>
            <button
              onClick={() => {
                setCapitalInput(String(savedCapitalInr));
                setEditingCapital((v) => !v);
              }}
              className="flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-cyan-400 hover:bg-cyan-500/10"
            >
              <Pencil className="h-3 w-3" /> Edit
            </button>
          </div>

          {editingCapital ? (
            <form onSubmit={handleSaveCapital} className="mt-2 flex items-center gap-2">
              <input
                type="number"
                min={1000}
                step={500}
                value={capitalInput}
                onChange={(e) => setCapitalInput(e.target.value)}
                className="w-full rounded-md border border-cyan-500/50 bg-[#090d16] px-2.5 py-1.5 font-mono text-sm text-slate-100 focus:outline-none"
              />
              <button
                type="submit"
                className="flex items-center gap-1 rounded-md bg-cyan-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-cyan-500"
              >
                <Save className="h-3.5 w-3.5" /> Save
              </button>
            </form>
          ) : (
            <div className="mt-2 flex items-center gap-2 font-mono text-2xl font-bold text-slate-100">
              <Wallet className="h-5 w-5 text-cyan-400" />
              <span>₹{savedCapitalInr.toLocaleString('en-IN')}</span>
            </div>
          )}
          <div className="mt-1.5 text-xs text-slate-400">
            1% Risk Per Trade: <strong className="font-mono text-cyan-300">₹{onePctRisk.toLocaleString('en-IN')}</strong>
          </div>
        </div>

        <div className="rounded-xl border border-slate-800/90 bg-[#0f1523] p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-400">
            <span>Today&apos;s Net Profit / Loss</span>
            <TrendingUp className="h-4 w-4 text-emerald-400" />
          </div>
          <div
            className={`mt-2 font-mono text-2xl font-bold ${netPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}
          >
            {netPnl >= 0 ? '+' : ''}₹{netPnl.toFixed(0)}
          </div>
          <div className="mt-1.5 text-xs text-slate-400">
            Realized: ₹{realized.toFixed(0)} · Open: ₹{unrealized.toFixed(0)} · Fees: ₹{charges}
          </div>
        </div>

        <div className="rounded-xl border border-slate-800/90 bg-[#0f1523] p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-400">
            <span>Failover Engine Status</span>
            <StatusBadge
              label={engineResult?.strategy_used ?? 'READY'}
              variant={engineResult?.trade_valid ? 'emerald' : 'amber'}
            />
          </div>
          <div className="mt-2 text-lg font-bold text-slate-100">
            {engineResult?.trade_valid ? `${engineResult.direction} ${engineResult.quantity} Qty` : 'No valid trade today'}
          </div>
          <div className="mt-1.5 text-xs text-slate-400">
            Failover Triggered: {engineResult?.failover_triggered ? 'Yes (Strategy 2)' : 'No (Primary)'}
          </div>
        </div>

        <div className="rounded-xl border border-slate-800/90 bg-[#0f1523] p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-400">
            <span>Angel One API & Square-Off</span>
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
          </div>
          <div className="mt-2 text-lg font-bold text-slate-100">3:15 PM Auto Exit</div>
          <div className="mt-1.5 text-xs text-slate-400">
            Dynamic SL/Target (VWAP) · Fixed 15/30 (Breakout)
          </div>
        </div>
      </div>

      {/* Main Content: Autotrader JSON Runner + Chart */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        <div className="space-y-6 xl:col-span-7">
          {/* Real NSE Symbol & Timeframe Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-[#0f1523] p-3.5 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={chartSymbol}
                onChange={(e) => {
                  const s = e.target.value;
                  setChartSymbol(s);
                  loadRealNseChart(s, chartInterval);
                }}
                className="rounded-lg border border-slate-700 bg-[#090d16] px-2.5 py-1.5 font-mono text-slate-100"
              >
                <option value="NIFTY 50">NIFTY 50 (NSE)</option>
                <option value="SENSEX">SENSEX (BSE)</option>
                <option value="BANKNIFTY">BANKNIFTY (NSE)</option>
                <option value="RELIANCE-EQ">RELIANCE-EQ</option>
                <option value="HDFCBANK-EQ">HDFCBANK-EQ</option>
                <option value="INFY-EQ">INFY-EQ</option>
                <option value="TCS-EQ">TCS-EQ</option>
                <option value="ICICIBANK-EQ">ICICIBANK-EQ</option>
                <option value="SBIN-EQ">SBIN-EQ</option>
              </select>
              <select
                value={chartInterval}
                onChange={(e) => {
                  const tf = e.target.value as '5m' | '15m' | '1h';
                  setChartInterval(tf);
                  loadRealNseChart(chartSymbol, tf);
                }}
                className="rounded-lg border border-slate-700 bg-[#090d16] px-2.5 py-1.5 font-mono text-slate-100"
              >
                <option value="5m">5m</option>
                <option value="15m">15m</option>
                <option value="1h">1h</option>
              </select>
              <button
                onClick={() => loadRealNseChart(chartSymbol, chartInterval)}
                disabled={loadingMarket}
                className="flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-slate-200 hover:bg-slate-700"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingMarket ? 'animate-spin' : ''}`} /> Refresh NSE
              </button>
            </div>
            <div className="flex items-center gap-2 font-mono">
              {livePriceInfo && (
                <span className={livePriceInfo.changePct >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                  ₹{livePriceInfo.price.toLocaleString('en-IN')} ({livePriceInfo.changePct >= 0 ? '+' : ''}
                  {livePriceInfo.changePct}%)
                </span>
              )}
              <StatusBadge
                label={feedLabel}
                variant={feedLabel.includes('REAL') ? 'emerald' : 'amber'}
              />
            </div>
          </div>

          <PriceChart
            candles={liveCandles}
            height={300}
            title={`${chartSymbol} (${chartInterval}) — ${feedLabel}`}
          />

          {/* Open Positions */}
          <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-5">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-100">Open Positions ({positions.length})</h2>
              <Link to="/positions" className="text-xs text-cyan-400 hover:underline">
                View All & Orders →
              </Link>
            </div>
            {positions.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-800 py-6 text-center text-xs text-slate-400">
                No open positions right now.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-800 text-[11px] uppercase text-slate-400">
                    <tr>
                      <th className="py-2 pr-3">Stock</th>
                      <th className="py-2 pr-3">Strategy</th>
                      <th className="py-2 pr-3">Qty</th>
                      <th className="py-2 pr-3">Entry</th>
                      <th className="py-2 pr-3">SL / Target</th>
                      <th className="py-2 pr-3">P&L</th>
                      <th className="py-2 text-right">Exit</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 font-mono">
                    {positions.map((pos) => (
                      <tr key={pos.id}>
                        <td className="py-2.5 pr-3 font-semibold text-slate-100">{pos.symbol}</td>
                        <td className="py-2.5 pr-3 font-sans text-slate-300">{pos.strategyName}</td>
                        <td className="py-2.5 pr-3">{pos.quantity}</td>
                        <td className="py-2.5 pr-3">₹{pos.entryPremium.toFixed(2)}</td>
                        <td className="py-2.5 pr-3">
                          <span className="text-rose-400">₹{pos.stopLossPrice}</span> /{' '}
                          <span className="text-emerald-400">₹{pos.targetPrice}</span>
                        </td>
                        <td
                          className={`py-2.5 pr-3 font-semibold ${
                            pos.unrealizedPnlInr >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {pos.unrealizedPnlInr >= 0 ? '+' : ''}₹{pos.unrealizedPnlInr.toFixed(2)}
                        </td>
                        <td className="py-2.5 text-right">
                          <button
                            onClick={() => closePosition(pos.id)}
                            className="rounded border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 font-sans text-xs text-rose-300 hover:bg-rose-500/20"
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

        {/* Right Column: Live Autotrading Engine & JSON Output */}
        <div className="space-y-6 xl:col-span-5">
          <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Cpu className="h-4 w-4 text-cyan-400" />
                <h2 className="text-sm font-semibold text-slate-100">Autotrading Engine Decision (JSON)</h2>
              </div>
            </div>

            <div className="mt-3 flex flex-wrap gap-2">
              <button
                onClick={runOnRealNseData}
                disabled={loadingMarket}
                className="flex items-center gap-1 rounded-md bg-cyan-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
              >
                <Play className="h-3 w-3" /> Run on Real NSE ({chartSymbol})
              </button>
              <button
                onClick={() => executeScenario('VWAP')}
                className="flex items-center gap-1 rounded-md bg-emerald-600/90 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
              >
                <Play className="h-3 w-3" /> Test Strategy 1 (VWAP)
              </button>
              <button
                onClick={() => executeScenario('BREAKOUT')}
                className="flex items-center gap-1 rounded-md border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-medium text-cyan-300 hover:bg-cyan-500/25"
              >
                Test Failover → 1-Hr Breakout
              </button>
              <button
                onClick={() => executeScenario('NONE')}
                className="rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-700"
              >
                Test No Valid Trade
              </button>
            </div>

            {engineResult && (
              <pre className="mt-3 max-h-72 overflow-auto rounded-lg border border-slate-800 bg-[#090d16] p-3 font-mono text-[11px] leading-relaxed text-cyan-200">
                {JSON.stringify(engineResult, null, 2)}
              </pre>
            )}

            <div className="mt-4 space-y-2 border-t border-slate-800 pt-3 text-xs text-slate-300">
              <div className="flex items-start gap-2">
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                <span>
                  <strong>Strategy 1 (9:45–11:30 AM):</strong> 1% risk, VWAP pullback + volume &gt; 20-avg, ≥ ₹50 Cr
                  turnover, 1:2.5 target.
                </span>
              </div>
              <div className="flex items-start gap-2">
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-cyan-400" />
                <span>
                  <strong>Strategy 2 Failover:</strong> 9:15–10:15 1-Hr High/Low + EMA5/12 + RSI 14, Fixed 15pt SL /
                  30pt Target.
                </span>
              </div>
            </div>
          </div>

          <RiskMeter riskState={riskState} compact />
        </div>
      </div>
    </div>
  );
};
