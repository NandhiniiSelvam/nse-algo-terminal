import React, { useState } from 'react';
import { KeyRound, Lock, Server, ShieldCheck } from 'lucide-react';
import { StatusBadge } from '../components/common/StatusBadge';
import { backendApi, getApiBaseUrl, setCustomBackendUrl } from '../services/api';

export const ApiSettingsPage: React.FC = () => {
  const [backendUrl, setBackendUrl] = useState(getApiBaseUrl() || 'http://127.0.0.1:8000/api/v1');
  const [backendMsg, setBackendMsg] = useState<string | null>(null);
  const [clientCode, setClientCode] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [pin, setPin] = useState('');
  const [totpSecret, setTotpSecret] = useState('');
  const [staticIp, setStaticIp] = useState('');
  const [maxOps, setMaxOps] = useState(9);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await backendApi.saveBrokerSettings({
        client_code: clientCode,
        api_key: apiKey,
        pin,
        totp_secret: totpSecret,
        static_ipv4: staticIp,
        max_ops: maxOps,
      });
      setSavedNotice(
        `Encrypted & stored in backend vault (Client: ${res.client_code_masked}, Key: ${res.api_key_masked}, IP: ${res.static_ipv4}, Max OPS: ${res.max_ops}).`
      );
      setPin('');
      setTotpSecret('');
    } catch (err) {
      setSavedNotice(
        `Backend vault unavailable or unauthenticated (${err instanceof Error ? err.message : 'offline'}). Log in via Backend JWT first or start FastAPI.`
      );
    }
  };

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <div>
        <h1 className="text-lg font-bold text-slate-100">Angel One SmartAPI & Live NSE Backend Settings</h1>
        <p className="text-xs text-slate-400">
          Connect your live FastAPI backend URL for real NSE charts, and store encrypted Angel One SmartAPI secrets
          server-side (never exposed in browser code).
        </p>
      </div>

      {/* Live NSE Backend URL Connector */}
      <div className="space-y-3 rounded-xl border border-cyan-500/30 bg-[#0f1523] p-5 text-xs">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold text-slate-200">
            <Server className="h-4 w-4 text-cyan-400" />
            Live NSE Market & Autotrader Backend URL
          </div>
          <StatusBadge label="CONNECTS GITHUB PAGES TO REAL NSE" variant="cyan" />
        </div>
        <div className="flex flex-wrap gap-2">
          <input
            value={backendUrl}
            onChange={(e) => setBackendUrl(e.target.value)}
            placeholder="http://127.0.0.1:8000/api/v1 or https://your-backend.onrender.com/api/v1"
            className="min-w-[260px] flex-1 rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 font-mono text-slate-100"
          />
          <button
            type="button"
            onClick={async () => {
              setCustomBackendUrl(backendUrl);
              try {
                const h = await backendApi.getHealth();
                setBackendMsg(`Connected! Backend status: ${h.status} (${h.phase}). Real NSE charts enabled.`);
              } catch {
                setBackendMsg('Saved Backend URL. Start your FastAPI server or check CORS to load live NSE charts.');
              }
            }}
            className="rounded-lg bg-cyan-600 px-4 py-2 font-semibold text-white hover:bg-cyan-500"
          >
            Save & Test Connection
          </button>
        </div>
        {backendMsg && <div className="text-cyan-300">{backendMsg}</div>}
      </div>

      <form onSubmit={handleSave} className="space-y-4 rounded-xl border border-slate-800 bg-[#0f1523] p-5 text-xs">
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <div className="flex items-center gap-2 font-semibold text-slate-200">
            <KeyRound className="h-4 w-4 text-cyan-400" />
            SmartAPI Connection Profile
          </div>
          <StatusBadge label="PHASE 3 BACKEND VAULT" variant="amber" />
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-slate-400">Angel One Client Code</label>
            <input
              required
              value={clientCode}
              onChange={(e) => setClientCode(e.target.value)}
              placeholder="e.g. A123456"
              className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 font-mono text-slate-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-slate-400">SmartAPI Key (Encrypted Server-Side)</label>
            <input
              required
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="Stored encrypted via Fernet"
              className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 font-mono text-slate-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-slate-400">Angel One MPIN</label>
            <input
              required
              type="password"
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              placeholder="4-digit MPIN"
              className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 font-mono text-slate-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-slate-400">TOTP Secret Key</label>
            <input
              required
              type="password"
              value={totpSecret}
              onChange={(e) => setTotpSecret(e.target.value)}
              placeholder="Base32 TOTP secret"
              className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 font-mono text-slate-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-slate-400">SEBI Whitelisted Static IPv4 Address</label>
            <input
              required
              value={staticIp}
              onChange={(e) => setStaticIp(e.target.value)}
              placeholder="e.g. 203.0.113.42 (Registered on SmartAPI Portal)"
              className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 font-mono text-slate-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-slate-400">Max Order Rate Limit (SEBI Cap: 10 OPS)</label>
            <input
              type="number"
              min={1}
              max={9}
              value={maxOps}
              onChange={(e) => setMaxOps(Math.min(9, Math.max(1, Number(e.target.value))))}
              className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 font-mono text-slate-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-slate-400">SmartWebSocketV2 Connection Limit</label>
            <input
              disabled
              value="Max 3 concurrent sockets / client code"
              className="w-full rounded-lg border border-slate-800 bg-slate-900/60 px-3 py-2 font-mono text-slate-400"
            />
          </div>
        </div>

        <div className="rounded-lg border border-slate-800 bg-[#090d16] p-3 text-[11px] text-slate-400 space-y-1">
          <div className="flex items-center gap-1.5 font-semibold text-emerald-300">
            <Lock className="h-3.5 w-3.5" /> Security & Rate-Limit Safeguards
          </div>
          <p>• API Key, MPIN, and TOTP Secret live strictly in backend `.env` / encrypted PostgreSQL vault.</p>
          <p>• `getCandleData` throttled to &lt;= 3 req/sec; live ticks sourced via SmartWebSocketV2.</p>
          <p>• Option chains built locally from daily `OpenAPIScripMaster.json` (SmartAPI has no `/optionchain` REST endpoint).</p>
        </div>

        {savedNotice && (
          <div className="flex items-center gap-2 rounded-lg border border-cyan-500/30 bg-cyan-500/10 p-3 text-cyan-200">
            <ShieldCheck className="h-4 w-4 shrink-0" />
            <span>{savedNotice}</span>
          </div>
        )}

        <button
          type="submit"
          className="rounded-lg bg-cyan-600 px-4 py-2 font-semibold text-white hover:bg-cyan-500"
        >
          Validate Profile
        </button>
      </form>
    </div>
  );
};
