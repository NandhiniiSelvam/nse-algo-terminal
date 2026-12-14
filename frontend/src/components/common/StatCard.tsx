import React from 'react';

interface StatCardProps {
  label: string;
  value: string;
  subvalue?: string;
  tone?: 'default' | 'positive' | 'negative' | 'warning' | 'accent';
  icon?: React.ReactNode;
}

const toneClasses: Record<NonNullable<StatCardProps['tone']>, string> = {
  default: 'text-slate-100',
  positive: 'text-emerald-400',
  negative: 'text-rose-400',
  warning: 'text-amber-400',
  accent: 'text-cyan-400',
};

export const StatCard: React.FC<StatCardProps> = ({ label, value, subvalue, tone = 'default', icon }) => {
  return (
    <div className="rounded-lg border border-slate-800/90 bg-[#0f1523] p-3.5 shadow-sm">
      <div className="flex items-center justify-between text-xs font-medium text-slate-400">
        <span>{label}</span>
        {icon && <span className="text-slate-500">{icon}</span>}
      </div>
      <div className={`mt-1.5 font-mono text-xl font-semibold tracking-tight ${toneClasses[tone]}`}>{value}</div>
      {subvalue && <div className="mt-1 text-[11px] text-slate-400">{subvalue}</div>}
    </div>
  );
};
