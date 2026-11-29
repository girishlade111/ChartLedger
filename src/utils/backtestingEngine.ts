import {
  ATR,
  BollingerBands,
  EMA,
  MACD,
  RSI,
  SMA,
  VWAP,
} from 'technicalindicators';
import {
  detectDecimals,
  roundPrice,
  type DemoScenarioId,
  type OhlcvCandle,
} from './indicators';

export type BacktestStrategyType =
  | 'ma_crossover'
  | 'rsi_reversion'
  | 'bollinger_bands'
  | 'macd_crossover'
  | 'custom_rules';

export type CustomIndicatorKind = 'ema' | 'sma' | 'rsi' | 'bb_lower' | 'bb_upper' | 'close';
export type RuleComparator = 'crosses_above' | 'crosses_below' | 'greater_than' | 'less_than';

export interface CustomIndicatorRule {
  leftKind: CustomIndicatorKind;
  leftPeriod: number;
  comparator: RuleComparator;
  rightMode: 'indicator' | 'value';
  rightKind?: CustomIndicatorKind;
  rightPeriod?: number;
  rightValue?: number;
}

export interface BacktestStrategyConfig {
  name?: string;
  symbol: string;
  timeframe: '1H' | '4H' | '1D';
  strategyType: BacktestStrategyType;
  initialCapital: number;
  positionSizePercent: number; // 10 - 100
  feeBps: number; // e.g., 10 = 0.10% per side
  stopLossPercent: number | null; // optional % stop-loss
  takeProfitPercent: number | null; // optional % take-profit
  // MA Crossover params
  maType?: 'EMA' | 'SMA';
  fastPeriod?: number;
  slowPeriod?: number;
  // RSI params
  rsiPeriod?: number;
  rsiOversold?: number;
  rsiOverbought?: number;
  // Bollinger params
  bbPeriod?: number;
  bbStdDev?: number;
  bbMode?: 'mean_reversion' | 'breakout';
  // MACD params
  macdFast?: number;
  macdSlow?: number;
  macdSignal?: number;
  // Custom indicator rules
  entryRule?: CustomIndicatorRule;
  exitRule?: CustomIndicatorRule;
}

export interface BacktestTrade {
  id: number;
  entryTime: number;
  exitTime: number;
  entryPrice: number;
  exitPrice: number;
  quantity: number;
  grossPnl: number;
  feesPaid: number;
  netPnl: number;
  returnPercent: number;
  holdingBars: number;
  exitReason: 'signal' | 'stop_loss' | 'take_profit' | 'end_of_period';
}

export interface BacktestEquityPoint {
  time: number;
  label: string;
  equity: number;
  buyAndHoldEquity: number;
  drawdownPercent: number;
  inPosition: boolean;
}

export interface BacktestBarIndicators {
  time: number;
  timestampUtc: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  fastMa: number | null;
  slowMa: number | null;
  rsi: number | null;
  macdLine: number | null;
  macdSignal: number | null;
  macdHistogram: number | null;
  bbUpper: number | null;
  bbMiddle: number | null;
  bbLower: number | null;
  atr14: number | null;
  vwap: number | null;
  signal: 'BUY' | 'SELL' | null;
  equity: number;
}

export interface BacktestPerformanceMetrics {
  initialCapital: number;
  finalEquity: number;
  netProfit: number;
  totalReturnPercent: number;
  buyAndHoldReturnPercent: number;
  alphaPercent: number;
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  winRatePercent: number;
  profitFactor: number;
  maxDrawdownPercent: number;
  sharpeRatio: number;
  avgWinPercent: number;
  avgLossPercent: number;
  expectancyUsd: number;
  totalFeesPaid: number;
  exposurePercent: number;
  candleCount: number;
}

export interface BacktestResult {
  config: BacktestStrategyConfig;
  metrics: BacktestPerformanceMetrics;
  trades: BacktestTrade[];
  equityCurve: BacktestEquityPoint[];
  bars: BacktestBarIndicators[];
  indicatorLabels: {
    fastMaLabel: string;
    slowMaLabel: string;
    rsiLabel: string;
    bbLabel: string;
    macdLabel: string;
  };
}

export const DEFAULT_BACKTEST_CONFIG: BacktestStrategyConfig = {
  name: 'EMA (9 / 21) Momentum Crossover',
  symbol: 'BTCUSDT',
  timeframe: '4H',
  strategyType: 'ma_crossover',
  initialCapital: 10000,
  positionSizePercent: 100,
  feeBps: 10,
  stopLossPercent: 5,
  takeProfitPercent: 12,
  maType: 'EMA',
  fastPeriod: 9,
  slowPeriod: 21,
  rsiPeriod: 14,
  rsiOversold: 32,
  rsiOverbought: 68,
  bbPeriod: 20,
  bbStdDev: 2,
  bbMode: 'mean_reversion',
  macdFast: 12,
  macdSlow: 26,
  macdSignal: 9,
  entryRule: {
    leftKind: 'ema',
    leftPeriod: 9,
    comparator: 'crosses_above',
    rightMode: 'indicator',
    rightKind: 'ema',
    rightPeriod: 21,
  },
  exitRule: {
    leftKind: 'rsi',
    leftPeriod: 14,
    comparator: 'greater_than',
    rightMode: 'value',
    rightValue: 70,
  },
};

function alignRight<T>(totalLength: number, series: T[]): Array<T | null> {
  const pad = totalLength - series.length;
  if (pad <= 0) return series.slice(-totalLength);
  return [...Array<T | null>(pad).fill(null), ...series];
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

function computeSeriesForKind(
  kind: CustomIndicatorKind,
  period: number,
  closes: number[],
  stdDev = 2
): Array<number | null> {
  const safePeriod = clamp(Math.round(period || 14), 2, 100);
  if (kind === 'close') return closes.map((v) => v);
  if (kind === 'ema') return alignRight(closes.length, EMA.calculate({ period: safePeriod, values: closes }));
  if (kind === 'sma') return alignRight(closes.length, SMA.calculate({ period: safePeriod, values: closes }));
  if (kind === 'rsi') return alignRight(closes.length, RSI.calculate({ period: safePeriod, values: closes }));
  if (kind === 'bb_lower' || kind === 'bb_upper') {
    const bb = BollingerBands.calculate({ period: safePeriod, values: closes, stdDev });
    return alignRight(
      closes.length,
      bb.map((b) => (kind === 'bb_upper' ? b.upper : b.lower))
    );
  }
  return closes.map(() => null);
}

function evaluateRuleAtBar(
  rule: CustomIndicatorRule,
  idx: number,
  leftSeries: Array<number | null>,
  rightSeries: Array<number | null> | null
): boolean {
  const currL = leftSeries[idx];
  const prevL = idx > 0 ? leftSeries[idx - 1] : null;
  if (currL === null || !Number.isFinite(currL)) return false;

  const currR =
    rule.rightMode === 'value'
      ? Number(rule.rightValue ?? 0)
      : rightSeries
        ? rightSeries[idx]
        : null;
  const prevR =
    rule.rightMode === 'value'
      ? Number(rule.rightValue ?? 0)
      : rightSeries && idx > 0
        ? rightSeries[idx - 1]
        : null;

  if (currR === null || !Number.isFinite(currR)) return false;

  if (rule.comparator === 'greater_than') return currL > currR;
  if (rule.comparator === 'less_than') return currL < currR;
  if (prevL === null || prevR === null) return false;
  if (rule.comparator === 'crosses_above') return prevL <= prevR && currL > currR;
  if (rule.comparator === 'crosses_below') return prevL >= prevR && currL < currR;
  return false;
}

/**
 * Generates an extended deterministic historical OHLCV dataset (default 180 candles)
 * for repeatable offline/fixture backtesting across crypto, forex, and index regimes.
 */
export function generateExtendedHistoricalFixture(
  scenario: DemoScenarioId,
  candleCount = 180,
  timeframe: '1H' | '4H' | '1D' = '4H'
): { symbol: string; market: string; label: string; candles: OhlcvCandle[] } {
  const count = clamp(Math.round(candleCount), 60, 300);
  const stepSeconds = timeframe === '1H' ? 3600 : timeframe === '1D' ? 86400 : 14400;
  const endTs = 1764400000;
  const startTime = endTs - count * stepSeconds;

  let basePrice = 74000;
  let drift = 95;
  let amp = 2400;
  let volBase = 1650;
  let symbol = 'BTCUSDT';
  let market = 'Crypto';
  let label = `BTC/USDT · ${timeframe} Multi-Cycle Uptrend (${count} bars)`;

  if (scenario === 'eurusd_range') {
    basePrice = 1.082;
    drift = 0.00002;
    amp = 0.0115;
    volBase = 3400;
    symbol = 'EURUSD';
    market = 'Forex';
    label = `EUR/USD · ${timeframe} Mean-Reverting Range (${count} bars)`;
  } else if (scenario === 'spx_pullback') {
    basePrice = 5780;
    drift = 1.6;
    amp = 145;
    volBase = 92000;
    symbol = 'SPX500';
    market = 'Indices';
    label = `SPX500 · ${timeframe} Swing Pullback & Recovery (${count} bars)`;
  }

  const decimals = detectDecimals(basePrice);
  const candles: OhlcvCandle[] = [];
  let prevClose = basePrice;

  // Distinct scenario cycle parameters so Crypto, FX, and Equities move with realistic cross-market regimes
  const phaseMacro = scenario === 'eurusd_range' ? 2.15 : scenario === 'spx_pullback' ? 0.65 : 0;
  const freqMacro = scenario === 'eurusd_range' ? 0.23 : scenario === 'spx_pullback' ? 0.14 : 0.16;
  const freqSwing = scenario === 'eurusd_range' ? 0.59 : scenario === 'spx_pullback' ? 0.29 : 0.37;
  const phaseSwing = scenario === 'eurusd_range' ? 1.4 : scenario === 'spx_pullback' ? 2.6 : 0;
  const freqMicro = scenario === 'eurusd_range' ? 1.91 : scenario === 'spx_pullback' ? 1.13 : 1.43;
  const phaseMicro = scenario === 'eurusd_range' ? 2.2 : scenario === 'spx_pullback' ? 1.3 : 0.5;

  for (let i = 0; i < count; i++) {
    // Multi-frequency cycles create clean crossovers, oversold dips, and breakouts
    const macroCycle = Math.sin(i * freqMacro + phaseMacro) * amp;
    const swingCycle = Math.cos(i * freqSwing + phaseSwing) * (amp * 0.45);
    const microNoise = Math.sin(i * freqMicro + phaseMicro) * (amp * 0.18);

    let trendShift = drift * i;
    if (scenario === 'spx_pullback') {
      if (i > count * 0.35 && i < count * 0.65) {
        trendShift = drift * (count * 0.35) - drift * 1.8 * (i - count * 0.35);
      } else if (i >= count * 0.65) {
        const trough = drift * (count * 0.35) - drift * 1.8 * (count * 0.3);
        trendShift = trough + drift * 2.1 * (i - count * 0.65);
      }
    }

    const close = Math.max(basePrice * 0.25, basePrice + trendShift + macroCycle + swingCycle + microNoise);
    const open = prevClose;
    const spread = Math.abs(close - open);
    const wickUp = Math.abs(Math.sin(i * 2.17)) * (amp * 0.22) + spread * 0.25;
    const wickDown = Math.abs(Math.cos(i * 1.73)) * (amp * 0.22) + spread * 0.25;
    const high = Math.max(open, close) + wickUp;
    const low = Math.max(basePrice * 0.1, Math.min(open, close) - wickDown);

    candles.push({
      time: startTime + i * stepSeconds,
      open: roundPrice(open, decimals),
      high: roundPrice(high, decimals),
      low: roundPrice(low, decimals),
      close: roundPrice(close, decimals),
      volume: Math.round(volBase * (0.65 + Math.abs(Math.sin(i * 0.61)) * 1.15)),
    });
    prevClose = close;
  }

  return { symbol, market, label, candles };
}

/**
 * Pure deterministic technical-indicator backtesting engine.
 * Evaluates custom indicator parameters against historical OHLCV bars and returns
 * performance metrics, equity curve vs. Buy & Hold, full trade ledger, and aligned per-bar indicators.
 */
export function runBacktest(
  candles: OhlcvCandle[],
  rawConfig: Partial<BacktestStrategyConfig>
): BacktestResult {
  if (!Array.isArray(candles) || candles.length < 35) {
    throw new Error('At least 35 historical candles are required to run a backtest.');
  }

  const config: BacktestStrategyConfig = {
    ...DEFAULT_BACKTEST_CONFIG,
    ...rawConfig,
    symbol: (rawConfig.symbol || DEFAULT_BACKTEST_CONFIG.symbol).trim().toUpperCase(),
    timeframe: rawConfig.timeframe || DEFAULT_BACKTEST_CONFIG.timeframe,
    strategyType: rawConfig.strategyType || DEFAULT_BACKTEST_CONFIG.strategyType,
    initialCapital: clamp(Number(rawConfig.initialCapital ?? 10000), 100, 100_000_000),
    positionSizePercent: clamp(Number(rawConfig.positionSizePercent ?? 100), 5, 100),
    feeBps: clamp(Number(rawConfig.feeBps ?? 10), 0, 500),
    stopLossPercent:
      rawConfig.stopLossPercent !== null &&
      rawConfig.stopLossPercent !== undefined &&
      Number(rawConfig.stopLossPercent) > 0
        ? clamp(Number(rawConfig.stopLossPercent), 0.2, 90)
        : null,
    takeProfitPercent:
      rawConfig.takeProfitPercent !== null &&
      rawConfig.takeProfitPercent !== undefined &&
      Number(rawConfig.takeProfitPercent) > 0
        ? clamp(Number(rawConfig.takeProfitPercent), 0.2, 500)
        : null,
    maType: rawConfig.maType === 'SMA' ? 'SMA' : 'EMA',
    fastPeriod: clamp(Math.round(Number(rawConfig.fastPeriod ?? 9)), 2, 80),
    slowPeriod: clamp(Math.round(Number(rawConfig.slowPeriod ?? 21)), 3, 150),
    rsiPeriod: clamp(Math.round(Number(rawConfig.rsiPeriod ?? 14)), 2, 50),
    rsiOversold: clamp(Number(rawConfig.rsiOversold ?? 32), 5, 49),
    rsiOverbought: clamp(Number(rawConfig.rsiOverbought ?? 68), 51, 95),
    bbPeriod: clamp(Math.round(Number(rawConfig.bbPeriod ?? 20)), 5, 80),
    bbStdDev: clamp(Number(rawConfig.bbStdDev ?? 2), 0.5, 4),
    bbMode: rawConfig.bbMode === 'breakout' ? 'breakout' : 'mean_reversion',
    macdFast: clamp(Math.round(Number(rawConfig.macdFast ?? 12)), 2, 50),
    macdSlow: clamp(Math.round(Number(rawConfig.macdSlow ?? 26)), 4, 100),
    macdSignal: clamp(Math.round(Number(rawConfig.macdSignal ?? 9)), 2, 50),
  };

  if ((config.fastPeriod ?? 9) >= (config.slowPeriod ?? 21)) {
    config.slowPeriod = (config.fastPeriod ?? 9) + 5;
  }
  if ((config.macdFast ?? 12) >= (config.macdSlow ?? 26)) {
    config.macdSlow = (config.macdFast ?? 12) + 8;
  }

  const n = candles.length;
  const closes = candles.map((c) => c.close);
  const highs = candles.map((c) => c.high);
  const lows = candles.map((c) => c.low);
  const volumes = candles.map((c) => c.volume);
  const decimals = detectDecimals(closes[closes.length - 1]);

  const maCalc = config.maType === 'SMA' ? SMA : EMA;
  const fastMa = alignRight(n, maCalc.calculate({ period: config.fastPeriod!, values: closes }));
  const slowMa = alignRight(n, maCalc.calculate({ period: config.slowPeriod!, values: closes }));
  const rsiSeries = alignRight(n, RSI.calculate({ period: config.rsiPeriod!, values: closes }));
  const macdRaw = alignRight(
    n,
    MACD.calculate({
      values: closes,
      fastPeriod: config.macdFast!,
      slowPeriod: config.macdSlow!,
      signalPeriod: config.macdSignal!,
      SimpleMAOscillator: false,
      SimpleMASignal: false,
    })
  );
  const bbRaw = alignRight(
    n,
    BollingerBands.calculate({
      period: config.bbPeriod!,
      values: closes,
      stdDev: config.bbStdDev!,
    })
  );
  const atr14 = alignRight(n, ATR.calculate({ high: highs, low: lows, close: closes, period: 14 }));
  const hasVolume = volumes.some((v) => v > 0);
  const vwapSeries = hasVolume
    ? alignRight(n, VWAP.calculate({ high: highs, low: lows, close: closes, volume: volumes }))
    : Array<number | null>(n).fill(null);

  // Precompute custom rule series if strategyType === 'custom_rules'
  const entryRule = config.entryRule || DEFAULT_BACKTEST_CONFIG.entryRule!;
  const exitRule = config.exitRule || DEFAULT_BACKTEST_CONFIG.exitRule!;
  const customEntryLeft =
    config.strategyType === 'custom_rules'
      ? computeSeriesForKind(entryRule.leftKind, entryRule.leftPeriod, closes, config.bbStdDev)
      : null;
  const customEntryRight =
    config.strategyType === 'custom_rules' && entryRule.rightMode === 'indicator' && entryRule.rightKind
      ? computeSeriesForKind(entryRule.rightKind, entryRule.rightPeriod || 21, closes, config.bbStdDev)
      : null;
  const customExitLeft =
    config.strategyType === 'custom_rules'
      ? computeSeriesForKind(exitRule.leftKind, exitRule.leftPeriod, closes, config.bbStdDev)
      : null;
  const customExitRight =
    config.strategyType === 'custom_rules' && exitRule.rightMode === 'indicator' && exitRule.rightKind
      ? computeSeriesForKind(exitRule.rightKind, exitRule.rightPeriod || 21, closes, config.bbStdDev)
      : null;

  const feeRate = config.feeBps / 10000;
  let cash = config.initialCapital;
  let positionQty = 0;
  let entryPrice = 0;
  let entryTime = 0;
  let entryIdx = 0;
  let entryFee = 0;
  let totalFeesPaid = 0;
  let peakEquity = config.initialCapital;
  let maxDrawdownPercent = 0;
  let barsInPosition = 0;

  const firstClose = closes[0];
  const trades: BacktestTrade[] = [];
  const equityCurve: BacktestEquityPoint[] = [];
  const bars: BacktestBarIndicators[] = [];
  const barReturns: number[] = [];
  let prevEquity = config.initialCapital;

  for (let i = 0; i < n; i++) {
    const c = candles[i];
    let barSignal: 'BUY' | 'SELL' | null = null;

    // 1. Check stop-loss / take-profit intraday if currently long
    if (positionQty > 0 && i > entryIdx) {
      const stopPrice =
        config.stopLossPercent !== null ? entryPrice * (1 - config.stopLossPercent / 100) : null;
      const takePrice =
        config.takeProfitPercent !== null ? entryPrice * (1 + config.takeProfitPercent / 100) : null;

      let exitPriceTriggered: number | null = null;
      let exitReason: BacktestTrade['exitReason'] | null = null;

      if (stopPrice !== null && c.low <= stopPrice) {
        exitPriceTriggered = stopPrice;
        exitReason = 'stop_loss';
      } else if (takePrice !== null && c.high >= takePrice) {
        exitPriceTriggered = takePrice;
        exitReason = 'take_profit';
      }

      if (exitPriceTriggered !== null && exitReason !== null) {
        const grossProceeds = positionQty * exitPriceTriggered;
        const exitFee = grossProceeds * feeRate;
        const netProceeds = grossProceeds - exitFee;
        const entryCost = positionQty * entryPrice;
        const grossPnl = grossProceeds - entryCost;
        const netPnl = grossPnl - entryFee - exitFee;
        const retPct = entryCost > 0 ? (netPnl / entryCost) * 100 : 0;

        cash += netProceeds;
        totalFeesPaid += exitFee;
        trades.push({
          id: trades.length + 1,
          entryTime,
          exitTime: c.time,
          entryPrice: roundPrice(entryPrice, decimals),
          exitPrice: roundPrice(exitPriceTriggered, decimals),
          quantity: roundPrice(positionQty, 6),
          grossPnl: roundPrice(grossPnl, 2),
          feesPaid: roundPrice(entryFee + exitFee, 2),
          netPnl: roundPrice(netPnl, 2),
          returnPercent: roundPrice(retPct, 2),
          holdingBars: i - entryIdx,
          exitReason,
        });
        positionQty = 0;
        entryPrice = 0;
        barSignal = 'SELL';
      }
    }

    // 2. Evaluate strategy entry/exit signals on bar close
    let wantsEntry = false;
    let wantsExit = false;

    if (i > 0) {
      if (config.strategyType === 'ma_crossover') {
        const fCurr = fastMa[i];
        const fPrev = fastMa[i - 1];
        const sCurr = slowMa[i];
        const sPrev = slowMa[i - 1];
        if (fCurr !== null && fPrev !== null && sCurr !== null && sPrev !== null) {
          wantsEntry = fPrev <= sPrev && fCurr > sCurr;
          wantsExit = fPrev >= sPrev && fCurr < sCurr;
        }
      } else if (config.strategyType === 'rsi_reversion') {
        const rCurr = rsiSeries[i];
        const rPrev = rsiSeries[i - 1];
        if (rCurr !== null && rPrev !== null) {
          wantsEntry = rCurr <= config.rsiOversold! || (rPrev < config.rsiOversold! && rCurr >= config.rsiOversold!);
          wantsExit = rCurr >= config.rsiOverbought!;
        }
      } else if (config.strategyType === 'bollinger_bands') {
        const bCurr = bbRaw[i];
        if (bCurr) {
          if (config.bbMode === 'breakout') {
            wantsEntry = c.close > bCurr.upper;
            wantsExit = c.close < bCurr.middle;
          } else {
            wantsEntry = c.close <= bCurr.lower;
            wantsExit = c.close >= bCurr.upper || c.close >= bCurr.middle;
          }
        }
      } else if (config.strategyType === 'macd_crossover') {
        const mCurr = macdRaw[i];
        const mPrev = macdRaw[i - 1];
        if (
          mCurr &&
          mPrev &&
          mCurr.MACD !== undefined &&
          mCurr.signal !== undefined &&
          mPrev.MACD !== undefined &&
          mPrev.signal !== undefined
        ) {
          wantsEntry = mPrev.MACD <= mPrev.signal && mCurr.MACD > mCurr.signal;
          wantsExit = mPrev.MACD >= mPrev.signal && mCurr.MACD < mCurr.signal;
        }
      } else if (config.strategyType === 'custom_rules' && customEntryLeft && customExitLeft) {
        wantsEntry = evaluateRuleAtBar(entryRule, i, customEntryLeft, customEntryRight);
        wantsExit = evaluateRuleAtBar(exitRule, i, customExitLeft, customExitRight);
      }
    }

    if (positionQty === 0 && wantsEntry && barSignal !== 'SELL' && i < n - 1) {
      const allocation = cash * (config.positionSizePercent / 100);
      if (allocation > 0 && c.close > 0) {
        entryFee = allocation * feeRate;
        const netInvest = allocation - entryFee;
        positionQty = netInvest / c.close;
        cash -= allocation;
        entryPrice = c.close;
        entryTime = c.time;
        entryIdx = i;
        totalFeesPaid += entryFee;
        barSignal = 'BUY';
      }
    } else if (positionQty > 0 && (wantsExit || i === n - 1)) {
      const exitReason: BacktestTrade['exitReason'] = i === n - 1 && !wantsExit ? 'end_of_period' : 'signal';
      const grossProceeds = positionQty * c.close;
      const exitFee = grossProceeds * feeRate;
      const netProceeds = grossProceeds - exitFee;
      const entryCost = positionQty * entryPrice;
      const grossPnl = grossProceeds - entryCost;
      const netPnl = grossPnl - entryFee - exitFee;
      const retPct = entryCost > 0 ? (netPnl / entryCost) * 100 : 0;

      cash += netProceeds;
      totalFeesPaid += exitFee;
      trades.push({
        id: trades.length + 1,
        entryTime,
        exitTime: c.time,
        entryPrice: roundPrice(entryPrice, decimals),
        exitPrice: roundPrice(c.close, decimals),
        quantity: roundPrice(positionQty, 6),
        grossPnl: roundPrice(grossPnl, 2),
        feesPaid: roundPrice(entryFee + exitFee, 2),
        netPnl: roundPrice(netPnl, 2),
        returnPercent: roundPrice(retPct, 2),
        holdingBars: i - entryIdx,
        exitReason,
      });
      positionQty = 0;
      entryPrice = 0;
      barSignal = 'SELL';
    }

    if (positionQty > 0) barsInPosition += 1;

    const currentEquity = cash + positionQty * c.close;
    if (currentEquity > peakEquity) peakEquity = currentEquity;
    const ddPct = peakEquity > 0 ? ((peakEquity - currentEquity) / peakEquity) * 100 : 0;
    if (ddPct > maxDrawdownPercent) maxDrawdownPercent = ddPct;

    if (i > 0 && prevEquity > 0) {
      barReturns.push((currentEquity - prevEquity) / prevEquity);
    }
    prevEquity = currentEquity;

    const buyAndHoldEquity = firstClose > 0 ? config.initialCapital * (c.close / firstClose) : config.initialCapital;

    equityCurve.push({
      time: c.time,
      label: formatUtcShort(c.time),
      equity: roundPrice(currentEquity, 2),
      buyAndHoldEquity: roundPrice(buyAndHoldEquity, 2),
      drawdownPercent: roundPrice(ddPct, 2),
      inPosition: positionQty > 0,
    });

    const m = macdRaw[i];
    const b = bbRaw[i];
    bars.push({
      time: c.time,
      timestampUtc: new Date(c.time * 1000).toISOString(),
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
      fastMa: fastMa[i] !== null ? roundPrice(fastMa[i]!, decimals) : null,
      slowMa: slowMa[i] !== null ? roundPrice(slowMa[i]!, decimals) : null,
      rsi: rsiSeries[i] !== null ? roundPrice(rsiSeries[i]!, 2) : null,
      macdLine: m?.MACD !== undefined ? roundPrice(m.MACD, decimals) : null,
      macdSignal: m?.signal !== undefined ? roundPrice(m.signal, decimals) : null,
      macdHistogram: m?.histogram !== undefined ? roundPrice(m.histogram, decimals) : null,
      bbUpper: b?.upper !== undefined ? roundPrice(b.upper, decimals) : null,
      bbMiddle: b?.middle !== undefined ? roundPrice(b.middle, decimals) : null,
      bbLower: b?.lower !== undefined ? roundPrice(b.lower, decimals) : null,
      atr14: atr14[i] !== null ? roundPrice(atr14[i]!, decimals) : null,
      vwap: vwapSeries[i] !== null ? roundPrice(vwapSeries[i]!, decimals) : null,
      signal: barSignal,
      equity: roundPrice(currentEquity, 2),
    });
  }

  const finalEquity = equityCurve[equityCurve.length - 1]?.equity ?? config.initialCapital;
  const netProfit = finalEquity - config.initialCapital;
  const totalReturnPercent = ((finalEquity - config.initialCapital) / config.initialCapital) * 100;
  const buyAndHoldReturnPercent =
    firstClose > 0 ? ((closes[n - 1] - firstClose) / firstClose) * 100 : 0;
  const alphaPercent = totalReturnPercent - buyAndHoldReturnPercent;

  const winningTrades = trades.filter((t) => t.netPnl > 0);
  const losingTrades = trades.filter((t) => t.netPnl <= 0);
  const winRatePercent = trades.length > 0 ? (winningTrades.length / trades.length) * 100 : 0;

  const grossProfit = winningTrades.reduce((s, t) => s + t.netPnl, 0);
  const grossLoss = Math.abs(losingTrades.reduce((s, t) => s + t.netPnl, 0));
  const profitFactor =
    grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? 99.99 : 0;

  const avgWinPercent =
    winningTrades.length > 0
      ? winningTrades.reduce((s, t) => s + t.returnPercent, 0) / winningTrades.length
      : 0;
  const avgLossPercent =
    losingTrades.length > 0
      ? losingTrades.reduce((s, t) => s + t.returnPercent, 0) / losingTrades.length
      : 0;
  const expectancyUsd =
    trades.length > 0 ? trades.reduce((s, t) => s + t.netPnl, 0) / trades.length : 0;

  // Annualized Sharpe Ratio from bar returns
  let sharpeRatio = 0;
  if (barReturns.length > 2) {
    const mean = barReturns.reduce((s, r) => s + r, 0) / barReturns.length;
    const variance =
      barReturns.reduce((s, r) => s + (r - mean) ** 2, 0) / (barReturns.length - 1);
    const std = Math.sqrt(variance);
    const barsPerYear =
      config.timeframe === '1H' ? 24 * 365 : config.timeframe === '1D' ? 365 : 6 * 365;
    if (std > 1e-9) {
      sharpeRatio = (mean / std) * Math.sqrt(barsPerYear);
    }
  }

  return {
    config,
    metrics: {
      initialCapital: roundPrice(config.initialCapital, 2),
      finalEquity: roundPrice(finalEquity, 2),
      netProfit: roundPrice(netProfit, 2),
      totalReturnPercent: roundPrice(totalReturnPercent, 2),
      buyAndHoldReturnPercent: roundPrice(buyAndHoldReturnPercent, 2),
      alphaPercent: roundPrice(alphaPercent, 2),
      totalTrades: trades.length,
      winningTrades: winningTrades.length,
      losingTrades: losingTrades.length,
      winRatePercent: roundPrice(winRatePercent, 1),
      profitFactor: roundPrice(profitFactor, 2),
      maxDrawdownPercent: roundPrice(maxDrawdownPercent, 2),
      sharpeRatio: roundPrice(sharpeRatio, 2),
      avgWinPercent: roundPrice(avgWinPercent, 2),
      avgLossPercent: roundPrice(avgLossPercent, 2),
      expectancyUsd: roundPrice(expectancyUsd, 2),
      totalFeesPaid: roundPrice(totalFeesPaid, 2),
      exposurePercent: roundPrice((barsInPosition / n) * 100, 1),
      candleCount: n,
    },
    trades,
    equityCurve,
    bars,
    indicatorLabels: {
      fastMaLabel: `${config.maType}(${config.fastPeriod})`,
      slowMaLabel: `${config.maType}(${config.slowPeriod})`,
      rsiLabel: `RSI(${config.rsiPeriod})`,
      bbLabel: `BB(${config.bbPeriod}, ${config.bbStdDev})`,
      macdLabel: `MACD(${config.macdFast}, ${config.macdSlow}, ${config.macdSignal})`,
    },
  };
}
