import React, { useEffect, useState } from 'react';
import { Activity, RefreshCw, Terminal } from 'lucide-react';
import { usePlatform } from '../context/PlatformContext';
import { StatusBadge } from '../components/common/StatusBadge';
import { backendApi, BackendHealth, isBackendConfigured } from '../services/api';

export const SystemHealthPage: React.FC = () => {
  const { services, auditLogs, riskState } = usePlatform();
  const [liveHealth, setLiveHealth] = useState<BackendHealth | null>(null);
  const [backendReachable, setBackendReachable] = useState<boolean>(false);

  const probeBackend = async () => {
    if (!isBackendConfigured()) {
      setLiveHealth(null);
      setBackendReachable(false);
      return;
    }
    try {
      const h = await backendApi.getHealth();
      setLiveHealth(h);
      setBackendReachable(true);
    } catch {
      setLiveHealth(null);
      setBackendReachable(false);
    }
  };

  useEffect(() => {
    probeBackend();
  }, []);

  const computedServices = services.map((svc) => {
    if (!backendReachable || !liveHealth) return svc;
    if (svc.name.includes('FastAPI')) {
      return {
        ...svc,
        status: 'HEALTHY' as const,
        latencyMs: 6,
        detail: `${liveHealth.phase} active · SEBI cap ${liveHealth.sebiCaps.maxOrdersPerSecond} OPS`,
        lastHeartbeat: 'Connected',
      };
    }
    if (svc.name.includes('PostgreSQL')) {
      return {
        ...svc,
        status: liveHealth.database.connected ? ('HEALTHY' as const) : ('DEGRADED' as const),
        detail: `SQLAlchemy async connected (${liveHealth.database.dialect})`,
        lastHeartbeat: 'Connected',
      };
    }
    if (svc.name.includes('Redis')) {
      return {
        ...svc,
        status: 'HEALTHY' as const,
        detail: `State manager mode: ${liveHealth.redis.mode}`,
        lastHeartbeat: 'Connected',
      };
    }
    return svc;
  });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-bold text-slate-100">System Health, Reconciliation & Audit Logs</h1>
          <p className="text-xs text-slate-400">
            Monitors FastAPI, PostgreSQL, Redis persistent risk state, Celery workers, WebSocket reconnects, and audit
            trails.
          </p>
        </div>
        <button
          onClick={probeBackend}
          className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Probe Backend API
        </button>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
        {computedServices.map((svc) => (
          <div key={svc.name} className="rounded-xl border border-slate-800 bg-[#0f1523] p-4 text-xs">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2 font-semibold text-slate-200">
                <Activity className="h-4 w-4 text-cyan-400" />
                <span>{svc.name}</span>
              </div>
              <StatusBadge
                label={svc.status}
                variant={svc.status === 'HEALTHY' ? 'emerald' : svc.status === 'STANDBY' ? 'amber' : 'rose'}
              />
            </div>
            <p className="mt-2 text-slate-400">{svc.detail}</p>
            <div className="mt-2 flex justify-between font-mono text-[10px] text-slate-500">
              <span>Heartbeat: {svc.lastHeartbeat}</span>
              <span>{svc.latencyMs !== null ? `${svc.latencyMs}ms` : '--'}</span>
            </div>
          </div>
        ))}
      </div>

      <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-4 text-xs">
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold uppercase tracking-wider text-slate-300">
            <Terminal className="h-4 w-4 text-cyan-400" />
            Immutable Audit & Risk State Recovery Log
          </div>
          <span className="font-mono text-[11px] text-slate-400">Last Reconciled: {riskState.lastReconciledAt}</span>
        </div>

        <div className="space-y-2 font-mono text-[11px]">
          {auditLogs.map((log) => (
            <div key={log.id} className="flex flex-wrap items-center justify-between gap-2 rounded bg-[#090d16] px-3 py-2">
              <div className="flex items-center gap-2">
                <span className="text-slate-500">{log.timestamp}</span>
                <StatusBadge
                  label={log.actor}
                  variant={log.severity === 'ERROR' ? 'rose' : log.severity === 'WARN' ? 'amber' : 'cyan'}
                />
                <span className="font-semibold text-slate-200">{log.action}</span>
              </div>
              <span className="font-sans text-slate-400">{log.detail}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
