import type { OhlcvCandle } from './indicators';

export interface TrendLinePoint {
  time: number; // Unix timestamp in seconds matching OhlcvCandle.time
  price: number;
}

export interface ChartTrendLine {
  id: string;
  start: TrendLinePoint;
  end: TrendLinePoint;
  color: string;
  label?: string;
  createdAt: string;
}

export interface TrendLineScreenSegment {
  id: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: string;
}

export interface TrendLineMetrics {
  priceDelta: number;
  percentChange: number;
  direction: 'rising' | 'falling' | 'flat';
}

export interface TrendLineColorOption {
  id: string;
  name: string;
  hex: string;
}

export const TREND_LINE_COLORS: TrendLineColorOption[] = [
  { id: 'emerald', name: 'Emerald', hex: '#10B981' },
  { id: 'blue', name: 'Blue', hex: '#3B82F6' },
  { id: 'amber', name: 'Amber', hex: '#F59E0B' },
  { id: 'rose', name: 'Red', hex: '#EF4444' },
  { id: 'violet', name: 'Violet', hex: '#A855F7' },
];

export function createTrendLineId(): string {
  return `tl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function isValidTrendLinePoint(point: TrendLinePoint | null | undefined): point is TrendLinePoint {
  return Boolean(
    point &&
      typeof point.time === 'number' &&
      Number.isFinite(point.time) &&
      typeof point.price === 'number' &&
      Number.isFinite(point.price)
  );
}

export function computeTrendLineMetrics(
  start: TrendLinePoint,
  end: TrendLinePoint
): TrendLineMetrics {
  const priceDelta = end.price - start.price;
  const percentChange = start.price !== 0 ? (priceDelta / Math.abs(start.price)) * 100 : 0;
  const epsilon = Math.max(Math.abs(start.price) * 1e-6, 1e-8);
  const direction: TrendLineMetrics['direction'] =
    priceDelta > epsilon ? 'rising' : priceDelta < -epsilon ? 'falling' : 'flat';

  return {
    priceDelta,
    percentChange,
    direction,
  };
}

export function formatTrendLinePrice(price: number): string {
  if (!Number.isFinite(price)) return '—';
  const abs = Math.abs(price);
  if (abs >= 1000) {
    return price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  if (abs >= 1) {
    return price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  }
  return price.toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 6 });
}

export function formatTrendLineSummary(line: Pick<ChartTrendLine, 'start' | 'end'>): string {
  const metrics = computeTrendLineMetrics(line.start, line.end);
  const sign = metrics.percentChange > 0 ? '+' : '';
  return `${formatTrendLinePrice(line.start.price)} → ${formatTrendLinePrice(line.end.price)} (${sign}${metrics.percentChange.toFixed(2)}%)`;
}

/**
 * Resolves a candle timestamp from a lightweight-charts logical bar index,
 * extrapolating linearly if the user clicks slightly beyond the first or last bar.
 */
export function resolveTimeFromLogicalIndex(
  candles: OhlcvCandle[],
  logicalIndex: number
): number | null {
  if (candles.length === 0 || !Number.isFinite(logicalIndex)) return null;
  const rounded = Math.round(logicalIndex);
  if (rounded >= 0 && rounded < candles.length) {
    return candles[rounded].time;
  }
  if (candles.length === 1) {
    return candles[0].time;
  }
  const step = Math.max(1, candles[candles.length - 1].time - candles[candles.length - 2].time);
  if (rounded < 0) {
    return candles[0].time + rounded * step;
  }
  const extraBars = rounded - (candles.length - 1);
  return candles[candles.length - 1].time + extraBars * step;
}

/**
 * Finds the nearest candle timestamp for a given unix time so trend-line anchors
 * snap cleanly to chart bars when projecting back onto the time scale.
 */
export function findNearestCandleIndex(candles: OhlcvCandle[], targetTime: number): number {
  if (candles.length === 0) return -1;
  let bestIdx = 0;
  let bestDiff = Math.abs(candles[0].time - targetTime);
  for (let i = 1; i < candles.length; i++) {
    const diff = Math.abs(candles[i].time - targetTime);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }
  return bestIdx;
}

export function computeTrendLineScreenSegment(
  line: ChartTrendLine,
  projectPoint: (point: TrendLinePoint) => { x: number; y: number } | null
): TrendLineScreenSegment | null {
  const p1 = projectPoint(line.start);
  const p2 = projectPoint(line.end);
  if (!p1 || !p2) return null;
  if (
    !Number.isFinite(p1.x) ||
    !Number.isFinite(p1.y) ||
    !Number.isFinite(p2.x) ||
    !Number.isFinite(p2.y)
  ) {
    return null;
  }
  return {
    id: line.id,
    x1: p1.x,
    y1: p1.y,
    x2: p2.x,
    y2: p2.y,
    color: line.color,
  };
}

/**
 * Perpendicular distance from point (px, py) to finite line segment (x1, y1)-(x2, y2).
 */
export function pointToSegmentDistance(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lengthSq = dx * dx + dy * dy;
  if (lengthSq === 0) {
    return Math.hypot(px - x1, py - y1);
  }
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lengthSq));
  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  return Math.hypot(px - projX, py - projY);
}

/**
 * Returns the ID of the closest trend line within tolerancePx, or null if none match.
 */
export function hitTestTrendLine(
  px: number,
  py: number,
  segments: TrendLineScreenSegment[],
  tolerancePx = 8
): string | null {
  let closestId: string | null = null;
  let closestDist = tolerancePx;

  for (const seg of segments) {
    const dist = pointToSegmentDistance(px, py, seg.x1, seg.y1, seg.x2, seg.y2);
    if (dist <= closestDist) {
      closestDist = dist;
      closestId = seg.id;
    }
  }
  return closestId;
}

export function loadSavedTrendLines(storageKey?: string): ChartTrendLine[] {
  if (!storageKey || typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is ChartTrendLine =>
        Boolean(item) &&
        typeof item.id === 'string' &&
        typeof item.color === 'string' &&
        isValidTrendLinePoint(item.start) &&
        isValidTrendLinePoint(item.end)
    );
  } catch {
    return [];
  }
}

export function saveTrendLines(storageKey: string | undefined, lines: ChartTrendLine[]): void {
  if (!storageKey || typeof window === 'undefined' || !window.localStorage) return;
  try {
    if (lines.length === 0) {
      window.localStorage.removeItem(storageKey);
    } else {
      window.localStorage.setItem(storageKey, JSON.stringify(lines));
    }
  } catch {
    // Ignore storage quota / privacy mode restrictions
  }
}
