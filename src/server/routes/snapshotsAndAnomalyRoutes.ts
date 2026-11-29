import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import {
  analyses,
  candlestickAlertEvents,
  chartSnapshots,
  portfolioHoldings,
  users,
  watchlistItems,
} from '../../db/schema.ts';
import { AuthRequest, requireAuth, resolveUserFromAuthHeader } from '../../middleware/auth.ts';
import {
  detectCandlestickAnomalies,
  normalizeCandlestickMonitorConfig,
  type CandlestickMonitorConfig,
} from '../../utils/candlestickAnomalyAlerts.ts';
import type { OhlcvCandle } from '../../utils/indicators.ts';
import { resolveConfinedPath, validateChartImageBuffer } from '../../utils/security.ts';
import { fetchCryptoMarketData } from '../marketData.ts';

const router = Router();
const SNAPSHOTS_DIR = path.resolve(process.cwd(), '.data', 'snapshots');

const snapshotLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many snapshot uploads. Please wait a moment.' },
});

const scanLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many candlestick scans. Please wait a moment.' },
});

async function ensureSnapshotsDir(): Promise<void> {
  await fs.mkdir(SNAPSHOTS_DIR, { recursive: true });
}

// =============================================================================
// 1. HIGH-RESOLUTION CHART SNAPSHOT GALLERY ROUTES
// =============================================================================

const createSnapshotSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  symbol: z.string().trim().min(1).max(32).optional(),
  timeframe: z.string().trim().min(1).max(16).optional(),
  analysisId: z.string().trim().min(1).max(80).optional().nullable(),
  imageBase64: z.string().min(64).max(11_000_000),
  trendLinesCount: z.number().int().min(0).max(500).optional(),
  notesCount: z.number().int().min(0).max(500).optional(),
  rsiEnabled: z.boolean().optional(),
  annotations: z.record(z.string(), z.unknown()).optional(),
});

router.get('/api/snapshots', requireAuth, async (req: AuthRequest, res) => {
  try {
    const userId = req.dbUser!.id;
    const rows = await db
      .select()
      .from(chartSnapshots)
      .where(eq(chartSnapshots.userId, userId))
      .orderBy(desc(chartSnapshots.createdAt))
      .limit(100);

    res.json({
      snapshots: rows.map((row) => ({
        id: row.id,
        analysisId: row.analysisId,
        title: row.title,
        symbol: row.symbol,
        timeframe: row.timeframe,
        mimeType: row.mimeType,
        sizeBytes: row.sizeBytes,
        width: row.width,
        height: row.height,
        trendLinesCount: row.trendLinesCount,
        notesCount: row.notesCount,
        rsiEnabled: row.rsiEnabled,
        annotationsJson: row.annotationsJson,
        imageUrl: `/api/snapshots/${row.id}/image`,
        createdAt: row.createdAt,
      })),
    });
  } catch (err) {
    console.error('List snapshots error:', err);
    res.status(500).json({ error: 'Failed to load chart snapshot gallery.' });
  }
});

router.post('/api/snapshots', requireAuth, snapshotLimiter, async (req: AuthRequest, res) => {
  try {
    const parsed = createSnapshotSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid chart snapshot payload.' });
      return;
    }

    const userId = req.dbUser!.id;
    const {
      title,
      symbol,
      timeframe,
      analysisId,
      imageBase64,
      trendLinesCount = 0,
      notesCount = 0,
      rsiEnabled = false,
      annotations = {},
    } = parsed.data;

    // Validate base64 data URL & strict PNG/JPEG/WebP magic bytes + dimensions
    const match = /^data:(image\/(?:png|jpeg|jpg|webp));base64,(.+)$/.exec(imageBase64);
    if (!match) {
      res.status(400).json({ error: 'Snapshot must be a valid base64-encoded PNG, JPEG, or WebP image.' });
      return;
    }

    const declaredMime = match[1];
    const buffer = Buffer.from(match[2], 'base64');
    const validation = validateChartImageBuffer(new Uint8Array(buffer), declaredMime);
    if (!validation.valid || !validation.mimeType) {
      res.status(400).json({ error: validation.error || 'Invalid snapshot image binary.' });
      return;
    }

    // Verify optional analysisId belongs to the authenticated user (tenant isolation)
    let verifiedAnalysisId: string | null = null;
    if (analysisId) {
      const [ownedAnalysis] = await db
        .select({ id: analyses.id })
        .from(analyses)
        .where(and(eq(analyses.id, analysisId), eq(analyses.userId, userId)))
        .limit(1);
      if (ownedAnalysis) {
        verifiedAnalysisId = ownedAnalysis.id;
      }
    }

    await ensureSnapshotsDir();
    const id = crypto.randomUUID();
    const ext =
      validation.mimeType === 'image/png'
        ? 'png'
        : validation.mimeType === 'image/webp'
          ? 'webp'
          : 'jpg';
    const safeFileName = `${id}.${ext}`;
    const absPath = resolveConfinedPath(SNAPSHOTS_DIR, safeFileName);
    await fs.writeFile(absPath, buffer);

    const safeSymbol = (symbol || 'CHART').toUpperCase().slice(0, 32);
    const safeTimeframe = (timeframe || '4H').toUpperCase().slice(0, 16);
    const safeTitle = (title || `${safeSymbol} (${safeTimeframe}) Annotated Snapshot`).slice(0, 160);

    const [saved] = await db
      .insert(chartSnapshots)
      .values({
        id,
        userId,
        analysisId: verifiedAnalysisId,
        title: safeTitle,
        symbol: safeSymbol,
        timeframe: safeTimeframe,
        mimeType: validation.mimeType,
        sizeBytes: buffer.length,
        width: validation.width ?? null,
        height: validation.height ?? null,
        storagePath: safeFileName,
        trendLinesCount,
        notesCount,
        rsiEnabled,
        annotationsJson: annotations,
      })
      .returning();

    res.status(201).json({
      snapshot: {
        id: saved.id,
        analysisId: saved.analysisId,
        title: saved.title,
        symbol: saved.symbol,
        timeframe: saved.timeframe,
        mimeType: saved.mimeType,
        sizeBytes: saved.sizeBytes,
        width: saved.width,
        height: saved.height,
        trendLinesCount: saved.trendLinesCount,
        notesCount: saved.notesCount,
        rsiEnabled: saved.rsiEnabled,
        annotationsJson: saved.annotationsJson,
        imageUrl: `/api/snapshots/${saved.id}/image`,
        createdAt: saved.createdAt,
      },
    });
  } catch (err) {
    console.error('Save snapshot error:', err);
    res.status(500).json({ error: 'Failed to save chart snapshot.' });
  }
});

// Authenticated owner-only snapshot PNG serving (supports ?token=... for <img src>)
router.get('/api/snapshots/:id/image', async (req, res) => {
  try {
    const queryToken = typeof req.query.token === 'string' ? req.query.token.trim() : '';
    const authHeader =
      req.headers.authorization || (queryToken ? `Bearer ${queryToken}` : undefined);
    const resolved = await resolveUserFromAuthHeader(authHeader);
    if (!resolved) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    const snapshotId = req.params.id;
    const [row] = await db
      .select()
      .from(chartSnapshots)
      .where(and(eq(chartSnapshots.id, snapshotId), eq(chartSnapshots.userId, resolved.user.id)))
      .limit(1);

    if (!row) {
      res.status(404).json({ error: 'Snapshot not found.' });
      return;
    }

    const absPath = resolveConfinedPath(SNAPSHOTS_DIR, row.storagePath);
    const data = await fs.readFile(absPath);
    res.setHeader('Content-Type', row.mimeType || 'image/png');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(data);
  } catch (err: any) {
    if (err?.code === 'ENOENT') {
      res.status(404).json({ error: 'Snapshot image file not found.' });
      return;
    }
    console.error('Serve snapshot image error:', err);
    res.status(500).json({ error: 'Failed to load snapshot image.' });
  }
});

router.delete('/api/snapshots/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    const userId = req.dbUser!.id;
    const snapshotId = req.params.id;

    const [deleted] = await db
      .delete(chartSnapshots)
      .where(and(eq(chartSnapshots.id, snapshotId), eq(chartSnapshots.userId, userId)))
      .returning();

    if (!deleted) {
      res.status(404).json({ error: 'Snapshot not found.' });
      return;
    }

    try {
      const absPath = resolveConfinedPath(SNAPSHOTS_DIR, deleted.storagePath);
      await fs.unlink(absPath);
    } catch {
      // File may already be removed
    }

    res.json({ deleted: true, id: snapshotId });
  } catch (err) {
    console.error('Delete snapshot error:', err);
    res.status(500).json({ error: 'Failed to delete snapshot.' });
  }
});

// =============================================================================
// 2. AUTOMATED CANDLESTICK PRICE SPIKE & VOLATILITY DROP MONITOR ROUTES
// =============================================================================

async function getUserCandlestickMonitorConfig(userId: number): Promise<CandlestickMonitorConfig> {
  const [u] = await db
    .select({ preferencesJson: users.preferencesJson })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  const prefs = (u?.preferencesJson || {}) as Record<string, unknown>;
  return normalizeCandlestickMonitorConfig(prefs.candlestickMonitor);
}

const updateConfigSchema = z.object({
  enabled: z.boolean().optional(),
  priceSpikeThresholdPercent: z.number().min(0.2).max(50).optional(),
  volatilityDropThresholdPercent: z.number().min(5).max(95).optional(),
  timeframe: z.enum(['1H', '4H', '1D']).optional(),
  symbols: z.array(z.string().min(2).max(20)).max(12).optional(),
});

const scanBodySchema = z
  .object({
    symbol: z.string().trim().min(2).max(20).optional(),
    timeframe: z.string().trim().min(1).max(10).optional(),
    candles: z
      .array(
        z.object({
          time: z.number().finite(),
          open: z.number().finite().positive(),
          high: z.number().finite().positive(),
          low: z.number().finite().positive(),
          close: z.number().finite().positive(),
          volume: z.number().finite().min(0),
        })
      )
      .max(250)
      .optional(),
  })
  .optional();

router.get('/api/candlestick-alerts', requireAuth, async (req: AuthRequest, res) => {
  try {
    const userId = req.dbUser!.id;
    const [config, events] = await Promise.all([
      getUserCandlestickMonitorConfig(userId),
      db
        .select()
        .from(candlestickAlertEvents)
        .where(eq(candlestickAlertEvents.userId, userId))
        .orderBy(desc(candlestickAlertEvents.createdAt))
        .limit(50),
    ]);

    const unacknowledgedCount = events.filter((e) => !e.acknowledged).length;
    res.json({ config, events, unacknowledgedCount });
  } catch (err) {
    console.error('Get candlestick alerts error:', err);
    res.status(500).json({ error: 'Failed to load candlestick alerts.' });
  }
});

router.put('/api/candlestick-alerts/config', requireAuth, async (req: AuthRequest, res) => {
  try {
    const parsed = updateConfigSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid candlestick alert monitor settings.' });
      return;
    }

    const userId = req.dbUser!.id;
    const [u] = await db
      .select({ preferencesJson: users.preferencesJson })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    const existingPrefs = (u?.preferencesJson || {}) as Record<string, unknown>;
    const current = normalizeCandlestickMonitorConfig(existingPrefs.candlestickMonitor);
    const nextConfig = normalizeCandlestickMonitorConfig({
      ...current,
      ...parsed.data,
    });

    await db
      .update(users)
      .set({
        preferencesJson: {
          ...existingPrefs,
          candlestickMonitor: nextConfig,
        },
        updatedAt: new Date(),
      })
      .where(eq(users.id, userId));

    res.json({ config: nextConfig });
  } catch (err) {
    console.error('Update candlestick monitor config error:', err);
    res.status(500).json({ error: 'Failed to update candlestick monitor settings.' });
  }
});

router.post('/api/candlestick-alerts/scan', requireAuth, scanLimiter, async (req: AuthRequest, res) => {
  try {
    const userId = req.dbUser!.id;
    const parsedBody = scanBodySchema.safeParse(req.body);
    if (!parsedBody.success) {
      res.status(400).json({ error: 'Invalid candlestick scan request.' });
      return;
    }

    const config = await getUserCandlestickMonitorConfig(userId);
    const newlyDetected: Array<typeof candlestickAlertEvents.$inferSelect> = [];
    const scannedSymbols: string[] = [];

    // Load recent existing alerts for deduplication by (symbol, timeframe, anomalyType, candleTime)
    const existingRows = await db
      .select()
      .from(candlestickAlertEvents)
      .where(eq(candlestickAlertEvents.userId, userId))
      .orderBy(desc(candlestickAlertEvents.createdAt))
      .limit(100);

    const existingKeys = new Set(
      existingRows.map(
        (r) => `${r.symbol}:${r.timeframe}:${r.anomalyType}:${r.candleTime}`
      )
    );

    const persistDetections = async (
      symbol: string,
      timeframe: string,
      candles: OhlcvCandle[]
    ) => {
      const detections = detectCandlestickAnomalies({
        symbol,
        timeframe,
        candles,
        config,
      });

      for (const det of detections) {
        if (existingKeys.has(det.dedupeKey)) continue;
        existingKeys.add(det.dedupeKey);
        const [inserted] = await db
          .insert(candlestickAlertEvents)
          .values({
            id: crypto.randomUUID(),
            userId,
            symbol: det.symbol,
            timeframe: det.timeframe,
            anomalyType: det.anomalyType,
            severity: det.severity,
            direction: det.direction,
            metricValue: det.metricValue,
            thresholdValue: det.thresholdValue,
            triggerPrice: det.triggerPrice,
            summary: det.summary,
            candleTime: Math.round(det.candleTime),
            acknowledged: false,
          })
          .returning();
        if (inserted) {
          newlyDetected.push(inserted);
        }
      }
    };

    if (config.enabled) {
      if (parsedBody.data?.candles && parsedBody.data.candles.length >= 2) {
        // Direct candlestick scan supplied from an active chart or test payload
        const sym = (parsedBody.data.symbol || 'BTCUSDT').toUpperCase().replace(/[^A-Z0-9/_-]/g, '');
        const tf = (parsedBody.data.timeframe || config.timeframe).toUpperCase();
        scannedSymbols.push(sym);
        await persistDetections(sym, tf, parsedBody.data.candles);
      } else {
        // Automated scan across user's configured symbols, holdings, watchlist, or default majors
        let targetSymbols = [...config.symbols];
        if (targetSymbols.length === 0) {
          const [holdings, watch] = await Promise.all([
            db
              .select({ symbol: portfolioHoldings.symbol })
              .from(portfolioHoldings)
              .where(eq(portfolioHoldings.userId, userId)),
            db
              .select({ symbol: watchlistItems.symbol })
              .from(watchlistItems)
              .where(eq(watchlistItems.userId, userId)),
          ]);
          const combined = new Set<string>();
          for (const h of holdings) combined.add(h.symbol.toUpperCase());
          for (const w of watch) combined.add(w.symbol.toUpperCase());
          targetSymbols = Array.from(combined).slice(0, 6);
          if (targetSymbols.length === 0) {
            targetSymbols = ['BTCUSDT', 'ETHUSDT'];
          }
        }

        await Promise.all(
          targetSymbols.map(async (sym) => {
            scannedSymbols.push(sym);
            try {
              const market = await fetchCryptoMarketData(sym, config.timeframe, true);
              if (market && market.candles.length >= 2) {
                await persistDetections(sym, config.timeframe, market.candles);
              }
            } catch {
              // Skip symbols without external OHLCV feed
            }
          })
        );
      }
    }

    const updatedEvents = await db
      .select()
      .from(candlestickAlertEvents)
      .where(eq(candlestickAlertEvents.userId, userId))
      .orderBy(desc(candlestickAlertEvents.createdAt))
      .limit(50);

    res.json({
      config,
      scannedSymbols,
      scannedAt: new Date().toISOString(),
      newlyDetected,
      events: updatedEvents,
      unacknowledgedCount: updatedEvents.filter((e) => !e.acknowledged).length,
    });
  } catch (err) {
    console.error('Candlestick alert scan error:', err);
    res.status(500).json({ error: 'Failed to scan candlestick market data.' });
  }
});

router.patch(
  '/api/candlestick-alerts/:id/acknowledge',
  requireAuth,
  async (req: AuthRequest, res) => {
    try {
      const userId = req.dbUser!.id;
      const eventId = req.params.id;
      const [updated] = await db
        .update(candlestickAlertEvents)
        .set({ acknowledged: true })
        .where(
          and(
            eq(candlestickAlertEvents.id, eventId),
            eq(candlestickAlertEvents.userId, userId)
          )
        )
        .returning();

      if (!updated) {
        res.status(404).json({ error: 'Candlestick alert event not found.' });
        return;
      }
      res.json({ event: updated });
    } catch (err) {
      console.error('Acknowledge candlestick alert error:', err);
      res.status(500).json({ error: 'Failed to acknowledge alert.' });
    }
  }
);

router.post(
  '/api/candlestick-alerts/acknowledge-all',
  requireAuth,
  async (req: AuthRequest, res) => {
    try {
      const userId = req.dbUser!.id;
      await db
        .update(candlestickAlertEvents)
        .set({ acknowledged: true })
        .where(eq(candlestickAlertEvents.userId, userId));
      res.json({ acknowledgedAll: true });
    } catch (err) {
      console.error('Acknowledge all candlestick alerts error:', err);
      res.status(500).json({ error: 'Failed to acknowledge alerts.' });
    }
  }
);

router.delete('/api/candlestick-alerts/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    const userId = req.dbUser!.id;
    const eventId = req.params.id;
    const [deleted] = await db
      .delete(candlestickAlertEvents)
      .where(
        and(
          eq(candlestickAlertEvents.id, eventId),
          eq(candlestickAlertEvents.userId, userId)
        )
      )
      .returning();

    if (!deleted) {
      res.status(404).json({ error: 'Candlestick alert event not found.' });
      return;
    }
    res.json({ deleted: true, id: eventId });
  } catch (err) {
    console.error('Delete candlestick alert error:', err);
    res.status(500).json({ error: 'Failed to delete alert event.' });
  }
});

export default router;
