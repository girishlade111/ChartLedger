import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CANDLESTICK_MONITOR_CONFIG,
  detectCandlestickAnomalies,
  normalizeCandlestickMonitorConfig,
} from '../../src/utils/candlestickAnomalyAlerts';
import type { OhlcvCandle } from '../../src/utils/indicators';

function makeQuietCandles(count: number, basePrice = 100, startTs = 1760000000): OhlcvCandle[] {
  return Array.from({ length: count }, (_, i) => {
    const close = basePrice + (i % 2 === 0 ? 0.25 : -0.2);
    return {
      time: startTs + i * 3600,
      open: basePrice,
      high: basePrice + 0.5,
      low: basePrice - 0.5,
      close,
      volume: 1000,
    };
  });
}

test('normalizeCandlestickMonitorConfig applies defaults, clamps bounds, and sanitizes symbols', () => {
  const fallback = normalizeCandlestickMonitorConfig(null);
  assert.deepEqual(fallback, DEFAULT_CANDLESTICK_MONITOR_CONFIG);

  const clamped = normalizeCandlestickMonitorConfig({
    enabled: false,
    priceSpikeThresholdPercent: 999,
    volatilityDropThresholdPercent: 1,
    timeframe: '1D',
    symbols: [' btc/usdt ', 'ethusdt', 'ETHUSDT', 'x', 'sol-usdt', 'bad!@#sym'],
  });

  assert.equal(clamped.enabled, false);
  assert.equal(clamped.priceSpikeThresholdPercent, 50);
  assert.equal(clamped.volatilityDropThresholdPercent, 5);
  assert.equal(clamped.timeframe, '1D');
  assert.deepEqual(clamped.symbols, ['BTC/USDT', 'ETHUSDT', 'SOL-USDT', 'BADSYM']);
});

test('detectCandlestickAnomalies flags upward and downward price spikes above threshold', () => {
  const candles = makeQuietCandles(25, 100);
  // Final candle surges +7.5% above previous close
  const prev = candles[candles.length - 1];
  candles.push({
    time: prev.time + 3600,
    open: 100.2,
    high: 108.4,
    low: 100.0,
    close: 107.7,
    volume: 4200,
  });

  const upAnomalies = detectCandlestickAnomalies({
    symbol: 'btcusdt',
    timeframe: '4h',
    candles,
    config: {
      ...DEFAULT_CANDLESTICK_MONITOR_CONFIG,
      priceSpikeThresholdPercent: 3.0,
      volatilityDropThresholdPercent: 90, // keep volatility drop silent for this assertion
    },
  });

  const spike = upAnomalies.find((a) => a.anomalyType === 'price_spike');
  assert.ok(spike, 'Expected upward price_spike anomaly');
  assert.equal(spike.symbol, 'BTCUSDT');
  assert.equal(spike.timeframe, '4H');
  assert.equal(spike.direction, 'up');
  assert.equal(spike.severity, 'high'); // >= 1.5x threshold
  assert.ok(spike.metricValue >= 7.0);
  assert.equal(spike.dedupeKey, `BTCUSDT:4H:price_spike:${prev.time + 3600}`);

  // Downward crash spike (-5.2%)
  const downCandles = makeQuietCandles(25, 200);
  const lastDown = downCandles[downCandles.length - 1];
  downCandles.push({
    time: lastDown.time + 3600,
    open: 199.5,
    high: 200.0,
    low: 188.0,
    close: 189.4,
    volume: 5100,
  });

  const downAnomalies = detectCandlestickAnomalies({
    symbol: 'ETHUSDT',
    timeframe: '1H',
    candles: downCandles,
    config: {
      ...DEFAULT_CANDLESTICK_MONITOR_CONFIG,
      priceSpikeThresholdPercent: 3.5,
      volatilityDropThresholdPercent: 90,
    },
  });

  const downSpike = downAnomalies.find((a) => a.anomalyType === 'price_spike');
  assert.ok(downSpike, 'Expected downward price_spike anomaly');
  assert.equal(downSpike.direction, 'down');
  assert.ok(downSpike.metricValue >= 5.0);
});

test('detectCandlestickAnomalies detects ATR volatility compression drops without false spikes', () => {
  const startTs = 1761000000;
  // First 20 candles have wide +/- 6% range (baseline normalized ATR ~12%)
  const wideCandles: OhlcvCandle[] = Array.from({ length: 20 }, (_, i) => ({
    time: startTs + i * 3600,
    open: 100,
    high: 106,
    low: 94,
    close: 100 + (i % 2 === 0 ? 1 : -1),
    volume: 2000,
  }));
  // Last 5 candles compress tightly to +/- 0.4% range (~0.8% ATR -> >90% drop)
  const compressedCandles: OhlcvCandle[] = Array.from({ length: 5 }, (_, i) => ({
    time: startTs + (20 + i) * 3600,
    open: 100,
    high: 100.4,
    low: 99.6,
    close: 100.05,
    volume: 650,
  }));

  const anomalies = detectCandlestickAnomalies({
    symbol: 'SOLUSDT',
    timeframe: '4H',
    candles: [...wideCandles, ...compressedCandles],
    config: {
      ...DEFAULT_CANDLESTICK_MONITOR_CONFIG,
      priceSpikeThresholdPercent: 3.5,
      volatilityDropThresholdPercent: 40,
    },
  });

  assert.equal(
    anomalies.some((a) => a.anomalyType === 'price_spike'),
    false,
    'Compressed candles should not trigger a price spike'
  );
  const volDrop = anomalies.find((a) => a.anomalyType === 'volatility_drop');
  assert.ok(volDrop, 'Expected volatility_drop anomaly');
  assert.equal(volDrop.direction, 'compression');
  assert.ok(volDrop.metricValue >= 65, `Expected large drop %, got ${volDrop.metricValue}`);
  assert.equal(volDrop.severity, 'high');
});

test('detectCandlestickAnomalies returns empty array for quiet candles or disabled config', () => {
  const quiet = makeQuietCandles(30, 500);
  const quietResult = detectCandlestickAnomalies({
    symbol: 'BTCUSDT',
    timeframe: '4H',
    candles: quiet,
    config: DEFAULT_CANDLESTICK_MONITOR_CONFIG,
  });
  assert.equal(quietResult.length, 0);

  const disabledResult = detectCandlestickAnomalies({
    symbol: 'BTCUSDT',
    timeframe: '4H',
    candles: [
      ...quiet,
      {
        time: quiet[quiet.length - 1].time + 3600,
        open: 500,
        high: 620,
        low: 500,
        close: 610,
        volume: 9999,
      },
    ],
    config: {
      ...DEFAULT_CANDLESTICK_MONITOR_CONFIG,
      enabled: false,
    },
  });
  assert.equal(disabledResult.length, 0);
});
