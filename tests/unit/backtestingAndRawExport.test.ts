import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generateExtendedHistoricalFixture,
  runBacktest,
} from '../../src/utils/backtestingEngine';
import {
  buildBacktestExcelBytes,
  buildRawCandlesAndIndicatorsDataset,
  buildRawCandlesExcelBytes,
  buildExcelXlsxBytes,
} from '../../src/utils/rawDataExport';
import type { OhlcvCandle } from '../../src/utils/indicators';

test('runBacktest executes EMA crossover, RSI reversion, Bollinger, MACD, and custom indicator rules accurately', () => {
  const btcFixture = generateExtendedHistoricalFixture('btc_uptrend', 180, '4H');
  assert.equal(btcFixture.candles.length, 180);

  // 1. EMA (8/21) Crossover
  const emaRes = runBacktest(btcFixture.candles, {
    symbol: 'BTCUSDT',
    timeframe: '4H',
    strategyType: 'ma_crossover',
    maType: 'EMA',
    fastPeriod: 8,
    slowPeriod: 21,
    initialCapital: 10000,
    stopLossPercent: 5,
    takeProfitPercent: 12,
  });
  assert.equal(emaRes.bars.length, 180);
  assert.equal(emaRes.equityCurve.length, 180);
  assert.ok(emaRes.metrics.totalTrades >= 2, `Expected >=2 EMA crossover trades, got ${emaRes.metrics.totalTrades}`);
  assert.ok(Number.isFinite(emaRes.metrics.sharpeRatio));
  assert.ok(emaRes.metrics.maxDrawdownPercent >= 0);
  assert.equal(
    emaRes.metrics.winningTrades + emaRes.metrics.losingTrades,
    emaRes.metrics.totalTrades
  );

  // 2. RSI Mean Reversion on ranging EURUSD fixture
  const eurFixture = generateExtendedHistoricalFixture('eurusd_range', 180, '1H');
  const rsiRes = runBacktest(eurFixture.candles, {
    symbol: 'EURUSD',
    timeframe: '1H',
    strategyType: 'rsi_reversion',
    rsiPeriod: 14,
    rsiOversold: 35,
    rsiOverbought: 65,
    initialCapital: 10000,
  });
  assert.ok(rsiRes.metrics.totalTrades >= 2, `Expected >=2 RSI reversion trades, got ${rsiRes.metrics.totalTrades}`);

  // 3. Bollinger Bands Mean Reversion
  const bbRes = runBacktest(eurFixture.candles, {
    symbol: 'EURUSD',
    timeframe: '1H',
    strategyType: 'bollinger_bands',
    bbPeriod: 20,
    bbStdDev: 1.8,
    bbMode: 'mean_reversion',
  });
  assert.ok(bbRes.metrics.totalTrades >= 1, 'Expected >=1 Bollinger Bands trade');

  // 4. MACD Signal Crossover
  const macdRes = runBacktest(btcFixture.candles, {
    symbol: 'BTCUSDT',
    timeframe: '4H',
    strategyType: 'macd_crossover',
    macdFast: 12,
    macdSlow: 26,
    macdSignal: 9,
  });
  assert.ok(macdRes.metrics.totalTrades >= 2, 'Expected >=2 MACD crossover trades');

  // 5. Custom multi-condition indicator rules (EMA(7) crosses above EMA(18), exit when RSI(14) > 65)
  const customRes = runBacktest(btcFixture.candles, {
    symbol: 'BTCUSDT',
    timeframe: '4H',
    strategyType: 'custom_rules',
    entryRule: {
      leftKind: 'ema',
      leftPeriod: 7,
      comparator: 'crosses_above',
      rightMode: 'indicator',
      rightKind: 'ema',
      rightPeriod: 18,
    },
    exitRule: {
      leftKind: 'rsi',
      leftPeriod: 14,
      comparator: 'greater_than',
      rightMode: 'value',
      rightValue: 65,
    },
  });
  assert.ok(customRes.metrics.totalTrades >= 1, 'Expected >=1 custom-rule trade');
});

test('runBacktest enforces intraday stop-loss / take-profit exits and rejects insufficient candle count', () => {
  const shortSeries: OhlcvCandle[] = Array.from({ length: 20 }, (_, i) => ({
    time: 1760000000 + i * 3600,
    open: 100,
    high: 101,
    low: 99,
    close: 100,
    volume: 500,
  }));
  assert.throws(() => runBacktest(shortSeries, { strategyType: 'ma_crossover' }), /At least 35/);

  // Craft a series where RSI drops below 30 to trigger entry, then immediately rallies +15% to hit 8% take-profit
  const candles: OhlcvCandle[] = [];
  const startTs = 1761000000;
  let price = 120;
  for (let i = 0; i < 45; i++) {
    if (i < 25) {
      price -= 1.5; // steady decline drives RSI < 30
    } else if (i === 25) {
      price += 0.2;
    } else if (i === 26) {
      // Big spike high well above +8% take-profit
      candles.push({
        time: startTs + i * 3600,
        open: price,
        high: price * 1.18,
        low: price * 0.99,
        close: price * 1.12,
        volume: 2500,
      });
      price = price * 1.12;
      continue;
    } else {
      price += 0.1;
    }
    candles.push({
      time: startTs + i * 3600,
      open: price + 0.3,
      high: price + 0.6,
      low: price - 0.6,
      close: price,
      volume: 1000,
    });
  }

  const res = runBacktest(candles, {
    symbol: 'TESTUSDT',
    timeframe: '1H',
    strategyType: 'rsi_reversion',
    rsiPeriod: 14,
    rsiOversold: 30,
    rsiOverbought: 85,
    takeProfitPercent: 8,
    stopLossPercent: 5,
    feeBps: 0,
  });

  assert.ok(
    res.trades.some((t) => t.exitReason === 'take_profit'),
    `Expected at least one take_profit exit, got ${JSON.stringify(res.trades)}`
  );
});

test('rawDataExport aligns indicators per candle and builds standards-compliant multi-sheet Excel (.xlsx) archives', () => {
  const fx = generateExtendedHistoricalFixture('btc_uptrend', 80, '4H');
  const dataset = buildRawCandlesAndIndicatorsDataset({
    candles: fx.candles,
    symbol: 'BTCUSDT',
    timeframe: '4H',
    title: '=HYPERLINK("http://evil.test","BTC")',
  });

  assert.equal(dataset.candleCount, 80);
  assert.equal(dataset.candles.length, 80);
  assert.ok(dataset.summaryIndicators.length >= 6);
  const lastRow = dataset.candles[79];
  assert.ok(lastRow.sma20 !== null && lastRow.ema20 !== null && lastRow.rsi14 !== null);
  assert.ok(lastRow.bbUpper !== null && lastRow.atr14 !== null && lastRow.vwap !== null);

  // Build Raw Candles Excel (.xlsx)
  const rawXlsx = buildRawCandlesExcelBytes(dataset);
  assert.ok(rawXlsx instanceof Uint8Array);
  assert.ok(rawXlsx.length > 5000, `Expected substantial .xlsx size, got ${rawXlsx.length}`);
  // Verify ZIP PK\x03\x04 local file header magic bytes
  assert.equal(rawXlsx[0], 0x50);
  assert.equal(rawXlsx[1], 0x4b);
  assert.equal(rawXlsx[2], 0x03);
  assert.equal(rawXlsx[3], 0x04);

  const rawText = new TextDecoder().decode(rawXlsx);
  assert.ok(rawText.includes('[Content_Types].xml'));
  assert.ok(rawText.includes('xl/workbook.xml'));
  assert.ok(rawText.includes('xl/worksheets/sheet1.xml'));
  assert.ok(rawText.includes('Candles &amp; Indicators'));
  // Verify spreadsheet formula injection on untrusted title is neutralized with leading apostrophe
  assert.ok(rawText.includes(`&apos;=HYPERLINK(`) || rawText.includes(`'=HYPERLINK(`));

  // Build Backtest Excel (.xlsx) with 3 worksheets
  const btRes = runBacktest(fx.candles, { strategyType: 'ma_crossover', fastPeriod: 8, slowPeriod: 20 });
  const btXlsx = buildBacktestExcelBytes(btRes);
  assert.equal(btXlsx[0], 0x50);
  assert.equal(btXlsx[1], 0x4b);
  const btText = new TextDecoder().decode(btXlsx);
  assert.ok(btText.includes('Performance Summary'));
  assert.ok(btText.includes('xl/worksheets/sheet3.xml'));

  // Direct XML escaping check
  const tiny = buildExcelXlsxBytes([
    { name: 'Test<>Sheet', headers: ['Col & 1'], rows: [['=SUM(A1)', 42.5, true]] },
  ]);
  const tinyText = new TextDecoder().decode(tiny);
  assert.ok(tinyText.includes('Col &amp; 1'));
  assert.ok(tinyText.includes('<v>42.5</v>'));
});
