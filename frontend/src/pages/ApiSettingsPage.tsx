import React, { useEffect, useState } from 'react';
import { CheckCircle2, KeyRound, Lock, PlugZap, Server, ShieldCheck } from 'lucide-react';
import { usePlatform } from '../context/PlatformContext';
import { StatusBadge } from '../components/common/StatusBadge';
import {
  backendApi,
  getApiBaseUrl,
  getApiToken,
  isBackendConfigured,
  setApiToken,
  setCustomBackendUrl,
} from '../services/api';

export const ApiSettingsPage: React.FC = () => {
  const { refreshBrokerStatus } = usePlatform();
  const [backendUrl, setBackendUrl] = useState(getApiBaseUrl() || 'http://127.0.0.1:8000/api/v1');
  const [backendMsg, setBackendMsg] = useState<string | null>(null);

  const [hasJwt, setHasJwt] = useState<boolean>(Boolean(getApiToken()));
  const [opEmail, setOpEmail] = useState('desk@apex-nse.in');
  const [opPassword, setOpPassword] = useState('');
  const [authMsg, setAuthMsg] = useState<string | null>(null);

  const [clientCode, setClientCode] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [pin, setPin] = useState('');
  const [totpSecret, setTotpSecret] = useState('');
  const [staticIp, setStaticIp] = useState('');
  const [maxOps, setMaxOps] = useState(9);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [brokerConnected, setBrokerConnected] = useState(false);
  const [autoLoginInfo, setAutoLoginInfo] = useState<{
    autoTotpConfigured?: boolean;
    clientCodeMasked?: string;
    staticIpv4?: string;
    lastLoginAt?: string | null;
  } | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [testingProxy, setTestingProxy] = useState(false);

  useEffect(() => {
    if (!isBackendConfigured()) return;
    backendApi
      .getBrokerStatus()
      .then((res) => {
        const s = res as {
          smartApi?: { connected?: boolean };
          autoLogin?: {
            autoTotpConfigured?: boolean;
            clientCodeMasked?: string;
            staticIpv4?: string;
            lastLoginAt?: string | null;
          };
        };
        setBrokerConnected(Boolean(s?.smartApi?.connected));
        if (s?.autoLogin) setAutoLoginInfo(s.autoLogin);
      })
      .catch(() => {});
  }, []);

  const handleOperatorLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await backendApi.login(opEmail, opPassword);
      setApiToken(res.access_token);
      setHasJwt(true);
      setOpPassword('');
      setAuthMsg(`Unlocked vault session as ${res.email}. You can now save & connect Angel One.`);
    } catch (err) {
      setAuthMsg(err instanceof Error ? err.message : 'Invalid operator credentials');
    }
  };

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
        `Encrypted & saved in backend vault (Client: ${res.client_code_masked}, Key: ${res.api_key_masked}, IP: ${res.static_ipv4}). Now click "Connect SmartAPI Now".`
      );
      setPin('');
      setTotpSecret('');
    } catch (err) {
      setSavedNotice(
        `Could not save (${err instanceof Error ? err.message : 'offline'}). Unlock Operator Session above first.`
      );
    }
  };

  const handleConnectBroker = async () => {
    setConnecting(true);
    try {
      const res = (await backendApi.connectBroker()) as { connected?: boolean; clientCodeMasked?: string };
      setBrokerConnected(Boolean(res?.connected));
      await refreshBrokerStatus();
      setSavedNotice(
        res?.connected
          ? `Connected to Angel One SmartAPI (${res.clientCodeMasked})! Automated live trading & Fetch Balance are now active.`
          : 'Angel One SmartAPI connection attempt finished.'
      );
    } catch (err) {
      setBrokerConnected(false);
      setSavedNotice(err instanceof Error ? err.message : 'SmartAPI connection failed.');
    } finally {
      setConnecting(false);
    }
  };

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <div>
        <h1 className="text-lg font-bold text-slate-100">Settings — Backend &amp; Angel One SmartAPI</h1>
        <p className="text-xs text-slate-400">
          Connect your backend server and save your encrypted Angel One SmartAPI credentials to enable balance fetch and
          live trading.
        </p>
      </div>

      {/* Step 1: Backend URL */}
      <div className="space-y-3 rounded-xl border border-cyan-500/30 bg-[#0f1523] p-5 text-xs">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold text-slate-200">
            <Server className="h-4 w-4 text-cyan-400" />
            1. Live Backend URL
          </div>
          <StatusBadge label={isBackendConfigured() ? 'CONFIGURED' : 'NOT SET'} variant={isBackendConfigured() ? 'emerald' : 'amber'} />
        </div>
        <div className="flex flex-wrap gap-2">
          <input
            value={backendUrl}
            onChange={(e) => setBackendUrl(e.target.value)}
            placeholder="https://your-backend.onrender.com/api/v1"
            className="min-w-[260px] flex-1 rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 font-mono text-slate-100"
          />
          <button
            type="button"
            onClick={async () => {
              setCustomBackendUrl(backendUrl);
              try {
                const h = await backendApi.getHealth();
                setBackendMsg(`Connected! Backend status: ${h.status} (${h.phase}).`);
              } catch {
                setBackendMsg('Saved Backend URL. Check that your server is running and URL ends with /api/v1.');
              }
            }}
            className="rounded-lg bg-cyan-600 px-4 py-2 font-semibold text-white hover:bg-cyan-500"
          >
            Save &amp; Test Connection
          </button>
        </div>
        {backendMsg && <div className="text-cyan-300">{backendMsg}</div>}
      </div>

      {/* Step 2: Operator Unlock (for Vault writes) */}
      <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-5 text-xs">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold text-slate-200">
            <Lock className="h-4 w-4 text-cyan-400" />
            2. Unlock Encrypted Vault Session
          </div>
          <StatusBadge label={hasJwt ? 'UNLOCKED' : 'LOCKED'} variant={hasJwt ? 'emerald' : 'amber'} />
        </div>

        {!hasJwt ? (
          <form onSubmit={handleOperatorLogin} className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
            <input
              type="email"
              required
              value={opEmail}
              onChange={(e) => setOpEmail(e.target.value)}
              placeholder="Operator Email"
              className="rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 font-mono text-slate-100"
            />
            <input
              type="password"
              required
              value={opPassword}
              onChange={(e) => setOpPassword(e.target.value)}
              placeholder="Operator Password"
              className="rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 font-mono text-slate-100"
            />
            <button
              type="submit"
              className="rounded-lg bg-slate-700 px-4 py-2 font-semibold text-white hover:bg-slate-600"
            >
              Unlock Vault
            </button>
          </form>
        ) : (
          <div className="mt-2 flex items-center justify-between text-emerald-300">
            <span className="flex items-center gap-1.5">
              <CheckCircle2 className="h-3.5 w-3.5" /> Vault unlocked — ready to save encrypted Angel One keys.
            </span>
            <button
              type="button"
              onClick={() => {
                setApiToken(null);
                setHasJwt(false);
              }}
              className="text-slate-400 hover:text-slate-200"
            >
              Lock
            </button>
          </div>
        )}
        {authMsg && <div className="mt-2 text-cyan-300">{authMsg}</div>}
      </div>

      {/* Step 3: SmartAPI Credentials */}
      <form onSubmit={handleSave} className="space-y-4 rounded-xl border border-slate-800 bg-[#0f1523] p-5 text-xs">
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <div className="flex items-center gap-2 font-semibold text-slate-200">
            <KeyRound className="h-4 w-4 text-cyan-400" />
            3. Angel One SmartAPI Profile
          </div>
          <StatusBadge
            label={brokerConnected ? 'SMARTAPI CONNECTED (AUTO-HEAL ON)' : 'AWAITING CONNECT'}
            variant={brokerConnected ? 'emerald' : 'amber'}
          />
        </div>
        {(brokerConnected || autoLoginInfo?.autoTotpConfigured) && (
          <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-[11px] text-emerald-200">
            <strong>Auto-TOTP Morning Login Active (No Manual OTP):</strong> Encrypted keys &amp; Base32 TOTP secret
            are saved permanently in the backend vault. Every trading morning before market open (08:45–09:45 IST) and
            on token rollover, the backend generates your 6-digit TOTP automatically
            {autoLoginInfo?.clientCodeMasked ? ` · ID ${autoLoginInfo.clientCodeMasked}` : ''}
            {autoLoginInfo?.staticIpv4 ? ` · IP ${autoLoginInfo.staticIpv4}` : ''}.
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-slate-400">Angel One Client Code</label>
            <input
              required
              name="angelone_client_code"
              autoComplete="off"
              value={clientCode}
              onChange={(e) => setClientCode(e.target.value)}
              placeholder="Your Angel One login ID (e.g. A123456)"
              className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 font-mono text-slate-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-slate-400">SmartAPI Key (Encrypted Server-Side)</label>
            <input
              required
              name="angelone_api_key"
              autoComplete="new-password"
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="API Key from smartapi.angelbroking.com"
              className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 font-mono text-slate-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-slate-400">Angel One MPIN</label>
            <input
              required
              name="angelone_mpin"
              autoComplete="new-password"
              type="password"
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              placeholder="4-digit Angel One MPIN"
              className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 font-mono text-slate-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-slate-400">TOTP Secret Key</label>
            <input
              required
              name="angelone_totp_secret"
              autoComplete="off"
              type="password"
              value={totpSecret}
              onChange={(e) => setTotpSecret(e.target.value)}
              placeholder="Base32 TOTP secret (not the 6-digit code)"
              className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 font-mono text-slate-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-slate-400">SEBI Whitelisted Static IPv4 Address</label>
            <input
              required
              value={staticIp}
              onChange={(e) => setStaticIp(e.target.value)}
              placeholder="Same IP you registered in Angel One Add App"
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

        <div className="space-y-1 rounded-lg border border-slate-800 bg-[#090d16] p-3 text-[11px] text-slate-400">
          <div className="flex items-center gap-1.5 font-semibold text-emerald-300">
            <Lock className="h-3.5 w-3.5" /> Security &amp; Rate-Limit Safeguards
          </div>
          <p>• API Key, MPIN, and TOTP Secret stay encrypted in the backend database (never exposed in browser code).</p>
          <p>• Candle requests are throttled cleanly below SEBI &amp; SmartAPI caps.</p>
        </div>

        {savedNotice && (
          <div className="flex items-center gap-2 rounded-lg border border-cyan-500/30 bg-cyan-500/10 p-3 text-cyan-200">
            <ShieldCheck className="h-4 w-4 shrink-0" />
            <span>{savedNotice}</span>
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          <button
            type="submit"
            className="rounded-lg bg-cyan-600 px-4 py-2 font-semibold text-white hover:bg-cyan-500"
          >
            Save &amp; Encrypt Profile
          </button>
          <button
            type="button"
            disabled={connecting || !hasJwt}
            onClick={handleConnectBroker}
            className="flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-4 py-2 font-semibold text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-40"
          >
            <PlugZap className="h-3.5 w-3.5" />
            {connecting ? 'Connecting SmartAPI...' : 'Connect SmartAPI Now'}
          </button>
          <button
            type="button"
            disabled={testingProxy || !isBackendConfigured()}
            onClick={async () => {
              setTestingProxy(true);
              try {
                const ipRes = await backendApi.getBrokerEgressIp();
                setSavedNotice(
                  ipRes.proxyEnabled
                    ? `Proxy active! Outbound Static IP: ${ipRes.egressIp} (must match Angel One app static IP).`
                    : `No proxy set on backend (Direct IP: ${ipRes.egressIp}). Set SMARTAPI_PROXY_URL in Render.`
                );
              } catch (err) {
                setSavedNotice(
                  `Proxy check failed: ${err instanceof Error ? err.message : 'Unable to reach proxy.'}`
                );
              } finally {
                setTestingProxy(false);
              }
            }}
            className="rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 font-semibold text-slate-200 hover:bg-slate-700 disabled:opacity-40"
          >
            {testingProxy ? 'Testing Proxy...' : 'Test Static IP / Proxy'}
          </button>
        </div>
      </form>
    </div>
  );
};
