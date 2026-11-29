import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCorrelationMatrix,
  buildCorrelationMatrixCsv,
  computeCloseReturns,
  computeRollingCorrelationSeries,
  generateBacktestAlignedAssetSeries,
  makePairKey,
  pearsonCorrelation,
  spearmanCorrelation,
} from '../../src/utils/marketCorrelation';
import {
  computePatternScreenGeometry,
  detectStructuralChartPatterns,
  extractSwingPivots,
  sanitizeAndGroundPatterns,
} from '../../src/utils/chartPatterns';
import type { OhlcvCandle } from '../../src/utils/indicators';

function buildCandlesFromClosePath(closes: number[], startTime = 1762000000): OhlcvCandle[] {
  return closes.map((close, idx) => {
    const prev = idx > 0 ? closes[idx - 1] : close;
    const spread = Math.max(0.5, close * 0.008);
    return {
      time: startTime + idx * 14400,
      open: prev,
      high: Math.max(prev, close) + spread,
      low: Math.max(0.01, Math.min(prev, close) - spread),
      close,
      volume: 1000 + idx * 15,
    };
  });
}

test('pearsonCorrelation computes exact +1, -1, and intermediate linear correlations', () => {
  assert.equal(pearsonCorrelation([1, 2, 3, 4, 5], [2, 4, 6, 8, 10]), 1);
  assert.equal(pearsonCorrelation([1, 2, 3, 4, 5], [10, 8, 6, 4, 2]), -1);
  // Constant array returns 0 gracefully (zero variance)
  assert.equal(pearsonCorrelation([5, 5, 5, 5], [1, 2, 3, 4]), 0);
  // Too few points returns null
  assert.equal(pearsonCorrelation([1, 2], [2, 4]), null);
});

test('spearmanCorrelation computes rank correlation with tie averaging', () => {
  const mono = spearmanCorrelation([1, 2, 3, 4, 5], [1, 4, 9, 16, 25]);
  assert.ok(mono !== null && Math.abs(mono - 1) < 1e-9);

  const tied = spearmanCorrelation([1, 2, 2, 4, 5], [10, 8, 8, 4, 2]);
  assert.ok(tied !== null && Math.abs(tied - -1) < 1e-9);
});

test('buildCorrelationMatrix produces symmetric N x N matrix from backtest engine historical fixtures', () => {
  const assets = ['BTCUSDT', 'ETHUSDT', 'EURUSD', 'DXY', 'SPX500'].map((sym) =>
    generateBacktestAlignedAssetSeries(sym, 180, '4H')
  );
  const res = buildCorrelationMatrix(assets, {
    method: 'pearson',
    timeframe: '4H',
    rollingWindow: 24,
  });

  assert.equal(res.symbols.length, 5);
  assert.equal(res.matrix.length, 5);

  // Symmetry & diagonal = 1
  for (let i = 0; i < 5; i++) {
    assert.equal(res.matrix[i][i].value, 1);
    assert.equal(res.matrix[i][i].regime, 'self');
    for (let j = 0; j < 5; j++) {
      assert.equal(res.matrix[i][j].value, res.matrix[j][i].value);
      assert.ok(res.matrix[i][j].value >= -1 && res.matrix[i][j].value <= 1);
    }
  }

  // BTCUSDT and ETHUSDT should be strongly positively correlated; EURUSD and DXY strongly inverse
  const btcEth = res.matrix[0][1].value;
  const eurDxy = res.matrix[2][3].value;
  assert.ok(btcEth > 0.55, `Expected BTC/ETH positive correlation > 0.55, got ${btcEth}`);
  assert.ok(eurDxy < -0.55, `Expected EURUSD/DXY inverse correlation < -0.55, got ${eurDxy}`);

  // Diversification score is bounded 0..100
  assert.ok(res.summary.diversificationScore >= 0 && res.summary.diversificationScore <= 100);
  assert.ok(res.summary.strongestPositivePair !== null);
  assert.ok(res.summary.strongestNegativePair !== null);

  // Rolling correlation curves exist for off-diagonal pairs
  const key = makePairKey('BTCUSDT', 'ETHUSDT');
  assert.ok(Array.isArray(res.rollingByPair[key]));
  assert.ok(res.rollingByPair[key].length > 100);

  // Rolling series helper returns valid points in [-1, 1]
  const rolling = computeRollingCorrelationSeries(
    computeCloseReturns(assets[0].candles),
    computeCloseReturns(assets[1].candles),
    20,
    'spearman'
  );
  assert.ok(rolling.length > 100);
  assert.ok(rolling.every((pt) => pt.correlation >= -1 && pt.correlation <= 1));

  // CSV export renders header + 5 rows cleanly
  const csv = buildCorrelationMatrixCsv(res);
  const lines = csv.split('\r\n');
  assert.equal(lines.length, 6);
  assert.ok(lines[0].startsWith('Asset,BTCUSDT,ETHUSDT'));
});

test('detectStructuralChartPatterns accurately identifies a Head and Shoulders formation', () => {
  // Construct a clean Head and Shoulders price trajectory:
  // Rally -> Left Shoulder (~115) -> Neckline (~102) -> Head (~128) -> Neckline (~102) -> Right Shoulder (~115) -> Breakdown
  const path = [
    94, 96, 99, 102, 105, 109, 113, 115.5, 113, 109, 105, 102.5, 101.8, 104,
    108, 113, 119, 124, 128.5, 125, 119, 113, 107, 103, 102.0, 105,
    109, 113, 115.2, 112, 108, 104, 101, 98.5, 97, 96,
  ];
  const candles = buildCandlesFromClosePath(path);
  const pivots = extractSwingPivots(candles, 2);
  assert.ok(pivots.length >= 5);

  const patterns = detectStructuralChartPatterns(candles, 3);
  const hs = patterns.find((p) => p.type === 'head_and_shoulders');
  assert.ok(hs, `Expected head_and_shoulders pattern, got: ${patterns.map((p) => p.type).join(', ')}`);
  assert.equal(hs.direction, 'bearish');
  assert.equal(hs.vertices.length, 5);
  assert.equal(hs.vertices[0].label, 'Left Shoulder');
  assert.equal(hs.vertices[2].label, 'Head');
  assert.equal(hs.vertices[4].label, 'Right Shoulder');
  assert.ok(hs.vertices[2].price > hs.vertices[0].price);
  assert.ok(hs.vertices[2].price > hs.vertices[4].price);
  assert.ok(hs.guideLines.some((g) => g.label === 'Neckline'));
  assert.ok(hs.breakoutLevel !== null && hs.targetPrice !== null && hs.targetPrice < hs.breakoutLevel);
});

test('detectStructuralChartPatterns accurately identifies a Double Bottom formation', () => {
  // Downtrend -> Bottom 1 (~88) -> Neckline Peak (~104) -> Bottom 2 (~88.5) -> Breakout (~108)
  const path = [
    112, 109, 105, 101, 97, 93, 90, 88.2, 91, 95, 99, 102.5, 104.2,
    101, 97, 93, 90, 88.6, 91, 95, 99, 103, 106, 109, 111, 113,
  ];
  const candles = buildCandlesFromClosePath(path);
  const patterns = detectStructuralChartPatterns(candles, 3);
  const db = patterns.find((p) => p.type === 'double_bottom');
  assert.ok(db, `Expected double_bottom pattern, got: ${patterns.map((p) => p.type).join(', ')}`);
  assert.equal(db.direction, 'bullish');
  assert.equal(db.status, 'confirmed');
  assert.equal(db.vertices.length, 3);
  assert.equal(db.vertices[0].label, 'Bottom 1');
  assert.equal(db.vertices[1].label, 'Neckline Peak');
  assert.equal(db.vertices[2].label, 'Bottom 2');
  assert.ok(db.targetPrice !== null && db.breakoutLevel !== null && db.targetPrice > db.breakoutLevel);
});

test('sanitizeAndGroundPatterns clamps out-of-range AI indices and projects valid screen geometry', () => {
  const candles = buildCandlesFromClosePath(
    Array.from({ length: 30 }, (_, i) => 100 + Math.sin(i * 0.4) * 8)
  );

  const grounded = sanitizeAndGroundPatterns(
    [
      {
        type: 'double_bottom',
        name: 'Double Bottom',
        direction: 'bullish',
        confidence: 145, // should clamp to 98
        status: 'confirmed',
        vertices: [
          { label: 'Bottom 1', candleIndex: -5, price: 92 }, // clamps to index 0
          { label: 'Peak', candleIndex: 12, price: 108 },
          { label: 'Bottom 2', candleIndex: 999, price: 93 }, // clamps to index 29
        ],
        guideLines: [
          { label: 'Neckline', startIndex: 0, startPrice: 108, endIndex: 29, endPrice: 108, style: 'dashed' },
        ],
        breakoutLevel: 108,
        targetPrice: 118,
        invalidationPrice: 91,
        rationale: 'Clean W-bottom structure.',
      },
      {
        // Invalid pattern with only 1 vertex should be dropped
        type: 'double_top',
        vertices: [{ label: 'Only One', candleIndex: 5, price: 105 }],
      },
    ],
    candles,
    'gemini_ai'
  );

  assert.equal(grounded.length, 1);
  assert.equal(grounded[0].confidence, 98);
  assert.equal(grounded[0].vertices[0].candleIndex, 0);
  assert.equal(grounded[0].vertices[2].candleIndex, 29);
  assert.equal(grounded[0].vertices[0].time, candles[0].time);
  assert.equal(grounded[0].source, 'gemini_ai');

  const geom = computePatternScreenGeometry(
    grounded[0],
    (t) => ((t - candles[0].time) / (candles[29].time - candles[0].time)) * 600 + 20,
    (p) => 300 - (p - 85) * 8,
    640,
    340
  );
  assert.ok(geom !== null);
  assert.equal(geom.vertices.length, 3);
  assert.equal(geom.guideLines.length, 1);
  assert.ok(geom.zoneRight > geom.zoneLeft);
  assert.ok(geom.zoneBottom > geom.zoneTop);
});
