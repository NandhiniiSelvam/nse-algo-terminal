import React from 'react';
import { BrainCircuit, CheckCircle2, ShieldAlert } from 'lucide-react';
import { usePlatform } from '../context/PlatformContext';
import { StatusBadge } from '../components/common/StatusBadge';
import { MarketRegimeType } from '../types/trading';

const ALL_REGIMES: { type: MarketRegimeType; label: string }[] = [
  { type: 'TRENDING_BULLISH', label: 'Trending / Bullish Momentum' },
  { type: 'TRENDING_BEARISH', label: 'Trending / Bearish Momentum' },
  { type: 'SIDEWAYS_RANGE', label: 'Sideways / Range-Bound' },
  { type: 'HIGH_VOLATILITY', label: 'High Volatility' },
  { type: 'LOW_VOLATILITY', label: 'Low Volatility' },
  { type: 'VOLATILITY_EXPANSION', label: 'Sudden Volatility Expansion' },
  { type: 'GAP_UP', label: 'Gap-Up Condition' },
  { type: 'GAP_DOWN', label: 'Gap-Down Condition' },
  { type: 'UNUSUAL_VOLUME', label: 'Unusual Volume' },
  { type: 'LOW_LIQUIDITY', label: 'Low Liquidity' },
  { type: 'ABNORMAL_SPREAD', label: 'Abnormal Bid-Ask Spread' },
];

export const MarketIntelPage: React.FC = () => {
  const { marketIntel, recommendations } = usePlatform();

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-slate-100">Market Intelligence Engine</h1>
          <p className="text-xs text-slate-400">
            Multi-indicator regime detection across NSE spot, breadth, OI/PCR, IV, and option liquidity. Never forces
            trades in unfavorable regimes.
          </p>
        </div>
        <StatusBadge
          label={marketIntel.allowNewEntries ? 'TRADE GATE: OPEN' : 'TRADE GATE: BLOCKED'}
          variant={marketIntel.allowNewEntries ? 'emerald' : 'rose'}
        />
      </div>

      {/* Regime Matrix */}
      <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-4">
        <div className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-300">
          <BrainCircuit className="h-4 w-4 text-cyan-400" />
          Detected Market Conditions ({marketIntel.timestamp})
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
          {ALL_REGIMES.map((r) => {
            const active = marketIntel.primaryRegime === r.type || marketIntel.activeFlags.includes(r.type);
            const danger = r.type === 'LOW_LIQUIDITY' || r.type === 'ABNORMAL_SPREAD' || r.type === 'VOLATILITY_EXPANSION';
            return (
              <div
                key={r.type}
                className={`flex items-center justify-between rounded-lg border px-3 py-2 text-xs ${
                  active
                    ? danger
                      ? 'border-rose-500/40 bg-rose-500/15 text-rose-200'
                      : 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200'
                    : 'border-slate-800 bg-[#090d16] text-slate-500'
                }`}
              >
                <span>{r.label}</span>
                <span className="font-mono text-[10px]">{active ? 'DETECTED' : 'OFF'}</span>
              </div>
            );
          })}
        </div>
        <div className="mt-3 rounded-lg border border-slate-800 bg-[#090d16] p-3 text-xs text-slate-300">
          <strong>OI & Microstructure Context:</strong> {marketIntel.oiBias} · India VIX:{' '}
          <span className="font-mono">{marketIntel.indiaVix ?? 'N/A'}</span> ({marketIntel.vixAvailability}) · ATM IV:{' '}
          <span className="font-mono">{marketIntel.atmIv}%</span> · PCR:{' '}
          <span className="font-mono">{marketIntel.pcr}</span>
        </div>
      </div>

      {/* Multi-Indicator Consensus */}
      <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-4">
        <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-300">
          Multi-Indicator Consensus Matrix (11 Indicators)
        </h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 text-[11px] uppercase text-slate-400">
              <tr>
                <th className="py-2 pr-3">Indicator</th>
                <th className="py-2 pr-3">Reading</th>
                <th className="py-2 pr-3">Signal</th>
                <th className="py-2 pr-3">Weight</th>
                <th className="py-2">Interpretation</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {marketIntel.indicators.map((ind) => (
                <tr key={ind.name} className="hover:bg-slate-800/30">
                  <td className="py-2 pr-3 font-medium text-slate-200">{ind.name}</td>
                  <td className="py-2 pr-3 font-mono text-cyan-300">{ind.value}</td>
                  <td className="py-2 pr-3">
                    <StatusBadge
                      label={ind.signal}
                      variant={
                        ind.signal === 'BULLISH'
                          ? 'emerald'
                          : ind.signal === 'BEARISH'
                            ? 'rose'
                            : ind.signal === 'CAUTION'
                              ? 'amber'
                              : 'slate'
                      }
                    />
                  </td>
                  <td className="py-2 pr-3 font-mono text-slate-400">{ind.weight}%</td>
                  <td className="py-2 text-slate-400">{ind.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Strategy Suitability Explanation */}
      <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-4">
        <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-300">
          Strategy Regime Suitability Explanation
        </h2>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {recommendations.map((rec) => (
            <div key={rec.strategyId} className="rounded-lg border border-slate-800 bg-[#090d16] p-3.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-100">{rec.strategyName}</span>
                {rec.suitable ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                ) : (
                  <ShieldAlert className="h-4 w-4 text-amber-400" />
                )}
              </div>
              <div className="mt-1 font-mono text-[11px] text-slate-400">
                Suitability: {rec.suitable ? 'SUITABLE' : 'UNSUITABLE / UNCONFIGURED'} ({rec.confidenceScore}/100)
              </div>
              <p className="mt-2 text-[11px] text-slate-300">{rec.historicalPerformanceInSimilarRegime}</p>
              <p className="mt-2 text-[11px] text-slate-400">
                {rec.reasons[0] || rec.disadvantagesAndWarnings[0]}
              </p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
