import React, { useEffect, useRef, useState } from 'react';
import { Activity, Bot, CheckCircle2, Clock, Power, RefreshCw, ShieldCheck } from 'lucide-react';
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
    source: 'DEMO SAMPLE (Start Backend for Live Market Chain)',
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
  const { environment, riskState, savedCapitalInr, pushNotification, triggerEmergencyShutdown } = usePlatform();

  const [market, setMarket] = useState<'NIFTY' | 'SENSEX'>('NIFTY');
  const [interval, setIntervalTf] = useState<'1m' | '5m' | '15m' | '1h'>('5m');
  const [refreshMs, setRefreshMs] = useState<number>(300000); // Default 5 minutes
  const [loading, setLoading] = useState<boolean>(false);

  const [candles, setCandles] = useState<CandlePoint[]>(() => (isBackendConfigured() ? [] : DEMO_NIFTY_CANDLES));
  const [chartSource, setChartSource] = useState<string>(
    isBackendConfigured() ? 'CONNECTING LIVE FEED...' : 'DEMO SAMPLE'
  );
  const [spotPrice, setSpotPrice] = useState<number>(24380);
  const [changePct, setChangePct] = useState<number>(0.64);
  const [chain, setChain] = useState<LiveOptionChainResponse>(() => buildDemoChain('NIFTY'));

  // Automated Strategy Deployment State (No manual Buy/Sell)
  const [autoDeployEnabled, setAutoDeployEnabled] = useState<boolean>(true);
  const [lastScanAt, setLastScanAt] = useState<string>('Pending first scan');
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

      // Dynamic SL modification for Strategy 1 (VWAP Pullback)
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
          message: `${pos.strategyUsed} exited @ ₹${exitPrice} | Net P&L: ₹${realizedPnl.toFixed(2)}`,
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
      });
    }

    if (result) {
      setLatestEvaluation(result);
    }
    setLastScanAt(new Date().toLocaleTimeString('en-IN', { hour12: false }) + ' IST');

    if (
      !autoDeployEnabled ||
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
      setChartSource('DEMO SAMPLE (Connect Backend in Angel One Setup)');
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
      setChartSource(
        candleRes.source === 'ANGELONE_SMARTAPI' ? 'ANGEL ONE REAL-TIME' : 'REAL NSE/BSE FEED (Live Poll)'
      );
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
    } catch {
      const demo = buildDemoChain(targetMarket);
      setChain(demo);
      setSpotPrice(demo.spot);
      setCandles((prev) => (prev.length > 0 ? prev : DEMO_NIFTY_CANDLES));
      setChartSource('DEMO SAMPLE (Start Backend for Live NIFTY/SENSEX)');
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
    <div className="mx-auto max-w-7xl space-y-5">
      {/* Market Selector & Live Running Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-[#0f1523] p-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex rounded-lg border border-slate-800 bg-[#090d16] p-1">
            {(['NIFTY', 'SENSEX'] as const).map((m) => (
              <button
                key={m}
                onClick={() => setMarket(m)}
                className={`rounded-md px-4 py-1.5 text-xs font-bold transition ${
                  market === m ? 'bg-cyan-600 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {m === 'NIFTY' ? 'NIFTY 50 (NSE / NFO)' : 'SENSEX (BSE / BFO)'}
              </button>
            ))}
          </div>

          <div className="flex rounded-lg border border-slate-800 bg-[#090d16] p-1 text-xs">
            {(['1m', '5m', '15m', '1h'] as const).map((tf) => (
              <button
                key={tf}
                onClick={() => setIntervalTf(tf)}
                className={`rounded px-2.5 py-1 font-mono ${
                  interval === tf ? 'bg-slate-800 text-cyan-300' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5 rounded-lg border border-slate-800 bg-[#090d16] px-2.5 py-1 text-xs">
            <Activity className={`h-3.5 w-3.5 ${refreshMs > 0 ? 'text-emerald-400' : 'text-slate-500'}`} />
            <span className="text-slate-400">Auto-Refresh:</span>
            <select
              value={refreshMs}
              onChange={(e) => setRefreshMs(Number(e.target.value))}
              className="bg-transparent font-mono text-slate-200 focus:outline-none"
            >
              <option value={300000} className="bg-[#090d16]">5 min</option>
              <option value={60000} className="bg-[#090d16]">1 min</option>
              <option value={15000} className="bg-[#090d16]">15 sec</option>
              <option value={5000} className="bg-[#090d16]">5 sec</option>
              <option value={0} className="bg-[#090d16]">Off</option>
            </select>
          </div>

          <button
            onClick={() => fetchMarketAndChain(market, interval)}
            disabled={loading}
            className="flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh Now
          </button>
        </div>

        <div className="flex items-center gap-3 font-mono text-xs">
          <div>
            <span className="text-slate-400">{market} Spot: </span>
            <strong className="text-base text-slate-100">{spotPrice.toLocaleString('en-IN')}</strong>
            <span className={`ml-1.5 ${changePct >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
              ({changePct >= 0 ? '+' : ''}
              {changePct}%)
            </span>
          </div>
          <StatusBadge label={chartSource} variant={chartSource.includes('REAL') ? 'emerald' : 'amber'} />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        {/* Left: Live Running Chart (Locked Viewport Position) + Read-Only CE/PE Chain */}
        <div className="space-y-5 xl:col-span-8">
          <PriceChart
            candles={candles}
            height={340}
            resetViewKey={`${market}-${interval}`}
            title={`${market === 'NIFTY' ? 'NIFTY 50' : 'BSE SENSEX'} (${interval}) — Live Chart & VWAP (Position Locked)`}
          />

          {/* Side-by-Side CE | Strike | PE Option Chain (Monitored Only — No Manual Buy/Sell) */}
          <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-slate-100">
                  {market} Option Chain ({chain.exchange} · Lot Size {chain.lotSize} · {chain.expiry})
                </h2>
                <p className="text-[11px] text-slate-400">{chain.source}</p>
              </div>
              <StatusBadge label="Auto-Monitored · Manual Buy/Sell Hidden" variant="cyan" />
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-center font-mono text-[11px]">
                <thead className="border-b border-slate-800 text-[10px] uppercase text-slate-400">
                  <tr>
                    <th className="py-2">CE Delta</th>
                    <th className="py-2">CE IV%</th>
                    <th className="py-2 text-emerald-400">CALL (CE) LTP</th>
                    <th className="bg-slate-900/70 py-2 text-slate-200">STRIKE</th>
                    <th className="py-2 text-rose-400">PUT (PE) LTP</th>
                    <th className="py-2">PE IV%</th>
                    <th className="py-2">PE Delta</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {chain.rows.map((r) => (
                    <tr key={r.strike} className={r.isAtm ? 'bg-cyan-500/10' : 'hover:bg-slate-800/30'}>
                      <td className="py-2 text-slate-400">{r.ce.delta}</td>
                      <td className="py-2 text-slate-400">{r.ce.iv}%</td>
                      <td className="py-2 font-semibold text-emerald-300">₹{r.ce.ltp.toFixed(2)}</td>
                      <td className="bg-slate-900/70 py-2 font-bold text-slate-100">
                        {r.strike} {r.isAtm && <span className="ml-1 text-[9px] text-cyan-400">ATM</span>}
                      </td>
                      <td className="py-2 font-semibold text-rose-300">₹{r.pe.ltp.toFixed(2)}</td>
                      <td className="py-2 text-slate-400">{r.pe.iv}%</td>
                      <td className="py-2 text-slate-400">{r.pe.delta}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Right: Deployed Strategies & Automatic Entry/Exit Panel (No Buy/Sell Options) */}
        <div className="space-y-4 xl:col-span-4">
          <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-5">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <Bot className="h-4 w-4 text-cyan-400" />
                <div>
                  <h2 className="text-sm font-bold text-slate-100">Deployed Strategies</h2>
                  <div className="text-[11px] text-slate-400">
                    Auto-Deploys &amp; Auto-Closes ({environment})
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setAutoDeployEnabled((v) => !v)}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-mono text-[11px] font-bold transition ${
                  autoDeployEnabled
                    ? 'bg-emerald-600/20 text-emerald-300 border border-emerald-500/40'
                    : 'bg-slate-800 text-slate-400 border border-slate-700'
                }`}
              >
                <Power className="h-3.5 w-3.5" />
                {autoDeployEnabled ? 'AUTO ON' : 'PAUSED'}
              </button>
            </div>

            <div className="mt-3 grid grid-cols-2 gap-2 rounded-lg border border-slate-800 bg-[#090d16] p-3 font-mono text-[11px]">
              <div>
                <div className="text-slate-400">Saved Capital</div>
                <div className="font-bold text-slate-100">₹{savedCapitalInr.toLocaleString('en-IN')}</div>
              </div>
              <div>
                <div className="text-slate-400">1% Risk / Trade</div>
                <div className="font-bold text-cyan-300">₹{onePctRisk.toLocaleString('en-IN')}</div>
              </div>
              <div>
                <div className="text-slate-400">Auto P&amp;L</div>
                <div
                  className={`font-bold ${
                    totalAutoRealized + totalAutoUnrealized >= 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {totalAutoRealized + totalAutoUnrealized >= 0 ? '+' : ''}₹
                  {(totalAutoRealized + totalAutoUnrealized).toFixed(2)}
                </div>
              </div>
              <div>
                <div className="text-slate-400">Last Scan</div>
                <div className="text-slate-200">{lastScanAt}</div>
              </div>
            </div>

            {/* Strategy Cards */}
            <div className="mt-3 space-y-2.5">
              <div
                className={`rounded-lg border p-3 ${
                  s1Active ? 'border-emerald-500/40 bg-emerald-500/5' : 'border-slate-800 bg-[#090d16]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-100">1. VWAP Pullback (Primary)</span>
                  <StatusBadge
                    label={
                      !autoDeployEnabled
                        ? 'PAUSED'
                        : s1Active
                          ? 'DEPLOYED'
                          : latestEvaluation?.failover_triggered
                            ? 'FAILOVER → S2'
                            : 'SCANNING'
                    }
                    variant={s1Active ? 'emerald' : 'cyan'}
                  />
                </div>
                <p className="mt-1 text-[11px] text-slate-400">
                  9:45–11:30 AM · Dynamic VWAP SL &amp; 1:2.5 Target · Auto-modifies SL via Angel One
                </p>
              </div>

              <div
                className={`rounded-lg border p-3 ${
                  s2Active ? 'border-emerald-500/40 bg-emerald-500/5' : 'border-slate-800 bg-[#090d16]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-100">2. 1-Hour Breakout (Failover)</span>
                  <StatusBadge
                    label={!autoDeployEnabled ? 'PAUSED' : s2Active ? 'DEPLOYED' : 'ARMED'}
                    variant={s2Active ? 'emerald' : 'amber'}
                  />
                </div>
                <p className="mt-1 text-[11px] text-slate-400">
                  10:15 AM–3:15 PM · EMA(5/12) + RSI(14) · Fixed 15 pt SL / 30 pt Target (1:2)
                </p>
              </div>
            </div>

            {/* Latest Engine Decision */}
            <div className="mt-3 rounded-lg border border-slate-800 bg-[#090d16] p-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-200">Engine Decision ({market})</span>
                <span className="font-mono text-[11px] text-cyan-300">
                  {latestEvaluation?.trade_valid
                    ? `${latestEvaluation.strategy_used} (${latestEvaluation.direction === 'BUY' ? 'LONG' : 'SHORT'})`
                    : 'No valid trade today'}
                </span>
              </div>
              {latestEvaluation && latestEvaluation.logs.length > 0 && (
                <div className="mt-1.5 max-h-24 space-y-0.5 overflow-y-auto font-mono text-[10px] text-slate-400">
                  {latestEvaluation.logs.slice(-3).map((line, i) => (
                    <div key={i}>• {line}</div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Auto-Managed Open Positions (No Manual Close or Buy/Sell Needed) */}
          <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-4">
            <div className="mb-2.5 flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                Auto-Open Positions ({openAutoPositions.length})
              </div>
              <span className="font-mono text-[10px] text-slate-400">Auto-closes on SL / Target / 3:15 PM</span>
            </div>

            {openAutoPositions.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-800 py-4 text-center text-[11px] text-slate-400">
                No active auto-deployed position. Waiting for next valid NIFTY/SENSEX signal.
              </div>
            ) : (
              <div className="space-y-2">
                {openAutoPositions.map((pos) => (
                  <div key={pos.id} className="rounded-lg border border-slate-800 bg-[#090d16] p-3 font-mono text-[11px]">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-slate-100">
                        {pos.symbol} · {pos.signalBias} ({pos.quantity} qty)
                      </span>
                      <span className={pos.unrealizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                        {pos.unrealizedPnl >= 0 ? '+' : ''}₹{pos.unrealizedPnl.toFixed(2)}
                      </span>
                    </div>
                    <div className="mt-1 text-[10px] text-cyan-300">
                      {pos.strategyUsed} · {pos.slMode === 'DYNAMIC_VWAP_MODIFY' ? 'Dynamic VWAP SL' : 'Fixed 15/30'}
                    </div>
                    <div className="mt-1.5 grid grid-cols-3 gap-1 text-[10px] text-slate-400">
                      <div>Entry: ₹{pos.entryPrice}</div>
                      <div className="text-rose-300">SL: ₹{pos.stopLoss}</div>
                      <div className="text-emerald-300">Tgt: ₹{pos.target}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Auto-Closed Trades Log */}
          <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-4">
            <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-slate-100">
              <Clock className="h-4 w-4 text-cyan-400" />
              Auto-Closed Trades ({closedAutoTrades.length})
            </div>
            {closedAutoTrades.length === 0 ? (
              <div className="text-[11px] text-slate-500">
                Trades closed automatically by Target, Stop-Loss, or 3:15 PM square-off appear here.
              </div>
            ) : (
              <div className="max-h-36 space-y-1.5 overflow-y-auto font-mono text-[10px]">
                {closedAutoTrades.map((t) => (
                  <div key={t.id} className="flex items-center justify-between rounded border border-slate-800 bg-[#090d16] px-2.5 py-1.5">
                    <div>
                      <div className="text-slate-200">
                        {t.market} {t.signalBias} · {t.strategyUsed}
                      </div>
                      <div className="text-slate-400">
                        {t.exitReason} · ₹{t.entryPrice} → ₹{t.exitPrice}
                      </div>
                    </div>
                    <span className={t.realizedPnl >= 0 ? 'font-bold text-emerald-400' : 'font-bold text-rose-400'}>
                      {t.realizedPnl >= 0 ? '+' : ''}₹{t.realizedPnl.toFixed(2)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-4 text-xs">
            <div className="flex items-center gap-2 font-semibold text-slate-200">
              <ShieldCheck className="h-4 w-4 text-emerald-400" />
              Autonomous NIFTY &amp; SENSEX Controls
            </div>
            <ul className="mt-2 space-y-1 text-[11px] text-slate-400">
              <li>• Fully automatic strategy deployment (manual Buy/Sell hidden)</li>
              <li>• Auto-closes on Target, Stop-Loss, ₹{riskState.dailyMaxLossInr} Loss Cap, or 3:15 PM IST</li>
              <li>• Chart zoom &amp; scroll position stays locked during auto-refresh</li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
};
