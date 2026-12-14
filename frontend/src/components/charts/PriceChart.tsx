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
  const lastCountRef = useRef<number>(0);

  const focusLatestCandles = (count: number) => {
    const chart = chartRef.current;
    if (!chart || count === 0) return;
    const visibleBars = Math.min(55, count);
    chart.timeScale().setVisibleLogicalRange({
      from: Math.max(0, count - visibleBars),
      to: count + 3,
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

    const handleResize = () => {
      if (containerRef.current && chartRef.current) {
        chartRef.current.applyOptions({ width: containerRef.current.clientWidth });
      }
    };
    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('resize', handleResize);
      chart.remove();
      chartRef.current = null;
      candleSeriesRef.current = null;
      vwapSeriesRef.current = null;
      volumeSeriesRef.current = null;
      hasInitializedRef.current = false;
      firstTimeRef.current = null;
      lastCountRef.current = 0;
    };
  }, [height]);

  // Update data in-place without zooming out or jumping to older candles
  useEffect(() => {
    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    const vwapLine = vwapSeriesRef.current;
    const volumeSeries = volumeSeriesRef.current;
    if (!chart || !candleSeries || !vwapLine || !volumeSeries || candles.length === 0) return;

    const keyChanged = resetViewKey !== undefined && lastResetKeyRef.current !== resetViewKey;
    const sameSeriesStart = firstTimeRef.current === candles[0].time;
    const canIncrementalUpdate =
      hasInitializedRef.current && !keyChanged && sameSeriesStart && candles.length >= lastCountRef.current;

    const vwapData = buildVwapSeries(candles);

    if (canIncrementalUpdate) {
      // Update only the latest bar(s) in-place — viewport zoom & scroll stay 100% locked
      const startIdx = Math.max(0, lastCountRef.current - 1);
      for (let i = startIdx; i < candles.length; i++) {
        const c = candles[i];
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
      lastCountRef.current = candles.length;
      return;
    }

    const shouldResetZoom = !hasInitializedRef.current || keyChanged;
    const savedRange = !shouldResetZoom ? chart.timeScale().getVisibleLogicalRange() : null;

    candleSeries.setData(
      candles.map((c) => ({
        time: c.time as UTCTimestamp,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      }))
    );
    vwapLine.setData(vwapData);
    volumeSeries.setData(
      candles.map((c) => ({
        time: c.time as UTCTimestamp,
        value: c.volume ?? 0,
        color: c.close >= c.open ? 'rgba(16, 185, 129, 0.25)' : 'rgba(244, 63, 94, 0.25)',
      }))
    );

    if (shouldResetZoom) {
      focusLatestCandles(candles.length);
      hasInitializedRef.current = true;
      lastResetKeyRef.current = resetViewKey;
    } else if (savedRange) {
      chart.timeScale().setVisibleLogicalRange(savedRange);
    }

    firstTimeRef.current = candles[0].time;
    lastCountRef.current = candles.length;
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
