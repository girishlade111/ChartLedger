import type { OhlcvCandle } from './indicators';

export type CandlestickAnomalyType = 'price_spike' | 'volatility_drop';
export type CandlestickAnomalySeverity = 'medium' | 'high';
export type CandlestickMonitorTimeframe = '1H' | '4H' | '1D';

export interface CandlestickMonitorConfig {
  enabled: boolean;
  priceSpikeThresholdPercent: number; // e.g., 2.5 (%)
  volatilityDropThresholdPercent: number; // e.g., 35 (% drop in short-term vs baseline ATR)
  timeframe: CandlestickMonitorTimeframe;
  symbols: string[];
}

export interface CandlestickAnomalyDetection {
  dedupeKey: string;
  symbol: string;
  timeframe: string;
  anomalyType: CandlestickAnomalyType;
  severity: CandlestickAnomalySeverity;
  direction: 'up' | 'down' | 'compression';
  metricValue: number; // % move for price_spike, % ATR drop for volatility_drop
  thresholdValue: number;
  triggerPrice: number;
  candleTime: number;
  summary: string;
}

export const DEFAULT_CANDLESTICK_MONITOR_CONFIG: CandlestickMonitorConfig = {
  enabled: true,
  priceSpikeThresholdPercent: 2.5,
  volatilityDropThresholdPercent: 35,
  timeframe: '4H',
  symbols: [],
};

const VALID_TIMEFRAMES = new Set<string>(['1H', '4H', '1D']);

export function normalizeMonitorSymbol(raw: string): string | null {
  const cleaned = raw.trim().toUpperCase().replace(/[^A-Z0-9/_-]/g, '');
  if (cleaned.length < 2 || cleaned.length > 20) return null;
  return cleaned;
}

export function normalizeCandlestickMonitorConfig(
  raw: unknown
): CandlestickMonitorConfig {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_CANDLESTICK_MONITOR_CONFIG };
  }
  const obj = raw as Record<string, unknown>;

  const enabled = typeof obj.enabled === 'boolean' ? obj.enabled : true;

  const rawSpike = Number(obj.priceSpikeThresholdPercent);
  const priceSpikeThresholdPercent = Number.isFinite(rawSpike)
    ? Math.round(Math.max(0.2, Math.min(50, rawSpike)) * 100) / 100
    : DEFAULT_CANDLESTICK_MONITOR_CONFIG.priceSpikeThresholdPercent;

  const rawDrop = Number(obj.volatilityDropThresholdPercent);
  const volatilityDropThresholdPercent = Number.isFinite(rawDrop)
    ? Math.round(Math.max(5, Math.min(95, rawDrop)) * 100) / 100
    : DEFAULT_CANDLESTICK_MONITOR_CONFIG.volatilityDropThresholdPercent;

  const rawTf = typeof obj.timeframe === 'string' ? obj.timeframe.toUpperCase() : '4H';
  const timeframe: CandlestickMonitorTimeframe = VALID_TIMEFRAMES.has(rawTf)
    ? (rawTf as CandlestickMonitorTimeframe)
    : '4H';

  const symbols: string[] = [];
  if (Array.isArray(obj.symbols)) {
    const seen = new Set<string>();
    for (const item of obj.symbols) {
      if (typeof item !== 'string') continue;
      const norm = normalizeMonitorSymbol(item);
      if (norm && !seen.has(norm) && symbols.length < 12) {
        seen.add(norm);
        symbols.push(norm);
      }
    }
  }

  return {
    enabled,
    priceSpikeThresholdPercent,
    volatilityDropThresholdPercent,
    timeframe,
    symbols,
  };
}

function computeNormalizedTrueRangePercent(
  candle: OhlcvCandle,
  prevClose?: number
): number {
  const base = prevClose && prevClose > 0 ? prevClose : candle.open;
  if (!Number.isFinite(base) || base <= 0) return 0;
  const highLow = Math.max(0, candle.high - candle.low);
  const highPrev = prevClose ? Math.abs(candle.high - prevClose) : 0;
  const lowPrev = prevClose ? Math.abs(candle.low - prevClose) : 0;
  const tr = Math.max(highLow, highPrev, lowPrev);
  return (tr / base) * 100;
}

function formatCompactUsd(val: number): string {
  if (!Number.isFinite(val)) return '—';
  const abs = Math.abs(val);
  if (abs >= 1000) {
    return `$${val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  if (abs >= 1) {
    return `$${val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
  }
  return `$${val.toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 6 })}`;
}

/**
 * Monitors candlestick OHLCV data for:
 *  1) Significant price spikes (latest candle body or close-to-close surge/drop exceeding threshold)
 *  2) Significant volatility drops (recent 5-bar realized volatility ATR% dropping sharply below the
 *     preceding 20-bar baseline ATR%, signaling volatility compression / squeeze)
 */
export function detectCandlestickAnomalies(params: {
  symbol: string;
  timeframe: string;
  candles: OhlcvCandle[];
  config?: Partial<CandlestickMonitorConfig>;
}): CandlestickAnomalyDetection[] {
  const { candles } = params;
  const symbol = (params.symbol || 'CHART').trim().toUpperCase();
  const timeframe = (params.timeframe || '4H').trim().toUpperCase();
  if (!Array.isArray(candles) || candles.length < 2) return [];

  const config = normalizeCandlestickMonitorConfig(params.config);
  if (!config.enabled) return [];

  const detections: CandlestickAnomalyDetection[] = [];
  const latest = candles[candles.length - 1];
  const prev = candles[candles.length - 2];

  if (
    !latest ||
    !prev ||
    !Number.isFinite(latest.open) ||
    !Number.isFinite(latest.close) ||
    latest.open <= 0 ||
    prev.close <= 0
  ) {
    return [];
  }

  // 1. Price Spike Detection: check max of intra-candle body move and close-to-close change
  const intraCandlePct = ((latest.close - latest.open) / latest.open) * 100;
  const closeToClosePct = ((latest.close - prev.close) / prev.close) * 100;
  const dominantPct =
    Math.abs(closeToClosePct) >= Math.abs(intraCandlePct) ? closeToClosePct : intraCandlePct;
  const absSpikePct = Math.round(Math.abs(dominantPct) * 100) / 100;

  if (absSpikePct >= config.priceSpikeThresholdPercent) {
    const direction = dominantPct >= 0 ? 'up' : 'down';
    const severity: CandlestickAnomalySeverity =
      absSpikePct >= config.priceSpikeThresholdPercent * 1.5 ? 'high' : 'medium';
    const refPrice =
      Math.abs(closeToClosePct) >= Math.abs(intraCandlePct) ? prev.close : latest.open;
    const sign = dominantPct >= 0 ? '+' : '-';
    const verb = direction === 'up' ? 'spiked' : 'dropped';

    detections.push({
      dedupeKey: `${symbol}:${timeframe}:price_spike:${latest.time}`,
      symbol,
      timeframe,
      anomalyType: 'price_spike',
      severity,
      direction,
      metricValue: absSpikePct,
      thresholdValue: config.priceSpikeThresholdPercent,
      triggerPrice: latest.close,
      candleTime: latest.time,
      summary: `${symbol} ${verb} ${sign}${absSpikePct.toFixed(2)}% on ${timeframe} (${formatCompactUsd(refPrice)} → ${formatCompactUsd(latest.close)}), exceeding your ${config.priceSpikeThresholdPercent}% spike threshold.`,
    });
  }

  // 2. Volatility Drop Detection: compare latest 5 candles' average normalized TR% vs prior 15-20 candles
  const recentWindow = 5;
  const minBaselineWindow = 10;
  if (candles.length >= recentWindow + minBaselineWindow + 1) {
    const trPcts: number[] = [];
    for (let i = 1; i < candles.length; i++) {
      trPcts.push(computeNormalizedTrueRangePercent(candles[i], candles[i - 1].close));
    }

    const recentSlice = trPcts.slice(-recentWindow);
    const baselineEnd = trPcts.length - recentWindow;
    const baselineStart = Math.max(0, baselineEnd - 20);
    const baselineSlice = trPcts.slice(baselineStart, baselineEnd);

    if (recentSlice.length === recentWindow && baselineSlice.length >= minBaselineWindow) {
      const recentAvg =
        recentSlice.reduce((sum, v) => sum + v, 0) / recentSlice.length;
      const baselineAvg =
        baselineSlice.reduce((sum, v) => sum + v, 0) / baselineSlice.length;

      if (baselineAvg > 0.05) {
        const dropPercent = Math.round(((baselineAvg - recentAvg) / baselineAvg) * 10000) / 100;
        if (dropPercent >= config.volatilityDropThresholdPercent) {
          const severity: CandlestickAnomalySeverity =
            dropPercent >= Math.min(85, config.volatilityDropThresholdPercent * 1.35)
              ? 'high'
              : 'medium';

          detections.push({
            dedupeKey: `${symbol}:${timeframe}:volatility_drop:${latest.time}`,
            symbol,
            timeframe,
            anomalyType: 'volatility_drop',
            severity,
            direction: 'compression',
            metricValue: dropPercent,
            thresholdValue: config.volatilityDropThresholdPercent,
            triggerPrice: latest.close,
            candleTime: latest.time,
            summary: `${symbol} ${timeframe} volatility fell ${dropPercent.toFixed(1)}% below baseline (${recentAvg.toFixed(2)}% vs ${baselineAvg.toFixed(2)}% ATR), crossing your ${config.volatilityDropThresholdPercent}% compression threshold.`,
          });
        }
      }
    }
  }

  return detections;
}
