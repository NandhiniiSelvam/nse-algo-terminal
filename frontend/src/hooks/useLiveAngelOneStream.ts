import { useEffect, useRef } from 'react';
import {
  backendApi,
  isBackendConfigured,
  LiveMarketQuotesResponse,
  SchedulerStatusResponse,
} from '../services/api';

/**
 * Subscribes to real-time Angel One index ticks & live option trade updates via WebSocket (/ws)
 * with automatic 3-second HTTP /market/live-quotes fallback when WebSocket is quiet or reconnecting.
 */
export function useLiveAngelOneStream(
  onQuotes: (q: LiveMarketQuotesResponse) => void,
  onSchedulerUpdate?: (s: SchedulerStatusResponse) => void
) {
  const callbackRef = useRef(onQuotes);
  callbackRef.current = onQuotes;
  const schedRef = useRef(onSchedulerUpdate);
  schedRef.current = onSchedulerUpdate;

  useEffect(() => {
    if (!isBackendConfigured()) return;

    let ws: WebSocket | null = null;
    let lastWsTickAt = 0;
    let inFlight = false;
    let disposed = false;

    const connectWs = () => {
      try {
        ws = backendApi.connectWebSocket((evt) => {
          if (disposed || !evt.data) return;
          if (evt.event === 'MARKET_TICK') {
            const q = evt.data as LiveMarketQuotesResponse;
            if (q.nifty50 || q.sensex) {
              lastWsTickAt = Date.now();
              callbackRef.current(q);
            }
          } else if (evt.event === 'SCHEDULER_LIVE_UPDATE' && schedRef.current) {
            lastWsTickAt = Date.now();
            schedRef.current(evt.data as SchedulerStatusResponse);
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
      if (disposed || inFlight) return;
      if (ws && ws.readyState === WebSocket.OPEN && Date.now() - lastWsTickAt < 1800) {
        return;
      }
      inFlight = true;
      try {
        const q = await backendApi.getLiveMarketQuotes();
        if (!disposed && (q.nifty50 || q.sensex)) {
          callbackRef.current(q);
        }
      } catch {
        // ignore transient network glitches
      } finally {
        inFlight = false;
      }
    }, 1000);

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
