import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { ThinkingLevel, Type } from '@google/genai';
import { z } from 'zod';
import { AuthRequest, requireAuth } from '../../middleware/auth.ts';
import { getGeminiClient, normalizeProviderError } from '../ai/providerRegistry.ts';
import {
  extractJsonFromModelText,
  isValidSentimentSymbol,
  normalizeSentimentSymbol,
  sanitizeAiSentimentPayload,
  type AiMarketSentimentReport,
  type GroundingCitation,
} from '../../utils/aiNewsSentiment.ts';

const router = Router();

const aiSentimentLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 25,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many real-time AI sentiment requests. Please wait a moment.' },
});

const querySchema = z.object({
  symbol: z.string().trim().min(2).max(24).default('BTCUSDT'),
  fresh: z.union([z.string(), z.boolean()]).optional(),
});

interface CacheEntry {
  report: AiMarketSentimentReport;
  expiresAt: number;
}

const CACHE_TTL_MS = 3 * 60 * 1000; // 3 minutes
const sentimentCache = new Map<string, CacheEntry>();

function pruneCache() {
  const now = Date.now();
  if (sentimentCache.size < 40) return;
  for (const [key, entry] of sentimentCache.entries()) {
    if (entry.expiresAt <= now) {
      sentimentCache.delete(key);
    }
  }
}

function extractCitationsFromResponse(response: any): GroundingCitation[] {
  const chunks = response?.candidates?.[0]?.groundingMetadata?.groundingChunks;
  if (!Array.isArray(chunks)) return [];
  const citations: GroundingCitation[] = [];
  for (const chunk of chunks) {
    const uri = chunk?.web?.uri;
    const title = chunk?.web?.title;
    if (typeof uri === 'string' && uri.trim().length > 0) {
      citations.push({
        uri: uri.trim(),
        title: typeof title === 'string' && title.trim() ? title.trim() : uri.trim(),
      });
    }
  }
  return citations;
}

async function handleNewsSocialSentiment(req: AuthRequest, res: any) {
  try {
    const rawInput =
      req.method === 'POST'
        ? req.body ?? {}
        : {
            symbol: typeof req.query.symbol === 'string' ? req.query.symbol : 'BTCUSDT',
            fresh: typeof req.query.fresh === 'string' ? req.query.fresh : undefined,
          };

    const parsed = querySchema.safeParse(rawInput);
    if (!parsed.success) {
      res.status(400).json({ error: 'Provide a valid ticker symbol (2–20 alphanumeric characters).' });
      return;
    }

    const normalizedSymbol = normalizeSentimentSymbol(parsed.data.symbol);
    if (!isValidSentimentSymbol(normalizedSymbol)) {
      res.status(400).json({ error: 'Invalid asset symbol format for sentiment aggregation.' });
      return;
    }

    const forceFresh =
      parsed.data.fresh === true ||
      parsed.data.fresh === '1' ||
      parsed.data.fresh === 'true';

    pruneCache();

    if (!forceFresh) {
      const cached = sentimentCache.get(normalizedSymbol);
      if (cached && cached.expiresAt > Date.now()) {
        res.json({
          report: cached.report,
          cached: true,
        });
        return;
      }
    }

    const client = getGeminiClient();
    if (!client) {
      res.status(503).json({
        error:
          'Gemini AI is not configured on the server. Verify GEMINI_API_KEY in Settings > Secrets to enable real-time news & social sentiment aggregation.',
      });
      return;
    }

    const model = process.env.AI_MODEL || 'gemini-4-hydrogen';
    const isGemini4 = model.includes('gemini-4');

    const prompt = [
      `Aggregate real-time financial news headlines and social media discussion (X/Twitter, Reddit, trading forums, market wires) for the asset "${normalizedSymbol}" over the past 24–72 hours using Google Search.`,
      `Synthesize an objective, quantitative bullish vs. bearish market sentiment score from 0 (extreme bearish) to 100 (extreme bullish), where 50 is neutral.`,
      `Return strictly valid JSON with:`,
      `- score: integer 0..100`,
      `- bullishPercent, bearishPercent, neutralPercent: integers summing to 100`,
      `- summary: 1–2 concise sentences explaining current market sentiment`,
      `- newsPulseSummary: 1 sentence summarizing financial press headlines`,
      `- socialPulseSummary: 1 sentence summarizing social media trader tone`,
      `- keyDrivers: array of 3–4 short bullet phrases driving sentiment right now`,
      `- headlines: array of 4–6 recent items (mix of channel "news" and channel "social"), each with title, source, channel ("news" or "social"), sentiment ("bullish", "bearish", or "neutral"), score (0..100), publishedAt (short relative or date string), summary (1 short sentence), and url (exact https URL if known from search, otherwise omit or empty string).`,
      `Use neutral institutional research phrasing; never provide financial advice.`,
    ].join('\n');

    const response = await client.models.generateContent({
      model,
      contents: prompt,
      config: {
        systemInstruction:
          'You are a real-time financial market sentiment aggregator. Use Google Search grounding to gather current news headlines and social media commentary for the requested ticker, and return strictly valid JSON matching the schema without markdown prose.',
        tools: [{ googleSearch: {} }],
        responseMimeType: 'application/json',
        ...(isGemini4 ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            score: { type: Type.NUMBER, description: 'Overall bullish vs bearish score 0 to 100' },
            bullishPercent: { type: Type.NUMBER, description: 'Bullish share 0 to 100' },
            bearishPercent: { type: Type.NUMBER, description: 'Bearish share 0 to 100' },
            neutralPercent: { type: Type.NUMBER, description: 'Neutral share 0 to 100' },
            summary: { type: Type.STRING },
            newsPulseSummary: { type: Type.STRING },
            socialPulseSummary: { type: Type.STRING },
            keyDrivers: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            headlines: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  source: { type: Type.STRING },
                  channel: { type: Type.STRING, description: 'news or social' },
                  sentiment: { type: Type.STRING, description: 'bullish, bearish, or neutral' },
                  score: { type: Type.NUMBER },
                  publishedAt: { type: Type.STRING },
                  summary: { type: Type.STRING },
                  url: { type: Type.STRING },
                },
                required: ['title', 'source', 'channel', 'sentiment', 'score'],
              },
            },
          },
          required: [
            'score',
            'bullishPercent',
            'bearishPercent',
            'neutralPercent',
            'summary',
            'newsPulseSummary',
            'socialPulseSummary',
            'keyDrivers',
            'headlines',
          ],
        },
      },
    });

    const rawText = (response.text ?? '').trim();
    let parsedJson: unknown;
    try {
      parsedJson = extractJsonFromModelText(rawText);
    } catch {
      res.status(502).json({
        error: 'AI sentiment aggregator returned malformed structured output. Please retry.',
      });
      return;
    }

    const citations = extractCitationsFromResponse(response);
    const report = sanitizeAiSentimentPayload(parsedJson, normalizedSymbol, citations, model);

    sentimentCache.set(normalizedSymbol, {
      report,
      expiresAt: Date.now() + CACHE_TTL_MS,
    });

    res.json({
      report,
      cached: false,
    });
  } catch (error) {
    console.error('AI news & social sentiment error:', error);
    const norm = normalizeProviderError(error);
    res.status(norm.statusCode).json({ error: norm.message });
  }
}

router.get('/api/sentiment/news-social', requireAuth, aiSentimentLimiter, handleNewsSocialSentiment);
router.post('/api/sentiment/news-social', requireAuth, aiSentimentLimiter, handleNewsSocialSentiment);

export default router;
