import React from 'react';
import { CheckCircle2, ShieldAlert } from 'lucide-react';
import { usePlatform } from '../context/PlatformContext';
import { StatusBadge } from '../components/common/StatusBadge';

const PIPELINE_STEPS = [
  '1. Receive Signal',
  '2. Validate Market Session',
  '3. Validate Expiry & Master',
  '4. Check Market Feed',
  '5. Check Bid-Ask Liquidity',
  '6. Check Funds & Margin',
  '7. Check ₹800 Risk Budget',
  '8. Check Existing Positions',
  '9. Calculate Safe Quantity',
  '10. Calculate Option SL/Target',
  '11. Submit Broker Order',
  '12. Verify Broker Status',
  '13. Handle Partial Fills',
  '14. Arm Protective Exits',
  '15. Monitor Live Trade',
  '16. Execute Exit Conditions',
  '17. Reconcile Final Position',
  '18. Update Isolated P&L',
];

export const OrdersPage: React.FC = () => {
  const { orders, environment } = usePlatform();

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-slate-100">Order Management & 18-Step Execution Pipeline</h1>
          <p className="text-xs text-slate-400">
            Order acceptance never assumes execution. Duplicate-order hashing, reversal prevention, and SEBI &lt;10 OPS
            rate throttling active.
          </p>
        </div>
        <StatusBadge label="SEBI RATE CAP: <= 9 OPS (LIMIT 10)" variant="cyan" />
      </div>

      {/* 18-Step Pipeline Diagram */}
      <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-4">
        <div className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-slate-300">
          Mandatory Pre-Trade & Post-Trade Execution Workflow
        </div>
        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-6">
          {PIPELINE_STEPS.map((step) => (
            <div
              key={step}
              className="flex items-center gap-1.5 rounded border border-slate-800 bg-[#090d16] px-2.5 py-1.5 text-[11px] text-slate-300"
            >
              <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-400" />
              <span className="truncate">{step}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Order Book */}
      <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-4">
        <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-300">
          Order Book ({environment} Ledger)
        </h2>
        {orders.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-500">No orders in {environment} ledger.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 text-[11px] uppercase text-slate-400">
                <tr>
                  <th className="py-2 pr-3">Time</th>
                  <th className="py-2 pr-3">Order ID</th>
                  <th className="py-2 pr-3">Strategy</th>
                  <th className="py-2 pr-3">Symbol</th>
                  <th className="py-2 pr-3">Side/Type</th>
                  <th className="py-2 pr-3">Qty (Filled)</th>
                  <th className="py-2 pr-3">Price / Trig</th>
                  <th className="py-2 pr-3">Quality</th>
                  <th className="py-2 pr-3">Pipeline Stage</th>
                  <th className="py-2">Guard Hash / Note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 font-mono text-[11px]">
                {orders.map((o) => (
                  <tr key={o.id} className="hover:bg-slate-800/30">
                    <td className="py-2.5 pr-3 text-slate-400">{o.timestamp}</td>
                    <td className="py-2.5 pr-3 text-slate-200">{o.brokerOrderId}</td>
                    <td className="py-2.5 pr-3 font-sans text-slate-300">{o.strategyName}</td>
                    <td className="py-2.5 pr-3 font-semibold text-slate-100">{o.symbol}</td>
                    <td className="py-2.5 pr-3">
                      <StatusBadge label={`${o.side} ${o.orderType}`} variant={o.side === 'BUY' ? 'emerald' : 'rose'} />
                    </td>
                    <td className="py-2.5 pr-3">
                      {o.quantity} ({o.filledQty})
                    </td>
                    <td className="py-2.5 pr-3">
                      ₹{o.price} {o.triggerPrice ? `/ ₹${o.triggerPrice}` : ''}
                    </td>
                    <td className="py-2.5 pr-3">{o.tradeQualityScore}/100</td>
                    <td className="py-2.5 pr-3">
                      <StatusBadge
                        label={o.stage}
                        variant={
                          o.stage === 'REJECTED' ? 'rose' : o.stage === 'FILLED_SL_ARMED' ? 'emerald' : 'cyan'
                        }
                      />
                    </td>
                    <td className="py-2.5 font-sans text-slate-400">
                      {o.rejectionReason ? (
                        <span className="inline-flex items-center gap-1 text-rose-300">
                          <ShieldAlert className="h-3.5 w-3.5 shrink-0" /> {o.rejectionReason}
                        </span>
                      ) : (
                        <span className="font-mono text-slate-500">{o.duplicateGuardHash}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
