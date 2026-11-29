import crypto from 'node:crypto';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import { backtestRuns } from '../../db/schema.ts';
import { AuthRequest, requireAuth } from '../../middleware/auth.ts';
import {
  generateExtendedHistoricalFixture,
  runBacktest,
  type BacktestStrategyConfig,
} from '../../utils/backtestingEngine.ts';
import {
  buildBacktestExcelBytes,
  buildRawCandlesAndIndicatorsDataset,
  buildRawCandlesExcelBytes,
} from '../../utils/rawDataExport.ts';
import type { DemoScenarioId, OhlcvCandle } from '../../utils/indicators.ts';
import { fetchCryptoMarketData } from '../marketData.ts';

const router = Router();

const backtestLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many backtest requests. Please wait a moment.' },
});

const customRuleSchema = z.object({
  leftKind: z.enum(['ema', 'sma', 'rsi', 'bb_lower', 'bb_upper', 'close']),
  leftPeriod: z.number().int().min(2).max(100),
  comparator: z.enum(['crosses_above', 'crosses_below', 'greater_than', 'less_than']),
  rightMode: z.enum(['indicator', 'value']),
  rightKind: z.enum(['ema', 'sma', 'rsi', 'bb_lower', 'bb_upper', 'close']).optional(),
  rightPeriod: z.number().int().min(2).max(100).optional(),
  rightValue: z.number().finite().min(-1_000_000).max(10_000_000).optional(),
});

const candleSchema = z.object({
  time: z.number().finite(),
  open: z.number().finite().positive(),
  high: z.number().finite().positive(),
  low: z.number().finite().positive(),
  close: z.number().finite().positive(),
  volume: z.number().finite().min(0),
});

const runBacktestSchema = z.object({
  name: z.string().trim().min(1).max(140).optional(),
  symbol: z.string().trim().min(2).max(24).default('BTCUSDT'),
  timeframe: z.enum(['1H', '4H', '1D']).default('4H'),
  dataSourceMode: z
    .enum(['live', 'fixture_btc', 'fixture_eurusd', 'fixture_spx', 'custom_candles'])
    .default('fixture_btc'),
  candleCount: z.number().int().min(60).max(300).default(180),
  strategyType: z
    .enum(['ma_crossover', 'rsi_reversion', 'bollinger_bands', 'macd_crossover', 'custom_rules'])
    .default('ma_crossover'),
  initialCapital: z.number().finite().min(100).max(100_000_000).default(10000),
  positionSizePercent: z.number().finite().min(5).max(100).default(100),
  feeBps: z.number().finite().min(0).max(500).default(10),
  stopLossPercent: z.number().finite().min(0.2).max(90).nullable().optional(),
  takeProfitPercent: z.number().finite().min(0.2).max(500).nullable().optional(),
  maType: z.enum(['EMA', 'SMA']).optional(),
  fastPeriod: z.number().int().min(2).max(80).optional(),
  slowPeriod: z.number().int().min(3).max(150).optional(),
  rsiPeriod: z.number().int().min(2).max(50).optional(),
  rsiOversold: z.number().finite().min(5).max(49).optional(),
  rsiOverbought: z.number().finite().min(51).max(95).optional(),
  bbPeriod: z.number().int().min(5).max(80).optional(),
  bbStdDev: z.number().finite().min(0.5).max(4).optional(),
  bbMode: z.enum(['mean_reversion', 'breakout']).optional(),
  macdFast: z.number().int().min(2).max(50).optional(),
  macdSlow: z.number().int().min(4).max(100).optional(),
  macdSignal: z.number().int().min(2).max(50).optional(),
  entryRule: customRuleSchema.optional(),
  exitRule: customRuleSchema.optional(),
  candles: z.array(candleSchema).min(35).max(300).optional(),
  saveRun: z.boolean().optional().default(true),
});

const exportRawSchema = z.object({
  format: z.enum(['json', 'xlsx']).default('xlsx'),
  symbol: z.string().trim().min(1).max(32).default('CHART'),
  timeframe: z.string().trim().min(1).max(16).default('4H'),
  title: z.string().trim().min(1).max(160).optional(),
  candles: z.array(candleSchema).min(1).max(500),
});

function fixtureScenarioFromMode(mode: string): DemoScenarioId {
  if (mode === 'fixture_eurusd') return 'eurusd_range';
  if (mode === 'fixture_spx') return 'spx_pullback';
  return 'btc_uptrend';
}

function buildDefaultStrategyName(cfg: BacktestStrategyConfig): string {
  switch (cfg.strategyType) {
    case 'ma_crossover':
      return `${cfg.maType || 'EMA'} (${cfg.fastPeriod || 9}/${cfg.slowPeriod || 21}) Crossover · ${cfg.symbol}`;
    case 'rsi_reversion':
      return `RSI(${cfg.rsiPeriod || 14}) ${cfg.rsiOversold || 32}/${cfg.rsiOverbought || 68} Reversion · ${cfg.symbol}`;
    case 'bollinger_bands':
      return `Bollinger(${cfg.bbPeriod || 20}, ${cfg.bbStdDev || 2}) ${cfg.bbMode === 'breakout' ? 'Breakout' : 'Mean Rev'} · ${cfg.symbol}`;
    case 'macd_crossover':
      return `MACD(${cfg.macdFast || 12},${cfg.macdSlow || 26},${cfg.macdSignal || 9}) Crossover · ${cfg.symbol}`;
    case 'custom_rules':
      return `Custom Indicator Rules · ${cfg.symbol}`;
  }
}

router.get('/api/backtests', requireAuth, async (req: AuthRequest, res) => {
  try {
    const userId = req.dbUser!.id;
    const rows = await db
      .select()
      .from(backtestRuns)
      .where(eq(backtestRuns.userId, userId))
      .orderBy(desc(backtestRuns.createdAt))
      .limit(50);

    res.json({ runs: rows });
  } catch (err) {
    console.error('List backtest runs error:', err);
    res.status(500).json({ error: 'Failed to load backtest history.' });
  }
});

router.post('/api/backtests/run', requireAuth, backtestLimiter, async (req: AuthRequest, res) => {
  try {
    const parsed = runBacktestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid backtest configuration parameters.' });
      return;
    }

    const userId = req.dbUser!.id;
    const input = parsed.data;
    const safeSymbol = input.symbol.toUpperCase().replace(/[^A-Z0-9/_-]/g, '');

    let candles: OhlcvCandle[] = [];
    let dataSource = 'synthetic_fixture';
    let dataSourceLabel = 'Deterministic Historical Fixture';
    let resolvedSymbol = safeSymbol || 'BTCUSDT';

    if (input.dataSourceMode === 'custom_candles' && input.candles && input.candles.length >= 35) {
      candles = input.candles;
      dataSource = 'custom_ohlcv';
      dataSourceLabel = `Custom Historical OHLCV (${candles.length} bars)`;
    } else if (input.dataSourceMode === 'live') {
      const market = await fetchCryptoMarketData(resolvedSymbol, input.timeframe, true);
      if (market && market.candles.length >= 35) {
        candles = market.candles;
        resolvedSymbol = market.normalizedSymbol;
        dataSource = 'live_ohlcv';
        dataSourceLabel = `${market.sourceName} (${candles.length} ${input.timeframe} bars)`;
      } else {
        const fx = generateExtendedHistoricalFixture('btc_uptrend', input.candleCount, input.timeframe);
        candles = fx.candles;
        dataSource = 'synthetic_fallback';
        dataSourceLabel = `Historical Sample Fallback (${candles.length} ${input.timeframe} bars)`;
      }
    } else {
      const scenario = fixtureScenarioFromMode(input.dataSourceMode);
      const fx = generateExtendedHistoricalFixture(scenario, input.candleCount, input.timeframe);
      candles = fx.candles;
      resolvedSymbol = fx.symbol;
      dataSource = `synthetic_${scenario}`;
      dataSourceLabel = fx.label;
    }

    const strategyConfig: Partial<BacktestStrategyConfig> = {
      symbol: resolvedSymbol,
      timeframe: input.timeframe,
      strategyType: input.strategyType,
      initialCapital: input.initialCapital,
      positionSizePercent: input.positionSizePercent,
      feeBps: input.feeBps,
      stopLossPercent: input.stopLossPercent ?? null,
      takeProfitPercent: input.takeProfitPercent ?? null,
      maType: input.maType,
      fastPeriod: input.fastPeriod,
      slowPeriod: input.slowPeriod,
      rsiPeriod: input.rsiPeriod,
      rsiOversold: input.rsiOversold,
      rsiOverbought: input.rsiOverbought,
      bbPeriod: input.bbPeriod,
      bbStdDev: input.bbStdDev,
      bbMode: input.bbMode,
      macdFast: input.macdFast,
      macdSlow: input.macdSlow,
      macdSignal: input.macdSignal,
      entryRule: input.entryRule,
      exitRule: input.exitRule,
    };

    const result = runBacktest(candles, strategyConfig);
    const runName = (input.name || buildDefaultStrategyName(result.config)).slice(0, 140);
    result.config.name = runName;

    let savedRun: typeof backtestRuns.$inferSelect | null = null;
    if (input.saveRun) {
      const [inserted] = await db
        .insert(backtestRuns)
        .values({
          id: crypto.randomUUID(),
          userId,
          name: runName,
          symbol: result.config.symbol,
          timeframe: result.config.timeframe,
          dataSource,
          strategyType: result.config.strategyType,
          configJson: {
            ...result.config,
            dataSourceMode: input.dataSourceMode,
            candleCount: candles.length,
          } as unknown as Record<string, unknown>,
          metricsJson: result.metrics as unknown as Record<string, unknown>,
          tradesCount: result.metrics.totalTrades,
          totalReturnPercent: result.metrics.totalReturnPercent,
          winRatePercent: result.metrics.winRatePercent,
          maxDrawdownPercent: result.metrics.maxDrawdownPercent,
          sharpeRatio: result.metrics.sharpeRatio,
        })
        .returning();
      savedRun = inserted || null;
    }

    res.status(201).json({
      run: savedRun,
      dataSource,
      dataSourceLabel,
      result,
    });
  } catch (err: any) {
    console.error('Run backtest error:', err);
    res.status(400).json({ error: err?.message || 'Failed to execute backtest.' });
  }
});

router.get('/api/backtests/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    const userId = req.dbUser!.id;
    const [row] = await db
      .select()
      .from(backtestRuns)
      .where(and(eq(backtestRuns.id, req.params.id), eq(backtestRuns.userId, userId)))
      .limit(1);

    if (!row) {
      res.status(404).json({ error: 'Backtest run not found.' });
      return;
    }

    res.json({ run: row });
  } catch (err) {
    console.error('Get backtest error:', err);
    res.status(500).json({ error: 'Failed to load backtest run.' });
  }
});

router.delete('/api/backtests/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    const userId = req.dbUser!.id;
    const [deleted] = await db
      .delete(backtestRuns)
      .where(and(eq(backtestRuns.id, req.params.id), eq(backtestRuns.userId, userId)))
      .returning();

    if (!deleted) {
      res.status(404).json({ error: 'Backtest run not found.' });
      return;
    }

    res.json({ deleted: true, id: req.params.id });
  } catch (err) {
    console.error('Delete backtest error:', err);
    res.status(500).json({ error: 'Failed to delete backtest run.' });
  }
});

// Authenticated raw OHLCV + indicator export endpoint (JSON or Excel .xlsx)
router.post('/api/export/ohlcv', requireAuth, backtestLimiter, async (req: AuthRequest, res) => {
  try {
    const parsed = exportRawSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid candlestick export payload.' });
      return;
    }
    const { format, symbol, timeframe, title, candles } = parsed.data;
    const dataset = buildRawCandlesAndIndicatorsDataset({
      candles,
      symbol,
      timeframe,
      title,
    });
    const safeSym = dataset.symbol.replace(/[^A-Z0-9_-]/gi, '_').toLowerCase();
    const dateStamp = new Date().toISOString().slice(0, 10);

    if (format === 'json') {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="chartledger-${safeSym}-${dataset.timeframe.toLowerCase()}-${dateStamp}.json"`
      );
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(JSON.stringify(dataset, null, 2));
      return;
    }

    const bytes = buildRawCandlesExcelBytes(dataset);
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="chartledger-${safeSym}-${dataset.timeframe.toLowerCase()}-${dateStamp}.xlsx"`
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(Buffer.from(bytes));
  } catch (err) {
    console.error('Export OHLCV error:', err);
    res.status(500).json({ error: 'Failed to export raw candlestick data.' });
  }
});

// Helper re-export for completeness in server builds
export { buildBacktestExcelBytes };

export default router;
