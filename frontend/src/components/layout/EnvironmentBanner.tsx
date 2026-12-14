import React from 'react';
import { AlertCircle, FlaskConical, Radio } from 'lucide-react';
import { usePlatform } from '../../context/PlatformContext';

export const EnvironmentBanner: React.FC = () => {
  const { environment } = usePlatform();

  if (environment === 'DEMO') {
    return (
      <div className="flex items-center justify-between border-b border-amber-500/20 bg-amber-500/10 px-6 py-1.5 text-xs text-amber-200">
        <div className="flex items-center gap-2">
          <FlaskConical className="h-3.5 w-3.5 text-amber-400" />
          <span>
            <strong>Demo Mode:</strong> Using sample data so you can explore safely. No real money or broker orders.
          </span>
        </div>
      </div>
    );
  }

  if (environment === 'PAPER') {
    return (
      <div className="flex items-center justify-between border-b border-cyan-500/20 bg-cyan-500/10 px-6 py-1.5 text-xs text-cyan-200">
        <div className="flex items-center gap-2">
          <Radio className="h-3.5 w-3.5 text-cyan-400" />
          <span>
            <strong>Paper Trading Mode:</strong> Simulates live trades safely without placing real Angel One orders.
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-center justify-between border-b border-rose-500/30 bg-rose-500/15 px-6 py-1.5 text-xs text-rose-200">
      <div className="flex items-center gap-2">
        <AlertCircle className="h-3.5 w-3.5 text-rose-400" />
        <span>
          <strong>Live Mode Armed:</strong> Real capital guarded by the ₹800 daily loss limit.
        </span>
      </div>
    </div>
  );
};
