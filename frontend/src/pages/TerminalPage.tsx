import React, { useEffect, useMemo, useState } from 'react';
import { Activity, RefreshCw, ShieldAlert, ShieldCheck, Zap } from 'lucide-react';
import { usePlatform } from '../context/PlatformContext';
import { DEMO_NIFTY_CANDLES } from '../data/demoData';
import { CandlePoint, PriceChart } from '../components/charts/PriceChart';
import { StatusBadge } from '../components/common/StatusBadge';
import { backendApi, isBackendConfigured, LiveOptionChainResponse, OptionChainSide } from '../services/api';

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

export const TerminalPage: React.FC = () => {
  const {
    environment,
    strategies,
    minQualityScoreThreshold,
    submitSimulatedOrder,
    marketIntel,
    riskState,
    savedCapitalInr,
  } = usePlatform();

  const [market, setMarket] = useState<'NIFTY' | 'SENSEX'>('NIFTY');
  const [interval, setIntervalTf] = useState<'1m' | '5m' | '15m' | '1h'>('5m');
  const [refreshMs, setRefreshMs] = useState<number>(300000); // Default 5 minutes (300,000 ms)
  const [loading, setLoading] = useState<boolean>(false);

  const [candles, setCandles] = useState<CandlePoint[]>(DEMO_NIFTY_CANDLES);
  const [chartSource, setChartSource] = useState<string>('DEMO SAMPLE');
  const [spotPrice, setSpotPrice] = useState<number>(24380);
  const [changePct, setChangePct] = useState<number>(0.64);
  const [chain, setChain] = useState<LiveOptionChainResponse>(() => buildDemoChain('NIFTY'));
  const [selectedOption, setSelectedOption] = useState<OptionChainSide>(() => buildDemoChain('NIFTY').rows[4].ce);

  const [strategyId, setStrategyId] = useState<string>(strategies[0].id);
  const [orderType, setOrderType] = useState<'LIMIT' | 'MARKET_MPP'>('LIMIT');
  const [lots, setLots] = useState(1);
  const [slPoints, setSlPoints] = useState(10);
  const [targetPoints, setTargetPoints] = useState(25);
  const [trailingSl, setTrailingSl] = useState(true);
  const [feedback, setFeedback] = useState<{ ok: boolean; msg: string } | null>(null);

  const fetchMarketAndChain = async (targetMarket: 'NIFTY' | 'SENSEX', tf: '1m' | '5m' | '15m' | '1h') => {
    const indexSymbol = targetMarket === 'NIFTY' ? 'NIFTY 50' : 'SENSEX';
    if (!isBackendConfigured()) {
      const demo = buildDemoChain(targetMarket);
      setChain(demo);
      setSpotPrice(demo.spot);
      setSelectedOption(demo.rows[4].ce);
      setChartSource('DEMO SAMPLE (Connect Backend in Angel One Setup)');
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
        candleRes.source === 'ANGELONE_SMARTAPI' ? 'ANGEL ONE REAL-TIME' : 'REAL NSE/BSE FEED (5s Live Poll)'
      );
      setChain(chainRes);
      const atmRow = chainRes.rows.find((r) => r.isAtm) ?? chainRes.rows[Math.floor(chainRes.rows.length / 2)];
      if (atmRow) {
        setSelectedOption((prev) =>
          prev.underlying === targetMarket
            ? chainRes.rows.flatMap((r) => [r.ce, r.pe]).find((o) => o.symbol === prev.symbol) ?? atmRow.ce
            : atmRow.ce
        );
      }
    } catch {
      const demo = buildDemoChain(targetMarket);
      setChain(demo);
      setSpotPrice(demo.spot);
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
  }, [market, interval, refreshMs]);

  const quantity = lots * selectedOption.lotSize;
  const onePctRisk = Number((savedCapitalInr * 0.01).toFixed(2));
  const plannedRiskInr = Number((slPoints * quantity).toFixed(2));
  const plannedRewardInr = Number((targetPoints * quantity).toFixed(2));
  const rrRatio = plannedRiskInr > 0 ? Number((plannedRewardInr / plannedRiskInr).toFixed(2)) : 0;

  const qualityScore = useMemo(() => {
    let score = 55;
    if (marketIntel.allowNewEntries) score += 15;
    if (selectedOption.spreadPct <= 0.6) score += 12;
    if (plannedRiskInr <= onePctRisk) score += 10;
    if (rrRatio >= 2) score += 8;
    return Math.min(98, score);
  }, [marketIntel.allowNewEntries, selectedOption.spreadPct, plannedRiskInr, onePctRisk, rrRatio]);

  const handleOrder = (side: 'BUY' | 'SELL') => {
    const strat = strategies.find((s) => s.id === strategyId);
    const res = submitSimulatedOrder({
      env: environment,
      strategyName: strat?.name ?? 'Manual',
      symbol: selectedOption.symbol,
      side,
      orderType,
      quantity,
      price: selectedOption.ltp,
      triggerPrice: Number(Math.max(0.05, selectedOption.ltp - slPoints).toFixed(2)),
      filledQty: quantity,
      stage: 'FILLED_SL_ARMED',
      tradeQualityScore: qualityScore,
    });
    setFeedback({
      ok: res.accepted,
      msg: res.accepted
        ? `${side} ${quantity} ${selectedOption.symbol} (${chain.exchange}) @ ₹${selectedOption.ltp} recorded in ${environment} ledger.`
        : res.reason ?? 'Order rejected by risk gate.',
    });
  };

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
        {/* Left: Live Running Chart + CE/PE Option Chain */}
        <div className="space-y-5 xl:col-span-8">
          <PriceChart
            candles={candles}
            height={320}
            resetViewKey={`${market}-${interval}`}
            title={`${market === 'NIFTY' ? 'NIFTY 50' : 'BSE SENSEX'} (${interval}) — Live Chart & VWAP`}
          />

          {/* Side-by-Side CE | Strike | PE Option Chain */}
          <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-slate-100">
                  {market} Option Chain ({chain.exchange} · Lot Size {chain.lotSize} · {chain.expiry})
                </h2>
                <p className="text-[11px] text-slate-400">{chain.source}</p>
              </div>
              <span className="font-mono text-[11px] text-cyan-400">Click any CE or PE price to trade</span>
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
                      <td className="py-2">
                        <button
                          onClick={() => setSelectedOption(r.ce)}
                          className={`rounded px-2.5 py-1 font-semibold transition ${
                            selectedOption.symbol === r.ce.symbol
                              ? 'bg-emerald-600 text-white'
                              : 'bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/25'
                          }`}
                        >
                          ₹{r.ce.ltp.toFixed(2)}
                        </button>
                      </td>
                      <td className="bg-slate-900/70 py-2 font-bold text-slate-100">
                        {r.strike} {r.isAtm && <span className="ml-1 text-[9px] text-cyan-400">ATM</span>}
                      </td>
                      <td className="py-2">
                        <button
                          onClick={() => setSelectedOption(r.pe)}
                          className={`rounded px-2.5 py-1 font-semibold transition ${
                            selectedOption.symbol === r.pe.symbol
                              ? 'bg-rose-600 text-white'
                              : 'bg-rose-500/10 text-rose-300 hover:bg-rose-500/25'
                          }`}
                        >
                          ₹{r.pe.ltp.toFixed(2)}
                        </button>
                      </td>
                      <td className="py-2 text-slate-400">{r.pe.iv}%</td>
                      <td className="py-2 text-slate-400">{r.pe.delta}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Right: NIFTY / SENSEX Option Order Ticket */}
        <div className="space-y-4 xl:col-span-4">
          <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-5">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <div className="font-mono text-sm font-bold text-slate-100">{selectedOption.symbol}</div>
                <div className="text-[11px] text-slate-400">
                  {chain.exchange} · Lot {selectedOption.lotSize} · {selectedOption.moneyness}
                </div>
              </div>
              <div className="text-right font-mono">
                <div className="text-lg font-bold text-cyan-300">₹{selectedOption.ltp.toFixed(2)}</div>
                <div className="text-[10px] text-slate-400">Spread {selectedOption.spreadPct}%</div>
              </div>
            </div>

            <div className="mt-4 space-y-3 text-xs">
              <div>
                <label className="mb-1 block text-slate-400">Strategy</label>
                <select
                  value={strategyId}
                  onChange={(e) => setStrategyId(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 text-slate-100"
                >
                  {strategies.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-slate-400">Order Type</label>
                  <select
                    value={orderType}
                    onChange={(e) => setOrderType(e.target.value as 'LIMIT' | 'MARKET_MPP')}
                    className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-2.5 py-2 text-slate-100"
                  >
                    <option value="LIMIT">LIMIT</option>
                    <option value="MARKET_MPP">MARKET (MPP)</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-slate-400">Lots (Qty {quantity})</label>
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={lots}
                    onChange={(e) => setLots(Math.max(1, Number(e.target.value)))}
                    className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 font-mono text-slate-100"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-slate-400">Stop Loss (pts)</label>
                  <input
                    type="number"
                    step="0.5"
                    min={1}
                    value={slPoints}
                    onChange={(e) => setSlPoints(Math.max(1, Number(e.target.value)))}
                    className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 font-mono text-slate-100"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-slate-400">Target (pts)</label>
                  <input
                    type="number"
                    step="0.5"
                    min={1}
                    value={targetPoints}
                    onChange={(e) => setTargetPoints(Math.max(1, Number(e.target.value)))}
                    className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 font-mono text-slate-100"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2 text-slate-300">
                <input type="checkbox" checked={trailingSl} onChange={(e) => setTrailingSl(e.target.checked)} />
                <span>Arm Trailing SL (Auto Square-Off 3:15 PM)</span>
              </label>

              <div className="space-y-1 rounded-lg border border-slate-800 bg-[#090d16] p-3 font-mono text-[11px]">
                <div className="flex justify-between">
                  <span className="text-slate-400">Planned Risk:</span>
                  <span className={plannedRiskInr > onePctRisk ? 'text-rose-400' : 'text-emerald-400'}>
                    ₹{plannedRiskInr} (1% Cap ₹{onePctRisk})
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Target / R:R:</span>
                  <span className="text-cyan-300">
                    ₹{plannedRewardInr} (1:{rrRatio})
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Quality Score:</span>
                  <span className={qualityScore >= minQualityScoreThreshold ? 'text-emerald-400' : 'text-amber-400'}>
                    {qualityScore}/100 (Min {minQualityScoreThreshold})
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Greeks (Δ / Θ):</span>
                  <span>
                    {selectedOption.delta} / {selectedOption.theta}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 pt-1">
                <button
                  onClick={() => handleOrder('BUY')}
                  className="flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 py-2.5 font-semibold text-white hover:bg-emerald-500"
                >
                  <Zap className="h-3.5 w-3.5" /> BUY ({environment})
                </button>
                <button
                  onClick={() => handleOrder('SELL')}
                  className="flex items-center justify-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 py-2.5 font-semibold text-rose-300 hover:bg-rose-500/25"
                >
                  <ShieldAlert className="h-3.5 w-3.5" /> SELL (Guarded)
                </button>
              </div>

              {feedback && (
                <div
                  className={`rounded-lg border p-2.5 text-[11px] ${
                    feedback.ok
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                      : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
                  }`}
                >
                  {feedback.msg}
                </div>
              )}
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-4 text-xs">
            <div className="flex items-center gap-2 font-semibold text-slate-200">
              <ShieldCheck className="h-4 w-4 text-emerald-400" />
              NIFTY & SENSEX Safety Controls
            </div>
            <ul className="mt-2 space-y-1 text-[11px] text-slate-400">
              <li>• NIFTY uses NFO (Lot 75) · SENSEX uses BFO (Lot 20)</li>
              <li>• Naked option selling blocked by default</li>
              <li>• Centralized ₹{riskState.dailyMaxLossInr} daily loss guard active</li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
};
