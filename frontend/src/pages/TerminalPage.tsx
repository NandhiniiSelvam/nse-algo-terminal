import React, { useMemo, useState } from 'react';
import { ShieldAlert, ShieldCheck, Zap } from 'lucide-react';
import { usePlatform } from '../context/PlatformContext';
import { DEMO_NIFTY_CANDLES, DEMO_OPTION_CHAIN } from '../data/demoData';
import { PriceChart } from '../components/charts/PriceChart';
import { StatusBadge } from '../components/common/StatusBadge';
import { OptionContract } from '../types/trading';

export const TerminalPage: React.FC = () => {
  const {
    environment,
    strategies,
    minQualityScoreThreshold,
    submitSimulatedOrder,
    marketIntel,
    riskState,
  } = usePlatform();

  const [selectedContract, setSelectedContract] = useState<OptionContract>(DEMO_OPTION_CHAIN[0]);
  const [strategyId, setStrategyId] = useState<string>(strategies[0].id);
  const [orderType, setOrderType] = useState<'LIMIT' | 'MARKET_MPP'>('LIMIT');
  const [lots, setLots] = useState(1);
  const [slPoints, setSlPoints] = useState(2.6);
  const [targetPoints, setTargetPoints] = useState(6.0);
  const [trailingSl, setTrailingSl] = useState(true);
  const [feedback, setFeedback] = useState<{ ok: boolean; msg: string } | null>(null);

  const quantity = lots * selectedContract.lotSize;
  const plannedRiskInr = Number((slPoints * quantity).toFixed(2));
  const plannedRewardInr = Number((targetPoints * quantity).toFixed(2));
  const rrRatio = plannedRiskInr > 0 ? Number((plannedRewardInr / plannedRiskInr).toFixed(2)) : 0;

  const qualityScore = useMemo(() => {
    let score = 50;
    if (marketIntel.allowNewEntries) score += 15;
    if (selectedContract.spreadPct <= 0.4) score += 12;
    if (plannedRiskInr <= riskState.initialRiskPerTradeInr) score += 10;
    if (rrRatio >= 2) score += 8;
    return Math.min(98, score);
  }, [marketIntel.allowNewEntries, selectedContract.spreadPct, plannedRiskInr, riskState.initialRiskPerTradeInr, rrRatio]);

  const handleOrder = (side: 'BUY' | 'SELL') => {
    const strat = strategies.find((s) => s.id === strategyId);
    const res = submitSimulatedOrder({
      env: environment,
      strategyName: strat?.name ?? 'Manual',
      symbol: selectedContract.symbol,
      side,
      orderType,
      quantity,
      price: selectedContract.ltp,
      triggerPrice: Number((selectedContract.ltp - slPoints).toFixed(2)),
      filledQty: quantity,
      stage: 'FILLED_SL_ARMED',
      tradeQualityScore: qualityScore,
    });
    setFeedback({
      ok: res.accepted,
      msg: res.accepted
        ? `${side} ${quantity} ${selectedContract.symbol} validated & recorded in ${environment} order book.`
        : res.reason ?? 'Order rejected by risk gate.',
    });
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-bold text-slate-100">Live Trading Terminal & Options Chain</h1>
          <p className="text-xs text-slate-400">
            Option chain assembled from Angel One ScripMaster + SmartWebSocketV2 model. Naked option selling blocked by
            default.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <StatusBadge label={`ENV: ${environment}`} variant={environment === 'LIVE' ? 'rose' : 'cyan'} />
          <StatusBadge
            label={`QUALITY SCORE: ${qualityScore}/100 (MIN ${minQualityScoreThreshold})`}
            variant={qualityScore >= minQualityScoreThreshold ? 'emerald' : 'amber'}
          />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        {/* Left: Chart + Option Chain */}
        <div className="space-y-4 xl:col-span-8">
          <PriceChart candles={DEMO_NIFTY_CANDLES} height={300} title="RELIANCE-EQ — VWAP Pullback & 1-Hr Breakout View" />

          <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-4">
            <div className="mb-2.5 flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                High-Turnover NSE Equities (&gt;= ₹50 Cr Daily Turnover)
              </h2>
              <span className="font-mono text-[11px] text-slate-400">Click row to load into Order Ticket</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left font-mono text-[11px]">
                <thead className="border-b border-slate-800 text-slate-400">
                  <tr>
                    <th className="py-2 pr-2">Contract</th>
                    <th className="py-2 pr-2">Type</th>
                    <th className="py-2 pr-2">LTP</th>
                    <th className="py-2 pr-2">Bid/Ask</th>
                    <th className="py-2 pr-2">Spread%</th>
                    <th className="py-2 pr-2">OI</th>
                    <th className="py-2 pr-2">IV%</th>
                    <th className="py-2 pr-2">Delta</th>
                    <th className="py-2">Theta</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {DEMO_OPTION_CHAIN.map((c) => {
                    const active = c.token === selectedContract.token;
                    return (
                      <tr
                        key={c.token}
                        onClick={() => setSelectedContract(c)}
                        className={`cursor-pointer transition ${
                          active ? 'bg-cyan-500/15 text-cyan-200' : 'hover:bg-slate-800/40 text-slate-300'
                        }`}
                      >
                        <td className="py-2 pr-2 font-semibold">{c.symbol}</td>
                        <td className="py-2 pr-2">
                          <StatusBadge label={`${c.moneyness} ${c.optionType}`} variant={c.optionType === 'CE' ? 'emerald' : 'rose'} />
                        </td>
                        <td className="py-2 pr-2">₹{c.ltp.toFixed(2)}</td>
                        <td className="py-2 pr-2 text-slate-400">
                          {c.bid}/{c.ask}
                        </td>
                        <td className={`py-2 pr-2 ${c.spreadPct > 0.45 ? 'text-amber-400' : 'text-emerald-400'}`}>
                          {c.spreadPct}%
                        </td>
                        <td className="py-2 pr-2">{(c.oi / 100000).toFixed(1)}L</td>
                        <td className="py-2 pr-2">{c.iv}%</td>
                        <td className="py-2 pr-2">{c.delta}</td>
                        <td className="py-2 text-rose-300">{c.theta}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Right: Order Ticket + Quality Gate */}
        <div className="space-y-4 xl:col-span-4">
          <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <div className="font-mono text-sm font-bold text-slate-100">{selectedContract.symbol}</div>
                <div className="text-[11px] text-slate-400">
                  Lot Size: {selectedContract.lotSize} · Token: {selectedContract.token}
                </div>
              </div>
              <div className="text-right font-mono">
                <div className="text-base font-bold text-cyan-300">₹{selectedContract.ltp.toFixed(2)}</div>
                <div className="text-[10px] text-slate-400">Spread: {selectedContract.spreadPct}%</div>
              </div>
            </div>

            <div className="mt-4 space-y-3 text-xs">
              <div>
                <label className="mb-1 block text-slate-400">Assign Strategy</label>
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
                    <option value="LIMIT">LIMIT (Recommended)</option>
                    <option value="MARKET_MPP">MARKET (With MPP)</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-slate-400">Lots (Qty {quantity})</label>
                  <input
                    type="number"
                    min={1}
                    max={5}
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
                    min={0.5}
                    value={slPoints}
                    onChange={(e) => setSlPoints(Math.max(0.5, Number(e.target.value)))}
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
                <span>Arm Automated Trailing SL (+12% breakeven step)</span>
              </label>

              <div className="rounded-lg border border-slate-800 bg-[#090d16] p-3 font-mono text-[11px] space-y-1">
                <div className="flex justify-between">
                  <span className="text-slate-400">Max Planned Risk:</span>
                  <span className={plannedRiskInr > riskState.initialRiskPerTradeInr ? 'text-rose-400' : 'text-emerald-400'}>
                    ₹{plannedRiskInr} (Cap ₹{riskState.initialRiskPerTradeInr})
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Target Reward / R:R:</span>
                  <span className="text-cyan-300">
                    ₹{plannedRewardInr} (1:{rrRatio})
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Greeks (Δ / Θ / ν):</span>
                  <span>
                    {selectedContract.delta} / {selectedContract.theta} / {selectedContract.vega}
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
                  title="Naked option selling is blocked by default"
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
              Pre-Trade Quality & Compliance Gate
            </div>
            <ul className="mt-2 space-y-1 text-[11px] text-slate-400">
              <li>• Market Regime: {marketIntel.primaryRegime}</li>
              <li>• Bid-Ask Liquidity: {selectedContract.spreadPct}% spread</li>
              <li>• SEBI MPP & &lt;10 OPS throttle active</li>
              <li>• Protective SL-L armed automatically on fill</li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
};
