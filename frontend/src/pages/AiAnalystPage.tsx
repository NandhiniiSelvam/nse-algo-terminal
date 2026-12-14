import React from 'react';
import { Bot, Check, ShieldAlert, X } from 'lucide-react';
import { usePlatform } from '../context/PlatformContext';
import { StatusBadge } from '../components/common/StatusBadge';

export const AiAnalystPage: React.FC = () => {
  const { aiInsights, updateAiInsightStatus } = usePlatform();

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-slate-100">AI Trading Analyst & Post-Trade Diagnostics</h1>
          <p className="text-xs text-slate-400">
            Audits actual trade records and regime data to spot SL tightness, regime mismatch, and cost drag. Never
            modifies live trading rules automatically.
          </p>
        </div>
        <StatusBadge label="HUMAN-IN-THE-LOOP APPROVAL REQUIRED" variant="purple" />
      </div>

      <div className="space-y-4">
        {aiInsights.map((ins) => (
          <div key={ins.id} className="rounded-xl border border-slate-800 bg-[#0f1523] p-5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Bot className="h-4 w-4 text-violet-400" />
                <span className="text-sm font-bold text-slate-100">{ins.strategyName}</span>
                <StatusBadge label={`Sample n=${ins.sampleSizeUsed}`} variant="slate" />
                <StatusBadge
                  label={ins.approvalStatus}
                  variant={
                    ins.approvalStatus === 'APPROVED_FOR_BACKTEST'
                      ? 'emerald'
                      : ins.approvalStatus === 'DISMISSED'
                        ? 'slate'
                        : 'amber'
                  }
                />
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => updateAiInsightStatus(ins.id, 'APPROVED_FOR_BACKTEST')}
                  className="flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 font-medium text-emerald-300 hover:bg-emerald-500/25"
                >
                  <Check className="h-3.5 w-3.5" /> Queue for Backtest
                </button>
                <button
                  onClick={() => updateAiInsightStatus(ins.id, 'DISMISSED')}
                  className="flex items-center gap-1 rounded border border-slate-700 px-2.5 py-1 text-slate-400 hover:bg-slate-800"
                >
                  <X className="h-3.5 w-3.5" /> Dismiss
                </button>
              </div>
            </div>

            <div className="mt-3 space-y-2">
              <p className="text-slate-200">
                <strong>Finding:</strong> {ins.finding}
              </p>
              <p className="text-slate-400">
                <strong>Evidence:</strong> {ins.evidence}
              </p>
              <div className="rounded-lg border border-cyan-500/30 bg-cyan-500/10 p-3 text-cyan-200">
                <strong>Suggested Rule Change (Requires Backtest & User Approval):</strong> {ins.suggestedRuleChange}
              </div>
            </div>
          </div>
        ))}
      </div>

      <div className="flex items-center gap-2 rounded-xl border border-slate-800 bg-[#0b101b] p-4 text-[11px] text-slate-400">
        <ShieldAlert className="h-4 w-4 shrink-0 text-amber-400" />
        <span>
          Governance Policy: AI insights are diagnostic proposals derived strictly from recorded trades. Approving a
          suggestion queues it for out-of-sample backtesting and never alters live execution rules automatically.
        </span>
      </div>
    </div>
  );
};
