import React, { useEffect, useRef } from 'react';
import { ColorType, createChart, UTCTimestamp } from 'lightweight-charts';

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
}

export const PriceChart: React.FC<PriceChartProps> = ({ candles, height = 320, title }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);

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

    candleSeries.setData(
      candles.map((c) => ({
        time: c.time as UTCTimestamp,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      }))
    );

    // Simple session VWAP approximation line for visual overlay
    let cumPv = 0;
    let cumVol = 0;
    const vwapData = candles.map((c) => {
      const typical = (c.high + c.low + c.close) / 3;
      const vol = c.volume ?? 1000;
      cumPv += typical * vol;
      cumVol += vol;
      return {
        time: c.time as UTCTimestamp,
        value: Number((cumPv / cumVol).toFixed(2)),
      };
    });

    const vwapLine = chart.addLineSeries({
      color: '#22d3ee',
      lineWidth: 2,
      title: 'VWAP',
    });
    vwapLine.setData(vwapData);

    const volumeSeries = chart.addHistogramSeries({
      color: '#334155',
      priceFormat: { type: 'volume' },
      priceScaleId: '',
    });
    volumeSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.82, bottom: 0 },
    });
    volumeSeries.setData(
      candles.map((c) => ({
        time: c.time as UTCTimestamp,
        value: c.volume ?? 0,
        color: c.close >= c.open ? 'rgba(16, 185, 129, 0.25)' : 'rgba(244, 63, 94, 0.25)',
      }))
    );

    chart.timeScale().fitContent();

    const handleResize = () => {
      if (containerRef.current) {
        chart.applyOptions({ width: containerRef.current.clientWidth });
      }
    };
    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('resize', handleResize);
      chart.remove();
    };
  }, [candles, height]);

  return (
    <div className="overflow-hidden rounded-lg border border-slate-800 bg-[#0b101b]">
      {title && (
        <div className="flex items-center justify-between border-b border-slate-800 px-3.5 py-2 text-xs">
          <span className="font-semibold text-slate-200">{title}</span>
          <span className="font-mono text-[11px] text-cyan-400">TradingView Lightweight Charts · Candles + VWAP</span>
        </div>
      )}
      <div ref={containerRef} className="w-full" />
    </div>
  );
};
