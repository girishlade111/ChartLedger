import { generateExtendedHistoricalFixture } from './backtestingEngine';
import { detectDecimals, roundPrice, type OhlcvCandle } from './indicators';

export type CorrelationMethod = 'pearson' | 'spearman';

export interface CorrelationAssetDescriptor {
  id: string;
  symbol: string;
  name: string;
  market: 'Crypto' | 'Forex' | 'Indices' | 'Commodities';
  backtestFixtureKey?: 'btc_uptrend' | 'eurusd_range' | 'spx_pullback';
  liveBinanceSymbol?: string;
}

export const CORRELATION_ASSET_CATALOG: CorrelationAssetDescriptor[] = [
  {
    id: 'BTCUSDT',
    symbol: 'BTCUSDT',
    name: 'Bitcoin / Tether',
    market: 'Crypto',
    backtestFixtureKey: 'btc_uptrend',
    liveBinanceSymbol: 'BTCUSDT',
  },
  {
    id: 'ETHUSDT',
    symbol: 'ETHUSDT',
    name: 'Ethereum / Tether',
    market: 'Crypto',
    liveBinanceSymbol: 'ETHUSDT',
  },
  {
    id: 'SOLUSDT',
    symbol: 'SOLUSDT',
    name: 'Solana / Tether',
    market: 'Crypto',
    liveBinanceSymbol: 'SOLUSDT',
  },
  {
    id: 'SPX500',
    symbol: 'SPX500',
    name: 'S&P 500 Index',
    market: 'Indices',
    backtestFixtureKey: 'spx_pullback',
  },
  {
    id: 'EURUSD',
    symbol: 'EURUSD',
    name: 'Euro / US Dollar',
    market: 'Forex',
    backtestFixtureKey: 'eurusd_range',
  },
  {
    id: 'XAUUSD',
    symbol: 'XAUUSD',
    name: 'Gold Spot (XAU/USD)',
    market: 'Commodities',
  },
  {
    id: 'DXY',
    symbol: 'DXY',
    name: 'US Dollar Index',
    market: 'Forex',
  },
  {
    id: 'BNBUSDT',
    symbol: 'BNBUSDT',
    name: 'BNB / Tether',
    market: 'Crypto',
    liveBinanceSymbol: 'BNBUSDT',
  },
];

export const DEFAULT_CORRELATION_SYMBOLS = [
  'BTCUSDT',
  'ETHUSDT',
  'SOLUSDT',
  'SPX500',
  'EURUSD',
  'XAUUSD',
  'DXY',
];

export interface CorrelationAssetSeries {
  symbol: string;
  name: string;
  market: string;
  sourceType: 'backtest_engine_fixture' | 'live_public_spot' | 'derived_backtest_basket';
  sourceLabel: string;
  inUserBacktests?: boolean;
  candles: OhlcvCandle[];
}

export interface TimedReturn {
  time: number;
  ret: number;
}

export interface CorrelationCell {
  rowSymbol: string;
  colSymbol: string;
  value: number; // -1 to +1
  rSquared: number; // 0 to 1
  sampleSize: number;
  regime:
    | 'self'
    | 'strong_positive'
    | 'moderate_positive'
    | 'weak_neutral'
    | 'moderate_negative'
    | 'strong_negative';
}

export interface RollingCorrelationPoint {
  time: number;
  label: string;
  correlation: number;
}

export interface PairCorrelationSummary {
  symbolA: string;
  symbolB: string;
  correlation: number;
  rSquared: number;
  sampleSize: number;
  regime: CorrelationCell['regime'];
}

export interface AssetCorrelationStats {
  symbol: string;
  name: string;
  market: string;
  sourceType: CorrelationAssetSeries['sourceType'];
  sourceLabel: string;
  inUserBacktests: boolean;
  candleCount: number;
  lastClose: number;
  periodReturnPercent: number;
  annualizedVolatilityPercent: number;
  avgCorrelationWithBasket: number;
}

export interface CorrelationMatrixResult {
  method: CorrelationMethod;
  timeframe: '1H' | '4H' | '1D';
  candleCount: number;
  rollingWindow: number;
  symbols: string[];
  matrix: CorrelationCell[][];
  assetStats: AssetCorrelationStats[];
  summary: {
    averagePairwiseCorrelation: number;
    averageAbsoluteCorrelation: number;
    diversificationScore: number; // 0 - 100
    strongestPositivePair: PairCorrelationSummary | null;
    strongestNegativePair: PairCorrelationSummary | null;
    pairCount: number;
  };
  rollingByPair: Record<string, RollingCorrelationPoint[]>;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function formatUtcShort(unixSeconds: number): string {
  const d = new Date(unixSeconds * 1000);
  const mon = d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
  const day = d.getUTCDate();
  return `${mon} ${day}`;
}

export function makePairKey(symbolA: string, symbolB: string): string {
  return symbolA <= symbolB ? `${symbolA}::${symbolB}` : `${symbolB}::${symbolA}`;
}

/**
 * Computes period simple percentage returns from OHLCV closing prices.
 */
export function computeCloseReturns(candles: OhlcvCandle[]): TimedReturn[] {
  if (!Array.isArray(candles) || candles.length < 2) return [];
  const out: TimedReturn[] = [];
  for (let i = 1; i < candles.length; i++) {
    const prev = candles[i - 1].close;
    const curr = candles[i].close;
    if (Number.isFinite(prev) && prev > 0 && Number.isFinite(curr) && curr > 0) {
      out.push({
        time: candles[i].time,
        ret: (curr - prev) / prev,
      });
    }
  }
  return out;
}

/**
 * Aligns two timed return series by matching timestamps first; if fewer than 12
 * timestamps match (e.g. comparing live spot timestamps with a synthetic fixture),
 * aligns the trailing overlapping bars cleanly.
 */
export function alignReturnSeries(
  seriesA: TimedReturn[],
  seriesB: TimedReturn[]
): { times: number[]; x: number[]; y: number[] } {
  const mapB = new Map<number, number>();
  for (const pt of seriesB) {
    mapB.set(pt.time, pt.ret);
  }

  const matchedTimes: number[] = [];
  const matchedX: number[] = [];
  const matchedY: number[] = [];
  for (const pt of seriesA) {
    const bVal = mapB.get(pt.time);
    if (bVal !== undefined) {
      matchedTimes.push(pt.time);
      matchedX.push(pt.ret);
      matchedY.push(bVal);
    }
  }

  if (matchedX.length >= 12) {
    return { times: matchedTimes, x: matchedX, y: matchedY };
  }

  // Fallback tail alignment when timestamps are on different epoch grids
  const len = Math.min(seriesA.length, seriesB.length);
  const tailA = seriesA.slice(-len);
  const tailB = seriesB.slice(-len);
  return {
    times: tailA.map((p) => p.time),
    x: tailA.map((p) => p.ret),
    y: tailB.map((p) => p.ret),
  };
}

/**
 * Exact Pearson product-moment correlation coefficient r in [-1, 1].
 */
export function pearsonCorrelation(x: number[], y: number[]): number | null {
  const n = Math.min(x.length, y.length);
  if (n < 3) return null;

  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    sumX += x[i];
    sumY += y[i];
  }
  const meanX = sumX / n;
  const meanY = sumY / n;

  let cov = 0;
  let varX = 0;
  let varY = 0;
  for (let i = 0; i < n; i++) {
    const dx = x[i] - meanX;
    const dy = y[i] - meanY;
    cov += dx * dy;
    varX += dx * dx;
    varY += dy * dy;
  }

  const denom = Math.sqrt(varX * varY);
  if (!Number.isFinite(denom) || denom <= 1e-12) return 0;
  return clamp(cov / denom, -1, 1);
}

/**
 * Computes average ranks for Spearman correlation with proper tie-averaging.
 */
function computeAverageRanks(values: number[]): number[] {
  const indexed = values.map((v, idx) => ({ v, idx })).sort((a, b) => a.v - b.v);
  const ranks = new Array<number>(values.length);
  let i = 0;
  while (i < indexed.length) {
    let j = i;
    while (j + 1 < indexed.length && indexed[j + 1].v === indexed[i].v) {
      j++;
    }
    const avgRank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) {
      ranks[indexed[k].idx] = avgRank;
    }
    i = j + 1;
  }
  return ranks;
}

/**
 * Spearman rank-order correlation coefficient rho in [-1, 1].
 */
export function spearmanCorrelation(x: number[], y: number[]): number | null {
  const n = Math.min(x.length, y.length);
  if (n < 3) return null;
  const ranksX = computeAverageRanks(x.slice(0, n));
  const ranksY = computeAverageRanks(y.slice(0, n));
  return pearsonCorrelation(ranksX, ranksY);
}

export function computeCorrelation(
  x: number[],
  y: number[],
  method: CorrelationMethod = 'pearson'
): number {
  const val = method === 'spearman' ? spearmanCorrelation(x, y) : pearsonCorrelation(x, y);
  if (val === null || !Number.isFinite(val)) return 0;
  return Math.round(val * 1000) / 1000;
}

export function classifyCorrelationRegime(
  value: number,
  isSelf = false
): CorrelationCell['regime'] {
  if (isSelf) return 'self';
  if (value >= 0.65) return 'strong_positive';
  if (value >= 0.25) return 'moderate_positive';
  if (value <= -0.65) return 'strong_negative';
  if (value <= -0.25) return 'moderate_negative';
  return 'weak_neutral';
}

export function formatRegimeLabel(regime: CorrelationCell['regime']): string {
  switch (regime) {
    case 'self':
      return 'Identity (1.00)';
    case 'strong_positive':
      return 'Strong Positive';
    case 'moderate_positive':
      return 'Moderate Positive';
    case 'weak_neutral':
      return 'Low / Uncorrelated';
    case 'moderate_negative':
      return 'Moderate Inverse';
    case 'strong_negative':
      return 'Strong Inverse';
  }
}

/**
 * Computes rolling pairwise correlation over a sliding window.
 */
export function computeRollingCorrelationSeries(
  seriesA: TimedReturn[],
  seriesB: TimedReturn[],
  windowSize = 24,
  method: CorrelationMethod = 'pearson'
): RollingCorrelationPoint[] {
  const aligned = alignReturnSeries(seriesA, seriesB);
  const w = clamp(Math.round(windowSize), 8, Math.max(8, Math.floor(aligned.x.length / 2)));
  if (aligned.x.length < w) return [];

  const points: RollingCorrelationPoint[] = [];
  for (let i = w - 1; i < aligned.x.length; i++) {
    const sliceX = aligned.x.slice(i - w + 1, i + 1);
    const sliceY = aligned.y.slice(i - w + 1, i + 1);
    const r = computeCorrelation(sliceX, sliceY, method);
    points.push({
      time: aligned.times[i],
      label: formatUtcShort(aligned.times[i]),
      correlation: Math.round(r * 100) / 100,
    });
  }
  return points;
}

/**
 * Generates deterministic multi-asset historical OHLCV data directly reusing the
 * backtesting engine's historical fixtures (BTCUSDT, EURUSD, SPX500) and deriving
 * correlated/hedged cross-market assets on the identical timestamp grid.
 */
export function generateBacktestAlignedAssetSeries(
  symbolRaw: string,
  candleCount = 180,
  timeframe: '1H' | '4H' | '1D' = '4H'
): CorrelationAssetSeries {
  const symbol = symbolRaw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const count = clamp(Math.round(candleCount), 60, 300);

  const btcFx = generateExtendedHistoricalFixture('btc_uptrend', count, timeframe);
  const eurFx = generateExtendedHistoricalFixture('eurusd_range', count, timeframe);
  const spxFx = generateExtendedHistoricalFixture('spx_pullback', count, timeframe);

  if (symbol === 'BTCUSDT' || symbol === 'BTC') {
    return {
      symbol: 'BTCUSDT',
      name: 'Bitcoin / Tether',
      market: 'Crypto',
      sourceType: 'backtest_engine_fixture',
      sourceLabel: `Backtesting Engine (${btcFx.label})`,
      candles: btcFx.candles,
    };
  }
  if (symbol === 'EURUSD') {
    return {
      symbol: 'EURUSD',
      name: 'Euro / US Dollar',
      market: 'Forex',
      sourceType: 'backtest_engine_fixture',
      sourceLabel: `Backtesting Engine (${eurFx.label})`,
      candles: eurFx.candles,
    };
  }
  if (symbol === 'SPX500' || symbol === 'SPX' || symbol === 'SPY') {
    return {
      symbol: 'SPX500',
      name: 'S&P 500 Index',
      market: 'Indices',
      sourceType: 'backtest_engine_fixture',
      sourceLabel: `Backtesting Engine (${spxFx.label})`,
      candles: spxFx.candles,
    };
  }

  // Derive realistic cross-asset series on the exact same backtesting engine timestamps
  // using deterministic return factor mixing (zero Math.random).
  const btcRets = computeCloseReturns(btcFx.candles);
  const eurRets = computeCloseReturns(eurFx.candles);
  const spxRets = computeCloseReturns(spxFx.candles);

  type Recipe = {
    name: string;
    market: CorrelationAssetDescriptor['market'];
    basePrice: number;
    volBase: number;
    wBtc: number;
    wSpx: number;
    wEur: number;
    idioScale: number;
    phase: number;
    freq: number;
    drift: number;
  };

  const recipes: Record<string, Recipe> = {
    ETHUSDT: {
      name: 'Ethereum / Tether',
      market: 'Crypto',
      basePrice: 3180,
      volBase: 14500,
      wBtc: 0.88,
      wSpx: 0.16,
      wEur: 0.05,
      idioScale: 0.0085,
      phase: 0.7,
      freq: 0.53,
      drift: 0.00035,
    },
    SOLUSDT: {
      name: 'Solana / Tether',
      market: 'Crypto',
      basePrice: 178,
      volBase: 48000,
      wBtc: 0.96,
      wSpx: 0.22,
      wEur: -0.04,
      idioScale: 0.0155,
      phase: 1.9,
      freq: 0.71,
      drift: 0.0006,
    },
    BNBUSDT: {
      name: 'BNB / Tether',
      market: 'Crypto',
      basePrice: 612,
      volBase: 22000,
      wBtc: 0.68,
      wSpx: 0.14,
      wEur: 0.04,
      idioScale: 0.0095,
      phase: 2.5,
      freq: 0.44,
      drift: 0.00025,
    },
    XAUUSD: {
      name: 'Gold Spot (XAU/USD)',
      market: 'Commodities',
      basePrice: 2640,
      volBase: 8800,
      wBtc: 0.12,
      wSpx: -0.28,
      wEur: 0.54,
      idioScale: 0.0052,
      phase: 1.1,
      freq: 0.29,
      drift: 0.00018,
    },
    DXY: {
      name: 'US Dollar Index',
      market: 'Forex',
      basePrice: 104.2,
      volBase: 5100,
      wBtc: -0.14,
      wSpx: -0.22,
      wEur: -0.78,
      idioScale: 0.0036,
      phase: 0.4,
      freq: 0.61,
      drift: -0.00004,
    },
  };

  // Generic deterministic fallback recipe for any custom symbol from a user's saved backtest
  const hashSeed = symbol.split('').reduce((acc, ch, i) => acc + ch.charCodeAt(0) * (i + 3), 0);
  const recipe: Recipe = recipes[symbol] ?? {
    name: `${symbol} Historical Basket`,
    market: 'Crypto',
    basePrice: 40 + (hashSeed % 280),
    volBase: 12000,
    wBtc: 0.52 + ((hashSeed % 30) / 100),
    wSpx: 0.12,
    wEur: ((hashSeed % 20) - 10) / 100,
    idioScale: 0.012,
    phase: (hashSeed % 17) * 0.31,
    freq: 0.41 + (hashSeed % 9) * 0.05,
    drift: 0.0002,
  };

  const decimals = detectDecimals(recipe.basePrice);
  const candles: OhlcvCandle[] = [];
  let prevClose = recipe.basePrice;

  for (let i = 0; i < btcFx.candles.length; i++) {
    const ts = btcFx.candles[i].time;
    if (i === 0) {
      candles.push({
        time: ts,
        open: roundPrice(prevClose * 0.998, decimals),
        high: roundPrice(prevClose * 1.005, decimals),
        low: roundPrice(prevClose * 0.994, decimals),
        close: roundPrice(prevClose, decimals),
        volume: Math.round(recipe.volBase),
      });
      continue;
    }

    const rBtc = btcRets[i - 1]?.ret ?? 0;
    const rSpx = spxRets[i - 1]?.ret ?? 0;
    const rEur = eurRets[i - 1]?.ret ?? 0;
    const idio =
      Math.sin(i * recipe.freq + recipe.phase) * recipe.idioScale +
      Math.cos(i * (recipe.freq * 1.73) + recipe.phase * 0.6) * (recipe.idioScale * 0.55);

    const periodRet = clamp(
      recipe.wBtc * rBtc + recipe.wSpx * rSpx + recipe.wEur * rEur + idio + recipe.drift,
      -0.12,
      0.12
    );

    const open = prevClose;
    const close = Math.max(0.0001, open * (1 + periodRet));
    const wickSpread = Math.abs(close - open) * 0.45 + open * Math.max(0.0018, recipe.idioScale * 0.45);
    const high = Math.max(open, close) + wickSpread * (0.65 + 0.35 * Math.abs(Math.sin(i * 0.81)));
    const low = Math.max(
      0.0001,
      Math.min(open, close) - wickSpread * (0.65 + 0.35 * Math.abs(Math.cos(i * 0.67)))
    );
    const volume = Math.round(
      recipe.volBase * (0.75 + Math.abs(periodRet) * 40 + 0.25 * Math.abs(Math.sin(i * 0.45)))
    );

    candles.push({
      time: ts,
      open: roundPrice(open, decimals),
      high: roundPrice(high, decimals),
      low: roundPrice(low, decimals),
      close: roundPrice(close, decimals),
      volume,
    });
    prevClose = close;
  }

  return {
    symbol,
    name: recipe.name,
    market: recipe.market,
    sourceType: 'derived_backtest_basket',
    sourceLabel: `Backtesting Historical Basket (${count} ${timeframe} bars)`,
    candles,
  };
}

function barsPerYearForTimeframe(timeframe: '1H' | '4H' | '1D'): number {
  if (timeframe === '1H') return 24 * 365;
  if (timeframe === '1D') return 365;
  return 6 * 365;
}

/**
 * Calculates the full N x N asset correlation matrix, summary diversification KPIs,
 * per-asset statistics, and pairwise rolling correlations.
 */
export function buildCorrelationMatrix(
  assets: CorrelationAssetSeries[],
  options: {
    method?: CorrelationMethod;
    timeframe?: '1H' | '4H' | '1D';
    rollingWindow?: number;
  } = {}
): CorrelationMatrixResult {
  const method: CorrelationMethod = options.method || 'pearson';
  const timeframe: '1H' | '4H' | '1D' = options.timeframe || '4H';
  const rollingWindow = clamp(Math.round(options.rollingWindow ?? 24), 8, 60);

  if (assets.length < 2) {
    throw new Error('At least 2 assets with historical candles are required for correlation analysis.');
  }

  const symbols = assets.map((a) => a.symbol);
  const returnsBySymbol = new Map<string, TimedReturn[]>();
  for (const asset of assets) {
    returnsBySymbol.set(asset.symbol, computeCloseReturns(asset.candles));
  }

  const matrix: CorrelationCell[][] = [];
  const rollingByPair: Record<string, RollingCorrelationPoint[]> = {};
  const offDiagonalPairs: PairCorrelationSummary[] = [];

  for (let i = 0; i < assets.length; i++) {
    const row: CorrelationCell[] = [];
    const symA = assets[i].symbol;
    const retsA = returnsBySymbol.get(symA) || [];

    for (let j = 0; j < assets.length; j++) {
      const symB = assets[j].symbol;
      if (i === j) {
        row.push({
          rowSymbol: symA,
          colSymbol: symB,
          value: 1,
          rSquared: 1,
          sampleSize: retsA.length,
          regime: 'self',
        });
        continue;
      }

      const retsB = returnsBySymbol.get(symB) || [];
      const aligned = alignReturnSeries(retsA, retsB);
      const value = computeCorrelation(aligned.x, aligned.y, method);
      const rSquared = Math.round(value * value * 1000) / 1000;
      const regime = classifyCorrelationRegime(value, false);

      row.push({
        rowSymbol: symA,
        colSymbol: symB,
        value,
        rSquared,
        sampleSize: aligned.x.length,
        regime,
      });

      if (j > i) {
        offDiagonalPairs.push({
          symbolA: symA,
          symbolB: symB,
          correlation: value,
          rSquared,
          sampleSize: aligned.x.length,
          regime,
        });
        rollingByPair[makePairKey(symA, symB)] = computeRollingCorrelationSeries(
          retsA,
          retsB,
          rollingWindow,
          method
        );
      }
    }
    matrix.push(row);
  }

  // Portfolio-level diversification & extremes
  let sumCorr = 0;
  let sumAbsCorr = 0;
  let strongestPositivePair: PairCorrelationSummary | null = null;
  let strongestNegativePair: PairCorrelationSummary | null = null;

  for (const pair of offDiagonalPairs) {
    sumCorr += pair.correlation;
    sumAbsCorr += Math.abs(pair.correlation);
    if (!strongestPositivePair || pair.correlation > strongestPositivePair.correlation) {
      strongestPositivePair = pair;
    }
    if (!strongestNegativePair || pair.correlation < strongestNegativePair.correlation) {
      strongestNegativePair = pair;
    }
  }

  const pairCount = offDiagonalPairs.length;
  const averagePairwiseCorrelation =
    pairCount > 0 ? Math.round((sumCorr / pairCount) * 1000) / 1000 : 0;
  const averageAbsoluteCorrelation =
    pairCount > 0 ? Math.round((sumAbsCorr / pairCount) * 1000) / 1000 : 0;
  // Diversification score: 100 when average correlation <= 0, down to 0 when average correlation = +1
  const diversificationScore = Math.round(
    clamp((1 - Math.max(0, averagePairwiseCorrelation)) * 100, 0, 100)
  );

  const annualFactor = Math.sqrt(barsPerYearForTimeframe(timeframe));
  const assetStats: AssetCorrelationStats[] = assets.map((asset, i) => {
    const candles = asset.candles;
    const firstClose = candles[0]?.close ?? 0;
    const lastClose = candles[candles.length - 1]?.close ?? 0;
    const periodReturnPercent =
      firstClose > 0 ? Math.round(((lastClose - firstClose) / firstClose) * 10000) / 100 : 0;

    const rets = (returnsBySymbol.get(asset.symbol) || []).map((r) => r.ret);
    let stdDev = 0;
    if (rets.length > 1) {
      const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
      const variance = rets.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (rets.length - 1);
      stdDev = Math.sqrt(Math.max(0, variance));
    }
    const annualizedVolatilityPercent = Math.round(stdDev * annualFactor * 10000) / 100;

    let sumOther = 0;
    let countOther = 0;
    for (let j = 0; j < assets.length; j++) {
      if (i !== j) {
        sumOther += matrix[i][j].value;
        countOther++;
      }
    }
    const avgCorrelationWithBasket =
      countOther > 0 ? Math.round((sumOther / countOther) * 1000) / 1000 : 0;

    return {
      symbol: asset.symbol,
      name: asset.name,
      market: asset.market,
      sourceType: asset.sourceType,
      sourceLabel: asset.sourceLabel,
      inUserBacktests: Boolean(asset.inUserBacktests),
      candleCount: candles.length,
      lastClose,
      periodReturnPercent,
      annualizedVolatilityPercent,
      avgCorrelationWithBasket,
    };
  });

  return {
    method,
    timeframe,
    candleCount: Math.max(...assets.map((a) => a.candles.length)),
    rollingWindow,
    symbols,
    matrix,
    assetStats,
    summary: {
      averagePairwiseCorrelation,
      averageAbsoluteCorrelation,
      diversificationScore,
      strongestPositivePair,
      strongestNegativePair,
      pairCount,
    },
    rollingByPair,
  };
}

function escapeCsvCell(val: string | number): string {
  const s = String(val);
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

/**
 * Serializes a correlation matrix into a clean RFC-4180 CSV with formula-injection protection.
 */
export function buildCorrelationMatrixCsv(result: CorrelationMatrixResult): string {
  const header = ['Asset', ...result.symbols].map(escapeCsvCell).join(',');
  const rows = result.matrix.map((row, idx) => {
    const cells = [result.symbols[idx], ...row.map((c) => c.value.toFixed(3))];
    return cells.map(escapeCsvCell).join(',');
  });
  return [header, ...rows].join('\r\n');
}
