import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeTrendLineMetrics,
  computeTrendLineScreenSegment,
  findNearestCandleIndex,
  formatTrendLineSummary,
  hitTestTrendLine,
  isValidTrendLinePoint,
  pointToSegmentDistance,
  resolveTimeFromLogicalIndex,
  TREND_LINE_COLORS,
  type ChartTrendLine,
  type TrendLineScreenSegment,
} from '../../src/utils/trendLines';
import { buildAnalysisIndicatorsCsv } from '../../src/utils/csvExport';
import type { OhlcvCandle } from '../../src/utils/indicators';

const SAMPLE_CANDLES: OhlcvCandle[] = [
  { time: 1700000000, open: 100, high: 105, low: 98, close: 104, volume: 1200 },
  { time: 1700014400, open: 104, high: 109, low: 102, close: 108, volume: 1450 },
  { time: 1700028800, open: 108, high: 112, low: 106, close: 110, volume: 1600 },
  { time: 1700043200, open: 110, high: 115, low: 109, close: 114, volume: 1850 },
];

test('trendLines metrics, formatting, and logical time resolution behave accurately', () => {
  const rising = computeTrendLineMetrics(
    { time: 1700000000, price: 60000 },
    { time: 1700043200, price: 63000 }
  );
  assert.equal(rising.direction, 'rising');
  assert.equal(rising.priceDelta, 3000);
  assert.equal(rising.percentChange, 5);

  const falling = computeTrendLineMetrics(
    { time: 1700000000, price: 200 },
    { time: 1700043200, price: 180 }
  );
  assert.equal(falling.direction, 'falling');
  assert.equal(falling.percentChange, -10);

  const summary = formatTrendLineSummary({
    start: { time: 1700000000, price: 60000 },
    end: { time: 1700043200, price: 63000 },
  });
  assert.match(summary, /60,000\.00 → 63,000\.00 \(\+5\.00%\)/);

  assert.equal(resolveTimeFromLogicalIndex(SAMPLE_CANDLES, 2), 1700028800);
  // Extrapolates cleanly 2 bars past the end using candle interval (14400s)
  assert.equal(resolveTimeFromLogicalIndex(SAMPLE_CANDLES, 5), 1700043200 + 2 * 14400);
  // Extrapolates cleanly 1 bar before index 0
  assert.equal(resolveTimeFromLogicalIndex(SAMPLE_CANDLES, -1), 1700000000 - 14400);

  assert.equal(findNearestCandleIndex(SAMPLE_CANDLES, 1700014000), 1);
  assert.equal(isValidTrendLinePoint({ time: 1700000000, price: 100 }), true);
  assert.equal(isValidTrendLinePoint({ time: Number.NaN, price: 100 }), false);
});

test('trendLines screen projection and perpendicular hit-testing select accurately', () => {
  const line: ChartTrendLine = {
    id: 'tl_1',
    start: { time: 1700000000, price: 100 },
    end: { time: 1700043200, price: 114 },
    color: TREND_LINE_COLORS[0].hex,
    createdAt: '2026-11-29T00:00:00.000Z',
  };

  const seg = computeTrendLineScreenSegment(line, (pt) => ({
    x: pt.time === 1700000000 ? 100 : 300,
    y: pt.price === 100 ? 250 : 150,
  }));
  assert.ok(seg);
  assert.equal(seg.x1, 100);
  assert.equal(seg.y1, 250);
  assert.equal(seg.x2, 300);
  assert.equal(seg.y2, 150);

  // Returns null if projector fails (e.g., series not ready)
  const nullSeg = computeTrendLineScreenSegment(line, () => null);
  assert.equal(nullSeg, null);

  // Distance to horizontal line y=100 from x=0..100
  assert.equal(pointToSegmentDistance(50, 105, 0, 100, 100, 100), 5);
  assert.equal(pointToSegmentDistance(103, 104, 0, 100, 100, 100), 5);

  const segments: TrendLineScreenSegment[] = [
    { id: 'line_a', x1: 50, y1: 100, x2: 250, y2: 100, color: '#10B981' },
    { id: 'line_b', x1: 50, y1: 200, x2: 250, y2: 200, color: '#3B82F6' },
  ];
  assert.equal(hitTestTrendLine(150, 104, segments, 8), 'line_a');
  assert.equal(hitTestTrendLine(150, 196, segments, 8), 'line_b');
  assert.equal(hitTestTrendLine(150, 150, segments, 8), null);
});

test('buildAnalysisIndicatorsCsv formats financial indicator data and mitigates formula injection', () => {
  const csv = buildAnalysisIndicatorsCsv({
    title: 'BTC/USDT 4H Breakout, Q4',
    symbol: 'BTC/USDT',
    market: 'Crypto',
    timeframe: '4H',
    generatedAt: '2026-11-29T08:00:00.000Z',
    marketBias: 'bullish',
    technicalIndicators: [
      {
        name: 'RSI (14)',
        value: 63.42,
        available: true,
        sourceType: 'calculated_ohlcv',
        interpretation: 'Bullish momentum, not yet overbought',
        evidenceReferences: ['ohlcv_series', 'rsi_14'],
      },
      {
        name: 'MACD (12, 26, 9)',
        value: '+412.50 / Signal +320.10',
        available: true,
        sourceType: 'calculated_ohlcv',
        interpretation: 'Positive histogram expansion',
        evidenceReferences: ['ohlcv_series'],
      },
      {
        name: 'Custom Note Indicator',
        value: null,
        available: false,
        sourceType: 'unavailable',
        interpretation: '=CMD("evil") not available on screenshot',
        evidenceReferences: [],
      },
    ],
  });

  const lines = csv.split('\r\n');
  assert.equal(lines.length, 4);
  assert.equal(
    lines[0],
    'Report Title,Symbol,Market,Timeframe,Generated At (UTC),Market Bias,Indicator Name,Value,Available,Source Type,Interpretation,Evidence References'
  );
  // Title with comma is properly quoted per RFC 4180
  assert.match(lines[1], /^"BTC\/USDT 4H Breakout, Q4",BTC\/USDT,Crypto,4H,2026-11-29T08:00:00\.000Z,bullish,RSI \(14\),63\.42,true,calculated ohlcv,"Bullish momentum, not yet overbought",ohlcv_series; rsi_14$/);
  // Leading + in string value neutralized with single quote
  assert.ok(lines[2].includes("'+412.50 / Signal +320.10"));
  // Unavailable value rendered cleanly and leading = formula neutralized
  assert.ok(lines[3].includes(',Unavailable,false,unavailable,'));
  assert.ok(lines[3].includes(`"'=CMD(""evil"") not available on screenshot"`));
});
