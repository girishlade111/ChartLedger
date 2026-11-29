import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { desc, eq } from 'drizzle-orm';
import { ThinkingLevel, Type } from '@google/genai';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import { backtestRuns } from '../../db/schema.ts';
import { AuthRequest, requireAuth } from '../../middleware/auth.ts';
import {
  buildCorrelationMatrix,
  CORRELATION_ASSET_CATALOG,
  DEFAULT_CORRELATION_SYMBOLS,
  generateBacktestAlignedAssetSeries,
  type CorrelationAssetSeries,
} from '../../utils/marketCorrelation.ts';
import {
  detectStructuralChartPatterns,
  extractSwingPivots,
  sanitizeAndGroundPatterns,
  type DetectedChartPattern,
} from '../../utils/chartPatterns.ts';
import { fetchCryptoMarketData } from '../marketData.ts';
import { getGeminiClient, normalizeProviderError } from '../ai/providerRegistry.ts';

const router = Router();

const correlationLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many market correlation requests. Please wait a moment.' },
});

const patternLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 25,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many AI pattern recognition requests. Please wait a moment.' },
});

const correlationMatrixSchema = z.object({
  symbols: z
    .array(z.string().trim().min(2).max(20))
    .min(2)
    .max(10)
    .default(DEFAULT_CORRELATION_SYMBOLS),
  timeframe: z.enum(['1H', '4H', '1D']).default('4H'),
  candleCount: z.number().int().min(60).max(300).default(180),
  method: z.enum(['pearson', 'spearman']).default('pearson'),
  dataSourceMode: z.enum(['backtest_fixtures', 'live_crypto']).default('backtest_fixtures'),
  rollingWindow: z.number().int().min(8).max(60).default(24),
});

const candleSchema = z.object({
  time: z.number().finite(),
  open: z.number().finite().positive(),
  high: z.number().finite().positive(),
  low: z.number().finite().positive(),
  close: z.number().finite().positive(),
  volume: z.number().finite().min(0),
});

const detectPatternsSchema = z.object({
  symbol: z.string().trim().min(1).max(32).default('CHART'),
  timeframe: z.string().trim().min(1).max(16).default('4H'),
  candles: z.array(candleSchema).min(20).max(300),
  mode: z.enum(['ai', 'structural']).default('ai'),
});

// List available correlation assets + user's symbols from saved backtest runs
router.get('/api/correlations/catalog', requireAuth, async (req: AuthRequest, res) => {
  try {
    const userId = req.dbUser!.id;
    const recentRuns = await db
      .select({
        symbol: backtestRuns.symbol,
        timeframe: backtestRuns.timeframe,
        dataSource: backtestRuns.dataSource,
        createdAt: backtestRuns.createdAt,
      })
      .from(backtestRuns)
      .where(eq(backtestRuns.userId, userId))
      .orderBy(desc(backtestRuns.createdAt))
      .limit(30);

    const userBacktestSymbols = Array.from(
      new Set(
        recentRuns
          .map((r) => r.symbol.trim().toUpperCase().replace(/[^A-Z0-9]/g, ''))
          .filter((s) => s.length >= 2 && s.length <= 16)
      )
    );

    res.json({
      catalog: CORRELATION_ASSET_CATALOG,
      defaultSymbols: DEFAULT_CORRELATION_SYMBOLS,
      userBacktestSymbols,
    });
  } catch (err) {
    console.error('Correlation catalog error:', err);
    res.status(500).json({ error: 'Failed to load market correlation catalog.' });
  }
});

// Calculate N x N asset correlation heatmap & rolling correlation curves from backtest historical data
router.post(
  '/api/correlations/matrix',
  requireAuth,
  correlationLimiter,
  async (req: AuthRequest, res) => {
    try {
      const parsed = correlationMatrixSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid market correlation parameters.' });
        return;
      }

      const userId = req.dbUser!.id;
      const { timeframe, candleCount, method, dataSourceMode, rollingWindow } = parsed.data;

      // Sanitize & deduplicate requested asset symbols
      const uniqueSymbols = Array.from(
        new Set(
          parsed.data.symbols
            .map((s) => s.trim().toUpperCase().replace(/[^A-Z0-9]/g, ''))
            .filter((s) => s.length >= 2 && s.length <= 16)
        )
      ).slice(0, 10);

      if (uniqueSymbols.length < 2) {
        res.status(400).json({ error: 'Select at least 2 distinct assets to compute correlations.' });
        return;
      }

      // Query user's saved backtests to annotate symbols that overlap their backtesting history
      const savedRuns = await db
        .select({ symbol: backtestRuns.symbol })
        .from(backtestRuns)
        .where(eq(backtestRuns.userId, userId))
        .orderBy(desc(backtestRuns.createdAt))
        .limit(50);

      const userBacktestSet = new Set(
        savedRuns.map((r) => r.symbol.trim().toUpperCase().replace(/[^A-Z0-9]/g, ''))
      );

      const assetSeries: CorrelationAssetSeries[] = await Promise.all(
        uniqueSymbols.map(async (sym) => {
          const catalogItem = CORRELATION_ASSET_CATALOG.find((c) => c.symbol === sym);
          if (dataSourceMode === 'live_crypto') {
            const live = await fetchCryptoMarketData(sym, timeframe, false);
            if (live && live.candles.length >= 30) {
              return {
                symbol: sym,
                name: catalogItem?.name || `${sym} Spot`,
                market: catalogItem?.market || 'Crypto',
                sourceType: 'live_public_spot' as const,
                sourceLabel: `${live.sourceName} (${live.candles.length} ${timeframe} bars)`,
                inUserBacktests: userBacktestSet.has(sym),
                candles: live.candles,
              };
            }
          }

          const fx = generateBacktestAlignedAssetSeries(sym, candleCount, timeframe);
          return {
            ...fx,
            inUserBacktests: userBacktestSet.has(fx.symbol) || userBacktestSet.has(sym),
          };
        })
      );

      const result = buildCorrelationMatrix(assetSeries, {
        method,
        timeframe,
        rollingWindow,
      });

      res.json({
        ...result,
        dataSourceMode,
        userBacktestSymbols: Array.from(userBacktestSet),
        computedAt: new Date().toISOString(),
      });
    } catch (err: any) {
      console.error('Market correlation matrix error:', err);
      res.status(400).json({ error: err?.message || 'Failed to compute market correlation matrix.' });
    }
  }
);

// AI-driven classical chart pattern recognition (Head and Shoulders, Double Bottoms, Double Tops, Triangles, Flags, Wedges)
router.post(
  '/api/patterns/detect',
  requireAuth,
  patternLimiter,
  async (req: AuthRequest, res) => {
    try {
      const parsed = detectPatternsSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid candlestick payload for pattern recognition.' });
        return;
      }

      const { candles, mode } = parsed.data;
      const symbol = parsed.data.symbol.toUpperCase().replace(/[^A-Z0-9/_-]/g, '').slice(0, 24) || 'CHART';
      const timeframe = parsed.data.timeframe.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || '4H';

      const lookback = candles.length >= 90 ? 3 : 2;
      const pivots = extractSwingPivots(candles, lookback);
      const structuralCandidates = detectStructuralChartPatterns(candles, 3);

      // Explicit local structural mode (e.g., deterministic offline scan or testing)
      if (mode === 'structural') {
        res.json({
          symbol,
          timeframe,
          provider: 'structural_engine',
          model: 'geometric-pivot-v1',
          patterns: structuralCandidates,
          pivotsCount: pivots.length,
          analyzedCandles: candles.length,
          disclaimer:
            'Automated geometric pattern detection is for technical research only and is not investment advice.',
        });
        return;
      }

      // Live Gemini AI pattern recognition using server-side @google/genai
      const client = getGeminiClient();
      if (!client) {
        res.status(503).json({
          error:
            'Gemini AI is not configured on the server. Verify GEMINI_API_KEY in Settings > Secrets, or run a local structural pattern scan.',
          canUseStructuralFallback: true,
        });
        return;
      }

      const model = process.env.AI_MODEL || 'gemini-4-hydrogen';
      const isGemini4 = model.includes('gemini-4');

      // Compact OHLCV + pivot summary so Gemini sees exact candle indices and prices cleanly
      const compactCandles = candles.map((c, idx) => ({
        i: idx,
        o: Number(c.open.toPrecision(6)),
        h: Number(c.high.toPrecision(6)),
        l: Number(c.low.toPrecision(6)),
        c: Number(c.close.toPrecision(6)),
      }));

      const compactPivots = pivots.slice(-24).map((p) => ({
        index: p.candleIndex,
        kind: p.kind,
        price: p.price,
      }));

      const candidateHints = structuralCandidates.map((p) => ({
        type: p.type,
        name: p.name,
        direction: p.direction,
        confidence: p.confidence,
        vertices: p.vertices.map((v) => ({
          label: v.label,
          candleIndex: v.candleIndex,
          price: v.price,
        })),
        breakoutLevel: p.breakoutLevel,
        targetPrice: p.targetPrice,
        invalidationPrice: p.invalidationPrice,
      }));

      const prompt = [
        `Analyze the OHLCV candlestick series for ${symbol} (${timeframe}, ${candles.length} bars, indices 0..${candles.length - 1}).`,
        `Identify 1 to 3 highest-conviction classical chart patterns actually present in the price geometry, prioritizing recognizable formations such as Head and Shoulders, Inverse Head and Shoulders, Double Bottom, Double Top, Ascending Triangle, Descending Triangle, Bull Flag, Rising Wedge, or Falling Wedge.`,
        `Every vertex candleIndex MUST be an integer in [0, ${candles.length - 1}] anchored to a real local swing high or swing low from the data, and every guideLine startIndex/endIndex must span valid candle indices (e.g. a Neckline, Resistance, or Support boundary).`,
        `Use neutral, non-advisory technical language in each rationale.`,
        ``,
        `Detected Swing Pivots: ${JSON.stringify(compactPivots)}`,
        `Geometric Candidate Hypotheses (verify, refine, or replace with better patterns supported by the candles): ${JSON.stringify(candidateHints)}`,
        `OHLCV Series: ${JSON.stringify(compactCandles)}`,
      ].join('\n');

      const response = await client.models.generateContent({
        model,
        contents: prompt,
        config: {
          systemInstruction:
            'You are an institutional technical-analysis chart pattern recognition engine. Output strictly grounded JSON matching the provided schema using exact candleIndex anchors from the OHLCV data. Never fabricate prices outside the observed range and never give personalized financial advice.',
          responseMimeType: 'application/json',
          ...(isGemini4 ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              patterns: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    type: {
                      type: Type.STRING,
                      description:
                        'One of: head_and_shoulders, inverse_head_and_shoulders, double_top, double_bottom, ascending_triangle, descending_triangle, bull_flag, rising_wedge, falling_wedge',
                    },
                    name: { type: Type.STRING },
                    direction: { type: Type.STRING, description: 'bullish, bearish, or neutral' },
                    confidence: { type: Type.NUMBER, description: 'Confidence score 40 to 95' },
                    status: { type: Type.STRING, description: 'forming, confirmed, or watch' },
                    vertices: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          label: { type: Type.STRING },
                          candleIndex: { type: Type.INTEGER },
                          price: { type: Type.NUMBER },
                        },
                        required: ['label', 'candleIndex', 'price'],
                      },
                    },
                    guideLines: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          label: { type: Type.STRING },
                          startIndex: { type: Type.INTEGER },
                          startPrice: { type: Type.NUMBER },
                          endIndex: { type: Type.INTEGER },
                          endPrice: { type: Type.NUMBER },
                          style: { type: Type.STRING, description: 'solid or dashed' },
                        },
                        required: ['label', 'startIndex', 'startPrice', 'endIndex', 'endPrice'],
                      },
                    },
                    breakoutLevel: { type: Type.NUMBER, nullable: true },
                    targetPrice: { type: Type.NUMBER, nullable: true },
                    invalidationPrice: { type: Type.NUMBER, nullable: true },
                    rationale: { type: Type.STRING },
                  },
                  required: ['type', 'name', 'direction', 'confidence', 'status', 'vertices', 'rationale'],
                },
              },
            },
            required: ['patterns'],
          },
        },
      });

      const rawText = (response.text ?? '{}').trim();
      let parsedJson: { patterns?: unknown[] } = {};
      try {
        parsedJson = JSON.parse(rawText);
      } catch {
        res.status(502).json({
          error: 'AI pattern recognition returned malformed JSON. Please retry.',
          canUseStructuralFallback: true,
        });
        return;
      }

      const grounded: DetectedChartPattern[] = sanitizeAndGroundPatterns(
        parsedJson.patterns ?? [],
        candles,
        'gemini_ai'
      );

      res.json({
        symbol,
        timeframe,
        provider: 'gemini',
        model,
        patterns: grounded,
        pivotsCount: pivots.length,
        analyzedCandles: candles.length,
        disclaimer:
          'AI-detected chart patterns are probabilistic technical observations for research only, not financial advice.',
      });
    } catch (error) {
      console.error('AI pattern recognition error:', error);
      const norm = normalizeProviderError(error);
      res.status(norm.statusCode).json({
        error: norm.message,
        canUseStructuralFallback: true,
      });
    }
  }
);

export default router;
