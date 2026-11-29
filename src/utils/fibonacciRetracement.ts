import type { TrendLinePoint } from './trendLines';
import { isValidTrendLinePoint } from './trendLines';

export interface FibLevelSpec {
  ratio: number;
  label: string;
  color: string;
  isGoldenZone: boolean;
}

export const FIBONACCI_LEVEL_SPECS: readonly FibLevelSpec[] = [
  { ratio: 0, label: '0.0%', color: '#64748b', isGoldenZone: false },
  { ratio: 0.236, label: '23.6%', color: '#0284c7', isGoldenZone: false },
  { ratio: 0.382, label: '38.2%', color: '#0d9488', isGoldenZone: true },
  { ratio: 0.5, label: '50.0%', color: '#2563eb', isGoldenZone: true },
  { ratio: 0.618, label: '61.8%', color: '#d97706', isGoldenZone: true },
  { ratio: 0.786, label: '78.6%', color: '#9333ea', isGoldenZone: false },
  { ratio: 1, label: '100.0%', color: '#64748b', isGoldenZone: false },
];

export interface ChartFibRetracement {
  id: string;
  start: TrendLinePoint;
  end: TrendLinePoint;
  color: string;
  createdAt: string;
}

export interface FibLevelPrice {
  ratio: number;
  label: string;
  price: number;
  color: string;
  isGoldenZone: boolean;
  role: 'support' | 'resistance' | 'anchor';
}

export interface FibRetracementScreenLevel extends FibLevelPrice {
  y: number;
}

export interface FibRetracementScreenGeometry {
  id: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  leftX: number;
  rightX: number;
  startPrice: number;
  endPrice: number;
  direction: 'retracement_from_high' | 'retracement_from_low';
  levels: FibRetracementScreenLevel[];
  goldenBandTopY: number | null;
  goldenBandBottomY: number | null;
  color: string;
}

export const DEFAULT_FIB_COLOR = '#d97706';

export function createFibRetracementId(): string {
  return `fib-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function isValidFibRetracement(item: unknown): item is ChartFibRetracement {
  if (!item || typeof item !== 'object') return false;
  const candidate = item as Record<string, unknown>;
  return (
    typeof candidate.id === 'string' &&
    candidate.id.trim().length > 0 &&
    isValidTrendLinePoint(candidate.start as TrendLinePoint | null | undefined) &&
    isValidTrendLinePoint(candidate.end as TrendLinePoint | null | undefined) &&
    typeof candidate.color === 'string' &&
    typeof candidate.createdAt === 'string'
  );
}

/**
 * Computes institutional Fibonacci retracement levels between two anchor prices.
 * - Ratio 0.0% sits at endPrice (the swing extreme reached at Point 2).
 * - Ratio 100.0% sits at startPrice (the swing origin at Point 1).
 * - Upswing (endPrice > startPrice): retracement levels act as pullback support.
 * - Downswing (endPrice < startPrice): retracement levels act as bounce resistance.
 */
export function computeFibonacciRetracementLevels(
  startPrice: number,
  endPrice: number
): FibLevelPrice[] {
  if (!Number.isFinite(startPrice) || !Number.isFinite(endPrice)) {
    return [];
  }

  const delta = endPrice - startPrice;
  const isUpswing = delta >= 0;

  return FIBONACCI_LEVEL_SPECS.map((spec) => {
    const rawPrice = endPrice - delta * spec.ratio;
    const price = Number(rawPrice.toFixed(6));
    let role: 'support' | 'resistance' | 'anchor';
    if (spec.ratio === 0 || spec.ratio === 1) {
      role = 'anchor';
    } else {
      role = isUpswing ? 'support' : 'resistance';
    }

    return {
      ratio: spec.ratio,
      label: spec.label,
      price,
      color: spec.color,
      isGoldenZone: spec.isGoldenZone,
      role,
    };
  });
}

export function computeFibScreenGeometry(
  fib: ChartFibRetracement,
  projectPoint: (point: TrendLinePoint) => { x: number; y: number } | null,
  priceToY: (price: number) => number | null,
  chartWidth: number,
  chartHeight: number
): FibRetracementScreenGeometry | null {
  if (chartWidth <= 0 || chartHeight <= 0) return null;

  const p1 = projectPoint(fib.start);
  const p2 = projectPoint(fib.end);
  if (!p1 || !p2) return null;

  const rightGutter = 78;
  const maxUsableX = Math.max(24, chartWidth - rightGutter);
  const rawLeft = Math.min(p1.x, p2.x);
  const rawRight = Math.max(p1.x, p2.x);

  const leftX = Math.max(4, Math.min(maxUsableX - 24, rawLeft));
  // Extend slightly to the right of the second point for readability while staying left of price axis
  const rightX = Math.max(
    Math.min(maxUsableX, leftX + 110),
    Math.min(maxUsableX, rawRight + 48)
  );

  const levelPrices = computeFibonacciRetracementLevels(fib.start.price, fib.end.price);
  const levels: FibRetracementScreenLevel[] = [];
  const maxPlotY = Math.max(24, chartHeight - 30);

  for (const level of levelPrices) {
    const y = priceToY(level.price);
    if (y === null || !Number.isFinite(y)) continue;
    if (y < 6 || y > maxPlotY) continue;
    levels.push({
      ...level,
      y: Number(y.toFixed(2)),
    });
  }

  if (levels.length === 0) return null;

  const lvl382 = levels.find((l) => l.ratio === 0.382);
  const lvl618 = levels.find((l) => l.ratio === 0.618);
  const goldenBandTopY =
    lvl382 && lvl618 ? Math.max(6, Math.min(lvl382.y, lvl618.y)) : null;
  const goldenBandBottomY =
    lvl382 && lvl618 ? Math.min(maxPlotY, Math.max(lvl382.y, lvl618.y)) : null;

  return {
    id: fib.id,
    x1: Number(p1.x.toFixed(2)),
    y1: Number(p1.y.toFixed(2)),
    x2: Number(p2.x.toFixed(2)),
    y2: Number(p2.y.toFixed(2)),
    leftX: Number(leftX.toFixed(2)),
    rightX: Number(rightX.toFixed(2)),
    startPrice: fib.start.price,
    endPrice: fib.end.price,
    direction:
      fib.end.price >= fib.start.price
        ? 'retracement_from_high'
        : 'retracement_from_low',
    levels,
    goldenBandTopY,
    goldenBandBottomY,
    color: fib.color || DEFAULT_FIB_COLOR,
  };
}

export function formatFibPrice(price: number): string {
  if (!Number.isFinite(price)) return '—';
  const abs = Math.abs(price);
  if (abs >= 1000) {
    return price.toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }
  if (abs >= 1) {
    return price.toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 4,
    });
  }
  return price.toFixed(5);
}

export function formatFibSummary(fib: ChartFibRetracement): string {
  const levels = computeFibonacciRetracementLevels(fib.start.price, fib.end.price);
  const golden618 = levels.find((l) => l.ratio === 0.618);
  const dirLabel = fib.end.price >= fib.start.price ? 'Low→High' : 'High→Low';
  const goldenText = golden618 ? ` · 61.8%: ${formatFibPrice(golden618.price)}` : '';
  return `Fib ${dirLabel} (${formatFibPrice(fib.start.price)} → ${formatFibPrice(fib.end.price)})${goldenText}`;
}
