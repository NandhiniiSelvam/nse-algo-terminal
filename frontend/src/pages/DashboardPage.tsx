import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CheckCircle2,
  Clock,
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
import { AutotradeResult, backendApi, isBackendConfigured, SchedulerStatusResponse } from '../services/api';
import { runClientAutotradeEngine, SimCandle } from '../services/autotradeEngine';
import { useLiveAngelOneStream } from '../hooks/useLiveAngelOneStream';
import { applyLiveTickToCandles, mergeFreshCandles } from '../utils/liveCandlePatch';

const SCHED_CACHE_KEY = 'apex_cache_sched_status_v1';

function readCachedJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeCachedJson(key: string, val: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch {
    // ignore storage quota
  }
}

interface MarketTradeItem {
  id: string;
  symbol: string;
  underlying?: string;
  strategyName: string;
  side?: string;
  entryPrice: number;
  currentOrExitPrice: number;
  stopLoss?: number;
  target?: number;
  quantity: number;
  pnl: number;
  statusLabel: string;
  isOpen: boolean;
}

const SAMPLE_VWAP_SCAN: SimCandle[] = [
  { timestamp: '2026-12-14 09:15', open: 24310, high: 24332, low: 24298, close: 24325, volume: 100000 },
  { timestamp: '2026-12-14 09:30', open: 24325, high: 24348, low: 24318, close: 24342, volume: 110000 },
  { timestamp: '2026-12-14 09:45', open: 24342, high: 24365, low: 24335, close: 24358, volume: 120000 },
  { timestamp: '2026-12-14 10:00', open: 24358, high: 24370, low: 24345, close: 24352, volume: 95000 },
  { timestamp: '2026-12-14 10:15', open: 24352, high: 24362, low: 24341, close: 24355, volume: 90000 },
  { timestamp: '2026-12-14 10:30', open: 24355, high: 24388, low: 24350, close: 24382, volume: 180000 },
];

interface MarketSectionProps {
  symbol: 'NIFTY 50' | 'SENSEX';
  tabPath: '/nifty' | '/sensex';
  subtitle: string;
  savedCapitalInr: number;
  requiredCapitalInr: number;
  meetsStrategyRequirement: boolean;
  openTrades: MarketTradeItem[];
  closedTrades: MarketTradeItem[];
  brokerFills?: NonNullable<SchedulerStatusResponse['brokerFills']>;
  closingPosId?: string | null;
  onCloseTrade?: (positionId: string) => Promise<void>;
  onSignalApproved?: (msg: string, ok: boolean) => void;
  liveTick?: { price: number; unixTime: number; source: string } | null;
}

const MarketDashboardSection: React.FC<MarketSectionProps> = ({
  symbol,
  tabPath,
  subtitle,
  savedCapitalInr,
  requiredCapitalInr,
  meetsStrategyRequirement,
  openTrades,
  closedTrades,
  brokerFills = [],
  closingPosId,
  onCloseTrade,
  onSignalApproved,
  liveTick,
}) => {
  const [tf, setTf] = useState<'5m' | '15m' | '1h'>('5m');
  const candleCacheKey = `apex_cache_candles_${symbol}_${tf}`;
  const initialCachedCandles = isBackendConfigured()
    ? readCachedJson<{ candles: CandlePoint[]; latestPrice: number; changePct: number; source: string }>(candleCacheKey)
    : null;
  const [candles, setCandles] = useState<CandlePoint[]>(() =>
    initialCachedCandles?.candles?.length
      ? initialCachedCandles.candles
      : isBackendConfigured()
        ? []
        : DEMO_NIFTY_CANDLES
  );
  const [feedLabel, setFeedLabel] = useState<string>(
    initialCachedCandles?.source === 'ANGELONE_SMARTAPI'
      ? 'Angel One Live'
      : isBackendConfigured()
        ? 'Connecting...'
        : 'Sample Data'
  );
  const [quote, setQuote] = useState<{ price: number; changePct: number } | null>(
    initialCachedCandles ? { price: initialCachedCandles.latestPrice, changePct: initialCachedCandles.changePct } : null
  );
  const [loading, setLoading] = useState(false);
  const [approvingSignal, setApprovingSignal] = useState(false);
  const [signalNotice, setSignalNotice] = useState<{ ok: boolean; msg: string } | null>(null);
  const [signal, setSignal] = useState<AutotradeResult | null>(() =>
    isBackendConfigured() || symbol === 'SENSEX'
      ? null
      : runClientAutotradeEngine({
          symbol,
          savedCapital: savedCapitalInr,
          candles: SAMPLE_VWAP_SCAN,
          dailyTurnoverCr: 1840,
          majorNewsEvent: false,
          mode: 'LIVE',
          minRequiredCapital: requiredCapitalInr,
        })
  );

  const loadMarket = async (intervalVal = tf) => {
    if (!isBackendConfigured()) {
      setFeedLabel('Sample Data');
      setCandles(DEMO_NIFTY_CANDLES);
      return;
    }
    setLoading(true);
    try {
      const data = await backendApi.getMarketCandles(symbol, intervalVal, '5d');
      setCandles((prev) => mergeFreshCandles(prev, data.candles));
      setQuote({ price: data.latestPrice, changePct: data.changePct });
      setFeedLabel(data.source === 'ANGELONE_SMARTAPI' ? 'Angel One Live' : 'Live Market');
      writeCachedJson(`apex_cache_candles_${symbol}_${intervalVal}`, {
        candles: data.candles.slice(-180),
        latestPrice: data.latestPrice,
        changePct: data.changePct,
        source: data.source,
      });
    } catch {
      setFeedLabel('Sample Data (Offline)');
      setCandles((prev) => (prev.length > 0 ? prev : DEMO_NIFTY_CANDLES));
    } finally {
      setLoading(false);
    }
  };

  const checkSignalNow = async (intervalVal = tf) => {
    if (!isBackendConfigured()) {
      setSignal(
        runClientAutotradeEngine({
          symbol,
          savedCapital: savedCapitalInr,
          candles: SAMPLE_VWAP_SCAN,
          dailyTurnoverCr: 1840,
          majorNewsEvent: false,
          mode: 'LIVE',
          minRequiredCapital: requiredCapitalInr,
        })
      );
      return;
    }
    setLoading(true);
    try {
      const res = await backendApi.runAutotradeOnRealNse(
        symbol,
        intervalVal === '1h' ? '15m' : intervalVal,
        'LIVE'
      );
      setSignal(res.autotradeResult);
    } catch {
      // keep existing signal on transient error
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const cached = readCachedJson<{ candles: CandlePoint[]; latestPrice: number; changePct: number; source: string }>(
      `apex_cache_candles_${symbol}_${tf}`
    );
    if (cached?.candles?.length) {
      setCandles(cached.candles);
      setQuote({ price: cached.latestPrice, changePct: cached.changePct });
    }
    let mktBusy = false;
    loadMarket(tf);
    checkSignalNow(tf);
    const timer = window.setInterval(async () => {
      if (mktBusy) return;
      mktBusy = true;
      try {
        await Promise.all([loadMarket(tf), checkSignalNow(tf)]);
      } finally {
        mktBusy = false;
      }
    }, 15000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tf, savedCapitalInr]);

  useEffect(() => {
    if (!liveTick || liveTick.price <= 0) return;
    setQuote((prev) => ({ price: liveTick.price, changePct: prev?.changePct ?? 0 }));
    setCandles((prev) => applyLiveTickToCandles(prev, liveTick.price, liveTick.unixTime, tf));
    if (liveTick.source === 'ANGELONE_SMARTAPI') {
      setFeedLabel('Angel One Stream LIVE');
    }
  }, [liveTick, tf]);

  return (
    <div className="flex flex-col space-y-4 rounded-2xl border border-slate-800/80 bg-[#0f1523] p-5">
      {/* Section Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-3">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-bold text-slate-100">{symbol}</h2>
            <StatusBadge label={feedLabel} variant={feedLabel.includes('Live') ? 'emerald' : 'amber'} />
          </div>
          <p className="text-[11px] text-slate-400">{subtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {quote && (
            <span className="font-mono font-semibold text-slate-100">
              ₹{quote.price.toLocaleString('en-IN')}{' '}
              <span className={quote.changePct >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                ({quote.changePct >= 0 ? '+' : ''}
                {quote.changePct}%)
              </span>
            </span>
          )}
          <select
            value={tf}
            onChange={(e) => setTf(e.target.value as '5m' | '15m' | '1h')}
            className="rounded-lg border border-slate-800 bg-[#090d16] px-2 py-1 font-mono text-slate-200"
          >
            <option value="5m">5m</option>
            <option value="15m">15m</option>
            <option value="1h">1h</option>
          </select>
          <button
            type="button"
            onClick={() => {
              loadMarket(tf);
              checkSignalNow(tf);
            }}
            disabled={loading}
            className="rounded-lg border border-slate-800 bg-[#090d16] p-1.5 text-slate-300 hover:text-white"
            title={`Refresh ${symbol}`}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Live Chart */}
      <PriceChart
        candles={candles}
        height={260}
        resetViewKey={`${symbol}-${tf}`}
        title={`${symbol} (${tf}) — Live Chart & VWAP`}
      />

      {/* Strategy Signal Status */}
      <div className="rounded-xl border border-slate-800 bg-[#090d16] p-3.5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-semibold text-slate-200">
            <Cpu className="h-3.5 w-3.5 text-cyan-400" />
            <span>{symbol} Bot Status</span>
          </div>
          <div className="flex items-center gap-2">
            <StatusBadge
              label={signal?.trade_valid ? `${signal.strategy_used} Ready` : 'Waiting'}
              variant={signal?.trade_valid ? 'emerald' : 'amber'}
            />
            <button
              type="button"
              onClick={() => checkSignalNow(tf)}
              disabled={loading}
              className="flex items-center gap-1 rounded-lg bg-cyan-600/20 px-2.5 py-1 text-[11px] font-semibold text-cyan-300 hover:bg-cyan-600/30"
            >
              <Play className="h-3 w-3" /> Check
            </button>
          </div>
        </div>

        {!meetsStrategyRequirement ? (
          <p className="mt-2 text-amber-300">
            Capital ₹{savedCapitalInr.toLocaleString('en-IN')} is below ₹{requiredCapitalInr.toLocaleString('en-IN')}{' '}
            minimum — no {symbol} trades will be taken.
          </p>
        ) : signal?.trade_valid ? (
          <div className="mt-2.5 space-y-2.5">
            {signal.optionPlan && signal.optionPlan.entryPrice > 0 ? (
              <>
                <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-slate-300">
                  <span className="font-semibold text-emerald-300">
                    {signal.optionPlan.contractSymbol} ({signal.optionPlan.lots} lot · {signal.optionPlan.quantity} qty)
                  </span>
                  <span>Entry: ₹{signal.optionPlan.entryPrice}</span>
                  <span className="text-rose-300">SL: ₹{signal.optionPlan.stopLoss}</span>
                  <span className="text-emerald-300">Target: ₹{signal.optionPlan.target}</span>
                </div>
                <div className="font-mono text-[10px] text-slate-500">
                  Index Spot {signal.direction === 'BUY' ? 'LONG' : 'SHORT'}: ₹{signal.entry_price} · SL ₹{signal.stop_loss} · Target ₹{signal.target}
                </div>
                {signal.optionPlan.exceedsCapital && (
                  <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[10px] text-amber-200">
                    1 lot costs ₹{signal.optionPlan.estimatedOrderValueInr.toLocaleString('en-IN')} (&gt; ₹
                    {savedCapitalInr.toLocaleString('en-IN')} saved capital) — auto-bot waits; click{' '}
                    <strong>Approve &amp; Take Trade</strong> only if you have free margin in Angel One.
                  </div>
                )}
              </>
            ) : (
              <div className="flex flex-wrap gap-3 font-mono text-[11px] text-slate-300">
                <span className="text-emerald-300">
                  {signal.optionPlan?.contractSymbol
                    ? `${signal.optionPlan.contractSymbol} · Qty ${signal.optionPlan.quantity}`
                    : `${signal.direction === 'BUY' ? 'LONG (CE)' : 'SHORT (PE)'} · Spot`}
                </span>
                <span>Spot Entry: ₹{signal.entry_price}</span>
                <span className="text-rose-300">SL: ₹{signal.stop_loss}</span>
                <span className="text-emerald-300">Target: ₹{signal.target}</span>
              </div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-2">
              <span className="text-[11px] text-slate-400">
                Places live CE/PE option · closes strictly at <strong className="text-slate-200">Target or SL</strong>
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={approvingSignal || openTrades.length > 0}
                  onClick={async () => {
                    setApprovingSignal(true);
                    setSignalNotice(null);
                    try {
                      if (!isBackendConfigured()) {
                        throw new Error('Connect live backend & Angel One in Settings first.');
                      }
                      const r = await backendApi.approveMarketSignal(symbol, tf);
                      const okMsg = `Approved & Entered ${r.contract} (${r.strategy}) @ ₹${r.entryPrice} · Fixed SL ₹${r.stopLoss} · Target ₹${r.target}`;
                      setSignalNotice({ ok: true, msg: okMsg });
                      onSignalApproved?.(okMsg, true);
                    } catch (err) {
                      const errMsg = err instanceof Error ? err.message : 'Unable to execute approved setup.';
                      setSignalNotice({ ok: false, msg: errMsg });
                      onSignalApproved?.(errMsg, false);
                    } finally {
                      setApprovingSignal(false);
                    }
                  }}
                  className="rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-50"
                >
                  {approvingSignal
                    ? 'Taking Trade...'
                    : openTrades.length > 0
                      ? 'Position Already Open'
                      : 'Approve & Take Trade'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSignal(null);
                    setSignalNotice({ ok: true, msg: `Skipped current ${symbol} setup.` });
                  }}
                  className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-[11px] text-slate-300 hover:bg-slate-700"
                >
                  Skip
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="mt-2 space-y-2.5">
            <p className="text-slate-400">
              {signal?.message
                ? signal.message
                : `No valid ${symbol} trade right now — monitoring Strategy 1 (VWAP) → Strategy 2 (1-Hr Breakout).`}
            </p>
            {signal?.prediction && (
              <div className="rounded-lg border border-cyan-500/30 bg-[#0d1322] p-2.5 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-cyan-200">
                    Strategy Prediction:{' '}
                    <span
                      className={
                        signal.prediction.optionType === 'CE' ? 'text-emerald-300' : 'text-rose-300'
                      }
                    >
                      {signal.prediction.biasLabel}
                    </span>
                  </span>
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                    {signal.prediction.confidence} CONFIDENCE
                  </span>
                </div>
                <div className="font-mono text-[10px] text-slate-400">
                  {signal.prediction.summary} · 1H Range ₹{signal.prediction.h1Low}–₹{signal.prediction.h1High}
                </div>
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  {[
                    { key: 'CE', label: 'CALL (CE)', plan: signal.prediction.cePlan, isRec: signal.prediction.optionType === 'CE' },
                    { key: 'PE', label: 'PUT (PE)', plan: signal.prediction.pePlan, isRec: signal.prediction.optionType === 'PE' },
                  ].map((side) =>
                    side.plan && side.plan.entryPrice > 0 ? (
                      <div
                        key={side.key}
                        className={`rounded-md border px-2 py-1.5 font-mono text-[10px] ${
                          side.isRec
                            ? side.key === 'CE'
                              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                              : 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                            : 'border-slate-800 bg-[#090d16] text-slate-400'
                        }`}
                      >
                        <div className="flex items-center justify-between font-semibold">
                          <span>
                            {side.plan.contractSymbol} ({side.plan.quantity} qty)
                          </span>
                          {side.isRec && <span className="text-[9px] uppercase">Strategy Pick</span>}
                        </div>
                        <div className="mt-0.5 flex flex-wrap gap-2">
                          <span>Entry: ₹{side.plan.entryPrice}</span>
                          <span>SL: ₹{side.plan.stopLoss}</span>
                          <span>Target: ₹{side.plan.target}</span>
                        </div>
                      </div>
                    ) : null
                  )}
                </div>
                {isBackendConfigured() && (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      disabled={approvingSignal || openTrades.length > 0}
                      onClick={async () => {
                        const predDir = signal.prediction!.direction;
                        setApprovingSignal(true);
                        setSignalNotice(null);
                        try {
                          const r = await backendApi.approveMarketSignal(symbol, tf, predDir);
                          const okMsg = `Entered ${r.contract} (${r.strategy}) @ ₹${r.entryPrice} · Fixed SL ₹${r.stopLoss} · Target ₹${r.target}`;
                          setSignalNotice({ ok: true, msg: okMsg });
                          onSignalApproved?.(okMsg, true);
                        } catch (err) {
                          const errMsg = err instanceof Error ? err.message : 'Unable to take predicted trade.';
                          setSignalNotice({ ok: false, msg: errMsg });
                          onSignalApproved?.(errMsg, false);
                        } finally {
                          setApprovingSignal(false);
                        }
                      }}
                      className={`rounded-lg px-3 py-1.5 text-[11px] font-semibold text-white transition disabled:opacity-50 ${
                        signal.prediction.optionType === 'CE'
                          ? 'bg-emerald-600 hover:bg-emerald-500'
                          : 'bg-rose-600 hover:bg-rose-500'
                      }`}
                    >
                      {approvingSignal
                        ? 'Placing Trade...'
                        : openTrades.length > 0
                          ? 'Position Already Open'
                          : `Take Predicted ${signal.prediction.optionType} (${
                              signal.prediction.optionType === 'CE' ? 'Call' : 'Put'
                            })`}
                    </button>
                    <button
                      type="button"
                      disabled={approvingSignal || openTrades.length > 0}
                      onClick={async () => {
                        const altDir = signal.prediction!.direction === 'BUY' ? 'SELL' : 'BUY';
                        setApprovingSignal(true);
                        setSignalNotice(null);
                        try {
                          const r = await backendApi.approveMarketSignal(symbol, tf, altDir);
                          const okMsg = `Entered ${r.contract} (${r.strategy}) @ ₹${r.entryPrice} · Fixed SL ₹${r.stopLoss} · Target ₹${r.target}`;
                          setSignalNotice({ ok: true, msg: okMsg });
                          onSignalApproved?.(okMsg, true);
                        } catch (err) {
                          const errMsg = err instanceof Error ? err.message : 'Unable to take trade.';
                          setSignalNotice({ ok: false, msg: errMsg });
                          onSignalApproved?.(errMsg, false);
                        } finally {
                          setApprovingSignal(false);
                        }
                      }}
                      className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-[11px] font-semibold text-slate-200 hover:bg-slate-700 disabled:opacity-50"
                    >
                      Take {signal.prediction.optionType === 'CE' ? 'PE (Put)' : 'CE (Call)'}
                    </button>
                    <button
                      type="button"
                      disabled={approvingSignal}
                      onClick={async () => {
                        setApprovingSignal(true);
                        setSignalNotice(null);
                        try {
                          const und = symbol === 'NIFTY 50' ? 'NIFTY' : 'SENSEX';
                          const res = await backendApi.armNextTradeOnSetup(und);
                          setSignalNotice({ ok: true, msg: res.message });
                          onSignalApproved?.(res.message, true);
                        } catch (err) {
                          const errMsg = err instanceof Error ? err.message : 'Unable to arm strategy watcher.';
                          setSignalNotice({ ok: false, msg: errMsg });
                        } finally {
                          setApprovingSignal(false);
                        }
                      }}
                      className="rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1.5 text-[11px] font-semibold text-cyan-200 hover:bg-cyan-500/20 disabled:opacity-50"
                    >
                      Wait &amp; Auto-Enter Setup
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
        {signalNotice && (
          <div
            className={`mt-2 rounded-lg border px-2.5 py-1.5 text-[11px] ${
              signalNotice.ok
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                : 'border-amber-500/30 bg-amber-500/10 text-amber-200'
            }`}
          >
            {signalNotice.msg}
          </div>
        )}
      </div>

      {/* Trades Taken Under This Market */}
      <div className="space-y-3">
        <div>
          <div className="mb-1.5 flex items-center justify-between text-xs font-semibold text-slate-200">
            <span className="flex items-center gap-1.5">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
              Open {symbol} Trades ({openTrades.length})
            </span>
            <Link to={tabPath} className="text-[11px] font-normal text-cyan-400 hover:underline">
              Open {symbol} Tab →
            </Link>
          </div>
          {openTrades.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-800 py-3 text-center text-[11px] text-slate-500">
              No active {symbol} trades open right now.
            </div>
          ) : (
            <div className="space-y-1.5">
              {openTrades.map((t) => (
                <div
                  key={t.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 font-mono text-[11px]"
                >
                  <div>
                    <div className="font-semibold text-slate-100">
                      {t.symbol} · {t.strategyName} ({t.quantity} qty)
                    </div>
                    <div className="text-[10px] text-slate-400">
                      Entry ₹{t.entryPrice} · Now ₹{t.currentOrExitPrice} · SL ₹{t.stopLoss} · Target ₹{t.target}
                    </div>
                  </div>
                  <div className="flex items-center gap-2.5">
                    <span className={`font-bold ${t.pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {t.pnl >= 0 ? '+' : ''}₹{t.pnl.toFixed(2)}
                    </span>
                    {onCloseTrade && (
                      <button
                        type="button"
                        disabled={closingPosId === t.id}
                        onClick={() => onCloseTrade(t.id)}
                        className="rounded-lg border border-rose-500/40 bg-rose-500/15 px-2.5 py-1 text-[10px] font-semibold text-rose-300 transition hover:bg-rose-500/25 disabled:opacity-50"
                      >
                        {closingPosId === t.id ? 'Closing...' : 'Close Trade'}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div>
          <div className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-slate-200">
            <Clock className="h-3.5 w-3.5 text-cyan-400" />
            Completed {symbol} Trades ({closedTrades.length})
          </div>
          {closedTrades.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-800 py-3 text-center text-[11px] text-slate-500">
              Closed {symbol} trades will appear here automatically.
            </div>
          ) : (
            <div className="max-h-36 space-y-1.5 overflow-y-auto">
              {closedTrades.map((t) => (
                <div
                  key={t.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 font-mono text-[11px]"
                >
                  <div>
                    <div className="font-semibold text-slate-200">
                      {t.symbol} · {t.strategyName}
                    </div>
                    <div className="text-[10px] text-slate-400">
                      {t.statusLabel} · Buy ₹{t.entryPrice} → Sell ₹{t.currentOrExitPrice} ({t.quantity} qty)
                    </div>
                  </div>
                  <div className="flex items-center gap-2.5">
                    <span className={`font-bold ${t.pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {t.pnl >= 0 ? '+' : ''}₹{t.pnl.toFixed(2)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {brokerFills.length > 0 && (
          <div>
            <div className="mb-1.5 flex items-center justify-between text-xs font-semibold text-cyan-300">
              <span>Today&apos;s Angel One Executions ({brokerFills.length})</span>
              <span className="text-[10px] font-normal text-slate-400">Live SmartAPI TradeBook</span>
            </div>
            <div className="max-h-32 space-y-1 overflow-y-auto">
              {brokerFills.map((f, idx) => (
                <div
                  key={`${f.orderId}-${idx}`}
                  className="flex items-center justify-between rounded-lg border border-slate-800 bg-[#090d16] px-2.5 py-1.5 font-mono text-[10px]"
                >
                  <span className="text-slate-200">
                    <span className={f.side === 'BUY' ? 'text-emerald-300' : 'text-rose-300'}>{f.side}</span> {f.symbol} ({f.quantity})
                  </span>
                  <span className="text-slate-300">
                    ₹{f.fillPrice} · {f.fillTime}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export const DashboardPage: React.FC = () => {
  const {
    savedCapitalInr,
    requiredCapitalInr,
    meetsStrategyRequirement,
    saveCapital,
    fetchBrokerBalance,
    riskState,
  } = usePlatform();

  const [editingCapital, setEditingCapital] = useState(false);
  const [capitalInput, setCapitalInput] = useState(String(savedCapitalInr));
  const [balanceNotice, setBalanceNotice] = useState<{ ok: boolean; msg: string } | null>(null);
  const [fetchingBalance, setFetchingBalance] = useState(false);

  const [openTrades, setOpenTrades] = useState<MarketTradeItem[]>([]);
  const [closedTrades, setClosedTrades] = useState<MarketTradeItem[]>([]);
  const [pendingSetups, setPendingSetups] = useState<
    {
      id: string;
      underlying: string;
      strategyName: string;
      contractSymbol: string;
      quantity: number;
      ltpAtSignal: number;
      fixedSl: number;
      targetPrice: number;
    }[]
  >([]);
  const [autoTradingEnabled, setAutoTradingEnabled] = useState<boolean>(true);
  const [requireApproval, setRequireApproval] = useState<boolean>(false);
  const [useFixedSl, setUseFixedSl] = useState<boolean>(true);
  const [brokerSyncSource, setBrokerSyncSource] = useState<string>('LOCAL_DB');
  const [brokerSummary, setBrokerSummary] = useState<{
    totalRealizedInr: number;
    totalUnrealizedInr: number;
    totalNetPnlInr: number;
  } | null>(null);
  const [brokerFills, setBrokerFills] = useState<NonNullable<SchedulerStatusResponse['brokerFills']>>([]);
  const [closingPosId, setClosingPosId] = useState<string | null>(null);
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [armingSetup, setArmingSetup] = useState<boolean>(false);
  const [closeNotice, setCloseNotice] = useState<{ ok: boolean; msg: string } | null>(null);
  const [niftyTick, setNiftyTick] = useState<{ price: number; unixTime: number; source: string } | null>(null);
  const [sensexTick, setSensexTick] = useState<{ price: number; unixTime: number; source: string } | null>(null);
  const lastSchedSyncRef = useRef<number>(0);

  const applySchedulerSnapshot = (sched: SchedulerStatusResponse, persistCache = true) => {
    lastSchedSyncRef.current = Date.now();
    setAutoTradingEnabled(sched.autoTradingEnabled);
    setRequireApproval(Boolean(sched.requireTradeApproval));
    setUseFixedSl(sched.useFixedSl !== false);
    setBrokerSyncSource(sched.brokerSyncSource || 'LOCAL_DB');
    if (sched.brokerSummary) setBrokerSummary(sched.brokerSummary);
    setPendingSetups(sched.pendingSetups || []);
    setBrokerFills(sched.brokerFills || []);
    setOpenTrades(
      (sched.openPositions || []).map((p) => ({
        id: p.id,
        symbol: p.symbol,
        underlying: p.underlying,
        strategyName: p.strategyName,
        side: p.side,
        entryPrice: p.entryPremium,
        currentOrExitPrice: p.currentPremium,
        stopLoss: p.stopLossPrice,
        target: p.targetPrice,
        quantity: p.quantity,
        pnl: p.unrealizedPnlInr,
        statusLabel: 'OPEN',
        isOpen: true,
      }))
    );
    setClosedTrades(
      (sched.recentTrades || []).map((t) => ({
        id: t.id,
        symbol: t.symbol,
        underlying: t.underlying,
        strategyName: t.strategyName,
        entryPrice: t.entryPrice,
        currentOrExitPrice: t.exitPrice,
        quantity: t.quantity,
        pnl: t.netPnlInr,
        statusLabel: t.exitReason,
        isOpen: false,
      }))
    );
    if (persistCache) writeCachedJson(SCHED_CACHE_KEY, sched);
  };

  useLiveAngelOneStream(
    (q) => {
      if (q.nifty50 && q.nifty50 > 0) {
        setNiftyTick({ price: q.nifty50, unixTime: q.unixTime, source: q.source });
      }
      if (q.sensex && q.sensex > 0) {
        setSensexTick({ price: q.sensex, unixTime: q.unixTime, source: q.source });
      }
    },
    (sched) => applySchedulerSnapshot(sched, true)
  );

  const handleClosePosition = async (positionId: string) => {
    setClosingPosId(positionId);
    setCloseNotice(null);
    try {
      const res = await backendApi.closeSchedulerPosition(positionId);
      setCloseNotice({
        ok: true,
        msg: `Closed ${res.symbol} @ ₹${res.exitPrice} (P&L: ${res.netPnlInr >= 0 ? '+' : ''}₹${res.netPnlInr}).`,
      });
      await loadSchedulerTrades();
    } catch (err) {
      setCloseNotice({
        ok: false,
        msg: err instanceof Error ? err.message : 'Unable to close position.',
      });
    } finally {
      setClosingPosId(null);
    }
  };

  const loadSchedulerTrades = async () => {
    if (!isBackendConfigured()) return;
    try {
      const sched = await backendApi.getSchedulerStatus();
      applySchedulerSnapshot(sched, true);
    } catch {
      // keep existing live/cached view on transient error
    }
  };

  useEffect(() => {
    const cachedSched = readCachedJson<SchedulerStatusResponse>(SCHED_CACHE_KEY);
    if (cachedSched) {
      applySchedulerSnapshot(cachedSched, false);
    }
    let schedBusy = false;
    loadSchedulerTrades();
    const timer = window.setInterval(async () => {
      if (schedBusy || Date.now() - lastSchedSyncRef.current < 900) return;
      schedBusy = true;
      try {
        await loadSchedulerTrades();
      } finally {
        schedBusy = false;
      }
    }, 100);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const realized = brokerSummary ? brokerSummary.totalRealizedInr : closedTrades.reduce((acc, t) => acc + t.pnl, 0);
  const unrealized = brokerSummary ? brokerSummary.totalUnrealizedInr : openTrades.reduce((acc, t) => acc + t.pnl, 0);
  const netPnl = brokerSummary ? brokerSummary.totalNetPnlInr : realized + unrealized;
  const onePctRisk = Number((savedCapitalInr * 0.01).toFixed(2));
  const threePctTarget = Number((savedCapitalInr * 0.03).toFixed(2));
  const dailyBudgetRemaining = Math.max(0, riskState.dailyMaxLossInr + Math.min(0, netPnl));

  const isSensexTrade = (t: { symbol: string; underlying?: string }) =>
    t.underlying ? t.underlying.toUpperCase() === 'SENSEX' : t.symbol.toUpperCase().includes('SENSEX');
  const niftyOpen = openTrades.filter((t) => !isSensexTrade(t));
  const niftyClosed = closedTrades.filter((t) => !isSensexTrade(t));
  const sensexOpen = openTrades.filter((t) => isSensexTrade(t));
  const sensexClosed = closedTrades.filter((t) => isSensexTrade(t));
  const niftyFills = brokerFills.filter((f) => f.underlying !== 'SENSEX');
  const sensexFills = brokerFills.filter((f) => f.underlying === 'SENSEX');

  const handleSaveCapital = async (e: React.FormEvent) => {
    e.preventDefault();
    const val = Number(capitalInput);
    if (val > 0) {
      await saveCapital(val);
      setEditingCapital(false);
    }
  };

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      {/* Clean Page Title */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-100">Home Dashboard</h1>
          <p className="mt-1 text-sm text-slate-400">
            Separate live charts and automated Angel One trades for{' '}
            <strong className="text-slate-200">NIFTY 50</strong> and <strong className="text-slate-200">SENSEX</strong>.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={armingSetup}
            onClick={async () => {
              setArmingSetup(true);
              setCloseNotice(null);
              try {
                if (isBackendConfigured()) {
                  const res = await backendApi.armNextTradeOnSetup();
                  setAutoTradingEnabled(true);
                  setRequireApproval(false);
                  setUseFixedSl(true);
                  setCloseNotice({ ok: true, msg: res.message });
                  await loadSchedulerTrades();
                }
              } catch (err) {
                setCloseNotice({
                  ok: false,
                  msg: err instanceof Error ? err.message : 'Unable to arm next setup auto-entry.',
                });
              } finally {
                setArmingSetup(false);
              }
            }}
            className={`rounded-xl border px-3.5 py-2 text-xs font-semibold transition disabled:opacity-50 ${
              autoTradingEnabled && !requireApproval
                ? 'border-emerald-500/50 bg-emerald-600/25 text-emerald-200'
                : 'border-cyan-500/50 bg-cyan-600 text-white hover:bg-cyan-500'
            }`}
          >
            {armingSetup
              ? 'Scanning...'
              : autoTradingEnabled && !requireApproval
                ? 'Armed: Auto-Take Next Setup (Fixed SL)'
                : 'Take Trade If Setup Comes (Fixed SL)'}
          </button>
          <button
            type="button"
            onClick={() => {
              const nextApproval = !requireApproval;
              setRequireApproval(nextApproval);
              if (isBackendConfigured()) {
                backendApi.setSchedulerMode('LIVE', autoTradingEnabled, nextApproval, useFixedSl).catch(() => {});
              }
            }}
            className={`rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
              requireApproval
                ? 'border-cyan-500/40 bg-cyan-500/15 text-cyan-300'
                : 'border-slate-700 bg-slate-800 text-slate-300'
            }`}
          >
            {requireApproval ? 'Approval: Ask Me First' : 'Approval: Auto-Take'}
          </button>
          <button
            type="button"
            onClick={() => {
              const nextSl = !useFixedSl;
              setUseFixedSl(nextSl);
              if (isBackendConfigured()) {
                backendApi.setSchedulerMode('LIVE', autoTradingEnabled, requireApproval, nextSl).catch(() => {});
              }
            }}
            className={`rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
              useFixedSl
                ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                : 'border-slate-700 bg-slate-800 text-slate-300'
            }`}
          >
            {useFixedSl ? 'Fixed SL Active' : 'Trailing SL'}
          </button>
          <Link
            to="/nifty"
            className="rounded-xl bg-cyan-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-cyan-500"
          >
            NIFTY 50 Tab
          </Link>
          <Link
            to="/sensex"
            className="rounded-xl border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-200 transition hover:bg-slate-700"
          >
            SENSEX Tab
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
            1% risk: <strong className="text-slate-200">₹{onePctRisk.toLocaleString('en-IN')}</strong> · 3% target:{' '}
            <strong className="text-emerald-300">₹{threePctTarget.toLocaleString('en-IN')}</strong> (1:3) ·{' '}
            <span className={meetsStrategyRequirement ? 'text-emerald-400' : 'text-amber-400'}>
              {meetsStrategyRequirement
                ? `Meets ₹${requiredCapitalInr.toLocaleString('en-IN')} min`
                : `Needs ₹${requiredCapitalInr.toLocaleString('en-IN')} min`}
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
            Realized: ₹{realized.toFixed(2)} · Open: ₹{unrealized.toFixed(2)} ·{' '}
            <span className="text-cyan-400">{brokerSyncSource === 'ANGELONE_SMARTAPI' ? 'SmartAPI Live' : 'Local'}</span>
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
            Max loss cap: ₹{riskState.dailyMaxLossInr}/day · Auto-closes at 3:15 PM IST
          </p>
        </div>
      </div>

      {/* Pending Setups Ready for User Approval */}
      {pendingSetups.length > 0 && (
        <div className="rounded-2xl border border-cyan-500/40 bg-cyan-500/5 p-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-bold text-cyan-200">
              Trade Setup Ready — Confirm to Take Trade ({pendingSetups.length})
            </h2>
            <span className="text-xs text-cyan-300">Closes automatically on Fixed Stop-Loss</span>
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {pendingSetups.map((st) => (
              <div key={st.id} className="rounded-xl border border-cyan-500/30 bg-[#090d16] p-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-slate-100">
                      {st.contractSymbol} · {st.strategyName} ({st.quantity} qty)
                    </div>
                    <div className="mt-1 font-mono text-[11px] text-slate-300">
                      LTP: ₹{st.ltpAtSignal} · <span className="text-rose-300">Fixed SL: ₹{st.fixedSl}</span> ·{' '}
                      <span className="text-emerald-300">Target: ₹{st.targetPrice}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={approvingId === st.id}
                      onClick={async () => {
                        setApprovingId(st.id);
                        setCloseNotice(null);
                        try {
                          const r = await backendApi.approvePendingSetup(st.id);
                          setCloseNotice({
                            ok: true,
                            msg: `Entered ${r.contract} @ ₹${r.entryPrice} (Fixed SL ₹${r.stopLoss} · Target ₹${r.target}).`,
                          });
                          await loadSchedulerTrades();
                        } catch (err) {
                          setCloseNotice({
                            ok: false,
                            msg: err instanceof Error ? err.message : 'Unable to execute trade setup.',
                          });
                        } finally {
                          setApprovingId(null);
                        }
                      }}
                      className="rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                    >
                      {approvingId === st.id ? 'Taking...' : 'Approve & Take Trade'}
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await backendApi.rejectPendingSetup(st.id).catch(() => {});
                        await loadSchedulerTrades();
                      }}
                      className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-[11px] text-slate-300 hover:bg-slate-700"
                    >
                      Skip
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Separate NIFTY 50 & SENSEX Charts + Trades Taken */}
      {closeNotice && (
        <div
          className={`rounded-xl border px-4 py-2.5 text-xs ${
            closeNotice.ok
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
              : 'border-amber-500/30 bg-amber-500/10 text-amber-200'
          }`}
        >
          {closeNotice.msg}
        </div>
      )}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <MarketDashboardSection
          symbol="NIFTY 50"
          tabPath="/nifty"
          subtitle="NSE Index · NFO Options (Lot Size 75)"
          savedCapitalInr={savedCapitalInr}
          requiredCapitalInr={requiredCapitalInr}
          meetsStrategyRequirement={meetsStrategyRequirement}
          openTrades={niftyOpen}
          closedTrades={niftyClosed}
          brokerFills={niftyFills}
          closingPosId={closingPosId}
          onCloseTrade={handleClosePosition}
          onSignalApproved={(msg, ok) => {
            setCloseNotice({ ok, msg });
            if (ok) loadSchedulerTrades();
          }}
          liveTick={niftyTick}
        />

        <MarketDashboardSection
          symbol="SENSEX"
          tabPath="/sensex"
          subtitle="BSE Index · BFO Options (Lot Size 20)"
          savedCapitalInr={savedCapitalInr}
          requiredCapitalInr={requiredCapitalInr}
          meetsStrategyRequirement={meetsStrategyRequirement}
          openTrades={sensexOpen}
          closedTrades={sensexClosed}
          brokerFills={sensexFills}
          closingPosId={closingPosId}
          onCloseTrade={handleClosePosition}
          onSignalApproved={(msg, ok) => {
            setCloseNotice({ ok, msg });
            if (ok) loadSchedulerTrades();
          }}
          liveTick={sensexTick}
        />
      </div>
    </div>
  );
};
