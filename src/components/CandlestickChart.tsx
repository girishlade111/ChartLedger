import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CandlestickSeries,
  ColorType,
  createChart,
  HistogramSeries,
  LineSeries,
  type IChartApi,
  type ISeriesApi,
} from 'lightweight-charts';
import {
  Activity,
  Camera,
  Check,
  FileJson,
  FileSpreadsheet,
  Layers,
  Loader2,
  MessageSquarePlus,
  Pencil,
  RefreshCw,
  Sparkles,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import type { ComputedIndicator, OhlcvCandle } from '../utils/indicators';
import { apiFetch, getAuthToken } from '../lib/api';
import {
  detectCandlestickAnomalies,
  type CandlestickAnomalyDetection,
} from '../utils/candlestickAnomalyAlerts';
import { composeHighResChartSnapshot } from '../utils/chartSnapshot';
import {
  buildRawCandlesAndIndicatorsDataset,
  buildRawCandlesExcelBytes,
  triggerExcelDownload,
  triggerJsonDownload,
} from '../utils/rawDataExport';
import {
  computeTrendLineMetrics,
  computeTrendLineScreenSegment,
  createTrendLineId,
  findNearestCandleIndex,
  formatTrendLinePrice,
  formatTrendLineSummary,
  resolveTimeFromLogicalIndex,
  TREND_LINE_COLORS,
  type ChartTrendLine,
  type TrendLinePoint,
  type TrendLineScreenSegment,
} from '../utils/trendLines';
import {
  computeNoteScreenAnchor,
  computeRsiSeries,
  createChartNoteId,
  formatChartNoteTime,
  loadChartAnnotations,
  sanitizeNoteText,
  saveChartAnnotations,
  type ChartNoteScreenAnchor,
  type ChartTextNote,
} from '../utils/chartAnnotations';
import {
  computePatternScreenGeometry,
  detectStructuralChartPatterns,
  type DetectedChartPattern,
  type PatternScreenGeometry,
} from '../utils/chartPatterns';
import {
  computeFibScreenGeometry,
  createFibRetracementId,
  DEFAULT_FIB_COLOR,
  formatFibPrice,
  formatFibSummary,
  type ChartFibRetracement,
  type FibRetracementScreenGeometry,
} from '../utils/fibonacciRetracement';

type InteractionMode = 'pan' | 'trendline' | 'fibonacci' | 'note';

const patternRecognitionCache = new Map<
  string,
  { patterns: DetectedChartPattern[]; provider: string; model: string }
>();

interface CandlestickChartProps {
  candles: OhlcvCandle[];
  theme: 'dark' | 'light';
  height?: number;
  supportLevel?: number | null;
  resistanceLevel?: number | null;
  storageKey?: string;
  enableDrawing?: boolean;
  enableRsiOverlay?: boolean;
  defaultShowRsi?: boolean;
  rsiPeriod?: number;
  enablePatternRecognition?: boolean;
  autoDetectPatterns?: boolean;
  symbol?: string;
  timeframe?: string;
  title?: string;
  analysisId?: string;
  summaryIndicators?: ComputedIndicator[];
  onSnapshotSaved?: (snapshot: { id: string; title: string; imageUrl: string }) => void;
  onOpenGallery?: () => void;
  onAnomaliesDetected?: (anomalies: CandlestickAnomalyDetection[]) => void;
}

export function CandlestickChart({
  candles,
  theme,
  height = 340,
  supportLevel,
  resistanceLevel,
  storageKey,
  enableDrawing = true,
  enableRsiOverlay = true,
  defaultShowRsi = false,
  rsiPeriod = 14,
  enablePatternRecognition = true,
  autoDetectPatterns = true,
  symbol,
  timeframe,
  title,
  analysisId,
  summaryIndicators,
  onSnapshotSaved,
  onOpenGallery,
  onAnomaliesDetected,
}: CandlestickChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const volumeSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const rsiSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const candlesRef = useRef<OhlcvCandle[]>(candles);
  candlesRef.current = candles;
  const noteInputRef = useRef<HTMLInputElement | null>(null);

  const initialAnnotations = useMemo(() => loadChartAnnotations(storageKey), [storageKey]);

  const [interactionMode, setInteractionMode] = useState<InteractionMode>('pan');
  const [showRsi, setShowRsi] = useState<boolean>(defaultShowRsi);
  const [activeColor, setActiveColor] = useState<string>(TREND_LINE_COLORS[0].hex);
  const [trendLines, setTrendLines] = useState<ChartTrendLine[]>(initialAnnotations.trendLines);
  const [notes, setNotes] = useState<ChartTextNote[]>(initialAnnotations.notes);
  const [fibRetracements, setFibRetracements] = useState<ChartFibRetracement[]>(
    initialAnnotations.fibRetracements
  );
  const [selectedLineId, setSelectedLineId] = useState<string | null>(null);
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [selectedFibId, setSelectedFibId] = useState<string | null>(null);
  const [draftStart, setDraftStart] = useState<TrendLinePoint | null>(null);
  const [hoverPoint, setHoverPoint] = useState<TrendLinePoint | null>(null);
  const [pendingNoteAnchor, setPendingNoteAnchor] = useState<{
    point: TrendLinePoint;
    x: number;
    y: number;
  } | null>(null);
  const [draftNoteText, setDraftNoteText] = useState('');
  const [chartSize, setChartSize] = useState<{ width: number; height: number }>({
    width: 640,
    height,
  });
  const [chartReadyTick, setChartReadyTick] = useState(0);
  const [viewportTick, setViewportTick] = useState(0);
  const [savingSnapshot, setSavingSnapshot] = useState(false);
  const [snapshotStatus, setSnapshotStatus] = useState<string | null>(null);
  const [snapshotSavedToGallery, setSnapshotSavedToGallery] = useState(false);
  const anomalyNotifiedRef = useRef<string>('');

  // AI-driven chart pattern recognition state
  const [detectedPatterns, setDetectedPatterns] = useState<DetectedChartPattern[]>([]);
  const [showPatterns, setShowPatterns] = useState<boolean>(true);
  const [selectedPatternId, setSelectedPatternId] = useState<string | null>(null);
  const [patternLoading, setPatternLoading] = useState<boolean>(false);
  const [patternError, setPatternError] = useState<string | null>(null);
  const [patternProviderLabel, setPatternProviderLabel] = useState<string | null>(null);
  const patternScanKeyRef = useRef<string>('');

  const drawMode = interactionMode === 'trendline';
  const fibMode = interactionMode === 'fibonacci';
  const noteMode = interactionMode === 'note';

  const rsiData = useMemo(() => computeRsiSeries(candles, rsiPeriod), [candles, rsiPeriod]);
  const rsiAvailable = rsiData.points.length > 0;
  const activeHeight = showRsi && rsiAvailable ? Math.max(height, 390) : height;

  // Reload saved trend lines + text notes + Fibonacci retracements when storageKey changes
  useEffect(() => {
    const loaded = loadChartAnnotations(storageKey);
    setTrendLines(loaded.trendLines);
    setNotes(loaded.notes);
    setFibRetracements(loaded.fibRetracements);
    setSelectedLineId(null);
    setSelectedNoteId(null);
    setSelectedFibId(null);
    setDraftStart(null);
    setHoverPoint(null);
    setPendingNoteAnchor(null);
    setDraftNoteText('');
  }, [storageKey]);

  // Persist trend lines, notes, and Fibonacci retracements together whenever any changes
  useEffect(() => {
    saveChartAnnotations(storageKey, trendLines, notes, fibRetracements);
  }, [storageKey, trendLines, notes, fibRetracements]);

  // Monitor rendered candlestick data for price spikes or volatility drops
  useEffect(() => {
    if (!onAnomaliesDetected || candles.length < 2) return;
    const key = `${symbol || 'CHART'}:${timeframe || '4H'}:${candles[candles.length - 1]?.time}`;
    if (anomalyNotifiedRef.current === key) return;
    const detected = detectCandlestickAnomalies({
      symbol: symbol || 'CHART',
      timeframe: timeframe || '4H',
      candles,
    });
    if (detected.length > 0) {
      anomalyNotifiedRef.current = key;
      onAnomaliesDetected(detected);
    }
  }, [candles, symbol, timeframe, onAnomaliesDetected]);

  // AI-driven chart pattern recognition scanner (auto-runs once per chart dataset)
  const runPatternDetection = useCallback(
    async (options?: { force?: boolean; mode?: 'ai' | 'structural' }) => {
      if (!enablePatternRecognition || candles.length < 20) return;
      const mode = options?.mode ?? 'ai';
      const firstTs = candles[0]?.time ?? 0;
      const lastTs = candles[candles.length - 1]?.time ?? 0;
      const cacheKey = `${symbol || 'CHART'}:${timeframe || '4H'}:${firstTs}:${lastTs}:${candles.length}:${mode}`;

      if (!options?.force) {
        const cached = patternRecognitionCache.get(cacheKey);
        if (cached) {
          setDetectedPatterns(cached.patterns);
          setPatternProviderLabel(
            cached.provider === 'gemini'
              ? `Gemini AI (${cached.model})`
              : 'Geometric Structural Engine'
          );
          setSelectedPatternId((prev) =>
            prev && cached.patterns.some((p) => p.id === prev)
              ? prev
              : cached.patterns[0]?.id ?? null
          );
          setPatternError(null);
          return;
        }
      }

      const token = getAuthToken();
      if (!token) {
        // Unauthenticated public demo preview uses transparent local structural preview
        const localPatterns = detectStructuralChartPatterns(candles, 3);
        setDetectedPatterns(localPatterns);
        setSelectedPatternId(localPatterns[0]?.id ?? null);
        setPatternProviderLabel('Demo Structural Preview');
        setPatternError(null);
        return;
      }

      setPatternLoading(true);
      setPatternError(null);
      try {
        const res = await apiFetch<{
          patterns: DetectedChartPattern[];
          provider: string;
          model: string;
        }>('/api/patterns/detect', {
          method: 'POST',
          body: JSON.stringify({
            symbol: symbol || 'CHART',
            timeframe: timeframe || '4H',
            candles: candles.slice(-240),
            mode,
          }),
        });
        const nextPatterns = Array.isArray(res.patterns) ? res.patterns : [];
        patternRecognitionCache.set(cacheKey, {
          patterns: nextPatterns,
          provider: res.provider,
          model: res.model,
        });
        setDetectedPatterns(nextPatterns);
        setSelectedPatternId(nextPatterns[0]?.id ?? null);
        setPatternProviderLabel(
          res.provider === 'gemini'
            ? `Gemini AI (${res.model})`
            : 'Geometric Structural Engine'
        );
      } catch (err: any) {
        setPatternError(err?.message || 'AI pattern recognition failed. Please retry.');
      } finally {
        setPatternLoading(false);
      }
    },
    [candles, enablePatternRecognition, symbol, timeframe]
  );

  useEffect(() => {
    if (!enablePatternRecognition || !autoDetectPatterns || candles.length < 20) return;
    const firstTs = candles[0]?.time ?? 0;
    const lastTs = candles[candles.length - 1]?.time ?? 0;
    const key = `${symbol || 'CHART'}:${timeframe || '4H'}:${firstTs}:${lastTs}:${candles.length}`;
    if (patternScanKeyRef.current === key) return;
    patternScanKeyRef.current = key;
    void runPatternDetection({ mode: 'ai' });
  }, [candles, enablePatternRecognition, autoDetectPatterns, symbol, timeframe, runPatternDetection]);

  // Auto-focus inline note composer input when placed
  useEffect(() => {
    if (pendingNoteAnchor) {
      const raf = window.requestAnimationFrame(() => {
        noteInputRef.current?.focus();
      });
      return () => window.cancelAnimationFrame(raf);
    }
  }, [pendingNoteAnchor]);

  // Mount lightweight-charts instance
  useEffect(() => {
    const el = containerRef.current;
    if (!el || candles.length === 0) return;

    const isDark = theme === 'dark';
    const initialWidth = el.clientWidth || 640;
    setChartSize({ width: initialWidth, height: activeHeight });

    const chart = createChart(el, {
      height: activeHeight,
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
    volumeSeriesRef.current = volumeSeries;
    rsiSeriesRef.current = null;
    setChartReadyTick((t) => t + 1);

    const triggerOverlaySync = () => {
      setViewportTick((t) => t + 1);
    };

    chart.timeScale().subscribeVisibleLogicalRangeChange(triggerOverlaySync);
    chart.timeScale().subscribeVisibleTimeRangeChange(triggerOverlaySync);

    const rafId = window.requestAnimationFrame(triggerOverlaySync);

    const observer = new ResizeObserver(() => {
      if (el.clientWidth > 0) {
        chart.applyOptions({ width: el.clientWidth });
        setChartSize((prev) => ({ width: el.clientWidth, height: prev.height }));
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
      volumeSeriesRef.current = null;
      rsiSeriesRef.current = null;
      chart.remove();
    };
  }, [candles, theme, height, supportLevel, resistanceLevel]);

  // Dynamically toggle RSI(14) LineSeries overlay & scale margins without losing zoom/pan state
  useEffect(() => {
    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    const volumeSeries = volumeSeriesRef.current;
    if (!chart || !candleSeries || !volumeSeries) return;

    const targetHeight = showRsi && rsiAvailable ? Math.max(height, 390) : height;
    chart.applyOptions({ height: targetHeight });
    setChartSize((prev) => ({ ...prev, height: targetHeight }));

    // Remove existing RSI series before updating
    if (rsiSeriesRef.current) {
      try {
        chart.removeSeries(rsiSeriesRef.current);
      } catch {
        // Ignore if already removed
      }
      rsiSeriesRef.current = null;
    }

    if (enableRsiOverlay && showRsi && rsiAvailable) {
      // Reserve lower ~24% of chart height cleanly for the RSI(14) oscillator pane
      candleSeries.priceScale().applyOptions({
        scaleMargins: { top: 0.06, bottom: 0.34 },
      });
      volumeSeries.priceScale().applyOptions({
        scaleMargins: { top: 0.67, bottom: 0.25 },
      });

      const rsiSeries = chart.addSeries(LineSeries, {
        color: '#A855F7',
        lineWidth: 2,
        priceScaleId: 'rsi',
        lastValueVisible: true,
        priceLineVisible: false,
        crosshairMarkerRadius: 3.5,
        priceFormat: {
          type: 'price',
          precision: 2,
          minMove: 0.01,
        },
        autoscaleInfoProvider: () => ({
          priceRange: { minValue: 0, maxValue: 100 },
        }),
      });

      chart.priceScale('rsi').applyOptions({
        visible: false,
        scaleMargins: { top: 0.77, bottom: 0.03 },
      });

      rsiSeries.setData(
        rsiData.points.map((pt) => ({
          time: pt.time as any,
          value: pt.value,
        }))
      );

      rsiSeries.createPriceLine({
        price: 70,
        color: 'rgba(239, 68, 68, 0.55)',
        lineWidth: 1,
        lineStyle: 2,
        axisLabelVisible: false,
        title: '70',
      });
      rsiSeries.createPriceLine({
        price: 30,
        color: 'rgba(34, 197, 94, 0.55)',
        lineWidth: 1,
        lineStyle: 2,
        axisLabelVisible: false,
        title: '30',
      });

      rsiSeriesRef.current = rsiSeries;
    } else {
      candleSeries.priceScale().applyOptions({
        scaleMargins: { top: 0.08, bottom: 0.2 },
      });
      volumeSeries.priceScale().applyOptions({
        scaleMargins: { top: 0.82, bottom: 0 },
      });
    }

    const rafId = window.requestAnimationFrame(() => {
      setViewportTick((t) => t + 1);
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [enableRsiOverlay, showRsi, rsiAvailable, rsiData, height, chartReadyTick]);

  // Keyboard shortcuts: Escape cancels draft/mode, Delete/Backspace deletes selected annotation
  useEffect(() => {
    if (!enableDrawing) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.key === 'Escape') {
        if (pendingNoteAnchor) {
          setPendingNoteAnchor(null);
          setDraftNoteText('');
        } else if (draftStart) {
          setDraftStart(null);
          setHoverPoint(null);
        } else if (interactionMode !== 'pan') {
          setInteractionMode('pan');
        } else if (selectedLineId || selectedNoteId || selectedFibId) {
          setSelectedLineId(null);
          setSelectedNoteId(null);
          setSelectedFibId(null);
        }
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedLineId) {
          e.preventDefault();
          setTrendLines((prev) => prev.filter((l) => l.id !== selectedLineId));
          setSelectedLineId(null);
        } else if (selectedNoteId) {
          e.preventDefault();
          setNotes((prev) => prev.filter((n) => n.id !== selectedNoteId));
          setSelectedNoteId(null);
        } else if (selectedFibId) {
          e.preventDefault();
          setFibRetracements((prev) => prev.filter((f) => f.id !== selectedFibId));
          setSelectedFibId(null);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    enableDrawing,
    pendingNoteAnchor,
    draftStart,
    interactionMode,
    selectedLineId,
    selectedNoteId,
    selectedFibId,
  ]);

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

  const renderedNotes = useMemo<ChartNoteScreenAnchor[]>(() => {
    void viewportTick;
    void chartSize;
    const out: ChartNoteScreenAnchor[] = [];
    for (const note of notes) {
      const anchor = computeNoteScreenAnchor(note, projectPoint);
      if (anchor) out.push(anchor);
    }
    return out;
  }, [notes, projectPoint, viewportTick, chartSize]);

  const renderedPatterns = useMemo<PatternScreenGeometry[]>(() => {
    void viewportTick;
    void chartSize;
    void chartReadyTick;
    if (!enablePatternRecognition || !showPatterns || detectedPatterns.length === 0) return [];
    const chart = chartRef.current;
    const series = candleSeriesRef.current;
    if (!chart || !series) return [];

    const timeToX = (t: number): number | null => {
      let x = chart.timeScale().timeToCoordinate(t as any);
      if (x === null || !Number.isFinite(x)) {
        const idx = findNearestCandleIndex(candlesRef.current, t);
        if (idx >= 0) {
          x = chart.timeScale().logicalToCoordinate(idx as any);
        }
      }
      return x !== null && Number.isFinite(x) ? Number(x) : null;
    };
    const priceToY = (p: number): number | null => {
      const y = series.priceToCoordinate(p);
      return y !== null && Number.isFinite(y) ? Number(y) : null;
    };

    const out: PatternScreenGeometry[] = [];
    for (const pat of detectedPatterns) {
      const geom = computePatternScreenGeometry(
        pat,
        timeToX,
        priceToY,
        chartSize.width,
        chartSize.height
      );
      if (geom) out.push(geom);
    }
    return out;
  }, [
    detectedPatterns,
    enablePatternRecognition,
    showPatterns,
    viewportTick,
    chartSize,
    chartReadyTick,
  ]);

  const priceToScreenY = useCallback((price: number): number | null => {
    const series = candleSeriesRef.current;
    if (!series) return null;
    const y = series.priceToCoordinate(price);
    return y !== null && Number.isFinite(y) ? Number(y) : null;
  }, []);

  const renderedFibs = useMemo<FibRetracementScreenGeometry[]>(() => {
    void viewportTick;
    void chartSize;
    void chartReadyTick;
    if (fibRetracements.length === 0) return [];
    const out: FibRetracementScreenGeometry[] = [];
    for (const fib of fibRetracements) {
      const geom = computeFibScreenGeometry(
        fib,
        projectPoint,
        priceToScreenY,
        chartSize.width,
        chartSize.height
      );
      if (geom) out.push(geom);
    }
    return out;
  }, [fibRetracements, projectPoint, priceToScreenY, viewportTick, chartSize, chartReadyTick]);

  const previewSegment = useMemo(() => {
    void viewportTick;
    void chartSize;
    if (!drawMode || !draftStart || !hoverPoint) return null;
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
  }, [drawMode, draftStart, hoverPoint, activeColor, projectPoint, viewportTick, chartSize]);

  const previewFib = useMemo<FibRetracementScreenGeometry | null>(() => {
    void viewportTick;
    void chartSize;
    if (!fibMode || !draftStart || !hoverPoint) return null;
    return computeFibScreenGeometry(
      {
        id: 'draft-fib-preview',
        start: draftStart,
        end: hoverPoint,
        color: activeColor || DEFAULT_FIB_COLOR,
        createdAt: '',
      },
      projectPoint,
      priceToScreenY,
      chartSize.width,
      chartSize.height
    );
  }, [fibMode, draftStart, hoverPoint, activeColor, projectPoint, priceToScreenY, viewportTick, chartSize]);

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
    if (interactionMode === 'pan') return;
    const coords = getLocalCoords(e);
    if (!coords) return;
    const pt = pixelToPoint(coords.x, coords.y);
    if (!pt) return;

    if (drawMode) {
      if (!draftStart) {
        setDraftStart(pt);
        setHoverPoint(pt);
        setSelectedLineId(null);
        setSelectedNoteId(null);
        setSelectedFibId(null);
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
        setSelectedNoteId(null);
        setSelectedFibId(null);
        setDraftStart(null);
        setHoverPoint(null);
      }
      return;
    }

    if (fibMode) {
      if (!draftStart) {
        setDraftStart(pt);
        setHoverPoint(pt);
        setSelectedLineId(null);
        setSelectedNoteId(null);
        setSelectedFibId(null);
      } else {
        const newFib: ChartFibRetracement = {
          id: createFibRetracementId(),
          start: draftStart,
          end: pt,
          color: activeColor || DEFAULT_FIB_COLOR,
          createdAt: new Date().toISOString(),
        };
        setFibRetracements((prev) => [...prev, newFib]);
        setSelectedFibId(newFib.id);
        setSelectedLineId(null);
        setSelectedNoteId(null);
        setDraftStart(null);
        setHoverPoint(null);
      }
      return;
    }

    if (noteMode) {
      setSelectedLineId(null);
      setSelectedNoteId(null);
      setSelectedFibId(null);
      setPendingNoteAnchor({ point: pt, x: coords.x, y: coords.y });
      setDraftNoteText('');
    }
  };

  const handleOverlayMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if ((!drawMode && !fibMode) || !draftStart) return;
    const coords = getLocalCoords(e);
    if (!coords) return;
    const pt = pixelToPoint(coords.x, coords.y);
    if (pt) {
      setHoverPoint(pt);
    }
  };

  const handleSaveNote = (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingNoteAnchor) return;
    const cleaned = sanitizeNoteText(draftNoteText);
    if (!cleaned) return;

    const newNote: ChartTextNote = {
      id: createChartNoteId(),
      time: pendingNoteAnchor.point.time,
      price: pendingNoteAnchor.point.price,
      text: cleaned,
      color: activeColor,
      createdAt: new Date().toISOString(),
    };

    setNotes((prev) => [...prev, newNote]);
    setSelectedNoteId(newNote.id);
    setSelectedLineId(null);
    setSelectedFibId(null);
    setPendingNoteAnchor(null);
    setDraftNoteText('');
    setInteractionMode('pan');
  };

  const handleToggleMode = (target: 'trendline' | 'fibonacci' | 'note') => {
    setDraftStart(null);
    setHoverPoint(null);
    setPendingNoteAnchor(null);
    setDraftNoteText('');
    setInteractionMode((prev) => (prev === target ? 'pan' : target));
  };

  const handleColorSelect = (hex: string) => {
    setActiveColor(hex);
    if (interactionMode === 'pan') {
      if (selectedLineId) {
        setTrendLines((prev) =>
          prev.map((l) => (l.id === selectedLineId ? { ...l, color: hex } : l))
        );
      } else if (selectedNoteId) {
        setNotes((prev) =>
          prev.map((n) => (n.id === selectedNoteId ? { ...n, color: hex } : n))
        );
      } else if (selectedFibId) {
        setFibRetracements((prev) =>
          prev.map((f) => (f.id === selectedFibId ? { ...f, color: hex } : f))
        );
      }
    }
  };

  const handleUndo = () => {
    if (pendingNoteAnchor) {
      setPendingNoteAnchor(null);
      setDraftNoteText('');
      return;
    }
    if (draftStart) {
      setDraftStart(null);
      setHoverPoint(null);
      return;
    }

    const candidates: Array<{ kind: 'line' | 'note' | 'fib'; id: string; createdAt: string }> = [];
    const lastLine = trendLines[trendLines.length - 1];
    const lastNote = notes[notes.length - 1];
    const lastFib = fibRetracements[fibRetracements.length - 1];
    if (lastLine) candidates.push({ kind: 'line', id: lastLine.id, createdAt: lastLine.createdAt || '' });
    if (lastNote) candidates.push({ kind: 'note', id: lastNote.id, createdAt: lastNote.createdAt || '' });
    if (lastFib) candidates.push({ kind: 'fib', id: lastFib.id, createdAt: lastFib.createdAt || '' });

    if (candidates.length === 0) return;
    candidates.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const latest = candidates[0];

    if (latest.kind === 'fib') {
      setFibRetracements((prev) => prev.slice(0, -1));
      if (selectedFibId === latest.id) setSelectedFibId(null);
    } else if (latest.kind === 'note') {
      setNotes((prev) => prev.slice(0, -1));
      if (selectedNoteId === latest.id) setSelectedNoteId(null);
    } else {
      setTrendLines((prev) => prev.slice(0, -1));
      if (selectedLineId === latest.id) setSelectedLineId(null);
    }
  };

  const handleClearAll = () => {
    setTrendLines([]);
    setNotes([]);
    setFibRetracements([]);
    setSelectedLineId(null);
    setSelectedNoteId(null);
    setSelectedFibId(null);
    setDraftStart(null);
    setHoverPoint(null);
    setPendingNoteAnchor(null);
    setDraftNoteText('');
  };

  const handleRemoveLine = (id: string) => {
    setTrendLines((prev) => prev.filter((l) => l.id !== id));
    if (selectedLineId === id) {
      setSelectedLineId(null);
    }
  };

  const handleRemoveNote = (id: string) => {
    setNotes((prev) => prev.filter((n) => n.id !== id));
    if (selectedNoteId === id) {
      setSelectedNoteId(null);
    }
  };

  const handleRemoveFib = (id: string) => {
    setFibRetracements((prev) => prev.filter((f) => f.id !== id));
    if (selectedFibId === id) {
      setSelectedFibId(null);
    }
  };

  const handleCaptureSnapshot = async () => {
    const chart = chartRef.current;
    if (!chart || savingSnapshot) return;

    setSavingSnapshot(true);
    setSnapshotStatus(null);
    setSnapshotSavedToGallery(false);

    try {
      const baseCanvas = chart.takeScreenshot();
      const composed = composeHighResChartSnapshot({
        chartCanvas: baseCanvas,
        displayWidth: chartSize.width,
        displayHeight: chartSize.height,
        theme,
        title,
        symbol,
        timeframe,
        trendLines: renderedSegments,
        notes: renderedNotes,
        fibRetracements: renderedFibs,
        patterns: renderedPatterns,
        rsiInfo: {
          enabled: showRsi && rsiAvailable,
          period: rsiPeriod,
          latestValue: rsiData.latestValue,
          zone: rsiData.zone,
        },
      });

      const token = getAuthToken();
      if (token) {
        const res = await apiFetch<{
          snapshot: { id: string; title: string; imageUrl: string };
        }>('/api/snapshots', {
          method: 'POST',
          body: JSON.stringify({
            title:
              title ||
              `${(symbol || 'CHART').toUpperCase()} (${(timeframe || '4H').toUpperCase()}) Snapshot`,
            symbol: symbol || 'CHART',
            timeframe: timeframe || '4H',
            analysisId: analysisId || null,
            imageBase64: composed.dataUrl,
            trendLinesCount: trendLines.length,
            notesCount: notes.length,
            rsiEnabled: showRsi && rsiAvailable,
            annotations: {
              trendLines,
              notes,
              fibRetracements,
            },
          }),
        });
        setSnapshotSavedToGallery(true);
        setSnapshotStatus('Saved to Gallery');
        onSnapshotSaved?.(res.snapshot);
      } else {
        // Fallback for unauthenticated public demo: download high-res PNG locally
        const link = document.createElement('a');
        link.href = composed.dataUrl;
        const safeSym = (symbol || 'chart').replace(/[^a-zA-Z0-9_-]+/g, '_').toLowerCase();
        link.download = `chartledger-snapshot-${safeSym}-${new Date().toISOString().slice(0, 10)}.png`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setSnapshotStatus('PNG Downloaded');
      }
      setTimeout(() => {
        setSnapshotStatus(null);
        setSnapshotSavedToGallery(false);
      }, 4000);
    } catch (err) {
      console.error('Chart snapshot error:', err);
      setSnapshotStatus('Snapshot failed');
      setTimeout(() => setSnapshotStatus(null), 3500);
    } finally {
      setSavingSnapshot(false);
    }
  };

  const handleExportRawJson = () => {
    if (candles.length === 0) return;
    const dataset = buildRawCandlesAndIndicatorsDataset({
      candles,
      symbol,
      timeframe,
      title,
      summaryIndicators,
    });
    const safeSym = dataset.symbol.replace(/[^a-zA-Z0-9_-]+/g, '_').toLowerCase();
    const dateStamp = new Date().toISOString().slice(0, 10);
    triggerJsonDownload(
      {
        ...dataset,
        annotations: {
          trendLines,
          notes,
          fibRetracements,
          rsiOverlayEnabled: showRsi && rsiAvailable,
        },
      },
      `chartledger-raw-${safeSym}-${dataset.timeframe.toLowerCase()}-${dateStamp}.json`
    );
  };

  const handleExportRawExcel = () => {
    if (candles.length === 0) return;
    const dataset = buildRawCandlesAndIndicatorsDataset({
      candles,
      symbol,
      timeframe,
      title,
      summaryIndicators,
    });
    const safeSym = dataset.symbol.replace(/[^a-zA-Z0-9_-]+/g, '_').toLowerCase();
    const dateStamp = new Date().toISOString().slice(0, 10);
    const bytes = buildRawCandlesExcelBytes(dataset);
    triggerExcelDownload(
      bytes,
      `chartledger-raw-${safeSym}-${dataset.timeframe.toLowerCase()}-${dateStamp}.xlsx`
    );
  };

  const previewMetrics =
    draftStart && hoverPoint ? computeTrendLineMetrics(draftStart, hoverPoint) : null;

  const totalAnnotations = trendLines.length + notes.length + fibRetracements.length;
  const countParts: string[] = [];
  if (trendLines.length > 0) {
    countParts.push(`${trendLines.length} ${trendLines.length === 1 ? 'line' : 'lines'}`);
  }
  if (fibRetracements.length > 0) {
    countParts.push(`${fibRetracements.length} Fib`);
  }
  if (notes.length > 0) {
    countParts.push(`${notes.length} ${notes.length === 1 ? 'note' : 'notes'}`);
  }

  const showToolbar = enableDrawing || enableRsiOverlay || enablePatternRecognition;
  const activeSelectedPattern =
    detectedPatterns.find((p) => p.id === selectedPatternId) ?? detectedPatterns[0] ?? null;

  // Clamp note composer popover safely inside the chart bounds
  const composerLeft = pendingNoteAnchor
    ? Math.max(12, Math.min(pendingNoteAnchor.x - 120, Math.max(12, chartSize.width - 276)))
    : 12;
  const composerTop = pendingNoteAnchor
    ? Math.max(12, Math.min(pendingNoteAnchor.y + 14, Math.max(12, chartSize.height - 134)))
    : 12;

  return (
    <div
      data-testid="candlestick-chart-wrapper"
      data-trendline-count={trendLines.length}
      data-fib-count={fibRetracements.length}
      data-note-count={notes.length}
      data-rsi-enabled={showRsi && rsiAvailable ? 'true' : 'false'}
      data-pattern-count={detectedPatterns.length}
      data-patterns-visible={showPatterns ? 'true' : 'false'}
      className="w-full overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#111114]"
    >
      {/* Interactive Technical Analysis Toolbar */}
      {showToolbar && (
        <div
          data-testid="trendline-toolbar"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 bg-zinc-50/80 px-3 py-2 text-xs dark:border-zinc-800 dark:bg-[#0D0D10]"
        >
          <div className="flex flex-wrap items-center gap-2">
            {enableDrawing && (
              <>
                <button
                  type="button"
                  data-testid="trendline-draw-toggle"
                  aria-pressed={drawMode}
                  onClick={() => handleToggleMode('trendline')}
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                    drawMode
                      ? 'border-emerald-500 bg-emerald-600 text-white hover:bg-emerald-500'
                      : 'border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-[#18181B] dark:text-zinc-200 dark:hover:bg-zinc-800'
                  }`}
                >
                  <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                  {drawMode ? 'Drawing Line' : 'Draw Trend Line'}
                </button>

                <button
                  type="button"
                  data-testid="fib-draw-toggle"
                  aria-pressed={fibMode}
                  onClick={() => handleToggleMode('fibonacci')}
                  title="Select two swing points to project Fibonacci retracement support and resistance levels"
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                    fibMode
                      ? 'border-amber-500 bg-amber-600 text-white hover:bg-amber-500'
                      : 'border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-[#18181B] dark:text-zinc-200 dark:hover:bg-zinc-800'
                  }`}
                >
                  <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                  {fibMode ? 'Drawing Fib' : 'Fib Retracement'}
                </button>

                <button
                  type="button"
                  data-testid="note-mode-toggle"
                  aria-pressed={noteMode}
                  onClick={() => handleToggleMode('note')}
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                    noteMode
                      ? 'border-emerald-500 bg-emerald-600 text-white hover:bg-emerald-500'
                      : 'border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-[#18181B] dark:text-zinc-200 dark:hover:bg-zinc-800'
                  }`}
                >
                  <MessageSquarePlus className="h-3.5 w-3.5" aria-hidden="true" />
                  {noteMode ? 'Placing Note' : 'Add Note'}
                </button>
              </>
            )}

            {enableRsiOverlay && (
              <button
                type="button"
                data-testid="rsi-overlay-toggle"
                aria-pressed={showRsi && rsiAvailable}
                disabled={!rsiAvailable}
                title={
                  rsiAvailable
                    ? `Toggle Relative Strength Index (${rsiPeriod}) overlay`
                    : `Requires at least ${rsiPeriod + 1} candles for RSI(${rsiPeriod})`
                }
                onClick={() => setShowRsi((prev) => !prev)}
                className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                  showRsi && rsiAvailable
                    ? 'border-purple-500 bg-purple-600 text-white hover:bg-purple-500'
                    : 'border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-[#18181B] dark:text-zinc-200 dark:hover:bg-zinc-800'
                }`}
              >
                <Activity className="h-3.5 w-3.5" aria-hidden="true" />
                RSI ({rsiPeriod})
              </button>
            )}

            {enablePatternRecognition && candles.length >= 20 && (
              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  data-testid="ai-pattern-toggle"
                  aria-pressed={showPatterns}
                  onClick={() => {
                    if (!showPatterns && detectedPatterns.length === 0 && !patternLoading) {
                      setShowPatterns(true);
                      void runPatternDetection({ force: true, mode: 'ai' });
                    } else {
                      setShowPatterns((prev) => !prev);
                    }
                  }}
                  title="Toggle AI-driven chart pattern highlights (Head and Shoulders, Double Bottoms, Triangles)"
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                    showPatterns && detectedPatterns.length > 0
                      ? 'border-amber-500/70 bg-amber-500/15 text-amber-800 hover:bg-amber-500/25 dark:border-amber-500/60 dark:bg-amber-500/15 dark:text-amber-300'
                      : 'border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-[#18181B] dark:text-zinc-200 dark:hover:bg-zinc-800'
                  }`}
                >
                  {patternLoading ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-500" aria-hidden="true" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5 text-amber-500" aria-hidden="true" />
                  )}
                  <span>
                    {patternLoading
                      ? 'Scanning AI Patterns...'
                      : detectedPatterns.length > 0
                        ? `AI Patterns (${detectedPatterns.length})`
                        : 'AI Patterns'}
                  </span>
                </button>
                <button
                  type="button"
                  data-testid="ai-pattern-rescan-btn"
                  disabled={patternLoading}
                  onClick={() => {
                    setShowPatterns(true);
                    void runPatternDetection({ force: true, mode: 'ai' });
                  }}
                  aria-label="Re-scan chart with AI pattern recognition"
                  title="Re-scan candlestick chart with Gemini AI pattern recognition"
                  className="inline-flex items-center justify-center rounded-md border border-zinc-300 bg-white p-1 text-zinc-600 transition-colors hover:border-amber-500 hover:text-amber-600 disabled:opacity-40 dark:border-zinc-700 dark:bg-[#18181B] dark:text-zinc-400 dark:hover:border-amber-500 dark:hover:text-amber-400"
                >
                  <RefreshCw
                    className={`h-3 w-3 ${patternLoading ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                </button>
              </div>
            )}

            {/* Color Swatches */}
            {enableDrawing && (
              <div className="flex items-center gap-1" role="group" aria-label="Annotation colors">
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
            )}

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
            {fibMode && (
              <span
                data-testid="fib-status-hint"
                className="font-mono text-[11px] text-amber-700 dark:text-amber-400"
              >
                {draftStart
                  ? 'Click second swing extreme to project Fib levels (Esc to cancel)'
                  : 'Click swing low or swing high anchor point'}
              </span>
            )}
            {noteMode && (
              <span
                data-testid="note-status-hint"
                className="font-mono text-[11px] text-emerald-700 dark:text-emerald-400"
              >
                Click chart at target time to place note (Esc to cancel)
              </span>
            )}
          </div>

            {enableDrawing && (
            <div className="flex flex-wrap items-center gap-1.5">
              {countParts.length > 0 && (
                <span
                  data-testid="trendline-count-label"
                  className="mr-1 font-mono text-[11px] text-zinc-500 dark:text-zinc-400"
                >
                  {countParts.join(' · ')}
                </span>
              )}
              <button
                type="button"
                data-testid="chart-export-json-btn"
                onClick={handleExportRawJson}
                disabled={candles.length === 0}
                aria-label="Export raw candlestick and indicator data as JSON"
                title="Download raw OHLCV candlesticks and calculated indicator series as JSON"
                className="inline-flex items-center gap-1 rounded-md border border-zinc-300 bg-white px-2 py-1 text-[11px] font-medium text-zinc-700 transition-colors hover:border-emerald-500 hover:text-emerald-600 disabled:cursor-not-allowed disabled:opacity-40 dark:border-zinc-700 dark:bg-[#18181B] dark:text-zinc-200 dark:hover:border-emerald-500 dark:hover:text-emerald-400"
              >
                <FileJson className="h-3 w-3" aria-hidden="true" />
                JSON
              </button>
              <button
                type="button"
                data-testid="chart-export-xlsx-btn"
                onClick={handleExportRawExcel}
                disabled={candles.length === 0}
                aria-label="Export raw candlestick and indicator data as Excel"
                title="Download multi-sheet Excel (.xlsx) workbook with raw OHLCV candles and indicators"
                className="inline-flex items-center gap-1 rounded-md border border-zinc-300 bg-white px-2 py-1 text-[11px] font-medium text-zinc-700 transition-colors hover:border-emerald-500 hover:text-emerald-600 disabled:cursor-not-allowed disabled:opacity-40 dark:border-zinc-700 dark:bg-[#18181B] dark:text-zinc-200 dark:hover:border-emerald-500 dark:hover:text-emerald-400"
              >
                <FileSpreadsheet className="h-3 w-3" aria-hidden="true" />
                Excel
              </button>
              <button
                type="button"
                data-testid="chart-snapshot-btn"
                onClick={() => void handleCaptureSnapshot()}
                disabled={savingSnapshot || candles.length === 0}
                aria-label="Capture high-resolution chart snapshot"
                title="Capture high-resolution PNG snapshot including trend lines, notes, and RSI"
                className="inline-flex items-center gap-1 rounded-md border border-zinc-300 bg-white px-2 py-1 text-[11px] font-medium text-zinc-700 transition-colors hover:border-emerald-500 hover:text-emerald-600 disabled:cursor-not-allowed disabled:opacity-40 dark:border-zinc-700 dark:bg-[#18181B] dark:text-zinc-200 dark:hover:border-emerald-500 dark:hover:text-emerald-400"
              >
                {snapshotStatus && snapshotStatus !== 'Snapshot failed' ? (
                  <Check className="h-3 w-3 text-emerald-500" aria-hidden="true" />
                ) : (
                  <Camera className="h-3 w-3" aria-hidden="true" />
                )}
                {savingSnapshot ? 'Capturing...' : snapshotStatus || 'Snapshot'}
              </button>
              {snapshotSavedToGallery && onOpenGallery && (
                <button
                  type="button"
                  data-testid="chart-snapshot-view-gallery"
                  onClick={onOpenGallery}
                  className="rounded-md px-1.5 py-1 text-[11px] font-medium text-emerald-600 hover:underline dark:text-emerald-400"
                >
                  View Gallery →
                </button>
              )}
              <button
                type="button"
                data-testid="trendline-undo"
                onClick={handleUndo}
                disabled={totalAnnotations === 0 && !draftStart && !pendingNoteAnchor}
                aria-label="Undo last chart annotation"
                title="Undo last chart annotation"
                className="inline-flex items-center gap-1 rounded-md border border-zinc-300 bg-white px-2 py-1 text-[11px] font-medium text-zinc-700 transition-colors hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-40 dark:border-zinc-700 dark:bg-[#18181B] dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                <Undo2 className="h-3 w-3" aria-hidden="true" />
                Undo
              </button>
              <button
                type="button"
                data-testid="trendline-clear"
                onClick={handleClearAll}
                disabled={totalAnnotations === 0 && !draftStart && !pendingNoteAnchor}
                aria-label="Clear all chart annotations"
                title="Clear all chart annotations"
                className="inline-flex items-center gap-1 rounded-md border border-zinc-300 bg-white px-2 py-1 text-[11px] font-medium text-zinc-700 transition-colors hover:border-red-300 hover:bg-red-50 hover:text-red-600 disabled:cursor-not-allowed disabled:opacity-40 dark:border-zinc-700 dark:bg-[#18181B] dark:text-zinc-300 dark:hover:border-red-900 dark:hover:bg-red-950/40 dark:hover:text-red-400"
              >
                <Trash2 className="h-3 w-3" aria-hidden="true" />
                Clear
              </button>
            </div>
          )}
        </div>
      )}

      {/* Candlestick Canvas + Synchronized SVG & HTML Annotation Overlays */}
      <div className="relative w-full" style={{ minHeight: `${activeHeight}px` }}>
        <div
          ref={containerRef}
          data-testid="candlestick-chart"
          className="w-full"
          style={{ minHeight: `${activeHeight}px` }}
        />

        {/* RSI(14) Lower-Pane Legend Badge */}
        {enableRsiOverlay && showRsi && rsiAvailable && (
          <div
            data-testid="rsi-overlay-badge"
            className="pointer-events-none absolute bottom-7 left-3 z-10 inline-flex items-center gap-2 rounded border border-purple-500/30 bg-white/90 px-2 py-0.5 font-mono text-[10px] text-zinc-800 backdrop-blur dark:bg-[#111114]/90 dark:text-zinc-200"
          >
            <span className="h-2 w-2 rounded-full bg-purple-500" aria-hidden="true" />
            <span className="font-semibold text-purple-600 dark:text-purple-400">
              RSI({rsiPeriod})
            </span>
            {rsiData.latestValue !== null && (
              <span className="tabular-nums font-medium">{rsiData.latestValue.toFixed(2)}</span>
            )}
            {rsiData.zone && (
              <span
                className={
                  rsiData.zone === 'overbought'
                    ? 'text-red-600 dark:text-red-400'
                    : rsiData.zone === 'oversold'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-zinc-500 dark:text-zinc-400'
                }
              >
                · {rsiData.zone}
              </span>
            )}
            <span className="text-zinc-400">70/30</span>
          </div>
        )}

        {(enableDrawing || (enablePatternRecognition && renderedPatterns.length > 0)) && (
          <svg
            data-testid="trendline-svg-overlay"
            width={chartSize.width}
            height={chartSize.height}
            onClick={handleOverlayClick}
            onMouseMove={handleOverlayMouseMove}
            className={`absolute inset-0 z-10 h-full w-full select-none ${
              interactionMode !== 'pan' ? 'pointer-events-auto cursor-crosshair' : 'pointer-events-none'
            }`}
          >
            {/* AI-Driven Chart Pattern Overlays (Head & Shoulders, Double Bottoms, Triangles, etc.) */}
            {enablePatternRecognition &&
              showPatterns &&
              renderedPatterns.map((pg) => {
                const isFocused = selectedPatternId === pg.pattern.id;
                const polyPoints = pg.vertices.map((v) => `${v.x.toFixed(1)},${v.y.toFixed(1)}`).join(' ');
                const labelText = `${pg.pattern.name} · ${pg.pattern.confidence}%`;
                const pillWidth = Math.max(106, labelText.length * 6.4 + 16);
                const pillX = Math.max(
                  6,
                  Math.min(pg.badgeX - pillWidth / 2, Math.max(6, chartSize.width - pillWidth - 6))
                );
                const pillY = Math.max(6, pg.badgeY - 10);

                return (
                  <g
                    key={pg.pattern.id}
                    data-testid="chart-pattern-overlay"
                    data-pattern-type={pg.pattern.type}
                    opacity={selectedPatternId && !isFocused ? 0.55 : 1}
                  >
                    {/* Translucent shaded highlight zone */}
                    <rect
                      x={pg.zoneLeft}
                      y={pg.zoneTop}
                      width={Math.max(12, pg.zoneRight - pg.zoneLeft)}
                      height={Math.max(12, pg.zoneBottom - pg.zoneTop)}
                      rx={6}
                      fill={pg.fillColor}
                      stroke={pg.color}
                      strokeOpacity={isFocused ? 0.7 : 0.35}
                      strokeWidth={isFocused ? 1.5 : 1}
                      strokeDasharray="4 3"
                    />

                    {/* Neckline / Support / Resistance guide lines */}
                    {pg.guideLines.map((gl, gIdx) => (
                      <g key={`${pg.pattern.id}-g-${gIdx}`}>
                        <line
                          x1={gl.x1}
                          y1={gl.y1}
                          x2={gl.x2}
                          y2={gl.y2}
                          stroke={pg.color}
                          strokeWidth={isFocused ? 1.8 : 1.4}
                          strokeDasharray={gl.style === 'dashed' ? '6 4' : undefined}
                          strokeOpacity={0.9}
                        />
                        <text
                          x={Math.min(gl.x2 - 4, chartSize.width - 68)}
                          y={Math.max(14, gl.y2 - 5)}
                          fill={pg.color}
                          fontSize={9.5}
                          fontFamily='"JetBrains Mono", monospace'
                          fontWeight={600}
                        >
                          {gl.label}
                        </text>
                      </g>
                    ))}

                    {/* Pattern structural polyline connecting vertices */}
                    {pg.vertices.length >= 2 && (
                      <polyline
                        points={polyPoints}
                        fill="none"
                        stroke={pg.color}
                        strokeWidth={isFocused ? 2.4 : 1.9}
                        strokeLinejoin="round"
                        strokeLinecap="round"
                      />
                    )}

                    {/* Labeled swing vertices */}
                    {pg.vertices.map((v, vIdx) => (
                      <g key={`${pg.pattern.id}-v-${vIdx}`}>
                        <circle
                          cx={v.x}
                          cy={v.y}
                          r={isFocused ? 4.5 : 3.5}
                          fill={pg.color}
                          stroke={theme === 'dark' ? '#111114' : '#FFFFFF'}
                          strokeWidth={1.5}
                        />
                        {isFocused && (
                          <text
                            x={v.x}
                            y={v.y < 30 ? v.y + 14 : v.y - 8}
                            textAnchor="middle"
                            fill={theme === 'dark' ? '#F4F4F5' : '#18181B'}
                            fontSize={9}
                            fontFamily='"JetBrains Mono", monospace'
                            fontWeight={600}
                          >
                            {v.label}
                          </text>
                        )}
                      </g>
                    ))}

                    {/* Floating Pattern Name + Confidence Badge */}
                    <g
                      className={
                        interactionMode === 'pan'
                          ? 'pointer-events-auto cursor-pointer'
                          : 'pointer-events-none'
                      }
                      onClick={(e) => {
                        if (interactionMode !== 'pan') return;
                        e.stopPropagation();
                        setSelectedPatternId(pg.pattern.id);
                      }}
                    >
                      <rect
                        x={pillX}
                        y={pillY}
                        width={pillWidth}
                        height={19}
                        rx={4}
                        fill={pg.color}
                      />
                      <text
                        x={pillX + pillWidth / 2}
                        y={pillY + 12.5}
                        textAnchor="middle"
                        fill="#FFFFFF"
                        fontSize={10}
                        fontFamily='"Inter", system-ui, sans-serif'
                        fontWeight={600}
                      >
                        {labelText}
                      </text>
                    </g>
                  </g>
                );
              })}

            {/* Rendered user-drawn trend lines */}
            {renderedSegments.map((seg) => {
              const isSelected = selectedLineId === seg.id;
              return (
                <g key={seg.id} data-testid="chart-trendline" data-trendline-id={seg.id}>
                  <line
                    x1={seg.x1}
                    y1={seg.y1}
                    x2={seg.x2}
                    y2={seg.y2}
                    stroke="transparent"
                    strokeWidth={14}
                    className={
                      interactionMode !== 'pan'
                        ? 'pointer-events-none'
                        : 'pointer-events-auto cursor-pointer'
                    }
                    onClick={(e) => {
                      if (interactionMode !== 'pan') return;
                      e.stopPropagation();
                      setSelectedNoteId(null);
                      setSelectedLineId((prev) => (prev === seg.id ? null : seg.id));
                    }}
                  />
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

            {/* Vertical anchor pins for time-anchored chart text notes */}
            {renderedNotes.map((noteAnchor) => {
              const isSelected = selectedNoteId === noteAnchor.id;
              const stemTopY = Math.max(18, noteAnchor.y - 22);
              return (
                <g key={`pin-${noteAnchor.id}`}>
                  <line
                    x1={noteAnchor.x}
                    y1={noteAnchor.y}
                    x2={noteAnchor.x}
                    y2={stemTopY}
                    stroke={noteAnchor.color}
                    strokeWidth={isSelected ? 2 : 1.5}
                    strokeDasharray="3 2"
                  />
                  <circle
                    cx={noteAnchor.x}
                    cy={noteAnchor.y}
                    r={isSelected ? 5 : 4}
                    fill={noteAnchor.color}
                    stroke={theme === 'dark' ? '#111114' : '#FFFFFF'}
                    strokeWidth={1.5}
                  />
                </g>
              );
            })}

            {/* Pending note anchor dot while user types note */}
            {pendingNoteAnchor && (
              <circle
                cx={pendingNoteAnchor.x}
                cy={pendingNoteAnchor.y}
                r={5}
                fill={activeColor}
                stroke={theme === 'dark' ? '#09090B' : '#FFFFFF'}
                strokeWidth={2}
              />
            )}

            {/* Rendered user-drawn Fibonacci retracements */}
            {renderedFibs.map((fib) => {
              const isSelected = selectedFibId === fib.id;
              return (
                <g key={fib.id} data-testid="chart-fib-retracement" data-fib-id={fib.id}>
                  {/* Golden Pocket shaded zone (38.2% - 61.8%) */}
                  {fib.goldenBandTopY !== null && fib.goldenBandBottomY !== null && (
                    <rect
                      x={fib.leftX}
                      y={fib.goldenBandTopY}
                      width={Math.max(4, fib.rightX - fib.leftX)}
                      height={Math.max(2, fib.goldenBandBottomY - fib.goldenBandTopY)}
                      fill={
                        theme === 'dark'
                          ? 'rgba(217, 119, 6, 0.14)'
                          : 'rgba(217, 119, 6, 0.10)'
                      }
                      stroke={isSelected ? '#d97706' : 'none'}
                      strokeOpacity={0.4}
                    />
                  )}

                  {/* Clickable diagonal anchor hit target */}
                  <line
                    x1={fib.x1}
                    y1={fib.y1}
                    x2={fib.x2}
                    y2={fib.y2}
                    stroke="transparent"
                    strokeWidth={14}
                    className={
                      interactionMode !== 'pan'
                        ? 'pointer-events-none'
                        : 'pointer-events-auto cursor-pointer'
                    }
                    onClick={(e) => {
                      if (interactionMode !== 'pan') return;
                      e.stopPropagation();
                      setSelectedLineId(null);
                      setSelectedNoteId(null);
                      setSelectedFibId((prev) => (prev === fib.id ? null : fib.id));
                    }}
                  />

                  {/* Diagonal dashed reference line between Anchor 1 & Anchor 2 */}
                  <line
                    x1={fib.x1}
                    y1={fib.y1}
                    x2={fib.x2}
                    y2={fib.y2}
                    stroke={theme === 'dark' ? '#A1A1AA' : '#52525B'}
                    strokeOpacity={isSelected ? 0.9 : 0.6}
                    strokeWidth={isSelected ? 1.8 : 1.2}
                    strokeDasharray="4 4"
                  />

                  {/* Projected Fibonacci Support & Resistance Levels */}
                  {fib.levels.map((lvl) => {
                    const tagText = `${lvl.label} · ${formatFibPrice(lvl.price)}`;
                    const tagWidth = Math.max(82, tagText.length * 5.8 + 10);
                    const tagX = Math.max(fib.leftX + 4, fib.rightX - tagWidth - 2);
                    const tagY = Math.max(12, Math.min(chartSize.height - 14, lvl.y - 3));
                    return (
                      <g key={`${fib.id}-${lvl.label}`} data-testid="chart-fib-level">
                        <line
                          x1={fib.leftX}
                          y1={lvl.y}
                          x2={fib.rightX}
                          y2={lvl.y}
                          stroke={lvl.color}
                          strokeWidth={
                            lvl.ratio === 0.618 || lvl.ratio === 0.5
                              ? isSelected
                                ? 2
                                : 1.6
                              : isSelected
                                ? 1.5
                                : 1.15
                          }
                          strokeDasharray={
                            lvl.ratio === 0 || lvl.ratio === 1 ? undefined : '5 3'
                          }
                          strokeOpacity={0.92}
                        />
                        <rect
                          x={tagX - 3}
                          y={tagY - 9}
                          width={tagWidth}
                          height={13}
                          rx={3}
                          fill={
                            theme === 'dark'
                              ? 'rgba(17, 17, 20, 0.88)'
                              : 'rgba(255, 255, 255, 0.92)'
                          }
                        />
                        <text
                          x={tagX + 2}
                          y={tagY}
                          fill={lvl.color}
                          fontSize={9.5}
                          fontFamily='"JetBrains Mono", monospace'
                          fontWeight={lvl.isGoldenZone ? 700 : 600}
                        >
                          {tagText}
                        </text>
                      </g>
                    );
                  })}

                  {/* Swing Anchor Handles */}
                  <circle
                    cx={fib.x1}
                    cy={fib.y1}
                    r={isSelected ? 4.5 : 3.5}
                    fill={theme === 'dark' ? '#111114' : '#FFFFFF'}
                    stroke={fib.color}
                    strokeWidth={2}
                  />
                  <circle
                    cx={fib.x2}
                    cy={fib.y2}
                    r={isSelected ? 4.5 : 3.5}
                    fill={theme === 'dark' ? '#111114' : '#FFFFFF'}
                    stroke={fib.color}
                    strokeWidth={2}
                  />
                </g>
              );
            })}

            {/* Live draft anchor & dashed preview while placing second trend line or Fibonacci point */}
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
            {previewFib && (
              <g data-testid="chart-fib-preview" opacity={0.85}>
                {previewFib.goldenBandTopY !== null &&
                  previewFib.goldenBandBottomY !== null && (
                    <rect
                      x={previewFib.leftX}
                      y={previewFib.goldenBandTopY}
                      width={Math.max(4, previewFib.rightX - previewFib.leftX)}
                      height={Math.max(
                        2,
                        previewFib.goldenBandBottomY - previewFib.goldenBandTopY
                      )}
                      fill="rgba(217, 119, 6, 0.14)"
                    />
                  )}
                <line
                  x1={previewFib.x1}
                  y1={previewFib.y1}
                  x2={previewFib.x2}
                  y2={previewFib.y2}
                  stroke="#d97706"
                  strokeWidth={1.4}
                  strokeDasharray="4 4"
                />
                {previewFib.levels.map((lvl) => (
                  <g key={`preview-fib-${lvl.label}`}>
                    <line
                      x1={previewFib.leftX}
                      y1={lvl.y}
                      x2={previewFib.rightX}
                      y2={lvl.y}
                      stroke={lvl.color}
                      strokeWidth={1.2}
                      strokeDasharray="4 3"
                    />
                    <text
                      x={Math.max(previewFib.leftX + 4, previewFib.rightX - 96)}
                      y={Math.max(12, lvl.y - 3)}
                      fill={lvl.color}
                      fontSize={9}
                      fontFamily='"JetBrains Mono", monospace'
                      fontWeight={600}
                    >
                      {lvl.label} · {formatFibPrice(lvl.price)}
                    </text>
                  </g>
                ))}
              </g>
            )}
          </svg>
        )}

        {/* Time-Anchored Floating Text Note Callouts */}
        {enableDrawing && renderedNotes.length > 0 && (
          <div className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
            {renderedNotes.map((anchor, idx) => {
              const isSelected = selectedNoteId === anchor.id;
              const clampedLeft = Math.max(
                8,
                Math.min(anchor.x - 16, Math.max(8, chartSize.width - 190))
              );
              const clampedTop = Math.max(8, anchor.y - 44);
              return (
                <div
                  key={anchor.id}
                  data-testid="chart-note-marker"
                  data-note-id={anchor.id}
                  style={{ left: `${clampedLeft}px`, top: `${clampedTop}px`, maxWidth: '182px' }}
                  className={`pointer-events-auto absolute flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] shadow-md backdrop-blur transition-colors ${
                    isSelected
                      ? 'border-emerald-500 bg-white text-zinc-950 ring-1 ring-emerald-500/40 dark:bg-[#18181B] dark:text-zinc-50'
                      : 'border-zinc-300 bg-white/95 text-zinc-900 hover:border-zinc-400 dark:border-zinc-700 dark:bg-[#18181B]/95 dark:text-zinc-100'
                  }`}
                >
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedLineId(null);
                      setSelectedNoteId(isSelected ? null : anchor.id);
                    }}
                    title={`${formatChartNoteTime(anchor.time)} UTC · ${formatTrendLinePrice(anchor.price)} — ${anchor.text}`}
                    className="flex min-w-0 items-center gap-1.5 text-left"
                  >
                    <span
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ backgroundColor: anchor.color }}
                      aria-hidden="true"
                    />
                    <span className="truncate font-medium">{anchor.text}</span>
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleRemoveNote(anchor.id);
                    }}
                    aria-label={`Delete chart note ${idx + 1}`}
                    className="shrink-0 rounded p-0.5 text-zinc-400 hover:bg-zinc-200 hover:text-red-600 dark:hover:bg-zinc-800 dark:hover:text-red-400"
                  >
                    <X className="h-2.5 w-2.5" aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {/* Inline Note Composer Popover */}
        {enableDrawing && pendingNoteAnchor && (
          <form
            data-testid="chart-note-composer"
            onSubmit={handleSaveNote}
            style={{ left: `${composerLeft}px`, top: `${composerTop}px`, width: '260px' }}
            className="absolute z-30 space-y-2 rounded-lg border border-zinc-300 bg-white p-2.5 text-xs shadow-xl dark:border-zinc-700 dark:bg-[#18181B]"
          >
            <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-zinc-500 dark:text-zinc-400">
              <span>{formatChartNoteTime(pendingNoteAnchor.point.time)} UTC</span>
              <span className="tabular-nums">
                {formatTrendLinePrice(pendingNoteAnchor.point.price)}
              </span>
            </div>
            <input
              ref={noteInputRef}
              type="text"
              data-testid="chart-note-input"
              aria-label="Chart note text"
              value={draftNoteText}
              onChange={(e) => setDraftNoteText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setPendingNoteAnchor(null);
                  setDraftNoteText('');
                }
              }}
              maxLength={140}
              placeholder="Add technical note..."
              className="w-full rounded-md border border-zinc-300 bg-zinc-50 px-2 py-1.5 text-xs text-zinc-950 placeholder:text-zinc-400 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-zinc-700 dark:bg-[#111114] dark:text-zinc-50 dark:focus:border-emerald-500 dark:focus:bg-[#111114]"
            />
            <div className="flex items-center justify-end gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setPendingNoteAnchor(null);
                  setDraftNoteText('');
                }}
                className="rounded-md border border-zinc-300 px-2 py-1 text-[11px] font-medium text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                data-testid="chart-note-save"
                disabled={!sanitizeNoteText(draftNoteText)}
                className="rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Save Note
              </button>
            </div>
          </form>
        )}

        {/* Live slope readout pill during active trend line placement */}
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

      {/* AI Chart Pattern Recognition Strip */}
      {enablePatternRecognition && (patternError || detectedPatterns.length > 0) && (
        <div
          data-testid="chart-pattern-list"
          className="space-y-2 border-t border-zinc-200 bg-zinc-50/80 px-3 py-2.5 text-xs dark:border-zinc-800 dark:bg-[#0D0D10]"
        >
          {patternError ? (
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-amber-700 dark:text-amber-300">
              <span>AI Pattern Recognition: {patternError}</span>
              <button
                type="button"
                data-testid="ai-pattern-structural-fallback-btn"
                onClick={() => {
                  setShowPatterns(true);
                  void runPatternDetection({ force: true, mode: 'structural' });
                }}
                className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 font-medium hover:bg-amber-500/20"
              >
                Run Local Structural Scan
              </button>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 font-medium text-zinc-600 dark:text-zinc-400">
                    <Sparkles className="h-3 w-3 text-amber-500" aria-hidden="true" />
                    Detected Patterns:
                  </span>
                  {detectedPatterns.map((pat) => {
                    const isFocused = activeSelectedPattern?.id === pat.id;
                    const dirStyles =
                      pat.direction === 'bullish'
                        ? isFocused
                          ? 'border-emerald-500 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          : 'border-zinc-200 bg-white text-zinc-700 hover:border-emerald-400 dark:border-zinc-800 dark:bg-[#111114] dark:text-zinc-300'
                        : pat.direction === 'bearish'
                          ? isFocused
                            ? 'border-rose-500 bg-rose-500/15 text-rose-700 dark:text-rose-300'
                            : 'border-zinc-200 bg-white text-zinc-700 hover:border-rose-400 dark:border-zinc-800 dark:bg-[#111114] dark:text-zinc-300'
                          : isFocused
                            ? 'border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                            : 'border-zinc-200 bg-white text-zinc-700 hover:border-amber-400 dark:border-zinc-800 dark:bg-[#111114] dark:text-zinc-300';

                    return (
                      <button
                        key={pat.id}
                        type="button"
                        data-testid={`chart-pattern-item-${pat.type}`}
                        onClick={() => {
                          setShowPatterns(true);
                          setSelectedPatternId(pat.id);
                        }}
                        className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors ${dirStyles}`}
                      >
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            pat.direction === 'bullish'
                              ? 'bg-emerald-500'
                              : pat.direction === 'bearish'
                                ? 'bg-rose-500'
                                : 'bg-amber-500'
                          }`}
                          aria-hidden="true"
                        />
                        <span>{pat.name}</span>
                        <span className="font-mono text-[10px] opacity-80">{pat.confidence}%</span>
                      </button>
                    );
                  })}
                </div>
                {patternProviderLabel && (
                  <span
                    data-testid="chart-pattern-provider"
                    className="font-mono text-[10px] text-zinc-500 dark:text-zinc-400"
                  >
                    {patternProviderLabel}
                  </span>
                )}
              </div>

              {activeSelectedPattern && showPatterns && (
                <div
                  data-testid="chart-pattern-detail"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-zinc-200 bg-white px-2.5 py-2 text-[11px] dark:border-zinc-800 dark:bg-[#111114]"
                >
                  <p className="max-w-2xl text-zinc-700 dark:text-zinc-300">
                    <span className="font-semibold text-zinc-950 dark:text-zinc-100">
                      {activeSelectedPattern.name} ({activeSelectedPattern.direction},{' '}
                      {activeSelectedPattern.status}):
                    </span>{' '}
                    {activeSelectedPattern.rationale}
                  </p>
                  <div className="flex flex-wrap items-center gap-3 font-mono text-[10px] tabular-nums text-zinc-600 dark:text-zinc-400">
                    {activeSelectedPattern.breakoutLevel !== null && (
                      <span>
                        Breakout:{' '}
                        <strong className="text-zinc-950 dark:text-zinc-100">
                          {formatTrendLinePrice(activeSelectedPattern.breakoutLevel)}
                        </strong>
                      </span>
                    )}
                    {activeSelectedPattern.targetPrice !== null && (
                      <span>
                        Target:{' '}
                        <strong className="text-emerald-600 dark:text-emerald-400">
                          {formatTrendLinePrice(activeSelectedPattern.targetPrice)}
                        </strong>
                      </span>
                    )}
                    {activeSelectedPattern.invalidationPrice !== null && (
                      <span>
                        Invalidation:{' '}
                        <strong className="text-rose-600 dark:text-rose-400">
                          {formatTrendLinePrice(activeSelectedPattern.invalidationPrice)}
                        </strong>
                      </span>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Drawn Trend Lines, Fibonacci Retracements & Time-Anchored Notes Summary Strip */}
      {enableDrawing && (trendLines.length > 0 || fibRetracements.length > 0 || notes.length > 0) && (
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
                  onClick={() => {
                    setSelectedNoteId(null);
                    setSelectedFibId(null);
                    setSelectedLineId(isSelected ? null : line.id);
                  }}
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

          {fibRetracements.map((fib, index) => {
            const isSelected = selectedFibId === fib.id;
            return (
              <div
                key={fib.id}
                data-testid="fib-list-item"
                className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 font-mono transition-colors ${
                  isSelected
                    ? 'border-amber-500 bg-amber-500/10 text-zinc-950 dark:text-zinc-50'
                    : 'border-zinc-200 bg-white text-zinc-700 dark:border-zinc-800 dark:bg-[#111114] dark:text-zinc-300'
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    setSelectedLineId(null);
                    setSelectedNoteId(null);
                    setSelectedFibId(isSelected ? null : fib.id);
                  }}
                  className="inline-flex items-center gap-1.5 text-left"
                >
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: fib.color }}
                    aria-hidden="true"
                  />
                  <span className="font-semibold text-amber-600 dark:text-amber-400">
                    F{index + 1}
                  </span>
                  <span className="tabular-nums">{formatFibSummary(fib)}</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleRemoveFib(fib.id)}
                  aria-label={`Remove Fibonacci retracement ${index + 1}`}
                  className="ml-0.5 rounded p-0.5 text-zinc-400 hover:bg-zinc-200 hover:text-red-600 dark:hover:bg-zinc-800 dark:hover:text-red-400"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
            );
          })}

          {notes.map((note, index) => {
            const isSelected = selectedNoteId === note.id;
            return (
              <div
                key={note.id}
                data-testid="note-list-item"
                className={`inline-flex max-w-full items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] transition-colors ${
                  isSelected
                    ? 'border-emerald-500 bg-emerald-500/10 text-zinc-950 dark:text-zinc-50'
                    : 'border-zinc-200 bg-white text-zinc-700 dark:border-zinc-800 dark:bg-[#111114] dark:text-zinc-300'
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    setSelectedLineId(null);
                    setSelectedFibId(null);
                    setSelectedNoteId(isSelected ? null : note.id);
                  }}
                  className="inline-flex min-w-0 items-center gap-1.5 text-left"
                >
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: note.color }}
                    aria-hidden="true"
                  />
                  <span className="shrink-0 font-mono font-semibold">N{index + 1}</span>
                  <span className="shrink-0 font-mono text-[10px] text-zinc-500">
                    {formatChartNoteTime(note.time)}
                  </span>
                  <span className="max-w-[180px] truncate">{note.text}</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleRemoveNote(note.id)}
                  aria-label={`Remove note ${index + 1}`}
                  className="ml-0.5 shrink-0 rounded p-0.5 text-zinc-400 hover:bg-zinc-200 hover:text-red-600 dark:hover:bg-zinc-800 dark:hover:text-red-400"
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
