import { RSI } from 'technicalindicators';
import type { OhlcvCandle } from './indicators';
import { isValidTrendLinePoint, type ChartTrendLine } from './trendLines';
import {
  isValidFibRetracement,
  type ChartFibRetracement,
} from './fibonacciRetracement';

export interface RsiSeriesPoint {
  time: number;
  value: number;
}

export interface RsiOverlayData {
  period: number;
  points: RsiSeriesPoint[];
  latestValue: number | null;
  zone: 'overbought' | 'oversold' | 'neutral' | null;
}

export interface ChartTextNote {
  id: string;
  time: number; // Unix timestamp in seconds anchored to chart x-axis
  price: number; // Price anchored to chart y-axis
  text: string;
  color: string;
  createdAt: string;
}

export interface ChartNoteScreenAnchor {
  id: string;
  x: number;
  y: number;
  text: string;
  color: string;
  time: number;
  price: number;
}

export interface PersistedChartAnnotations {
  version: 3;
  trendLines: ChartTrendLine[];
  notes: ChartTextNote[];
  fibRetracements: ChartFibRetracement[];
}

export function createChartNoteId(): string {
  return `cn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Computes a deterministic Wilder RSI series aligned 1-to-1 with OHLCV candle timestamps.
 */
export function computeRsiSeries(candles: OhlcvCandle[], period = 14): RsiOverlayData {
  if (!Array.isArray(candles) || candles.length <= period || period < 2) {
    return {
      period,
      points: [],
      latestValue: null,
      zone: null,
    };
  }

  const closes = candles.map((c) => c.close);
  const rsiValues = RSI.calculate({ values: closes, period });
  const offset = candles.length - rsiValues.length;
  const points: RsiSeriesPoint[] = [];

  for (let i = 0; i < rsiValues.length; i++) {
    const val = rsiValues[i];
    const candle = candles[offset + i];
    if (candle && typeof val === 'number' && Number.isFinite(val)) {
      const clamped = Math.max(0, Math.min(100, Math.round(val * 100) / 100));
      points.push({
        time: candle.time,
        value: clamped,
      });
    }
  }

  const latestValue = points.length > 0 ? points[points.length - 1].value : null;
  const zone: RsiOverlayData['zone'] =
    latestValue === null
      ? null
      : latestValue >= 70
        ? 'overbought'
        : latestValue <= 30
          ? 'oversold'
          : 'neutral';

  return {
    period,
    points,
    latestValue,
    zone,
  };
}

export function sanitizeNoteText(raw: string, maxLength = 140): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

export function isValidChartNote(note: unknown): note is ChartTextNote {
  if (!note || typeof note !== 'object') return false;
  const candidate = note as Partial<ChartTextNote>;
  return (
    typeof candidate.id === 'string' &&
    candidate.id.length > 0 &&
    typeof candidate.time === 'number' &&
    Number.isFinite(candidate.time) &&
    typeof candidate.price === 'number' &&
    Number.isFinite(candidate.price) &&
    typeof candidate.text === 'string' &&
    candidate.text.trim().length > 0 &&
    typeof candidate.color === 'string'
  );
}

export function formatChartNoteTime(unixSeconds: number): string {
  if (!Number.isFinite(unixSeconds)) return '—';
  const date = new Date(unixSeconds * 1000);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'UTC',
  });
}

export function computeNoteScreenAnchor(
  note: ChartTextNote,
  projectPoint: (point: { time: number; price: number }) => { x: number; y: number } | null
): ChartNoteScreenAnchor | null {
  const projected = projectPoint({ time: note.time, price: note.price });
  if (!projected || !Number.isFinite(projected.x) || !Number.isFinite(projected.y)) {
    return null;
  }
  return {
    id: note.id,
    x: projected.x,
    y: projected.y,
    text: note.text,
    color: note.color,
    time: note.time,
    price: note.price,
  };
}

/**
 * Parses persisted chart annotations, transparently supporting v3
 * `{ version: 3, trendLines, notes, fibRetracements }`, v2
 * `{ version: 2, trendLines, notes }`, and legacy v1 `ChartTrendLine[]` arrays.
 */
export function parseChartAnnotationsPayload(raw: string | null): {
  trendLines: ChartTrendLine[];
  notes: ChartTextNote[];
  fibRetracements: ChartFibRetracement[];
} {
  if (!raw) return { trendLines: [], notes: [], fibRetracements: [] };
  try {
    const parsed = JSON.parse(raw);

    // Backwards compatibility: legacy v1 format was a flat array of ChartTrendLine
    if (Array.isArray(parsed)) {
      return {
        trendLines: parsed.filter(
          (item): item is ChartTrendLine =>
            Boolean(item) &&
            typeof item.id === 'string' &&
            typeof item.color === 'string' &&
            isValidTrendLinePoint(item.start) &&
            isValidTrendLinePoint(item.end)
        ),
        notes: [],
        fibRetracements: [],
      };
    }

    if (parsed && typeof parsed === 'object') {
      const rawLines = Array.isArray((parsed as any).trendLines) ? (parsed as any).trendLines : [];
      const rawNotes = Array.isArray((parsed as any).notes) ? (parsed as any).notes : [];
      const rawFibs = Array.isArray((parsed as any).fibRetracements)
        ? (parsed as any).fibRetracements
        : [];
      return {
        trendLines: rawLines.filter(
          (item: any): item is ChartTrendLine =>
            Boolean(item) &&
            typeof item.id === 'string' &&
            typeof item.color === 'string' &&
            isValidTrendLinePoint(item.start) &&
            isValidTrendLinePoint(item.end)
        ),
        notes: rawNotes.filter(isValidChartNote),
        fibRetracements: rawFibs.filter(isValidFibRetracement),
      };
    }
  } catch {
    // Ignore malformed JSON
  }
  return { trendLines: [], notes: [], fibRetracements: [] };
}

export function serializeChartAnnotationsPayload(
  trendLines: ChartTrendLine[],
  notes: ChartTextNote[],
  fibRetracements: ChartFibRetracement[] = []
): string | null {
  if (trendLines.length === 0 && notes.length === 0 && fibRetracements.length === 0) return null;
  const payload: PersistedChartAnnotations = {
    version: 3,
    trendLines,
    notes,
    fibRetracements,
  };
  return JSON.stringify(payload);
}

export function loadChartAnnotations(storageKey?: string): {
  trendLines: ChartTrendLine[];
  notes: ChartTextNote[];
  fibRetracements: ChartFibRetracement[];
} {
  if (!storageKey || typeof window === 'undefined' || !window.localStorage) {
    return { trendLines: [], notes: [], fibRetracements: [] };
  }
  try {
    return parseChartAnnotationsPayload(window.localStorage.getItem(storageKey));
  } catch {
    return { trendLines: [], notes: [], fibRetracements: [] };
  }
}

export function saveChartAnnotations(
  storageKey: string | undefined,
  trendLines: ChartTrendLine[],
  notes: ChartTextNote[],
  fibRetracements: ChartFibRetracement[] = []
): void {
  if (!storageKey || typeof window === 'undefined' || !window.localStorage) return;
  try {
    const serialized = serializeChartAnnotationsPayload(trendLines, notes, fibRetracements);
    if (!serialized) {
      window.localStorage.removeItem(storageKey);
    } else {
      window.localStorage.setItem(storageKey, serialized);
    }
  } catch {
    // Ignore storage quota or privacy-mode restrictions
  }
}
