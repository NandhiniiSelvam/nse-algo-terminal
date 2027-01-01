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
import {
  AutotradeResult,
  backendApi,
  isBackendConfigured,
  LiveOptionChainResponse,
  SchedulerStatusResponse,
} from '../services/api';
import { runClientAutotradeEngine, SimCandle } from '../services/autotradeEngine';
import { useLiveAngelOneStream } from '../hooks/useLiveAngelOneStream';
import { applyLiveTickToCandles, mergeFreshCandles } from '../utils/liveCandlePatch';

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
  symbol: string;
  market: 'NIFTY' | 'SENSEX';
  strategyUsed: 'VWAP Pullback' | '1-Hour Breakout' | string;
  signalBias: 'LONG' | 'SHORT';
  entryPrice: number;
  exitPrice: number;
  quantity: number;
  realizedPnl: number;
  exitReason: string;
  barTimestamp: string;
  closedAt: string;
}

interface PendingSetupItem {
  id: string;
  underlying: string;
  marketSymbol: string;
  strategyName: string;
  direction: string;
  contractSymbol: string;
  exchange: string;
  optionType: string;
  quantity: number;
  ltpAtSignal: number;
  fixedSl: number;
  targetPrice: number;
  plannedRiskInr: number;
  barTimestamp: string;
  summaryText: string;
}

interface BrokerFillItem {
  orderId: string;
  symbol: string;
  underlying: string;
  exchange: string;
  side: string;
  quantity: number;
  fillPrice: number;
  fillTime: string;
  variety: string;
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

export const TerminalPage: React.FC<{ fixedMarket?: 'NIFTY' | 'SENSEX' }> = ({ fixedMarket }) => {
  const {
    brokerConnected,
    refreshBrokerStatus,
    riskState,
    savedCapitalInr,
    requiredCapitalInr,
    meetsStrategyRequirement,
    fetchBrokerBalance,
  } = usePlatform();

  const [market, setMarket] = useState<'NIFTY' | 'SENSEX'>(fixedMarket ?? 'NIFTY');
  const [interval, setIntervalTf] = useState<'1m' | '5m' | '15m' | '1h'>('5m');
  const [refreshMs, setRefreshMs] = useState<number>(100); // Default 0.1 second live refresh
  const [loading, setLoading] = useState<boolean>(false);
  const [balanceNotice, setBalanceNotice] = useState<{ ok: boolean; msg: string } | null>(null);
  const [fetchingBalance, setFetchingBalance] = useState<boolean>(false);

  const [candles, setCandles] = useState<CandlePoint[]>(() => (isBackendConfigured() ? [] : DEMO_NIFTY_CANDLES));
  const [chartSource, setChartSource] = useState<string>(isBackendConfigured() ? 'Connecting...' : 'Sample Data');
  const [spotPrice, setSpotPrice] = useState<number>(24380);
  const [changePct, setChangePct] = useState<number>(0.64);
  const [chain, setChain] = useState<LiveOptionChainResponse>(() => buildDemoChain('NIFTY'));
  const [showOptionChain, setShowOptionChain] = useState<boolean>(false);

  // Single Live Angel One Autonomous Scheduler State
  const [autoDeployEnabled, setAutoDeployEnabled] = useState<boolean>(true);
  const [requireTradeApproval, setRequireTradeApproval] = useState<boolean>(false);
  const [useFixedSl, setUseFixedSl] = useState<boolean>(true);
  const [brokerSyncSource, setBrokerSyncSource] = useState<string>('LOCAL_DB');
  const [lastScanAt, setLastScanAt] = useState<string>('Pending');
  const [schedulerSummary, setSchedulerSummary] = useState<string>(
    '24/7 Angel One Live API Scheduler active (Mon–Fri 9:45 AM – 3:15 PM IST)'
  );
  const [latestEvaluation, setLatestEvaluation] = useState<AutotradeResult | null>(null);
  const [pendingSetups, setPendingSetups] = useState<PendingSetupItem[]>([]);
  const [openAutoPositions, setOpenAutoPositions] = useState<AutoDeployedPosition[]>([]);
  const [closedAutoTrades, setClosedAutoTrades] = useState<AutoClosedTrade[]>([]);
  const [brokerFills, setBrokerFills] = useState<BrokerFillItem[]>([]);
  const [closingPosId, setClosingPosId] = useState<string | null>(null);
  const [approvingSetupId, setApprovingSetupId] = useState<string | null>(null);
  const [armingSetup, setArmingSetup] = useState<boolean>(false);
  const [closeTradeMsg, setCloseTradeMsg] = useState<string | null>(null);
  const lastSchedSyncRef = useRef<number>(0);

  useEffect(() => {
    if (fixedMarket && market !== fixedMarket) {
      setCandles([]);
      setMarket(fixedMarket);
    }
  }, [fixedMarket, market]);

  const onePctRisk = Number((savedCapitalInr * 0.01).toFixed(2));
  const threePctTarget = Number((savedCapitalInr * 0.03).toFixed(2));

  const applySchedulerSnapshot = (sched: SchedulerStatusResponse, persistCache = true) => {
    lastSchedSyncRef.current = Date.now();
    setAutoDeployEnabled(sched.autoTradingEnabled);
    setRequireTradeApproval(Boolean(sched.requireTradeApproval));
    setUseFixedSl(sched.useFixedSl !== false);
    setBrokerSyncSource(sched.brokerSyncSource || 'LOCAL_DB');
    setSchedulerSummary(sched.lastTickSummary);
    setPendingSetups(sched.pendingSetups || []);
    setBrokerFills(sched.brokerFills || []);
    setOpenAutoPositions(
      (sched.openPositions || []).map((p) => ({
        id: p.id,
        market: p.underlying === 'SENSEX' || p.symbol.startsWith('SENSEX') ? 'SENSEX' : 'NIFTY',
        symbol: p.symbol as 'NIFTY 50' | 'SENSEX',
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
      }))
    );
    setClosedAutoTrades(
      (sched.recentTrades || []).map((t) => ({
        id: t.id,
        symbol: t.symbol,
        market: (t.underlying === 'SENSEX' || t.symbol.toUpperCase().includes('SENSEX') ? 'SENSEX' : 'NIFTY') as
          | 'NIFTY'
          | 'SENSEX',
        strategyUsed: t.strategyName,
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
                : t.exitReason === 'BROKER_CLOSED_SYNC'
                  ? 'Closed on Angel One'
                  : t.exitReason === 'ANGELONE_EXECUTED'
                    ? 'Executed on Angel One'
                    : t.exitReason === 'MANUAL_CLOSE_BY_USER'
                      ? 'Manual Close'
                      : '3:15 PM Auto Square-Off',
        barTimestamp: t.closedAt,
        closedAt: t.closedAt,
      }))
    );
    if (persistCache) {
      try {
        localStorage.setItem('apex_cache_sched_status_v1', JSON.stringify(sched));
      } catch {
        // ignore storage quota
      }
    }
  };

  const pollSchedulerTrades = async () => {
    if (!isBackendConfigured()) return;
    try {
      const sched = await backendApi.getSchedulerStatus();
      applySchedulerSnapshot(sched, true);
      refreshBrokerStatus();
    } catch {
      // Keep current view if scheduler poll hits transient timeout
    }
  };

  const syncFromLiveBackendScheduler = async (
    targetMarket: 'NIFTY' | 'SENSEX',
    _tf: '1m' | '5m' | '15m' | '1h',
    rawCandles: SimCandle[]
  ) => {
    const indexSymbol: 'NIFTY 50' | 'SENSEX' = targetMarket === 'NIFTY' ? 'NIFTY 50' : 'SENSEX';
    if (isBackendConfigured()) {
      try {
        const effInterval: '5m' | '15m' = _tf === '15m' ? '15m' : '5m';
        const res = await backendApi.runAutotradeOnRealNse(indexSymbol, effInterval, 'LIVE');
        setLatestEvaluation(res.autotradeResult);
        setLastScanAt(new Date().toLocaleTimeString('en-IN', { hour12: false }) + ' IST');
        return;
      } catch {
        // fallback to local candle evaluation if /autotrade-live temporarily unreachable
      }
    }
    if (rawCandles.length > 0) {
      setLatestEvaluation(
        runClientAutotradeEngine({
          symbol: indexSymbol,
          savedCapital: savedCapitalInr,
          candles: rawCandles,
          dailyTurnoverCr: 1840,
          majorNewsEvent: false,
          mode: 'LIVE',
          minRequiredCapital: requiredCapitalInr,
        })
      );
    }
    setLastScanAt(new Date().toLocaleTimeString('en-IN', { hour12: false }) + ' IST');
  };

  const fetchMarketAndChain = async (
    targetMarket: 'NIFTY' | 'SENSEX',
    tf: '1m' | '5m' | '15m' | '1h',
    silent = false
  ) => {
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
      await syncFromLiveBackendScheduler(targetMarket, tf, simCandles);
      return;
    }

    if (!silent) setLoading(true);
    try {
      const [candleRes, chainRes] = await Promise.all([
        backendApi.getMarketCandles(indexSymbol, tf, tf === '1m' ? '1d' : '5d'),
        backendApi.getLiveOptionChain(targetMarket),
      ]);
      setCandles((prev) => mergeFreshCandles(prev, candleRes.candles));
      setSpotPrice(candleRes.latestPrice);
      setChangePct(candleRes.changePct);
      setChartSource(candleRes.source === 'ANGELONE_SMARTAPI' ? 'Angel One Live' : 'Live NSE/BSE');
      setChain(chainRes);
      try {
        localStorage.setItem(
          `apex_cache_candles_${indexSymbol}_${tf}`,
          JSON.stringify({
            candles: candleRes.candles.slice(-180),
            latestPrice: candleRes.latestPrice,
            changePct: candleRes.changePct,
            source: candleRes.source,
          })
        );
      } catch {
        // ignore quota
      }

      const simCandles: SimCandle[] = candleRes.candles.map((c) => ({
        timestamp: c.timestamp,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
      }));
      await syncFromLiveBackendScheduler(targetMarket, tf, simCandles);
    } catch {
      const demo = buildDemoChain(targetMarket);
      setChain(demo);
      setSpotPrice(demo.spot);
      setCandles((prev) => (prev.length > 0 ? prev : DEMO_NIFTY_CANDLES));
      setChartSource('Sample Data (Backend Offline)');
      await pollSchedulerTrades();
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    try {
      const raw = localStorage.getItem('apex_cache_sched_status_v1');
      if (raw) applySchedulerSnapshot(JSON.parse(raw) as SchedulerStatusResponse, false);
    } catch {
      // ignore
    }
    let schedBusy = false;
    pollSchedulerTrades();
    const tradeTimer = window.setInterval(async () => {
      if (schedBusy || Date.now() - lastSchedSyncRef.current < 900) return;
      schedBusy = true;
      try {
        await pollSchedulerTrades();
      } finally {
        schedBusy = false;
      }
    }, 100);
    return () => window.clearInterval(tradeTimer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const idxSym = market === 'NIFTY' ? 'NIFTY 50' : 'SENSEX';
    try {
      const raw = localStorage.getItem(`apex_cache_candles_${idxSym}_${interval}`);
      if (raw) {
        const parsed = JSON.parse(raw) as { candles: CandlePoint[]; latestPrice: number; changePct: number };
        if (parsed.candles?.length) {
          setCandles(parsed.candles);
          setSpotPrice(parsed.latestPrice);
          setChangePct(parsed.changePct);
        }
      }
    } catch {
      // ignore
    }
    let mktBusy = false;
    fetchMarketAndChain(market, interval, false);
    if (refreshMs <= 0) return;
    // Full OHLCV history reloads smoothly every >=5s while useLiveAngelOneStream patches active candles at 0.1s
    const fullReloadMs = Math.max(refreshMs, 5000);
    const timer = window.setInterval(async () => {
      if (mktBusy) return;
      mktBusy = true;
      try {
        await fetchMarketAndChain(market, interval, true);
      } finally {
        mktBusy = false;
      }
    }, fullReloadMs);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [market, interval, refreshMs, autoDeployEnabled, savedCapitalInr]);

  useLiveAngelOneStream(
    (q) => {
      const livePx = market === 'NIFTY' ? q.nifty50 : q.sensex;
      if (!livePx || livePx <= 0) return;
      setSpotPrice(livePx);
      setCandles((prev) => applyLiveTickToCandles(prev, livePx, q.unixTime, interval));
      if (q.source === 'ANGELONE_SMARTAPI') {
        setChartSource('Angel One Stream LIVE');
      }
    },
    (sched) => applySchedulerSnapshot(sched, true)
  );

  const s1Active = latestEvaluation?.strategy_used === 'VWAP Pullback' && latestEvaluation.trade_valid;
  const s2Active = latestEvaluation?.strategy_used === '1-Hour Breakout' && latestEvaluation.trade_valid;
  const marketOpenPositions = openAutoPositions.filter((p) => p.market === market);
  const marketClosedTrades = closedAutoTrades.filter((t) => t.market === market);
  const marketPendingSetups = pendingSetups.filter((s) => s.underlying === market);
  const marketBrokerFills = brokerFills.filter((f) => f.underlying === market);
  const totalAutoRealized = marketClosedTrades.reduce((acc, t) => acc + t.realizedPnl, 0);
  const totalAutoUnrealized = marketOpenPositions.reduce((acc, p) => acc + p.unrealizedPnl, 0);

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      {/* Clean Top Controls Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800/80 bg-[#0f1523] p-4">
        <div className="flex flex-wrap items-center gap-3">
          {fixedMarket ? (
            <div className="rounded-xl border border-cyan-500/30 bg-cyan-500/10 px-3.5 py-1.5 text-xs font-bold text-cyan-300">
              {fixedMarket === 'NIFTY' ? 'NIFTY 50 (NSE · NFO)' : 'BSE SENSEX (BSE · BFO)'}
            </div>
          ) : (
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
          )}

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
              <option value={1000} className="bg-[#090d16]">Every 1 sec</option>
              <option value={500} className="bg-[#090d16]">Every 0.5 sec</option>
              <option value={100} className="bg-[#090d16]">Every 0.1 sec</option>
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
                    Capital: ₹{savedCapitalInr.toLocaleString('en-IN')} (1% risk ₹{onePctRisk.toLocaleString('en-IN')} ·
                    3% target ₹{threePctTarget.toLocaleString('en-IN')} · 1:3 RR) · Required: ₹
                    {requiredCapitalInr.toLocaleString('en-IN')}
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
                  disabled={armingSetup}
                  onClick={async () => {
                    setArmingSetup(true);
                    setCloseTradeMsg(null);
                    try {
                      if (isBackendConfigured()) {
                        const armRes = await backendApi.armNextTradeOnSetup(market);
                        setAutoDeployEnabled(true);
                        setRequireTradeApproval(false);
                        setUseFixedSl(true);
                        setCloseTradeMsg(armRes.message);
                        await fetchMarketAndChain(market, interval);
                      } else {
                        setAutoDeployEnabled(true);
                        setRequireTradeApproval(false);
                        setUseFixedSl(true);
                        setCloseTradeMsg(
                          `Armed for ${market}: will auto-take the next valid setup with Fixed SL.`
                        );
                      }
                    } catch (err) {
                      setCloseTradeMsg(err instanceof Error ? err.message : 'Unable to arm auto-setup execution.');
                    } finally {
                      setArmingSetup(false);
                    }
                  }}
                  className={`rounded-xl border px-3 py-2 text-xs font-semibold transition disabled:opacity-50 ${
                    autoDeployEnabled && !requireTradeApproval
                      ? 'border-emerald-500/50 bg-emerald-600/25 text-emerald-200'
                      : 'border-cyan-500/50 bg-cyan-600 text-white hover:bg-cyan-500'
                  }`}
                  title="Instruct the bot to automatically buy as soon as Strategy 1 or 2 matches and close at Fixed SL"
                >
                  {armingSetup
                    ? 'Scanning & Arming...'
                    : autoDeployEnabled && !requireTradeApproval
                      ? 'Armed: Auto-Take Next Setup (Fixed SL)'
                      : 'Take Trade If Setup Comes (Fixed SL)'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const nextApproval = !requireTradeApproval;
                    setRequireTradeApproval(nextApproval);
                    if (isBackendConfigured()) {
                      backendApi.setSchedulerMode('LIVE', autoDeployEnabled, nextApproval, useFixedSl).catch(() => {});
                    }
                  }}
                  className={`rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                    requireTradeApproval
                      ? 'border-cyan-500/40 bg-cyan-500/15 text-cyan-300'
                      : 'border-slate-700 bg-slate-800 text-slate-300'
                  }`}
                  title="Ask you to Approve before taking any new trade vs Auto-Take"
                >
                  {requireTradeApproval ? 'Ask Before Trade' : 'Auto-Take Trades'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const nextFixed = !useFixedSl;
                    setUseFixedSl(nextFixed);
                    if (isBackendConfigured()) {
                      backendApi.setSchedulerMode('LIVE', autoDeployEnabled, requireTradeApproval, nextFixed).catch(() => {});
                    }
                  }}
                  className={`rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                    useFixedSl
                      ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                      : 'border-slate-700 bg-slate-800 text-slate-300'
                  }`}
                  title="Fixed Stop-Loss closes strictly at your set SL price"
                >
                  {useFixedSl ? 'Fixed SL' : 'Trailing SL'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const next = !autoDeployEnabled;
                    setAutoDeployEnabled(next);
                    if (isBackendConfigured()) {
                      backendApi.setSchedulerMode('LIVE', next, requireTradeApproval, useFixedSl).catch(() => {});
                    }
                  }}
                  className={`flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
                    autoDeployEnabled
                      ? 'border border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                      : 'border border-slate-700 bg-slate-800 text-slate-400'
                  }`}
                >
                  <Power className="h-3.5 w-3.5" />
                  {autoDeployEnabled ? 'Scanner ON' : 'Paused'}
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

            {autoDeployEnabled && !requireTradeApproval && (
              <div className="mt-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2 text-xs text-emerald-200">
                <strong>Armed on {market}:</strong> As soon as Strategy 1 or 2 matches a valid setup, the bot will buy
                automatically and close at <strong>{useFixedSl ? 'Fixed SL' : 'Trailing SL'}</strong>.
              </div>
            )}

            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-[#090d16] px-3.5 py-2 text-[11px] text-slate-400">
              <span>
                <strong className={brokerConnected ? 'text-emerald-300' : 'text-amber-300'}>
                  Angel One Live API ({brokerConnected ? 'Connected' : 'Not Connected'}):
                </strong>{' '}
                {schedulerSummary}
              </span>
              {isBackendConfigured() && (
                <button
                  type="button"
                  onClick={async () => {
                    await backendApi.triggerSchedulerTick('LIVE').catch(() => {});
                    await fetchMarketAndChain(market, interval);
                  }}
                  className="rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1 font-medium text-cyan-300 hover:bg-cyan-500/20"
                >
                  Run Live Scan Now
                </button>
              )}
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
                  9:45 – 11:30 AM · Fixed Stop-Loss (1% risk) · 3× target (3% profit)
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
                  10:15 AM – 3:15 PM · Fixed 15 pt Stop-Loss &amp; 45 pt Target (1:3)
                </p>
              </div>
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-[#090d16] px-4 py-2.5 text-xs">
              <span className="text-slate-400">
                Latest scan ({lastScanAt}):{' '}
                <strong className="text-slate-200">
                  {latestEvaluation?.trade_valid
                    ? latestEvaluation.optionPlan && latestEvaluation.optionPlan.entryPrice > 0
                      ? `${latestEvaluation.strategy_used} · ${latestEvaluation.optionPlan.contractSymbol} (Qty ${latestEvaluation.optionPlan.quantity}) · Entry ₹${latestEvaluation.optionPlan.entryPrice} · SL ₹${latestEvaluation.optionPlan.stopLoss} · Target ₹${latestEvaluation.optionPlan.target}`
                      : `${latestEvaluation.strategy_used} (${latestEvaluation.direction === 'BUY' ? 'Long CE' : 'Short PE'}) · Spot Entry ₹${latestEvaluation.entry_price} · SL ₹${latestEvaluation.stop_loss} · Target ₹${latestEvaluation.target}`
                    : 'No valid trade right now'}
                </strong>
              </span>
              <div className="flex items-center gap-3">
                {latestEvaluation?.trade_valid && marketOpenPositions.length === 0 && isBackendConfigured() && (
                  <button
                    type="button"
                    disabled={armingSetup}
                    onClick={async () => {
                      setArmingSetup(true);
                      setCloseTradeMsg(null);
                      try {
                        const r = await backendApi.approveMarketSignal(
                          market === 'NIFTY' ? 'NIFTY 50' : 'SENSEX',
                          interval
                        );
                        setCloseTradeMsg(
                          `Approved & Entered ${r.contract} (${r.strategy}) @ ₹${r.entryPrice} · Fixed SL ₹${r.stopLoss} · Target ₹${r.target}.`
                        );
                        await pollSchedulerTrades();
                      } catch (err) {
                        setCloseTradeMsg(err instanceof Error ? err.message : 'Unable to execute approved setup.');
                      } finally {
                        setArmingSetup(false);
                      }
                    }}
                    className="rounded-lg bg-emerald-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                  >
                    {armingSetup ? 'Taking...' : 'Approve & Take Trade'}
                  </button>
                )}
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
          </div>

          {/* Pending Setups Ready for User Confirmation */}
          {marketPendingSetups.length > 0 && (
            <div className="rounded-2xl border border-cyan-500/40 bg-cyan-500/5 p-5">
              <div className="mb-3 flex items-center justify-between">
                <div className="text-sm font-bold text-cyan-200">
                  Trade Setup Ready — Take Trade? ({marketPendingSetups.length})
                </div>
                <span className="text-[11px] text-cyan-300">Closes strictly at Fixed SL</span>
              </div>
              <div className="space-y-2.5">
                {marketPendingSetups.map((st) => (
                  <div key={st.id} className="rounded-xl border border-cyan-500/30 bg-[#090d16] p-3.5 text-xs">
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
                          disabled={approvingSetupId === st.id}
                          onClick={async () => {
                            setApprovingSetupId(st.id);
                            setCloseTradeMsg(null);
                            try {
                              const r = await backendApi.approvePendingSetup(st.id);
                              setCloseTradeMsg(
                                `Entered ${r.contract} @ ₹${r.entryPrice} (Fixed SL ₹${r.stopLoss} · Target ₹${r.target}).`
                              );
                              await pollSchedulerTrades();
                            } catch (err) {
                              setCloseTradeMsg(err instanceof Error ? err.message : 'Failed to execute setup.');
                            } finally {
                              setApprovingSetupId(null);
                            }
                          }}
                          className="rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                        >
                          {approvingSetupId === st.id ? 'Taking...' : 'Approve & Take Trade'}
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            await backendApi.rejectPendingSetup(st.id).catch(() => {});
                            await pollSchedulerTrades();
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

          {/* Active Auto-Managed Trades */}
          <div className="rounded-2xl border border-slate-800/80 bg-[#0f1523] p-5">
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                Active {market} Trades ({marketOpenPositions.length})
              </div>
              <span className="text-xs text-slate-400">
                {brokerSyncSource === 'ANGELONE_SMARTAPI' ? 'Synced Live from SmartAPI' : 'Closes on Fixed SL / Target / 3:15 PM'}
              </span>
            </div>

            {closeTradeMsg && (
              <div className="mb-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-200">
                {closeTradeMsg}
              </div>
            )}
            {marketOpenPositions.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-800 py-5 text-center text-xs text-slate-400">
                No active {market} position open right now.
              </div>
            ) : (
              <div className="space-y-2.5">
                {marketOpenPositions.map((pos) => (
                  <div key={pos.id} className="rounded-xl border border-slate-800 bg-[#090d16] p-3.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-slate-100">
                        {pos.symbol} · {pos.signalBias === 'LONG' ? 'Long' : 'Short'} ({pos.quantity} qty)
                      </span>
                      <div className="flex items-center gap-2.5">
                        <span
                          className={`font-mono font-bold ${pos.unrealizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}
                        >
                          {pos.unrealizedPnl >= 0 ? '+' : ''}₹{pos.unrealizedPnl.toFixed(2)}
                        </span>
                        <button
                          type="button"
                          disabled={closingPosId === pos.id}
                          onClick={async () => {
                            setClosingPosId(pos.id);
                            setCloseTradeMsg(null);
                            try {
                              const r = await backendApi.closeSchedulerPosition(pos.id);
                              setCloseTradeMsg(
                                `Closed ${r.symbol} @ ₹${r.exitPrice} (P&L: ${r.netPnlInr >= 0 ? '+' : ''}₹${r.netPnlInr}).`
                              );
                              await pollSchedulerTrades();
                            } catch (err) {
                              setCloseTradeMsg(err instanceof Error ? err.message : 'Failed to close trade.');
                            } finally {
                              setClosingPosId(null);
                            }
                          }}
                          className="rounded-lg border border-rose-500/40 bg-rose-500/15 px-2.5 py-1 text-[11px] font-semibold text-rose-300 transition hover:bg-rose-500/25 disabled:opacity-50"
                        >
                          {closingPosId === pos.id ? 'Closing...' : 'Close Trade'}
                        </button>
                      </div>
                    </div>
                    <div className="mt-1 text-cyan-300">
                      {pos.strategyUsed} ·{' '}
                      {pos.slMode === 'DYNAMIC_VWAP_MODIFY' ? 'Auto Trailing Stop-Loss' : 'Fixed 15/30 Target'}
                    </div>
                    <div className="mt-2 grid grid-cols-4 gap-2 font-mono text-[11px] text-slate-400">
                      <div>Entry: ₹{pos.entryPrice}</div>
                      <div className="text-cyan-300">Now: ₹{pos.currentPrice}</div>
                      <div className="text-rose-300">SL: ₹{pos.stopLoss}</div>
                      <div className="text-emerald-300">Target: ₹{pos.target}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Right: Auto-Closed Trades, Angel One Executed Fills & Collapsible Option Chain */}
        <div className="space-y-5 lg:col-span-5">
          {/* Completed Trades Today */}
          <div className="rounded-2xl border border-slate-800/80 bg-[#0f1523] p-5">
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                <Clock className="h-4 w-4 text-cyan-400" />
                Completed {market} Trades ({marketClosedTrades.length})
              </div>
              <span className="text-[11px] text-slate-400">
                {brokerSyncSource === 'ANGELONE_SMARTAPI' ? 'SmartAPI Live' : 'DB'}
              </span>
            </div>
            {marketClosedTrades.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-800 py-5 text-center text-xs text-slate-400">
                Completed {market} trades from Angel One will appear here.
              </div>
            ) : (
              <div className="max-h-48 space-y-2 overflow-y-auto text-xs">
                {marketClosedTrades.map((t) => (
                  <div
                    key={t.id}
                    className="flex items-center justify-between rounded-xl border border-slate-800 bg-[#090d16] px-3.5 py-2.5"
                  >
                    <div>
                      <div className="font-medium text-slate-200">
                        {t.symbol} · {t.strategyUsed} ({t.quantity} qty)
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {t.exitReason} · Buy ₹{t.entryPrice} → Sell ₹{t.exitPrice}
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

          {/* Exact Angel One Today's Fills (getTradeBook) */}
          {marketBrokerFills.length > 0 && (
            <div className="rounded-2xl border border-slate-800/80 bg-[#0f1523] p-5 text-xs">
              <div className="mb-3 font-semibold text-slate-100">
                Angel One Exact Executed Fills ({marketBrokerFills.length})
              </div>
              <div className="max-h-40 space-y-1.5 overflow-y-auto font-mono text-[11px]">
                {marketBrokerFills.map((f, i) => (
                  <div
                    key={`${f.orderId}-${i}`}
                    className="flex items-center justify-between rounded-lg border border-slate-800 bg-[#090d16] px-3 py-1.5"
                  >
                    <div>
                      <span className={f.side === 'BUY' ? 'text-emerald-400' : 'text-rose-400'}>{f.side}</span>{' '}
                      <span className="text-slate-200">{f.symbol}</span> ({f.quantity})
                    </div>
                    <div className="text-slate-300">
                      ₹{f.fillPrice} · <span className="text-slate-500">{f.fillTime}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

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
