import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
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
import { StatusBadge } from '../components/common/StatusBadge';
import { CandlePoint, PriceChart } from '../components/charts/PriceChart';
import { DEMO_NIFTY_CANDLES } from '../data/demoData';
import { AutotradeResult, backendApi, isBackendConfigured } from '../services/api';
import { runClientAutotradeEngine, SimCandle } from '../services/autotradeEngine';

const SAMPLE_VWAP_SCAN: SimCandle[] = [
  { timestamp: '2026-12-14 09:15', open: 24310, high: 24332, low: 24298, close: 24325, volume: 100000 },
  { timestamp: '2026-12-14 09:30', open: 24325, high: 24348, low: 24318, close: 24342, volume: 110000 },
  { timestamp: '2026-12-14 09:45', open: 24342, high: 24365, low: 24335, close: 24358, volume: 120000 },
  { timestamp: '2026-12-14 10:00', open: 24358, high: 24370, low: 24345, close: 24352, volume: 95000 },
  { timestamp: '2026-12-14 10:15', open: 24352, high: 24362, low: 24341, close: 24355, volume: 90000 },
  { timestamp: '2026-12-14 10:30', open: 24355, high: 24388, low: 24350, close: 24382, volume: 180000 },
];

export const DashboardPage: React.FC = () => {
  const {
    savedCapitalInr,
    requiredCapitalInr,
    meetsStrategyRequirement,
    saveCapital,
    fetchBrokerBalance,
    riskState,
    positions,
    environment,
    closePosition,
  } = usePlatform();

  const [editingCapital, setEditingCapital] = useState(false);
  const [capitalInput, setCapitalInput] = useState(String(savedCapitalInr));
  const [balanceNotice, setBalanceNotice] = useState<{ ok: boolean; msg: string } | null>(null);
  const [fetchingBalance, setFetchingBalance] = useState(false);
  const [chartSymbol, setChartSymbol] = useState<'NIFTY 50' | 'SENSEX'>('NIFTY 50');
  const [chartInterval, setChartInterval] = useState<'5m' | '15m' | '1h'>('5m');
  const [liveCandles, setLiveCandles] = useState<CandlePoint[]>(() =>
    isBackendConfigured() ? [] : DEMO_NIFTY_CANDLES
  );
  const [feedLabel, setFeedLabel] = useState<string>(
    isBackendConfigured() ? 'Connecting...' : 'Sample Data'
  );
  const [livePriceInfo, setLivePriceInfo] = useState<{ price: number; changePct: number } | null>(null);
  const [loadingMarket, setLoadingMarket] = useState(false);
  const [showTechnicalDetails, setShowTechnicalDetails] = useState(false);

  const [engineResult, setEngineResult] = useState<AutotradeResult | null>(() =>
    runClientAutotradeEngine({
      symbol: 'NIFTY 50',
      savedCapital: savedCapitalInr,
      candles: SAMPLE_VWAP_SCAN,
      dailyTurnoverCr: 1840,
      majorNewsEvent: false,
      mode: environment,
    })
  );

  const loadRealNseChart = async (sym = chartSymbol, tf = chartInterval) => {
    if (!isBackendConfigured()) {
      setFeedLabel('Sample Data');
      setLiveCandles(DEMO_NIFTY_CANDLES);
      return;
    }
    setLoadingMarket(true);
    try {
      const data = await backendApi.getMarketCandles(sym, tf, '5d');
      setLiveCandles(data.candles);
      setLivePriceInfo({ price: data.latestPrice, changePct: data.changePct });
      setFeedLabel(data.source === 'ANGELONE_SMARTAPI' ? 'Angel One Live' : 'Live NSE/BSE');
    } catch {
      setFeedLabel('Sample Data (Backend Offline)');
      setLiveCandles((prev) => (prev.length > 0 ? prev : DEMO_NIFTY_CANDLES));
      setLivePriceInfo(null);
    } finally {
      setLoadingMarket(false);
    }
  };

  useEffect(() => {
    loadRealNseChart();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const checkMarketNow = async () => {
    setLoadingMarket(true);
    try {
      const res = await backendApi.runAutotradeOnRealNse(
        chartSymbol,
        chartInterval === '1h' ? '15m' : chartInterval,
        environment === 'LIVE' ? 'LIVE' : 'PAPER'
      );
      setEngineResult(res.autotradeResult);
    } catch {
      setEngineResult(
        runClientAutotradeEngine({
          symbol: chartSymbol,
          savedCapital: savedCapitalInr,
          candles: SAMPLE_VWAP_SCAN,
          dailyTurnoverCr: 1840,
          majorNewsEvent: false,
          mode: environment,
        })
      );
    } finally {
      setLoadingMarket(false);
    }
  };

  const realized = environment === 'DEMO' ? riskState.realizedPnlInr : 0;
  const unrealized = positions.reduce((acc, p) => acc + p.unrealizedPnlInr, 0);
  const charges = environment === 'DEMO' ? riskState.estimatedChargesInr : 0;
  const netPnl = realized + unrealized - charges;
  const onePctRisk = Number((savedCapitalInr * 0.01).toFixed(2));
  const dailyBudgetRemaining = Math.max(0, riskState.dailyMaxLossInr + Math.min(0, netPnl));

  const handleSaveCapital = async (e: React.FormEvent) => {
    e.preventDefault();
    const val = Number(capitalInput);
    if (val > 0) {
      await saveCapital(val);
      setEditingCapital(false);
      await checkMarketNow();
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      {/* Clean Page Title */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-100">Home Overview</h1>
          <p className="mt-1 text-sm text-slate-400">
            Single-mode automated <strong className="text-slate-200">Angel One Live Trading</strong> for{' '}
            <strong className="text-slate-200">NIFTY 50</strong> &amp; <strong className="text-slate-200">SENSEX</strong>{' '}
            (runs Mon–Fri even when offline).
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link
            to="/backtest"
            className="rounded-xl border border-slate-700 bg-slate-800 px-4 py-2.5 text-xs font-semibold text-slate-200 transition hover:bg-slate-700"
          >
            Verify in Backtest
          </Link>
          <Link
            to="/terminal"
            className="rounded-xl bg-cyan-600 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-cyan-500"
          >
            Open Live Trading →
          </Link>
        </div>
      </div>

      {/* 3 Simple Top Summary Cards */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {/* Card 1: Capital */}
        <div className="rounded-2xl border border-slate-800/80 bg-[#0f1523] p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-400">My Trading Capital</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={fetchingBalance}
                onClick={async () => {
                  setFetchingBalance(true);
                  const res = await fetchBrokerBalance();
                  setBalanceNotice(res);
                  setFetchingBalance(false);
                  await checkMarketNow();
                }}
                className="flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-700 disabled:opacity-50"
                title="Fetch available balance from Angel One"
              >
                <RefreshCw className={`h-3 w-3 ${fetchingBalance ? 'animate-spin' : ''}`} />
                Fetch Balance
              </button>
              <button
                onClick={() => {
                  setCapitalInput(String(savedCapitalInr));
                  setEditingCapital((v) => !v);
                }}
                className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-cyan-400 hover:bg-cyan-500/10"
              >
                <Pencil className="h-3 w-3" /> Edit
              </button>
            </div>
          </div>

          {editingCapital ? (
            <form onSubmit={handleSaveCapital} className="mt-3 flex items-center gap-2">
              <input
                type="number"
                min={1000}
                step={500}
                value={capitalInput}
                onChange={(e) => setCapitalInput(e.target.value)}
                className="w-full rounded-lg border border-cyan-500/50 bg-[#090d16] px-3 py-1.5 font-mono text-sm text-slate-100 focus:outline-none"
              />
              <button
                type="submit"
                className="flex items-center gap-1 rounded-lg bg-cyan-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-cyan-500"
              >
                <Save className="h-3.5 w-3.5" /> Save
              </button>
            </form>
          ) : (
            <div className="mt-3 flex items-center gap-2.5 font-mono text-2xl font-bold text-slate-100">
              <Wallet className="h-5 w-5 text-cyan-400" />
              <span>₹{savedCapitalInr.toLocaleString('en-IN')}</span>
            </div>
          )}
          <p className="mt-2 text-xs text-slate-400">
            1% risk: <strong className="text-slate-200">₹{onePctRisk.toLocaleString('en-IN')}</strong> ·{' '}
            <span className={meetsStrategyRequirement ? 'text-emerald-400' : 'text-amber-400'}>
              {meetsStrategyRequirement
                ? `Meets ₹${requiredCapitalInr.toLocaleString('en-IN')} min`
                : `Needs ₹${requiredCapitalInr.toLocaleString('en-IN')} min (Trades Paused)`}
            </span>
          </p>
          {balanceNotice && (
            <div className={`mt-2 text-[11px] ${balanceNotice.ok ? 'text-emerald-300' : 'text-amber-300'}`}>
              {balanceNotice.msg}
            </div>
          )}
        </div>

        {/* Card 2: Today's P&L */}
        <div className="rounded-2xl border border-slate-800/80 bg-[#0f1523] p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-400">Today&apos;s Profit / Loss</span>
            <TrendingUp className="h-4 w-4 text-emerald-400" />
          </div>
          <div
            className={`mt-3 font-mono text-2xl font-bold ${netPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}
          >
            {netPnl >= 0 ? '+' : ''}₹{netPnl.toFixed(0)}
          </div>
          <p className="mt-2 text-xs text-slate-400">
            Realized: ₹{realized.toFixed(0)} · Open: ₹{unrealized.toFixed(0)} · Est. Fees: ₹{charges}
          </p>
        </div>

        {/* Card 3: Daily Safety Guard */}
        <div className="rounded-2xl border border-slate-800/80 bg-[#0f1523] p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-400">Daily Safety Limit</span>
            <StatusBadge
              label={riskState.emergencyShutdownActive ? 'Paused' : 'Protected'}
              variant={riskState.emergencyShutdownActive ? 'rose' : 'emerald'}
            />
          </div>
          <div className="mt-3 flex items-center gap-2 font-mono text-2xl font-bold text-slate-100">
            <ShieldCheck className="h-5 w-5 text-emerald-400" />
            <span>₹{dailyBudgetRemaining.toFixed(0)} left</span>
          </div>
          <p className="mt-2 text-xs text-slate-400">
            Max loss cap: ₹{riskState.dailyMaxLossInr}/day · Auto-closes all trades at 3:15 PM
          </p>
        </div>
      </div>

      {/* Main Content: Live Chart + Plain-English Bot Summary */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* Left: Live Chart & Active Positions */}
        <div className="space-y-6 xl:col-span-7">
          <div className="rounded-2xl border border-slate-800/80 bg-[#0f1523] p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2">
                <div className="flex rounded-lg border border-slate-800 bg-[#090d16] p-1">
                  {(['NIFTY 50', 'SENSEX'] as const).map((sym) => (
                    <button
                      key={sym}
                      onClick={() => {
                        setChartSymbol(sym);
                        loadRealNseChart(sym, chartInterval);
                      }}
                      className={`rounded-md px-3 py-1 font-semibold transition ${
                        chartSymbol === sym ? 'bg-cyan-600 text-white' : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {sym}
                    </button>
                  ))}
                </div>
                <select
                  value={chartInterval}
                  onChange={(e) => {
                    const tf = e.target.value as '5m' | '15m' | '1h';
                    setChartInterval(tf);
                    loadRealNseChart(chartSymbol, tf);
                  }}
                  className="rounded-lg border border-slate-800 bg-[#090d16] px-2.5 py-1.5 font-mono text-slate-200"
                >
                  <option value="5m">5 min</option>
                  <option value="15m">15 min</option>
                  <option value="1h">1 hour</option>
                </select>
                <button
                  onClick={() => loadRealNseChart(chartSymbol, chartInterval)}
                  disabled={loadingMarket}
                  className="flex items-center gap-1 rounded-lg border border-slate-800 bg-[#090d16] px-2.5 py-1.5 text-slate-300 hover:text-white"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loadingMarket ? 'animate-spin' : ''}`} />
                </button>
              </div>

              <div className="flex items-center gap-2 font-mono">
                {livePriceInfo && (
                  <span className={livePriceInfo.changePct >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                    ₹{livePriceInfo.price.toLocaleString('en-IN')} ({livePriceInfo.changePct >= 0 ? '+' : ''}
                    {livePriceInfo.changePct}%)
                  </span>
                )}
                <StatusBadge label={feedLabel} variant={feedLabel.includes('Live') ? 'emerald' : 'amber'} />
              </div>
            </div>

            <PriceChart
              candles={liveCandles}
              height={320}
              resetViewKey={`${chartSymbol}-${chartInterval}`}
              title={`${chartSymbol} (${chartInterval})`}
            />
          </div>

          {/* Open Positions */}
          <div className="rounded-2xl border border-slate-800/80 bg-[#0f1523] p-5">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-100">Open Trades ({positions.length})</h2>
              <Link to="/positions" className="text-xs text-cyan-400 hover:underline">
                View All →
              </Link>
            </div>
            {positions.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-800 py-6 text-center text-xs text-slate-400">
                No open trades right now.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-800 text-[11px] text-slate-400">
                    <tr>
                      <th className="py-2 pr-3">Market</th>
                      <th className="py-2 pr-3">Strategy</th>
                      <th className="py-2 pr-3">Entry</th>
                      <th className="py-2 pr-3">SL / Target</th>
                      <th className="py-2 pr-3">P&amp;L</th>
                      <th className="py-2 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 font-mono">
                    {positions.map((pos) => (
                      <tr key={pos.id}>
                        <td className="py-2.5 pr-3 font-semibold text-slate-100">{pos.symbol}</td>
                        <td className="py-2.5 pr-3 font-sans text-slate-300">{pos.strategyName}</td>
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
                            className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 font-sans text-xs text-rose-300 hover:bg-rose-500/20"
                          >
                            Close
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

        {/* Right: Plain-English Bot Decision Card */}
        <div className="space-y-5 xl:col-span-5">
          <div className="rounded-2xl border border-slate-800/80 bg-[#0f1523] p-5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Cpu className="h-4 w-4 text-cyan-400" />
                <h2 className="text-sm font-semibold text-slate-100">Auto-Trader Status</h2>
              </div>
              <StatusBadge
                label={engineResult?.trade_valid ? 'Signal Found' : 'Waiting'}
                variant={engineResult?.trade_valid ? 'emerald' : 'amber'}
              />
            </div>

            {engineResult?.trade_valid ? (
              <div className="mt-4 space-y-3">
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-xs text-emerald-100">
                  <div className="font-semibold">
                    {engineResult.strategy_used} — {engineResult.direction === 'BUY' ? 'Buy (Long)' : 'Sell (Short)'}{' '}
                    Setup Ready
                  </div>
                  <div className="mt-1 text-emerald-200/80">
                    {engineResult.failover_triggered
                      ? 'Primary VWAP strategy did not trigger, so Backup Strategy 2 (1-Hour Breakout) took over.'
                      : 'Primary Strategy 1 (VWAP Pullback) confirmed all safety checks.'}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5 font-mono text-xs">
                  <div className="rounded-xl border border-slate-800 bg-[#090d16] p-3">
                    <div className="text-[11px] text-slate-400">Entry Price</div>
                    <div className="mt-0.5 text-sm font-bold text-slate-100">₹{engineResult.entry_price}</div>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-[#090d16] p-3">
                    <div className="text-[11px] text-slate-400">Quantity</div>
                    <div className="mt-0.5 text-sm font-bold text-slate-100">{engineResult.quantity}</div>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-[#090d16] p-3">
                    <div className="text-[11px] text-slate-400">Stop-Loss</div>
                    <div className="mt-0.5 text-sm font-bold text-rose-400">₹{engineResult.stop_loss}</div>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-[#090d16] p-3">
                    <div className="text-[11px] text-slate-400">Target</div>
                    <div className="mt-0.5 text-sm font-bold text-emerald-400">₹{engineResult.target}</div>
                  </div>
                </div>
              </div>
            ) : !meetsStrategyRequirement ? (
              <div className="mt-4 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-100">
                <div className="font-semibold text-amber-300">
                  Capital Below Strategy Requirement — No Trade Will Be Taken
                </div>
                <p className="mt-1 leading-relaxed text-amber-200/80">
                  Your current trading capital is <strong>₹{savedCapitalInr.toLocaleString('en-IN')}</strong>, which is
                  below the <strong>₹{requiredCapitalInr.toLocaleString('en-IN')}</strong> minimum needed for VWAP
                  Pullback / 1-Hour Breakout. Fetch your Angel One balance or update capital when funded.
                </p>
              </div>
            ) : (
              <div className="mt-4 rounded-xl border border-slate-800 bg-[#090d16] p-4 text-xs text-slate-300">
                <div className="font-semibold text-slate-100">No trade yet for {chartSymbol}</div>
                <p className="mt-1 leading-relaxed text-slate-400">
                  Both strategies checked the latest candles and stayed out because market conditions did not meet the
                  safety rules. Your capital remains safe.
                </p>
              </div>
            )}

            <button
              onClick={checkMarketNow}
              disabled={loadingMarket}
              className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-cyan-600 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-cyan-500 disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" />
              {loadingMarket ? 'Checking Live Market...' : `Check ${chartSymbol} Market Now`}
            </button>

            {/* Simple Rule Summary */}
            <div className="mt-4 space-y-2 border-t border-slate-800/80 pt-4 text-xs text-slate-400">
              <div className="flex items-start gap-2">
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                <span>
                  <strong className="text-slate-200">Step 1 — VWAP Pullback (9:45–11:30 AM):</strong> Enters on clean
                  VWAP trend retests with auto-trailing stop-loss and 2.5× target.
                </span>
              </div>
              <div className="flex items-start gap-2">
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-cyan-400" />
                <span>
                  <strong className="text-slate-200">Step 2 — 1-Hour Breakout Backup:</strong> Activates if Step 1 skips,
                  using 15 pt stop-loss and 30 pt target.
                </span>
              </div>
            </div>

            {/* Optional Technical JSON Drawer (Hidden by Default) */}
            {engineResult && (
              <div className="mt-4 border-t border-slate-800/80 pt-3">
                <button
                  type="button"
                  onClick={() => setShowTechnicalDetails((v) => !v)}
                  className="flex items-center gap-1.5 text-[11px] font-medium text-slate-400 hover:text-slate-200"
                >
                  {showTechnicalDetails ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                  Technical Details (Developer View)
                </button>
                {showTechnicalDetails && (
                  <pre className="mt-2 max-h-56 overflow-auto rounded-xl border border-slate-800 bg-[#090d16] p-3 font-mono text-[11px] text-cyan-200">
                    {JSON.stringify(engineResult, null, 2)}
                  </pre>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
