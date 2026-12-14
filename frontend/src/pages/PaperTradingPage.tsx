import React from 'react';
import { FlaskConical, Radio } from 'lucide-react';
import { usePlatform } from '../context/PlatformContext';
import { StatusBadge } from '../components/common/StatusBadge';

export const PaperTradingPage: React.FC = () => {
  const { environment, requestEnvironmentSwitch, strategies, positions, orders } = usePlatform();

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-slate-100">Live-Market Paper Trading Environment</h1>
          <p className="text-xs text-slate-400">
            Executes signals against live market feeds without placing real Angel One broker orders. Strictly isolated
            from Live P&L.
          </p>
        </div>
        <button
          onClick={() => requestEnvironmentSwitch('PAPER')}
          className={`flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold ${
            environment === 'PAPER'
              ? 'bg-cyan-600 text-white'
              : 'border border-cyan-500/40 bg-cyan-500/15 text-cyan-300 hover:bg-cyan-500/25'
          }`}
        >
          <Radio className="h-3.5 w-3.5" />
          {environment === 'PAPER' ? 'Paper Environment Active' : 'Switch to Paper Environment'}
        </button>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-3 text-xs">
        <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-4">
          <div className="flex items-center gap-2 font-semibold text-cyan-300">
            <FlaskConical className="h-4 w-4" /> Isolated Paper Ledger
          </div>
          <p className="mt-1.5 text-slate-400">
            Paper orders, positions, and P&L are stored in an isolated ledger and never merged with actual Angel One
            account P&L.
          </p>
        </div>
        <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-4">
          <div className="font-semibold text-slate-200">Realistic Fill Simulation</div>
          <p className="mt-1.5 text-slate-400">
            Simulates fills at live Ask (for buys) / Bid (for sells) rather than mid-price, deducting full NSE/SEBI
            charges and brokerage.
          </p>
        </div>
        <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-4">
          <div className="font-semibold text-slate-200">Paper Strategies Armed</div>
          <div className="mt-2 font-mono text-lg text-slate-100">
            {strategies.filter((s) => s.executionMode === 'PAPER').length} strategy(ies)
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-4 text-xs">
        <div className="mb-2 flex items-center justify-between">
          <span className="font-semibold uppercase tracking-wider text-slate-300">
            Active {environment} Paper Snapshot
          </span>
          <StatusBadge label={`OPEN POSITIONS: ${positions.length} · ORDERS: ${orders.length}`} variant="cyan" />
        </div>
        <p className="text-slate-400">
          Use the Live Trading Terminal page while in <strong>PAPER</strong> mode to test simulated option orders,
          protective SL/Target arming, and the ₹800 risk engine without risking real capital.
        </p>
      </div>
    </div>
  );
};
