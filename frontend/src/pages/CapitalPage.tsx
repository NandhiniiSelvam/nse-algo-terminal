import React, { useState } from 'react';
import { RefreshCw, ShieldCheck, Wallet } from 'lucide-react';
import { usePlatform } from '../context/PlatformContext';
import { StatCard } from '../components/common/StatCard';

export const CapitalPage: React.FC = () => {
  const { account, savedCapitalInr, saveCapital, setCustomCapitalOverride, strategies, riskState } = usePlatform();
  const [overrideInput, setOverrideInput] = useState(String(savedCapitalInr));

  const effectiveCapital = savedCapitalInr;
  // Never allocate 100% of balance — enforce max deployable cap
  const safeDeployableCapital = Math.floor(effectiveCapital * (riskState.maxCapitalUtilizationPct / 100));

  const applyOverride = async (e: React.FormEvent) => {
    e.preventDefault();
    const val = Number(overrideInput);
    if (val > 0) {
      await saveCapital(val);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-slate-100">Smart Capital Allocation Engine</h1>
          <p className="text-xs text-slate-400">
            Dynamically sizes affordable lots, estimates NSE/SEBI/brokerage charges, and enforces combined capital & ₹
            {riskState.dailyMaxLossInr} risk limits.
          </p>
        </div>
        <button
          onClick={() => setCustomCapitalOverride(null)}
          className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Sync Angel One Balance
        </button>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Broker Available Funds"
          value={`₹${account.availableCapitalInr.toLocaleString('en-IN')}`}
          subvalue={account.lastSyncedAt}
          icon={<Wallet className="h-3.5 w-3.5" />}
        />
        <StatCard
          label="Active Capital Basis"
          value={`₹${effectiveCapital.toLocaleString('en-IN')}`}
          subvalue={account.customCapitalOverrideInr ? 'Custom user capital active' : 'Using broker balance'}
          tone="accent"
        />
        <StatCard
          label={`Safe Deployable Cap (${riskState.maxCapitalUtilizationPct}%)`}
          value={`₹${safeDeployableCapital.toLocaleString('en-IN')}`}
          subvalue="Never allocates 100% of account balance"
          tone="positive"
        />
        <StatCard
          label="Combined Risk Guard"
          value={`₹${riskState.maxConcurrentPlannedRiskInr} / ₹${riskState.dailyMaxLossInr}`}
          subvalue="Anti-martingale: never scales lots on wins"
          tone="warning"
        />
      </div>

      {/* Custom Capital Form */}
      <form
        onSubmit={applyOverride}
        className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-800 bg-[#0f1523] p-4"
      >
        <div className="min-w-[220px] flex-1">
          <label className="mb-1 block text-xs text-slate-400">Custom Allocated Trading Capital (₹)</label>
          <input
            type="number"
            min={5000}
            placeholder="Leave blank to use Angel One available funds"
            value={overrideInput}
            onChange={(e) => setOverrideInput(e.target.value)}
            className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 font-mono text-xs text-slate-100"
          />
        </div>
        <button
          type="submit"
          className="rounded-lg bg-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:bg-cyan-500"
        >
          Apply Capital Basis
        </button>
        <button
          type="button"
          onClick={() => {
            setOverrideInput('');
            setCustomCapitalOverride(null);
          }}
          className="rounded-lg border border-slate-700 px-3 py-2 text-xs text-slate-300 hover:bg-slate-800"
        >
          Clear Override
        </button>
      </form>

      {/* Per-Strategy Capital Matrix */}
      <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-4">
        <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-300">
          Strategy-Wise Capital, Margin, Lot Sizing & Transaction Cost Estimate
        </h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 text-[11px] uppercase text-slate-400">
              <tr>
                <th className="py-2 pr-3">Strategy</th>
                <th className="py-2 pr-3">Min Capital</th>
                <th className="py-2 pr-3">Req. Margin</th>
                <th className="py-2 pr-3">Recommended Alloc</th>
                <th className="py-2 pr-3">Max Planned Risk</th>
                <th className="py-2 pr-3">Affordable Lots</th>
                <th className="py-2 pr-3">Est. Brokerage</th>
                <th className="py-2 pr-3">Est. Taxes/Charges</th>
                <th className="py-2">Remaining Buffer</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70 font-mono">
              {strategies.map((s) => {
                const recommendedAlloc = Math.min(s.requiredCapitalInr, Math.floor(safeDeployableCapital * 0.45));
                const affordableLots =
                  s.marginRequiredInr > 0 ? Math.min(2, Math.floor(recommendedAlloc / s.marginRequiredInr)) : 0;
                const estBrokerage = affordableLots > 0 ? 40 : 0; // ₹20 buy + ₹20 sell flat Angel One F&O
                const estCharges = affordableLots > 0 ? 18 : 0; // STT, exchange txn, GST, SEBI, stamp
                const remaining = Math.max(0, effectiveCapital - recommendedAlloc);
                return (
                  <tr key={s.id} className="hover:bg-slate-800/30">
                    <td className="py-2.5 pr-3 font-sans font-medium text-slate-200">{s.name}</td>
                    <td className="py-2.5 pr-3">₹{s.requiredCapitalInr.toLocaleString('en-IN')}</td>
                    <td className="py-2.5 pr-3">₹{s.marginRequiredInr.toLocaleString('en-IN')}</td>
                    <td className="py-2.5 pr-3 text-cyan-300">₹{recommendedAlloc.toLocaleString('en-IN')}</td>
                    <td className="py-2.5 pr-3 text-amber-300">₹{s.riskPerTradeInr}</td>
                    <td className="py-2.5 pr-3">{affordableLots} lot(s)</td>
                    <td className="py-2.5 pr-3">₹{estBrokerage}</td>
                    <td className="py-2.5 pr-3">₹{estCharges}</td>
                    <td className="py-2.5 text-emerald-400">₹{remaining.toLocaleString('en-IN')}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="mt-4 flex items-center gap-2 rounded-lg border border-slate-800 bg-[#090d16] p-3 text-[11px] text-slate-400">
          <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-400" />
          <span>
            Allocation Rules: (1) Never deploy 100% of balance; (2) Never increase lot size solely due to prior winning
            trades; (3) Simultaneous strategies cannot exceed combined ₹{riskState.maxConcurrentPlannedRiskInr} open
            planned risk or ₹{riskState.dailyMaxLossInr} daily loss budget.
          </span>
        </div>
      </div>
    </div>
  );
};
