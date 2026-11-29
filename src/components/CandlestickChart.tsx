import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CandlestickSeries,
  ColorType,
  createChart,
  HistogramSeries,
  type IChartApi,
  type ISeriesApi,
} from 'lightweight-charts';
import { Pencil, Trash2, Undo2, X } from 'lucide-react';
import type { OhlcvCandle } from '../utils/indicators';
import {
  computeTrendLineMetrics,
  computeTrendLineScreenSegment,
  createTrendLineId,
  findNearestCandleIndex,
  formatTrendLinePrice,
  formatTrendLineSummary,
  loadSavedTrendLines,
  resolveTimeFromLogicalIndex,
  saveTrendLines,
  TREND_LINE_COLORS,
  type ChartTrendLine,
  type TrendLinePoint,
  type TrendLineScreenSegment,
} from '../utils/trendLines';

interface CandlestickChartProps {
  candles: OhlcvCandle[];
  theme: 'dark' | 'light';
  height?: number;
  supportLevel?: number | null;
  resistanceLevel?: number | null;
  storageKey?: string;
  enableDrawing?: boolean;
}

export function CandlestickChart({
  candles,
  theme,
  height = 340,
  supportLevel,
  resistanceLevel,
  storageKey,
  enableDrawing = true,
}: CandlestickChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const candlesRef = useRef<OhlcvCandle[]>(candles);
  candlesRef.current = candles;

  const [drawMode, setDrawMode] = useState(false);
  const [activeColor, setActiveColor] = useState<string>(TREND_LINE_COLORS[0].hex);
  const [trendLines, setTrendLines] = useState<ChartTrendLine[]>(() =>
    loadSavedTrendLines(storageKey)
  );
  const [selectedLineId, setSelectedLineId] = useState<string | null>(null);
  const [draftStart, setDraftStart] = useState<TrendLinePoint | null>(null);
  const [hoverPoint, setHoverPoint] = useState<TrendLinePoint | null>(null);
  const [chartSize, setChartSize] = useState<{ width: number; height: number }>({
    width: 640,
    height,
  });
  const [viewportTick, setViewportTick] = useState(0);

  // Reload saved trend lines when storageKey changes (e.g., switching reports)
  useEffect(() => {
    setTrendLines(loadSavedTrendLines(storageKey));
    setSelectedLineId(null);
    setDraftStart(null);
    setHoverPoint(null);
  }, [storageKey]);

  // Persist trend lines whenever they change
  useEffect(() => {
    saveTrendLines(storageKey, trendLines);
  }, [storageKey, trendLines]);

  // Mount lightweight-charts instance
  useEffect(() => {
    const el = containerRef.current;
    if (!el || candles.length === 0) return;

    const isDark = theme === 'dark';
    const initialWidth = el.clientWidth || 640;
    setChartSize({ width: initialWidth, height });

    const chart = createChart(el, {
      height,
      width: initialWidth,
      layout: {
        background: { type: ColorType.Solid, color: isDark ? '#111114' : '#FFFFFF' },
        textColor: isDark ? '#A1A1AA' : '#52525B',
        fontFamily: '"JetBrains Mono", monospace',
        fontSize: 11,
      },
      grid: {
        vertLines: { color: isDark ? '#1F1F23' : '#F4F4F5' },
        horzLines: { color: isDark ? '#1F1F23' : '#F4F4F5' },
      },
      rightPriceScale: {
        borderColor: isDark ? '#27272A' : '#E4E4E7',
      },
      timeScale: {
        borderColor: isDark ? '#27272A' : '#E4E4E7',
        timeVisible: true,
        secondsVisible: false,
      },
      crosshair: {
        mode: 0,
      },
    });

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: '#16A34A',
      downColor: '#DC2626',
      borderVisible: false,
      wickUpColor: '#22C55E',
      wickDownColor: '#EF4444',
    });

    candleSeries.setData(
      candles.map((c) => ({
        time: c.time as any,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      }))
    );

    if (typeof supportLevel === 'number' && Number.isFinite(supportLevel)) {
      candleSeries.createPriceLine({
        price: supportLevel,
        color: '#22C55E',
        lineWidth: 1,
        lineStyle: 2,
        axisLabelVisible: true,
        title: 'Support',
      });
    }

    if (typeof resistanceLevel === 'number' && Number.isFinite(resistanceLevel)) {
      candleSeries.createPriceLine({
        price: resistanceLevel,
        color: '#EF4444',
        lineWidth: 1,
        lineStyle: 2,
        axisLabelVisible: true,
        title: 'Resistance',
      });
    }

    const volumeSeries = chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: '',
    });

    volumeSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.82, bottom: 0 },
    });

    volumeSeries.setData(
      candles.map((c) => ({
        time: c.time as any,
        value: c.volume,
        color: c.close >= c.open ? 'rgba(34, 197, 94, 0.25)' : 'rgba(239, 68, 68, 0.25)',
      }))
    );

    chart.timeScale().fitContent();
    chartRef.current = chart;
    candleSeriesRef.current = candleSeries;

    const triggerOverlaySync = () => {
      setViewportTick((t) => t + 1);
    };

    chart.timeScale().subscribeVisibleLogicalRangeChange(triggerOverlaySync);
    chart.timeScale().subscribeVisibleTimeRangeChange(triggerOverlaySync);

    // Trigger an initial sync once layout settles
    const rafId = window.requestAnimationFrame(triggerOverlaySync);

    const observer = new ResizeObserver(() => {
      if (el.clientWidth > 0) {
        chart.applyOptions({ width: el.clientWidth });
        setChartSize({ width: el.clientWidth, height });
        triggerOverlaySync();
      }
    });
    observer.observe(el);

    return () => {
      window.cancelAnimationFrame(rafId);
      observer.disconnect();
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(triggerOverlaySync);
      chart.timeScale().unsubscribeVisibleTimeRangeChange(triggerOverlaySync);
      chartRef.current = null;
      candleSeriesRef.current = null;
      chart.remove();
    };
  }, [candles, theme, height, supportLevel, resistanceLevel]);

  // Keyboard shortcuts: Escape cancels draft/draw mode, Delete/Backspace deletes selected trend line
  useEffect(() => {
    if (!enableDrawing) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.key === 'Escape') {
        if (draftStart) {
          setDraftStart(null);
          setHoverPoint(null);
        } else if (drawMode) {
          setDrawMode(false);
        } else if (selectedLineId) {
          setSelectedLineId(null);
        }
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedLineId) {
        e.preventDefault();
        setTrendLines((prev) => prev.filter((l) => l.id !== selectedLineId));
        setSelectedLineId(null);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enableDrawing, draftStart, drawMode, selectedLineId]);

  const projectPoint = useCallback((point: TrendLinePoint): { x: number; y: number } | null => {
    const chart = chartRef.current;
    const series = candleSeriesRef.current;
    if (!chart || !series) return null;

    let x = chart.timeScale().timeToCoordinate(point.time as any);
    if (x === null || !Number.isFinite(x)) {
      const idx = findNearestCandleIndex(candlesRef.current, point.time);
      if (idx >= 0) {
        x = chart.timeScale().logicalToCoordinate(idx as any);
      }
    }
    const y = series.priceToCoordinate(point.price);
    if (x === null || y === null || !Number.isFinite(x) || !Number.isFinite(y)) {
      return null;
    }
    return { x: Number(x), y: Number(y) };
  }, []);

  const pixelToPoint = useCallback((x: number, y: number): TrendLinePoint | null => {
    const chart = chartRef.current;
    const series = candleSeriesRef.current;
    if (!chart || !series) return null;

    const price = series.coordinateToPrice(y);
    if (price === null || !Number.isFinite(price)) return null;

    const rawTime = chart.timeScale().coordinateToTime(x);
    let time: number | null =
      typeof rawTime === 'number' && Number.isFinite(rawTime) ? rawTime : null;

    if (time === null) {
      const logical = chart.timeScale().coordinateToLogical(x);
      if (logical !== null && Number.isFinite(logical)) {
        time = resolveTimeFromLogicalIndex(candlesRef.current, Number(logical));
      }
    }

    if (time === null || !Number.isFinite(time)) return null;
    return { time, price: Number(price) };
  }, []);

  const renderedSegments = useMemo<TrendLineScreenSegment[]>(() => {
    void viewportTick;
    void chartSize;
    const out: TrendLineScreenSegment[] = [];
    for (const line of trendLines) {
      const seg = computeTrendLineScreenSegment(line, projectPoint);
      if (seg) out.push(seg);
    }
    return out;
  }, [trendLines, projectPoint, viewportTick, chartSize]);

  const previewSegment = useMemo(() => {
    void viewportTick;
    void chartSize;
    if (!draftStart || !hoverPoint) return null;
    return computeTrendLineScreenSegment(
      {
        id: 'draft-preview',
        start: draftStart,
        end: hoverPoint,
        color: activeColor,
        createdAt: '',
      },
      projectPoint
    );
  }, [draftStart, hoverPoint, activeColor, projectPoint, viewportTick, chartSize]);

  const draftStartScreen = useMemo(() => {
    void viewportTick;
    void chartSize;
    return draftStart ? projectPoint(draftStart) : null;
  }, [draftStart, projectPoint, viewportTick, chartSize]);

  const getLocalCoords = (e: React.MouseEvent<SVGSVGElement>): { x: number; y: number } | null => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return { x, y };
  };

  const handleOverlayClick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!drawMode) return;
    const coords = getLocalCoords(e);
    if (!coords) return;
    const pt = pixelToPoint(coords.x, coords.y);
    if (!pt) return;

    if (!draftStart) {
      setDraftStart(pt);
      setHoverPoint(pt);
      setSelectedLineId(null);
    } else {
      const newLine: ChartTrendLine = {
        id: createTrendLineId(),
        start: draftStart,
        end: pt,
        color: activeColor,
        createdAt: new Date().toISOString(),
      };
      setTrendLines((prev) => [...prev, newLine]);
      setSelectedLineId(newLine.id);
      setDraftStart(null);
      setHoverPoint(null);
    }
  };

  const handleOverlayMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!drawMode || !draftStart) return;
    const coords = getLocalCoords(e);
    if (!coords) return;
    const pt = pixelToPoint(coords.x, coords.y);
    if (pt) {
      setHoverPoint(pt);
    }
  };

  const handleColorSelect = (hex: string) => {
    setActiveColor(hex);
    if (!drawMode && selectedLineId) {
      setTrendLines((prev) =>
        prev.map((l) => (l.id === selectedLineId ? { ...l, color: hex } : l))
      );
    }
  };

  const handleUndo = () => {
    if (draftStart) {
      setDraftStart(null);
      setHoverPoint(null);
      return;
    }
    setTrendLines((prev) => {
      if (prev.length === 0) return prev;
      const removed = prev[prev.length - 1];
      if (removed.id === selectedLineId) {
        setSelectedLineId(null);
      }
      return prev.slice(0, -1);
    });
  };

  const handleClearAll = () => {
    setTrendLines([]);
    setSelectedLineId(null);
    setDraftStart(null);
    setHoverPoint(null);
  };

  const handleRemoveLine = (id: string) => {
    setTrendLines((prev) => prev.filter((l) => l.id !== id));
    if (selectedLineId === id) {
      setSelectedLineId(null);
    }
  };

  const previewMetrics =
    draftStart && hoverPoint ? computeTrendLineMetrics(draftStart, hoverPoint) : null;

  return (
    <div
      data-testid="candlestick-chart-wrapper"
      data-trendline-count={trendLines.length}
      className="w-full overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#111114]"
    >
      {/* Interactive Trend Line Drawing Toolbar */}
      {enableDrawing && (
        <div
          data-testid="trendline-toolbar"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 bg-zinc-50/80 px-3 py-2 text-xs dark:border-zinc-800 dark:bg-[#0D0D10]"
        >
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="trendline-draw-toggle"
              aria-pressed={drawMode}
              onClick={() => {
                setDrawMode((prev) => {
                  const next = !prev;
                  if (!next) {
                    setDraftStart(null);
                    setHoverPoint(null);
                  }
                  return next;
                });
              }}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                drawMode
                  ? 'border-emerald-500 bg-emerald-600 text-white hover:bg-emerald-500'
                  : 'border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-[#18181B] dark:text-zinc-200 dark:hover:bg-zinc-800'
              }`}
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
              {drawMode ? 'Drawing Trend Line' : 'Draw Trend Line'}
            </button>

            {/* Color Swatches */}
            <div className="flex items-center gap-1" role="group" aria-label="Trend line colors">
              {TREND_LINE_COLORS.map((color) => {
                const isActive = activeColor === color.hex;
                return (
                  <button
                    key={color.id}
                    type="button"
                    data-testid={`trendline-color-${color.id}`}
                    aria-label={`Trend line color: ${color.name}`}
                    aria-pressed={isActive}
                    title={color.name}
                    onClick={() => handleColorSelect(color.hex)}
                    className={`flex h-5 w-5 items-center justify-center rounded-full border transition-transform ${
                      isActive
                        ? 'scale-110 border-zinc-950 ring-1 ring-zinc-950 dark:border-white dark:ring-white'
                        : 'border-transparent opacity-80 hover:opacity-100'
                    }`}
                  >
                    <span
                      className="h-3.5 w-3.5 rounded-full"
                      style={{ backgroundColor: color.hex }}
                    />
                  </button>
                );
              })}
            </div>

            {drawMode && (
              <span
                data-testid="trendline-status-hint"
                className="font-mono text-[11px] text-emerald-700 dark:text-emerald-400"
              >
                {draftStart
                  ? 'Click end point to finish (Esc to cancel)'
                  : 'Click start point on chart'}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {trendLines.length > 0 && (
              <span
                data-testid="trendline-count-label"
                className="mr-1 font-mono text-[11px] text-zinc-500 dark:text-zinc-400"
              >
                {trendLines.length} {trendLines.length === 1 ? 'line' : 'lines'}
              </span>
            )}
            <button
              type="button"
              data-testid="trendline-undo"
              onClick={handleUndo}
              disabled={trendLines.length === 0 && !draftStart}
              aria-label="Undo last trend line"
              title="Undo last trend line"
              className="inline-flex items-center gap-1 rounded-md border border-zinc-300 bg-white px-2 py-1 text-[11px] font-medium text-zinc-700 transition-colors hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-40 dark:border-zinc-700 dark:bg-[#18181B] dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              <Undo2 className="h-3 w-3" aria-hidden="true" />
              Undo
            </button>
            <button
              type="button"
              data-testid="trendline-clear"
              onClick={handleClearAll}
              disabled={trendLines.length === 0 && !draftStart}
              aria-label="Clear all trend lines"
              title="Clear all trend lines"
              className="inline-flex items-center gap-1 rounded-md border border-zinc-300 bg-white px-2 py-1 text-[11px] font-medium text-zinc-700 transition-colors hover:border-red-300 hover:bg-red-50 hover:text-red-600 disabled:cursor-not-allowed disabled:opacity-40 dark:border-zinc-700 dark:bg-[#18181B] dark:text-zinc-300 dark:hover:border-red-900 dark:hover:bg-red-950/40 dark:hover:text-red-400"
            >
              <Trash2 className="h-3 w-3" aria-hidden="true" />
              Clear
            </button>
          </div>
        </div>
      )}

      {/* Candlestick Canvas + Synchronized SVG Trend Line Overlay */}
      <div className="relative w-full" style={{ minHeight: `${height}px` }}>
        <div
          ref={containerRef}
          data-testid="candlestick-chart"
          className="w-full"
          style={{ minHeight: `${height}px` }}
        />

        {enableDrawing && (
          <svg
            data-testid="trendline-svg-overlay"
            width={chartSize.width}
            height={chartSize.height}
            onClick={handleOverlayClick}
            onMouseMove={handleOverlayMouseMove}
            className={`absolute inset-0 z-10 h-full w-full select-none ${
              drawMode ? 'pointer-events-auto cursor-crosshair' : 'pointer-events-none'
            }`}
          >
            {/* Rendered user-drawn trend lines */}
            {renderedSegments.map((seg) => {
              const isSelected = selectedLineId === seg.id;
              return (
                <g key={seg.id} data-testid="chart-trendline" data-trendline-id={seg.id}>
                  {/* Wide transparent hit target so user can select lines even outside draw mode */}
                  <line
                    x1={seg.x1}
                    y1={seg.y1}
                    x2={seg.x2}
                    y2={seg.y2}
                    stroke="transparent"
                    strokeWidth={14}
                    className={drawMode ? 'pointer-events-none' : 'pointer-events-auto cursor-pointer'}
                    onClick={(e) => {
                      if (drawMode) return;
                      e.stopPropagation();
                      setSelectedLineId((prev) => (prev === seg.id ? null : seg.id));
                    }}
                  />
                  {/* Subtle halo when selected */}
                  {isSelected && (
                    <line
                      x1={seg.x1}
                      y1={seg.y1}
                      x2={seg.x2}
                      y2={seg.y2}
                      stroke={seg.color}
                      strokeOpacity={0.28}
                      strokeWidth={7}
                      strokeLinecap="round"
                    />
                  )}
                  <line
                    x1={seg.x1}
                    y1={seg.y1}
                    x2={seg.x2}
                    y2={seg.y2}
                    stroke={seg.color}
                    strokeWidth={isSelected ? 2.5 : 2}
                    strokeLinecap="round"
                  />
                  {/* Endpoint anchor handles */}
                  <circle
                    cx={seg.x1}
                    cy={seg.y1}
                    r={isSelected ? 4.5 : 3.5}
                    fill={theme === 'dark' ? '#111114' : '#FFFFFF'}
                    stroke={seg.color}
                    strokeWidth={2}
                  />
                  <circle
                    cx={seg.x2}
                    cy={seg.y2}
                    r={isSelected ? 4.5 : 3.5}
                    fill={theme === 'dark' ? '#111114' : '#FFFFFF'}
                    stroke={seg.color}
                    strokeWidth={2}
                  />
                </g>
              );
            })}

            {/* Live draft anchor & dashed preview while placing second point */}
            {draftStartScreen && (
              <circle
                cx={draftStartScreen.x}
                cy={draftStartScreen.y}
                r={4.5}
                fill={activeColor}
                stroke={theme === 'dark' ? '#09090B' : '#FFFFFF'}
                strokeWidth={1.5}
              />
            )}
            {previewSegment && (
              <g data-testid="chart-trendline-preview">
                <line
                  x1={previewSegment.x1}
                  y1={previewSegment.y1}
                  x2={previewSegment.x2}
                  y2={previewSegment.y2}
                  stroke={previewSegment.color}
                  strokeWidth={2}
                  strokeDasharray="5 4"
                  strokeLinecap="round"
                />
                <circle
                  cx={previewSegment.x2}
                  cy={previewSegment.y2}
                  r={3.5}
                  fill={previewSegment.color}
                />
              </g>
            )}
          </svg>
        )}

        {/* Live slope readout pill during active drag/placement */}
        {enableDrawing && drawMode && draftStart && hoverPoint && previewMetrics && (
          <div className="pointer-events-none absolute left-3 top-3 z-20 rounded-md border border-zinc-200 bg-white/95 px-2.5 py-1 font-mono text-[11px] text-zinc-900 shadow-sm backdrop-blur dark:border-zinc-700 dark:bg-[#111114]/95 dark:text-zinc-100">
            {formatTrendLinePrice(draftStart.price)} → {formatTrendLinePrice(hoverPoint.price)} (
            <span
              className={
                previewMetrics.percentChange >= 0
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-red-600 dark:text-red-400'
              }
            >
              {previewMetrics.percentChange >= 0 ? '+' : ''}
              {previewMetrics.percentChange.toFixed(2)}%
            </span>
            )
          </div>
        )}
      </div>

      {/* Drawn Trend Lines Summary Strip */}
      {enableDrawing && trendLines.length > 0 && (
        <div
          data-testid="trendline-list"
          className="flex flex-wrap items-center gap-2 border-t border-zinc-200 bg-zinc-50/70 px-3 py-2 text-[11px] dark:border-zinc-800 dark:bg-[#0D0D10]"
        >
          {trendLines.map((line, index) => {
            const isSelected = selectedLineId === line.id;
            return (
              <div
                key={line.id}
                data-testid="trendline-list-item"
                className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 font-mono transition-colors ${
                  isSelected
                    ? 'border-emerald-500 bg-emerald-500/10 text-zinc-950 dark:text-zinc-50'
                    : 'border-zinc-200 bg-white text-zinc-700 dark:border-zinc-800 dark:bg-[#111114] dark:text-zinc-300'
                }`}
              >
                <button
                  type="button"
                  onClick={() => setSelectedLineId(isSelected ? null : line.id)}
                  className="inline-flex items-center gap-1.5 text-left"
                >
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: line.color }}
                    aria-hidden="true"
                  />
                  <span className="font-semibold">T{index + 1}</span>
                  <span className="tabular-nums">{formatTrendLineSummary(line)}</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleRemoveLine(line.id)}
                  aria-label={`Remove trend line ${index + 1}`}
                  className="ml-0.5 rounded p-0.5 text-zinc-400 hover:bg-zinc-200 hover:text-red-600 dark:hover:bg-zinc-800 dark:hover:text-red-400"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
