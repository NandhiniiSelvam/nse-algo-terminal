import React, { useEffect, useRef } from 'react';
import { ColorType, createChart, IChartApi, ISeriesApi, UTCTimestamp } from 'lightweight-charts';

export interface CandlePoint {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

interface PriceChartProps {
  candles: CandlePoint[];
  height?: number;
  title?: string;
  /** Change this key (e.g. `${symbol}-${interval}`) only when switching market/timeframe */
  resetViewKey?: string;
}

function sanitizeCandles(raw: CandlePoint[]): CandlePoint[] {
  const byTime = new Map<number, CandlePoint>();
  for (const c of raw) {
    if (
      c &&
      Number.isFinite(c.time) &&
      Number.isFinite(c.open) &&
      Number.isFinite(c.high) &&
      Number.isFinite(c.low) &&
      Number.isFinite(c.close) &&
      c.open > 0 &&
      c.close > 0
    ) {
      byTime.set(Math.trunc(c.time), {
        time: Math.trunc(c.time),
        open: c.open,
        high: Math.max(c.high, c.open, c.close),
        low: Math.min(c.low, c.open, c.close),
        close: c.close,
        volume: Number.isFinite(c.volume) ? c.volume : 0,
      });
    }
  }
  return Array.from(byTime.values()).sort((a, b) => a.time - b.time);
}

function buildVwapSeries(candles: CandlePoint[]) {
  let cumPv = 0;
  let cumVol = 0;
  return candles.map((c) => {
    const typical = (c.high + c.low + c.close) / 3;
    const vol = Math.max(c.volume ?? 1000, 1);
    cumPv += typical * vol;
    cumVol += vol;
    return {
      time: c.time as UTCTimestamp,
      value: Number((cumPv / cumVol).toFixed(2)),
    };
  });
}

export const PriceChart: React.FC<PriceChartProps> = ({ candles, height = 320, title, resetViewKey }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const vwapSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const volumeSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null);

  const lastResetKeyRef = useRef<string | undefined>(undefined);
  const hasInitializedRef = useRef<boolean>(false);
  const firstTimeRef = useRef<number | null>(null);
  const lastRangeStartRef = useRef<number | null>(null);
  const lastRangeEndRef = useRef<number | null>(null);
  const lastCountRef = useRef<number>(0);
  const lastBarTimeRef = useRef<number | null>(null);
  const userSavedTimeRangeRef = useRef<{ from: UTCTimestamp; to: UTCTimestamp } | null>(null);
  const isApplyingDataRef = useRef<boolean>(false);

  const focusLatestCandles = (count: number) => {
    const chart = chartRef.current;
    if (!chart || count === 0) return;
    const visibleBars = Math.min(55, count);
    isApplyingDataRef.current = true;
    chart.timeScale().setVisibleLogicalRange({
      from: Math.max(0, count - visibleBars),
      to: count + 3,
    });
    const r = chart.timeScale().getVisibleRange();
    if (r) {
      userSavedTimeRangeRef.current = { from: r.from as UTCTimestamp, to: r.to as UTCTimestamp };
    }
    window.requestAnimationFrame(() => {
      isApplyingDataRef.current = false;
    });
  };

  // Create chart instance once
  useEffect(() => {
    if (!containerRef.current) return;
    const chart = createChart(containerRef.current, {
      layout: {
        background: { type: ColorType.Solid, color: '#0b101b' },
        textColor: '#94a3b8',
      },
      grid: {
        vertLines: { color: '#161f33' },
        horzLines: { color: '#161f33' },
      },
      width: containerRef.current.clientWidth,
      height,
      timeScale: {
        timeVisible: true,
        secondsVisible: false,
        borderColor: '#1e293b',
        rightOffset: 4,
        barSpacing: 10,
        shiftVisibleRangeOnNewBar: false,
      },
      rightPriceScale: {
        borderColor: '#1e293b',
      },
    });

    const candleSeries = chart.addCandlestickSeries({
      upColor: '#10b981',
      downColor: '#f43f5e',
      borderVisible: false,
      wickUpColor: '#10b981',
      wickDownColor: '#f43f5e',
    });

    const vwapLine = chart.addLineSeries({
      color: '#22d3ee',
      lineWidth: 2,
      title: 'VWAP',
    });

    const volumeSeries = chart.addHistogramSeries({
      color: '#334155',
      priceFormat: { type: 'volume' },
      priceScaleId: '',
    });
    volumeSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.82, bottom: 0 },
    });

    chartRef.current = chart;
    candleSeriesRef.current = candleSeries;
    vwapSeriesRef.current = vwapLine;
    volumeSeriesRef.current = volumeSeries;

    const handleVisibleTimeRange = (range: { from: unknown; to: unknown } | null) => {
      if (isApplyingDataRef.current || !range) return;
      userSavedTimeRangeRef.current = {
        from: range.from as UTCTimestamp,
        to: range.to as UTCTimestamp,
      };
    };
    chart.timeScale().subscribeVisibleTimeRangeChange(handleVisibleTimeRange);

    const handleResize = () => {
      if (containerRef.current && chartRef.current) {
        chartRef.current.applyOptions({ width: containerRef.current.clientWidth });
      }
    };
    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('resize', handleResize);
      chart.timeScale().unsubscribeVisibleTimeRangeChange(handleVisibleTimeRange);
      chart.remove();
      chartRef.current = null;
      candleSeriesRef.current = null;
      vwapSeriesRef.current = null;
      volumeSeriesRef.current = null;
      hasInitializedRef.current = false;
      firstTimeRef.current = null;
      lastRangeStartRef.current = null;
      lastRangeEndRef.current = null;
      lastCountRef.current = 0;
      lastBarTimeRef.current = null;
      userSavedTimeRangeRef.current = null;
    };
  }, [height]);

  // Update data in-place without zooming out, jumping, or throwing on out-of-order ticks
  useEffect(() => {
    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    const vwapLine = vwapSeriesRef.current;
    const volumeSeries = volumeSeriesRef.current;
    if (!chart || !candleSeries || !vwapLine || !volumeSeries || candles.length === 0) return;

    const cleanCandles = sanitizeCandles(candles);
    if (cleanCandles.length === 0) return;

    const newStart = cleanCandles[0].time;
    const newEnd = cleanCandles[cleanCandles.length - 1].time;
    const prevStart = lastRangeStartRef.current;
    const prevEnd = lastRangeEndRef.current;
    const isDisjointDataset =
      prevStart !== null && prevEnd !== null && (newEnd < prevStart || newStart > prevEnd);

    const keyChanged = resetViewKey !== undefined && lastResetKeyRef.current !== resetViewKey;
    const sameSeriesStart = firstTimeRef.current === newStart;
    const startIdx = Math.max(0, lastCountRef.current - 1);
    const firstIncrementalBar = cleanCandles[startIdx];
    const monotonicOk =
      lastBarTimeRef.current === null ||
      (firstIncrementalBar !== undefined && firstIncrementalBar.time >= lastBarTimeRef.current);

    const canIncrementalUpdate =
      hasInitializedRef.current &&
      !keyChanged &&
      !isDisjointDataset &&
      sameSeriesStart &&
      cleanCandles.length >= lastCountRef.current &&
      monotonicOk;

    const vwapData = buildVwapSeries(cleanCandles);
    const savedTimeRange = userSavedTimeRangeRef.current ?? chart.timeScale().getVisibleRange();

    if (canIncrementalUpdate) {
      try {
        isApplyingDataRef.current = true;
        for (let i = startIdx; i < cleanCandles.length; i++) {
          const c = cleanCandles[i];
          candleSeries.update({
            time: c.time as UTCTimestamp,
            open: c.open,
            high: c.high,
            low: c.low,
            close: c.close,
          });
          vwapLine.update(vwapData[i]);
          volumeSeries.update({
            time: c.time as UTCTimestamp,
            value: c.volume ?? 0,
            color: c.close >= c.open ? 'rgba(16, 185, 129, 0.25)' : 'rgba(244, 63, 94, 0.25)',
          });
        }
        if (savedTimeRange) {
          try {
            chart.timeScale().setVisibleRange({
              from: savedTimeRange.from as UTCTimestamp,
              to: savedTimeRange.to as UTCTimestamp,
            });
          } catch {
            // ignore out-of-range
          }
        }
        lastCountRef.current = cleanCandles.length;
        lastRangeStartRef.current = newStart;
        lastRangeEndRef.current = newEnd;
        lastBarTimeRef.current = newEnd;
        window.requestAnimationFrame(() => {
          isApplyingDataRef.current = false;
        });
        return;
      } catch {
        // Fallback smoothly to full setData if Lightweight Charts rejects incremental bar timing
      }
    }

    const shouldResetZoom = !hasInitializedRef.current || keyChanged || isDisjointDataset;

    try {
      isApplyingDataRef.current = true;
      candleSeries.setData(
        cleanCandles.map((c) => ({
          time: c.time as UTCTimestamp,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
        }))
      );
      vwapLine.setData(vwapData);
      volumeSeries.setData(
        cleanCandles.map((c) => ({
          time: c.time as UTCTimestamp,
          value: c.volume ?? 0,
          color: c.close >= c.open ? 'rgba(16, 185, 129, 0.25)' : 'rgba(244, 63, 94, 0.25)',
        }))
      );

      if (shouldResetZoom) {
        focusLatestCandles(cleanCandles.length);
        hasInitializedRef.current = true;
        lastResetKeyRef.current = resetViewKey;
      } else if (savedTimeRange) {
        const clampedFrom = Math.max(newStart, Number(savedTimeRange.from)) as UTCTimestamp;
        const clampedTo = Math.max(clampedFrom + 60, Number(savedTimeRange.to)) as UTCTimestamp;
        try {
          chart.timeScale().setVisibleRange({ from: clampedFrom, to: clampedTo });
        } catch {
          focusLatestCandles(cleanCandles.length);
        }
        userSavedTimeRangeRef.current = { from: clampedFrom, to: clampedTo };
      }

      firstTimeRef.current = newStart;
      lastRangeStartRef.current = newStart;
      lastRangeEndRef.current = newEnd;
      lastCountRef.current = cleanCandles.length;
      lastBarTimeRef.current = newEnd;
    } finally {
      window.requestAnimationFrame(() => {
        isApplyingDataRef.current = false;
      });
    }
  }, [candles, resetViewKey]);

  return (
    <div className="overflow-hidden rounded-lg border border-slate-800 bg-[#0b101b]">
      {title && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-3.5 py-2 text-xs">
          <span className="font-semibold text-slate-200">{title}</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => focusLatestCandles(candles.length)}
              className="rounded border border-slate-700 px-2 py-0.5 font-mono text-[10px] text-slate-300 hover:bg-slate-800"
              title="Jump to latest 55 candles"
            >
              Latest Candles
            </button>
            <button
              type="button"
              onClick={() => chartRef.current?.timeScale().fitContent()}
              className="rounded border border-slate-700 px-2 py-0.5 font-mono text-[10px] text-slate-400 hover:bg-slate-800"
              title="Zoom out to fit full history"
            >
              Fit All
            </button>
            <span className="font-mono text-[11px] text-cyan-400">Candles + VWAP</span>
          </div>
        </div>
      )}
      <div ref={containerRef} className="w-full" />
    </div>
  );
};
