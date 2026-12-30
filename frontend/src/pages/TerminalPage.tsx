import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Power,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { usePlatform } from '../context/PlatformContext';
import { DEMO_NIFTY_CANDLES } from '../data/demoData';
import { CandlePoint, PriceChart } from '../components/charts/PriceChart';
import { StatusBadge } from '../components/common/StatusBadge';
import { AutotradeResult, backendApi, isBackendConfigured, LiveOptionChainResponse } from '../services/api';
import { runClientAutotradeEngine, SimCandle } from '../services/autotradeEngine';

interface AutoDeployedPosition {
  id: string;
  market: 'NIFTY' | 'SENSEX';
  symbol: 'NIFTY 50' | 'SENSEX';
  strategyUsed: 'VWAP Pullback' | '1-Hour Breakout';
  signalBias: 'LONG' | 'SHORT';
  entryPrice: number;
  currentPrice: number;
  stopLoss: number;
  target: number;
  quantity: number;
  unrealizedPnl: number;
  slMode: 'DYNAMIC_VWAP_MODIFY' | 'FIXED_15_30_RR';
  barTimestamp: string;
  deployedAt: string;
  brokerOrderId: string;
}

interface AutoClosedTrade {
  id: string;
  market: 'NIFTY' | 'SENSEX';
  strategyUsed: 'VWAP Pullback' | '1-Hour Breakout';
  signalBias: 'LONG' | 'SHORT';
  entryPrice: number;
  exitPrice: number;
  quantity: number;
  realizedPnl: number;
  exitReason: 'Target Hit' | 'Stop-Loss Hit' | '3:15 PM Auto Square-Off' | '₹800 Daily Loss Guard';
  barTimestamp: string;
  closedAt: string;
}

function buildDemoChain(underlying: 'NIFTY' | 'SENSEX'): LiveOptionChainResponse {
  const spot = underlying === 'NIFTY' ? 24380 : 80450;
  const step = underlying === 'NIFTY' ? 50 : 100;
  const lotSize = underlying === 'NIFTY' ? 75 : 20;
  const exch = underlying === 'NIFTY' ? 'NFO' : 'BFO';
  const atm = Math.round(spot / step) * step;
  const rows = [];
  for (let i = -4; i <= 4; i++) {
    const strike = atm + i * step;
    const ceIntrinsic = Math.max(0, spot - strike);
    const peIntrinsic = Math.max(0, strike - spot);
    const timeVal = Math.max(18, (underlying === 'NIFTY' ? 95 : 220) - Math.abs(i) * (underlying === 'NIFTY' ? 14 : 32));
    const ceLtp = Number((ceIntrinsic + timeVal).toFixed(2));
    const peLtp = Number((peIntrinsic + timeVal).toFixed(2));
    const ceDelta = Number(Math.max(0.12, Math.min(0.88, 0.5 - i * 0.08)).toFixed(2));
    const peDelta = Number((ceDelta - 1).toFixed(2));
    rows.push({
      strike,
      isAtm: strike === atm,
      exchange: exch,
      expiry: 'CURRENT-WEEKLY',
      lotSize,
      ce: {
        token: `${exch}-CE-${strike}`,
        symbol: `${underlying}WK${strike}CE`,
        underlying,
        strike,
        optionType: 'CE' as const,
        moneyness: i < 0 ? 'ITM' : i === 0 ? 'ATM' : 'OTM',
        expiry: 'CURRENT-WEEKLY',
        lotSize,
        ltp: ceLtp,
        bid: Number((ceLtp - 0.15).toFixed(2)),
        ask: Number((ceLtp + 0.15).toFixed(2)),
        spreadPct: Number(((0.3 / ceLtp) * 100).toFixed(2)),
        iv: 13.5,
        delta: ceDelta,
        gamma: 0.002,
        theta: -11.4,
        vega: 7.5,
      },
      pe: {
        token: `${exch}-PE-${strike}`,
        symbol: `${underlying}WK${strike}PE`,
        underlying,
        strike,
        optionType: 'PE' as const,
        moneyness: i > 0 ? 'ITM' : i === 0 ? 'ATM' : 'OTM',
        expiry: 'CURRENT-WEEKLY',
        lotSize,
        ltp: peLtp,
        bid: Number((peLtp - 0.15).toFixed(2)),
        ask: Number((peLtp + 0.15).toFixed(2)),
        spreadPct: Number(((0.3 / peLtp) * 100).toFixed(2)),
        iv: 13.5,
        delta: peDelta,
        gamma: 0.002,
        theta: -11.2,
        vega: 7.5,
      },
    });
  }
  return {
    underlying,
    exchange: exch,
    spot,
    atmStrike: atm,
    expiry: 'CURRENT-WEEKLY',
    lotSize,
    source: 'Sample Data (Connect Backend for Live Chain)',
    rows,
  };
}

function getLatestVwap(candles: SimCandle[]): number {
  let cumPv = 0;
  let cumV = 0;
  for (const c of candles) {
    const tp = (c.high + c.low + c.close) / 3;
    const vol = Math.max(c.volume, 1);
    cumPv += tp * vol;
    cumV += vol;
  }
  return cumV > 0 ? Number((cumPv / cumV).toFixed(2)) : candles[candles.length - 1]?.close ?? 0;
}

function extractHhmm(ts: string): string {
  const clean = ts.replace('T', ' ');
  return clean.includes(' ') ? clean.split(' ')[1].slice(0, 5) : clean.slice(0, 5);
}

function getCurrentIstHhmm(): string {
  return new Date().toLocaleTimeString('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const TerminalPage: React.FC = () => {
  const {
    environment,
    riskState,
    savedCapitalInr,
    requiredCapitalInr,
    meetsStrategyRequirement,
    fetchBrokerBalance,
    pushNotification,
    triggerEmergencyShutdown,
  } = usePlatform();

  const [market, setMarket] = useState<'NIFTY' | 'SENSEX'>('NIFTY');
  const [interval, setIntervalTf] = useState<'1m' | '5m' | '15m' | '1h'>('5m');
  const [refreshMs, setRefreshMs] = useState<number>(300000); // Default 5 minutes
  const [loading, setLoading] = useState<boolean>(false);
  const [balanceNotice, setBalanceNotice] = useState<{ ok: boolean; msg: string } | null>(null);
  const [fetchingBalance, setFetchingBalance] = useState<boolean>(false);

  const [candles, setCandles] = useState<CandlePoint[]>(() => (isBackendConfigured() ? [] : DEMO_NIFTY_CANDLES));
  const [chartSource, setChartSource] = useState<string>(isBackendConfigured() ? 'Connecting...' : 'Sample Data');
  const [spotPrice, setSpotPrice] = useState<number>(24380);
  const [changePct, setChangePct] = useState<number>(0.64);
  const [chain, setChain] = useState<LiveOptionChainResponse>(() => buildDemoChain('NIFTY'));
  const [showOptionChain, setShowOptionChain] = useState<boolean>(false);

  // Automated Strategy Deployment State (No manual Buy/Sell)
  const [autoDeployEnabled, setAutoDeployEnabled] = useState<boolean>(true);
  const [lastScanAt, setLastScanAt] = useState<string>('Pending');
  const [schedulerSummary, setSchedulerSummary] = useState<string>('24/7 Trading-Day Bot active across modes');
  const [latestEvaluation, setLatestEvaluation] = useState<AutotradeResult | null>(null);
  const [openAutoPositions, setOpenAutoPositions] = useState<AutoDeployedPosition[]>([]);
  const [closedAutoTrades, setClosedAutoTrades] = useState<AutoClosedTrade[]>([]);

  const openPositionsRef = useRef<AutoDeployedPosition[]>([]);
  const closedTradesRef = useRef<AutoClosedTrade[]>([]);
  openPositionsRef.current = openAutoPositions;
  closedTradesRef.current = closedAutoTrades;

  const onePctRisk = Number((savedCapitalInr * 0.01).toFixed(2));

  const evaluateAndManageAutoLifecycle = async (
    targetMarket: 'NIFTY' | 'SENSEX',
    tf: '1m' | '5m' | '15m' | '1h',
    rawCandles: SimCandle[],
    latestSpot: number
  ) => {
    const indexSymbol: 'NIFTY 50' | 'SENSEX' = targetMarket === 'NIFTY' ? 'NIFTY 50' : 'SENSEX';
    const latestCandle = rawCandles[rawCandles.length - 1];
    const barTimestamp = latestCandle?.timestamp ?? new Date().toISOString();
    const barHhmm = extractHhmm(barTimestamp);
    const istNowHhmm = getCurrentIstHhmm();
    const isSquareOffTime = barHhmm >= '15:15' || (istNowHhmm >= '15:15' && istNowHhmm <= '15:35');

    // 1. Auto-Monitor, Dynamically Trail VWAP SL, & Auto-Close Open Positions
    const currentOpen = [...openPositionsRef.current];
    const newlyClosed: AutoClosedTrade[] = [];
    const survivingOpen: AutoDeployedPosition[] = [];
    const currentVwap = rawCandles.length > 0 ? getLatestVwap(rawCandles) : latestSpot;

    const realizedSoFar = closedTradesRef.current.reduce((acc, t) => acc + t.realizedPnl, 0);
    let runningUnrealized = 0;

    for (const pos of currentOpen) {
      if (pos.market !== targetMarket) {
        survivingOpen.push(pos);
        runningUnrealized += pos.unrealizedPnl;
        continue;
      }

      const markPrice = latestSpot || pos.currentPrice;
      let updatedSl = pos.stopLoss;

      if (pos.strategyUsed === 'VWAP Pullback' && currentVwap > 0) {
        if (pos.signalBias === 'LONG') {
          const candidateSl = Number((currentVwap * 0.9995).toFixed(2));
          if (candidateSl > updatedSl && candidateSl < markPrice) {
            updatedSl = candidateSl;
            if (isBackendConfigured() && environment !== 'DEMO') {
              backendApi
                .modifyVwapSlTarget({
                  broker_order_id: pos.brokerOrderId,
                  symbol: pos.symbol,
                  quantity: pos.quantity,
                  new_sl: updatedSl,
                  new_target: pos.target,
                  execution_mode: environment,
                })
                .catch(() => {});
            }
          }
        } else {
          const candidateSl = Number((currentVwap * 1.0005).toFixed(2));
          if (candidateSl < updatedSl && candidateSl > markPrice) {
            updatedSl = candidateSl;
            if (isBackendConfigured() && environment !== 'DEMO') {
              backendApi
                .modifyVwapSlTarget({
                  broker_order_id: pos.brokerOrderId,
                  symbol: pos.symbol,
                  quantity: pos.quantity,
                  new_sl: updatedSl,
                  new_target: pos.target,
                  execution_mode: environment,
                })
                .catch(() => {});
            }
          }
        }
      }

      const pnl = Number(
        ((pos.signalBias === 'LONG' ? markPrice - pos.entryPrice : pos.entryPrice - markPrice) * pos.quantity).toFixed(
          2
        )
      );

      let exitReason: AutoClosedTrade['exitReason'] | null = null;
      let exitPrice = markPrice;

      if (pos.signalBias === 'LONG' && markPrice >= pos.target) {
        exitReason = 'Target Hit';
        exitPrice = pos.target;
      } else if (pos.signalBias === 'SHORT' && markPrice <= pos.target) {
        exitReason = 'Target Hit';
        exitPrice = pos.target;
      } else if (pos.signalBias === 'LONG' && markPrice <= updatedSl) {
        exitReason = 'Stop-Loss Hit';
        exitPrice = updatedSl;
      } else if (pos.signalBias === 'SHORT' && markPrice >= updatedSl) {
        exitReason = 'Stop-Loss Hit';
        exitPrice = updatedSl;
      } else if (isSquareOffTime) {
        exitReason = '3:15 PM Auto Square-Off';
        exitPrice = markPrice;
        if (isBackendConfigured() && environment !== 'DEMO') {
          backendApi.squareOff315pm(environment).catch(() => {});
        }
      } else if (realizedSoFar + runningUnrealized + pnl <= -riskState.dailyMaxLossInr) {
        exitReason = '₹800 Daily Loss Guard';
        exitPrice = markPrice;
        triggerEmergencyShutdown('Auto-deployed portfolio reached ₹800 daily loss limit');
      }

      if (exitReason) {
        const realizedPnl = Number(
          (
            (pos.signalBias === 'LONG' ? exitPrice - pos.entryPrice : pos.entryPrice - exitPrice) *
            pos.quantity
          ).toFixed(2)
        );
        newlyClosed.push({
          id: `cls-${Date.now()}-${pos.id}`,
          market: pos.market,
          strategyUsed: pos.strategyUsed,
          signalBias: pos.signalBias,
          entryPrice: pos.entryPrice,
          exitPrice,
          quantity: pos.quantity,
          realizedPnl,
          exitReason,
          barTimestamp: pos.barTimestamp,
          closedAt: new Date().toLocaleTimeString('en-IN', { hour12: false }) + ' IST',
        });
        pushNotification({
          severity: realizedPnl >= 0 ? 'SUCCESS' : 'WARNING',
          category: 'TRADE_EXIT',
          title: `Auto-Closed ${pos.symbol} (${exitReason})`,
          message: `${pos.strategyUsed} exited @ ₹${exitPrice} | P&L: ₹${realizedPnl.toFixed(2)}`,
        });
      } else {
        runningUnrealized += pnl;
        survivingOpen.push({
          ...pos,
          currentPrice: markPrice,
          stopLoss: updatedSl,
          unrealizedPnl: pnl,
        });
      }
    }

    if (newlyClosed.length > 0) {
      setClosedAutoTrades((prev) => [...newlyClosed, ...prev]);
    }
    setOpenAutoPositions(survivingOpen);

    // 2. Run Automated Strategy Evaluation & Deploy Entry Automatically
    let result: AutotradeResult | null = null;
    if (isBackendConfigured() && environment !== 'DEMO') {
      try {
        const res = await backendApi.runAutotradeOnRealNse(
          indexSymbol,
          tf === '1h' ? '15m' : tf === '1m' ? '5m' : tf,
          environment
        );
        result = res.autotradeResult;
      } catch {
        // Fallback to client-side engine with the fetched live candles
      }
    }

    if (!result && rawCandles.length > 0) {
      result = runClientAutotradeEngine({
        symbol: indexSymbol,
        savedCapital: savedCapitalInr,
        candles: rawCandles,
        dailyTurnoverCr: 1840,
        majorNewsEvent: false,
        mode: environment,
        minRequiredCapital: requiredCapitalInr,
      });
    }

    if (result) {
      setLatestEvaluation(result);
    }
    setLastScanAt(new Date().toLocaleTimeString('en-IN', { hour12: false }) + ' IST');

    if (
      !autoDeployEnabled ||
      !meetsStrategyRequirement ||
      !result ||
      !result.trade_valid ||
      result.strategy_used === 'None' ||
      result.direction === 'NONE' ||
      isSquareOffTime ||
      riskState.emergencyShutdownActive
    ) {
      return;
    }

    const alreadyOpenOnMarket = survivingOpen.some((p) => p.market === targetMarket);
    const alreadyHandledBar =
      survivingOpen.some((p) => p.barTimestamp === barTimestamp && p.market === targetMarket) ||
      closedTradesRef.current.some((c) => c.barTimestamp === barTimestamp && c.market === targetMarket);

    if (alreadyOpenOnMarket || alreadyHandledBar) {
      return;
    }

    const newPosition: AutoDeployedPosition = {
      id: `auto-${Date.now()}`,
      market: targetMarket,
      symbol: indexSymbol,
      strategyUsed: result.strategy_used,
      signalBias: result.direction === 'BUY' ? 'LONG' : 'SHORT',
      entryPrice: result.entry_price,
      currentPrice: latestSpot || result.entry_price,
      stopLoss: result.stop_loss,
      target: result.target,
      quantity: result.quantity,
      unrealizedPnl: 0,
      slMode: result.strategy_used === 'VWAP Pullback' ? 'DYNAMIC_VWAP_MODIFY' : 'FIXED_15_30_RR',
      barTimestamp,
      deployedAt: new Date().toLocaleTimeString('en-IN', { hour12: false }) + ' IST',
      brokerOrderId: `${environment}-AUTO-${Math.floor(100000 + Math.random() * 900000)}`,
    };

    setOpenAutoPositions((prev) => [newPosition, ...prev]);
    pushNotification({
      severity: 'SUCCESS',
      category: 'TRADE_ENTRY',
      title: `Auto-Deployed ${result.strategy_used} (${indexSymbol})`,
      message: `${newPosition.signalBias} ${result.quantity} qty @ ₹${result.entry_price} | SL ₹${result.stop_loss} · Target ₹${result.target}`,
    });
  };

  const fetchMarketAndChain = async (targetMarket: 'NIFTY' | 'SENSEX', tf: '1m' | '5m' | '15m' | '1h') => {
    const indexSymbol = targetMarket === 'NIFTY' ? 'NIFTY 50' : 'SENSEX';
    if (!isBackendConfigured()) {
      const demo = buildDemoChain(targetMarket);
      setChain(demo);
      setSpotPrice(demo.spot);
      setCandles(DEMO_NIFTY_CANDLES);
      setChartSource('Sample Data');
      const simCandles: SimCandle[] = DEMO_NIFTY_CANDLES.map((c) => ({
        timestamp: new Date(c.time * 1000).toISOString().slice(0, 16).replace('T', ' '),
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume ?? 100000,
      }));
      await evaluateAndManageAutoLifecycle(targetMarket, tf, simCandles, demo.spot);
      return;
    }

    setLoading(true);
    try {
      const [candleRes, chainRes] = await Promise.all([
        backendApi.getMarketCandles(indexSymbol, tf, tf === '1m' ? '1d' : '5d'),
        backendApi.getLiveOptionChain(targetMarket),
      ]);
      setCandles(candleRes.candles);
      setSpotPrice(candleRes.latestPrice);
      setChangePct(candleRes.changePct);
      setChartSource(candleRes.source === 'ANGELONE_SMARTAPI' ? 'Angel One Live' : 'Live NSE/BSE');
      setChain(chainRes);

      const simCandles: SimCandle[] = candleRes.candles.map((c) => ({
        timestamp: c.timestamp,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
      }));
      await evaluateAndManageAutoLifecycle(targetMarket, tf, simCandles, candleRes.latestPrice);

      try {
        const sched = await backendApi.getSchedulerStatus();
        setSchedulerSummary(sched.lastTickSummary);
        if (sched.openPositions.length > 0) {
          setOpenAutoPositions((prev) => {
            const dbMapped: AutoDeployedPosition[] = sched.openPositions.map((p) => ({
              id: p.id,
              market: p.symbol === 'SENSEX' ? 'SENSEX' : 'NIFTY',
              symbol: p.symbol === 'SENSEX' ? 'SENSEX' : 'NIFTY 50',
              strategyUsed: p.strategyName === '1-Hour Breakout' ? '1-Hour Breakout' : 'VWAP Pullback',
              signalBias: p.side === 'SELL' || p.side === 'SHORT' ? 'SHORT' : 'LONG',
              entryPrice: p.entryPremium,
              currentPrice: p.currentPremium,
              stopLoss: p.stopLossPrice,
              target: p.targetPrice,
              quantity: p.quantity,
              unrealizedPnl: p.unrealizedPnlInr,
              slMode: p.trailingSlActive ? 'DYNAMIC_VWAP_MODIFY' : 'FIXED_15_30_RR',
              barTimestamp: p.openedAt,
              deployedAt: p.openedAt,
              brokerOrderId: p.id,
            }));
            const mergedIds = new Set(dbMapped.map((d) => d.id));
            return [...dbMapped, ...prev.filter((p) => !mergedIds.has(p.id) && p.market !== targetMarket)];
          });
        }
        if (sched.recentTrades.length > 0) {
          setClosedAutoTrades((prev) => {
            const dbClosed: AutoClosedTrade[] = sched.recentTrades.map((t) => ({
              id: t.id,
              market: t.symbol === 'SENSEX' ? 'SENSEX' : 'NIFTY',
              strategyUsed: t.strategyName === '1-Hour Breakout' ? '1-Hour Breakout' : 'VWAP Pullback',
              signalBias: 'LONG',
              entryPrice: t.entryPrice,
              exitPrice: t.exitPrice,
              quantity: t.quantity,
              realizedPnl: t.netPnlInr,
              exitReason:
                t.exitReason === 'TARGET_HIT'
                  ? 'Target Hit'
                  : t.exitReason === 'SL_HIT'
                    ? 'Stop-Loss Hit'
                    : t.exitReason === 'DAILY_MAX_LOSS_GUARD'
                      ? '₹800 Daily Loss Guard'
                      : '3:15 PM Auto Square-Off',
              barTimestamp: t.closedAt,
              closedAt: t.closedAt,
            }));
            const ids = new Set(dbClosed.map((c) => c.id));
            return [...dbClosed, ...prev.filter((c) => !ids.has(c.id))];
          });
        }
      } catch {
        // ignore scheduler hydration errors if offline
      }
    } catch {
      const demo = buildDemoChain(targetMarket);
      setChain(demo);
      setSpotPrice(demo.spot);
      setCandles((prev) => (prev.length > 0 ? prev : DEMO_NIFTY_CANDLES));
      setChartSource('Sample Data (Backend Offline)');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchMarketAndChain(market, interval);
    if (refreshMs <= 0) return;
    const timer = window.setInterval(() => {
      fetchMarketAndChain(market, interval);
    }, refreshMs);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [market, interval, refreshMs, autoDeployEnabled, savedCapitalInr]);

  const s1Active = latestEvaluation?.strategy_used === 'VWAP Pullback' && latestEvaluation.trade_valid;
  const s2Active = latestEvaluation?.strategy_used === '1-Hour Breakout' && latestEvaluation.trade_valid;
  const totalAutoRealized = closedAutoTrades.reduce((acc, t) => acc + t.realizedPnl, 0);
  const totalAutoUnrealized = openAutoPositions.reduce((acc, p) => acc + p.unrealizedPnl, 0);

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      {/* Clean Top Controls Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800/80 bg-[#0f1523] p-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex rounded-xl border border-slate-800 bg-[#090d16] p-1">
            {(['NIFTY', 'SENSEX'] as const).map((m) => (
              <button
                key={m}
                onClick={() => setMarket(m)}
                className={`rounded-lg px-4 py-1.5 text-xs font-semibold transition ${
                  market === m ? 'bg-cyan-600 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {m === 'NIFTY' ? 'NIFTY 50' : 'SENSEX'}
              </button>
            ))}
          </div>

          <div className="flex rounded-xl border border-slate-800 bg-[#090d16] p-1 text-xs">
            {(['1m', '5m', '15m', '1h'] as const).map((tf) => (
              <button
                key={tf}
                onClick={() => setIntervalTf(tf)}
                className={`rounded-lg px-2.5 py-1 font-mono ${
                  interval === tf ? 'bg-slate-800 text-cyan-300' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5 rounded-xl border border-slate-800 bg-[#090d16] px-3 py-1.5 text-xs">
            <Activity className={`h-3.5 w-3.5 ${refreshMs > 0 ? 'text-emerald-400' : 'text-slate-500'}`} />
            <span className="text-slate-400">Refresh:</span>
            <select
              value={refreshMs}
              onChange={(e) => setRefreshMs(Number(e.target.value))}
              className="bg-transparent font-mono text-slate-200 focus:outline-none"
            >
              <option value={300000} className="bg-[#090d16]">Every 5 min</option>
              <option value={60000} className="bg-[#090d16]">Every 1 min</option>
              <option value={15000} className="bg-[#090d16]">Every 15 sec</option>
              <option value={5000} className="bg-[#090d16]">Every 5 sec</option>
              <option value={0} className="bg-[#090d16]">Manual</option>
            </select>
          </div>

          <button
            onClick={() => fetchMarketAndChain(market, interval)}
            disabled={loading}
            className="flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>

        <div className="flex items-center gap-3 font-mono text-xs">
          <div>
            <span className="text-slate-400">{market}: </span>
            <strong className="text-base text-slate-100">{spotPrice.toLocaleString('en-IN')}</strong>
            <span className={`ml-1.5 ${changePct >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
              ({changePct >= 0 ? '+' : ''}
              {changePct}%)
            </span>
          </div>
          <StatusBadge label={chartSource} variant={chartSource.includes('Live') ? 'emerald' : 'amber'} />
        </div>
      </div>

      {/* Prominent Live Chart */}
      <PriceChart
        candles={candles}
        height={360}
        resetViewKey={`${market}-${interval}`}
        title={`${market === 'NIFTY' ? 'NIFTY 50' : 'BSE SENSEX'} (${interval})`}
      />

      {/* Clean 2-Column Workspace Below Chart */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Deployed Strategies + Active & Completed Auto-Trades */}
        <div className="space-y-5 lg:col-span-7">
          {/* Deployed Strategies Card */}
          <div className="rounded-2xl border border-slate-800/80 bg-[#0f1523] p-5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 pb-4">
              <div className="flex items-center gap-2.5">
                <Bot className="h-5 w-5 text-cyan-400" />
                <div>
                  <h2 className="text-sm font-bold text-slate-100">Deployed Strategies</h2>
                  <p className="text-xs text-slate-400">
                    Capital: ₹{savedCapitalInr.toLocaleString('en-IN')} (1% risk ₹{onePctRisk.toLocaleString('en-IN')}) ·
                    Required: ₹{requiredCapitalInr.toLocaleString('en-IN')}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={fetchingBalance}
                  onClick={async () => {
                    setFetchingBalance(true);
                    const res = await fetchBrokerBalance();
                    setBalanceNotice(res);
                    setFetchingBalance(false);
                  }}
                  className="flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${fetchingBalance ? 'animate-spin' : ''}`} />
                  Fetch Balance
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const next = !autoDeployEnabled;
                    setAutoDeployEnabled(next);
                    if (isBackendConfigured()) {
                      backendApi.setSchedulerMode(environment, next).catch(() => {});
                    }
                  }}
                  className={`flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
                    autoDeployEnabled
                      ? 'border border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                      : 'border border-slate-700 bg-slate-800 text-slate-400'
                  }`}
                >
                  <Power className="h-3.5 w-3.5" />
                  {autoDeployEnabled ? 'Auto-Trading ON' : 'Paused'}
                </button>
              </div>
            </div>

            {!meetsStrategyRequirement && (
              <div className="mt-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
                <strong className="text-amber-300">Capital Requirement Not Met:</strong> ₹
                {savedCapitalInr.toLocaleString('en-IN')} is below the ₹{requiredCapitalInr.toLocaleString('en-IN')}{' '}
                needed by the strategies — <strong>no trades will be taken</strong>.
              </div>
            )}

            {balanceNotice && (
              <div
                className={`mt-2 rounded-xl border px-3.5 py-2 text-xs ${
                  balanceNotice.ok
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                    : 'border-amber-500/30 bg-amber-500/10 text-amber-200'
                }`}
              >
                {balanceNotice.msg}
              </div>
            )}

            <div className="mt-3 rounded-xl border border-slate-800 bg-[#090d16] px-3.5 py-2 text-[11px] text-slate-400">
              <strong className="text-cyan-300">Trading-Day Bot ({environment}):</strong> {schedulerSummary}
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div
                className={`rounded-xl border p-3.5 ${
                  s1Active ? 'border-emerald-500/40 bg-emerald-500/5' : 'border-slate-800 bg-[#090d16]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-100">1. VWAP Pullback</span>
                  <StatusBadge
                    label={
                      !autoDeployEnabled
                        ? 'Paused'
                        : s1Active
                          ? 'Active Trade'
                          : latestEvaluation?.failover_triggered
                            ? 'Using Backup'
                            : 'Watching'
                    }
                    variant={s1Active ? 'emerald' : 'cyan'}
                  />
                </div>
                <p className="mt-1.5 text-xs text-slate-400">
                  9:45 – 11:30 AM · Auto Trailing Stop-Loss · 2.5× target
                </p>
              </div>

              <div
                className={`rounded-xl border p-3.5 ${
                  s2Active ? 'border-emerald-500/40 bg-emerald-500/5' : 'border-slate-800 bg-[#090d16]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-100">2. 1-Hour Breakout</span>
                  <StatusBadge
                    label={!autoDeployEnabled ? 'Paused' : s2Active ? 'Active Trade' : 'Backup Ready'}
                    variant={s2Active ? 'emerald' : 'amber'}
                  />
                </div>
                <p className="mt-1.5 text-xs text-slate-400">
                  10:15 AM – 3:15 PM · Fixed 15 pt Stop-Loss &amp; 30 pt Target
                </p>
              </div>
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-[#090d16] px-4 py-2.5 text-xs">
              <span className="text-slate-400">
                Latest scan ({lastScanAt}):{' '}
                <strong className="text-slate-200">
                  {latestEvaluation?.trade_valid
                    ? `${latestEvaluation.strategy_used} (${latestEvaluation.direction === 'BUY' ? 'Long' : 'Short'})`
                    : 'No valid trade right now'}
                </strong>
              </span>
              <span
                className={`font-mono font-semibold ${
                  totalAutoRealized + totalAutoUnrealized >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                Session P&amp;L: {totalAutoRealized + totalAutoUnrealized >= 0 ? '+' : ''}₹
                {(totalAutoRealized + totalAutoUnrealized).toFixed(2)}
              </span>
            </div>
          </div>

          {/* Active Auto-Managed Trades */}
          <div className="rounded-2xl border border-slate-800/80 bg-[#0f1523] p-5">
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                Active Auto-Trades ({openAutoPositions.length})
              </div>
              <span className="text-xs text-slate-400">Closes automatically on Target, SL, or 3:15 PM</span>
            </div>

            {openAutoPositions.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-800 py-5 text-center text-xs text-slate-400">
                No active trade open. The bot will enter automatically when {market} meets the rules.
              </div>
            ) : (
              <div className="space-y-2.5">
                {openAutoPositions.map((pos) => (
                  <div key={pos.id} className="rounded-xl border border-slate-800 bg-[#090d16] p-3.5 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-100">
                        {pos.symbol} · {pos.signalBias === 'LONG' ? 'Long' : 'Short'} ({pos.quantity} qty)
                      </span>
                      <span
                        className={`font-mono font-bold ${pos.unrealizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}
                      >
                        {pos.unrealizedPnl >= 0 ? '+' : ''}₹{pos.unrealizedPnl.toFixed(2)}
                      </span>
                    </div>
                    <div className="mt-1 text-cyan-300">
                      {pos.strategyUsed} ·{' '}
                      {pos.slMode === 'DYNAMIC_VWAP_MODIFY' ? 'Auto Trailing Stop-Loss' : 'Fixed 15/30 Target'}
                    </div>
                    <div className="mt-2 grid grid-cols-3 gap-2 font-mono text-[11px] text-slate-400">
                      <div>Entry: ₹{pos.entryPrice}</div>
                      <div className="text-rose-300">SL: ₹{pos.stopLoss}</div>
                      <div className="text-emerald-300">Target: ₹{pos.target}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Right: Auto-Closed Trades, Safety Summary & Collapsible Option Chain */}
        <div className="space-y-5 lg:col-span-5">
          {/* Completed Trades Today */}
          <div className="rounded-2xl border border-slate-800/80 bg-[#0f1523] p-5">
            <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-slate-100">
              <Clock className="h-4 w-4 text-cyan-400" />
              Auto-Closed Trades ({closedAutoTrades.length})
            </div>
            {closedAutoTrades.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-800 py-5 text-center text-xs text-slate-400">
                Completed trades will appear here automatically.
              </div>
            ) : (
              <div className="max-h-48 space-y-2 overflow-y-auto text-xs">
                {closedAutoTrades.map((t) => (
                  <div
                    key={t.id}
                    className="flex items-center justify-between rounded-xl border border-slate-800 bg-[#090d16] px-3.5 py-2.5"
                  >
                    <div>
                      <div className="font-medium text-slate-200">
                        {t.market} · {t.strategyUsed}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {t.exitReason} · ₹{t.entryPrice} → ₹{t.exitPrice}
                      </div>
                    </div>
                    <span className={`font-mono font-bold ${t.realizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {t.realizedPnl >= 0 ? '+' : ''}₹{t.realizedPnl.toFixed(2)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Simple Safety Explanation */}
          <div className="rounded-2xl border border-slate-800/80 bg-[#0f1523] p-5 text-xs">
            <div className="flex items-center gap-2 font-semibold text-slate-100">
              <ShieldCheck className="h-4 w-4 text-emerald-400" />
              Built-in Protection
            </div>
            <ul className="mt-3 space-y-1.5 text-slate-400">
              <li>• Fully automatic — no manual Buy or Sell buttons needed.</li>
              <li>• Auto-closes on Target, Stop-Loss, or 3:15 PM IST.</li>
              <li>• Daily loss limit protected at ₹{riskState.dailyMaxLossInr}.</li>
            </ul>
          </div>

          {/* Collapsible Option Chain (Hidden by Default for Minimal View) */}
          <div className="rounded-2xl border border-slate-800/80 bg-[#0f1523] p-4">
            <button
              type="button"
              onClick={() => setShowOptionChain((v) => !v)}
              className="flex w-full items-center justify-between text-xs font-semibold text-slate-200"
            >
              <span>Show {market} Option Chain ({chain.expiry})</span>
              {showOptionChain ? <ChevronDown className="h-4 w-4 text-slate-400" /> : <ChevronRight className="h-4 w-4 text-slate-400" />}
            </button>

            {showOptionChain && (
              <div className="mt-3 overflow-x-auto border-t border-slate-800 pt-3">
                <p className="mb-2 text-[11px] text-slate-400">
                  {chain.source} · Lot Size {chain.lotSize}
                </p>
                <table className="w-full text-center font-mono text-[11px]">
                  <thead className="border-b border-slate-800 text-[10px] text-slate-400">
                    <tr>
                      <th className="py-1.5 text-emerald-400">Call (CE)</th>
                      <th className="py-1.5 text-slate-200">Strike</th>
                      <th className="py-1.5 text-rose-400">Put (PE)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {chain.rows.map((r) => (
                      <tr key={r.strike} className={r.isAtm ? 'bg-cyan-500/10' : ''}>
                        <td className="py-1.5 text-emerald-300">₹{r.ce.ltp.toFixed(2)}</td>
                        <td className="py-1.5 font-bold text-slate-100">
                          {r.strike} {r.isAtm && <span className="text-[9px] text-cyan-400">ATM</span>}
                        </td>
                        <td className="py-1.5 text-rose-300">₹{r.pe.ltp.toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
