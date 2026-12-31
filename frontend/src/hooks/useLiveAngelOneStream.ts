import { useEffect, useRef } from 'react';
import { backendApi, isBackendConfigured, LiveMarketQuotesResponse } from '../services/api';

/**
 * Subscribes to real-time Angel One index ticks via WebSocket (/ws) with automatic
 * 3-second HTTP /market/live-quotes fallback when WebSocket is quiet or reconnecting.
 */
export function useLiveAngelOneStream(onQuotes: (q: LiveMarketQuotesResponse) => void) {
  const callbackRef = useRef(onQuotes);
  callbackRef.current = onQuotes;

  useEffect(() => {
    if (!isBackendConfigured()) return;

    let ws: WebSocket | null = null;
    let lastWsTickAt = 0;
    let disposed = false;

    const connectWs = () => {
      try {
        ws = backendApi.connectWebSocket((evt) => {
          if (disposed || evt.event !== 'MARKET_TICK' || !evt.data) return;
          const q = evt.data as LiveMarketQuotesResponse;
          if (q.nifty50 || q.sensex) {
            lastWsTickAt = Date.now();
            callbackRef.current(q);
          }
        });
        ws.onopen = () => {
          try {
            ws?.send('PING');
          } catch {
            // ignore
          }
        };
      } catch {
        ws = null;
      }
    };

    connectWs();

    const fallbackTimer = window.setInterval(async () => {
      if (disposed) return;
      if (ws && ws.readyState === WebSocket.OPEN && Date.now() - lastWsTickAt < 4500) {
        return;
      }
      try {
        const q = await backendApi.getLiveMarketQuotes();
        if (!disposed && (q.nifty50 || q.sensex)) {
          callbackRef.current(q);
        }
      } catch {
        // ignore transient network glitches
      }
    }, 3000);

    return () => {
      disposed = true;
      window.clearInterval(fallbackTimer);
      try {
        ws?.close();
      } catch {
        // ignore
      }
    };
  }, []);
}
