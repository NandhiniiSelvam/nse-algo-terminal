import React from 'react';

interface StatusBadgeProps {
  label: string;
  variant?: 'emerald' | 'rose' | 'amber' | 'cyan' | 'slate' | 'purple';
}

const variants: Record<NonNullable<StatusBadgeProps['variant']>, string> = {
  emerald: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
  rose: 'border-rose-500/30 bg-rose-500/10 text-rose-300',
  amber: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
  cyan: 'border-cyan-500/30 bg-cyan-500/10 text-cyan-300',
  slate: 'border-slate-700 bg-slate-800/70 text-slate-300',
  purple: 'border-violet-500/30 bg-violet-500/10 text-violet-300',
};

export const StatusBadge: React.FC<StatusBadgeProps> = ({ label, variant = 'slate' }) => (
  <span
    className={`inline-flex items-center rounded border px-2 py-0.5 font-mono text-[11px] font-medium ${variants[variant]}`}
  >
    {label}
  </span>
);
