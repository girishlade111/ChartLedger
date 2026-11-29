export type AiSentimentLabel =
  | 'Strong Bearish'
  | 'Bearish'
  | 'Neutral'
  | 'Bullish'
  | 'Strong Bullish';

export type HeadlineChannel = 'news' | 'social';
export type HeadlineSentiment = 'bullish' | 'bearish' | 'neutral';

export interface NewsSocialHeadline {
  id: string;
  title: string;
  source: string;
  channel: HeadlineChannel;
  sentiment: HeadlineSentiment;
  score: number;
  publishedAt?: string;
  url?: string;
  summary?: string;
}

export interface GroundingCitation {
  title: string;
  uri: string;
}

export interface AiMarketSentimentReport {
  symbol: string;
  score: number;
  label: AiSentimentLabel;
  bullishPercent: number;
  bearishPercent: number;
  neutralPercent: number;
  summary: string;
  newsPulseSummary: string;
  socialPulseSummary: string;
  keyDrivers: string[];
  headlines: NewsSocialHeadline[];
  citations: GroundingCitation[];
  model: string;
  fetchedAt: string;
  disclaimer: string;
}

export interface GaugeNeedleGeometry {
  score: number;
  angleRad: number;
  angleDeg: number;
  tipX: number;
  tipY: number;
  baseLeftX: number;
  baseLeftY: number;
  baseRightX: number;
  baseRightY: number;
}

const DEFAULT_DISCLAIMER =
  'AI-aggregated news and social sentiment is informational research only and not financial advice.';

export function normalizeSentimentSymbol(raw: string): string {
  const cleaned = raw.trim().toUpperCase().replace(/\s+/g, '');
  if (!cleaned) return '';
  return cleaned.replace(/[^A-Z0-9./_-]/g, '').slice(0, 20);
}

export function isValidSentimentSymbol(raw: string): boolean {
  const normalized = normalizeSentimentSymbol(raw);
  return /^[A-Z0-9][A-Z0-9./_-]{1,19}$/.test(normalized);
}

export function isSafeHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 1024) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function clampScore(value: unknown, fallback = 50): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(100, Math.round(num)));
}

export function classifyAiSentimentLabel(score: number): AiSentimentLabel {
  const clamped = clampScore(score);
  if (clamped >= 75) return 'Strong Bullish';
  if (clamped >= 58) return 'Bullish';
  if (clamped <= 25) return 'Strong Bearish';
  if (clamped <= 42) return 'Bearish';
  return 'Neutral';
}

export function extractJsonFromModelText(rawText: string): unknown {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error('Model returned an empty response.');
  }

  try {
    return JSON.parse(trimmed);
  } catch {
    // Strip markdown code fences if present
    const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenceMatch && fenceMatch[1]) {
      return JSON.parse(fenceMatch[1].trim());
    }

    // Attempt to locate outer JSON object
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
    }

    throw new Error('Could not parse structured JSON from AI sentiment response.');
  }
}

export function normalizeSentimentBreakdown(
  rawBullish: unknown,
  rawBearish: unknown,
  rawNeutral: unknown,
  score: number
): { bullishPercent: number; bearishPercent: number; neutralPercent: number } {
  const b = Number(rawBullish);
  const r = Number(rawBearish);
  const n = Number(rawNeutral);

  const hasValidRaw =
    Number.isFinite(b) &&
    Number.isFinite(r) &&
    Number.isFinite(n) &&
    b >= 0 &&
    r >= 0 &&
    n >= 0 &&
    b + r + n > 0;

  if (!hasValidRaw) {
    const bullishPercent = clampScore(score);
    const bearishPercent = Math.max(0, 100 - bullishPercent - 12);
    const neutralPercent = Math.max(0, 100 - bullishPercent - bearishPercent);
    return { bullishPercent, bearishPercent, neutralPercent };
  }

  const total = b + r + n;
  const bullishPercent = Math.round((b / total) * 100);
  const bearishPercent = Math.round((r / total) * 100);
  const neutralPercent = Math.max(0, 100 - bullishPercent - bearishPercent);

  // Adjust rounding overflow if bullish + bearish > 100
  if (bullishPercent + bearishPercent > 100) {
    const excess = bullishPercent + bearishPercent - 100;
    if (bullishPercent >= bearishPercent) {
      return {
        bullishPercent: Math.max(0, bullishPercent - excess),
        bearishPercent,
        neutralPercent: 0,
      };
    }
    return {
      bullishPercent,
      bearishPercent: Math.max(0, bearishPercent - excess),
      neutralPercent: 0,
    };
  }

  return { bullishPercent, bearishPercent, neutralPercent };
}

function sanitizeText(value: unknown, maxLen: number, fallback = ''): string {
  if (typeof value !== 'string') return fallback;
  const normalized = value.replace(/\s+/g, ' ').trim();
  if (!normalized) return fallback;
  return normalized.slice(0, maxLen);
}

function sanitizeChannel(value: unknown): HeadlineChannel {
  if (typeof value === 'string' && value.toLowerCase().includes('social')) {
    return 'social';
  }
  return 'news';
}

function sanitizeHeadlineSentiment(value: unknown, score?: number): HeadlineSentiment {
  if (typeof value === 'string') {
    const lower = value.toLowerCase().trim();
    if (lower === 'bullish' || lower === 'positive') return 'bullish';
    if (lower === 'bearish' || lower === 'negative') return 'bearish';
    if (lower === 'neutral' || lower === 'mixed') return 'neutral';
  }
  if (typeof score === 'number' && Number.isFinite(score)) {
    if (score >= 58) return 'bullish';
    if (score <= 42) return 'bearish';
  }
  return 'neutral';
}

export function sanitizeGroundingCitations(rawCitations: unknown): GroundingCitation[] {
  if (!Array.isArray(rawCitations)) return [];
  const seen = new Set<string>();
  const result: GroundingCitation[] = [];

  for (const item of rawCitations) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const uri = obj.uri;
    if (!isSafeHttpUrl(uri)) continue;
    if (seen.has(uri)) continue;
    seen.add(uri);

    let fallbackTitle = uri;
    try {
      fallbackTitle = new URL(uri).hostname.replace(/^www\./, '');
    } catch {
      fallbackTitle = uri;
    }

    result.push({
      title: sanitizeText(obj.title, 120, fallbackTitle),
      uri,
    });

    if (result.length >= 10) break;
  }

  return result;
}

export function sanitizeAiSentimentPayload(
  rawJson: unknown,
  symbol: string,
  citations: GroundingCitation[],
  model: string,
  fetchedAt = new Date().toISOString()
): AiMarketSentimentReport {
  const normalizedSymbol = normalizeSentimentSymbol(symbol) || 'BTCUSDT';
  const obj = rawJson && typeof rawJson === 'object' ? (rawJson as Record<string, unknown>) : {};

  const score = clampScore(obj.score, 50);
  const label = classifyAiSentimentLabel(score);
  const { bullishPercent, bearishPercent, neutralPercent } = normalizeSentimentBreakdown(
    obj.bullishPercent,
    obj.bearishPercent,
    obj.neutralPercent,
    score
  );

  const summary = sanitizeText(
    obj.summary,
    420,
    `Current real-time news and social media tone for ${normalizedSymbol} is ${label.toLowerCase()} (${score}/100).`
  );

  const newsPulseSummary = sanitizeText(
    obj.newsPulseSummary,
    240,
    `Financial news coverage reflects ${label.toLowerCase()} positioning around ${normalizedSymbol}.`
  );

  const socialPulseSummary = sanitizeText(
    obj.socialPulseSummary,
    240,
    `Social media commentary shows ${bullishPercent}% bullish vs ${bearishPercent}% bearish mentions.`
  );

  const rawDrivers = Array.isArray(obj.keyDrivers) ? obj.keyDrivers : [];
  const keyDrivers: string[] = [];
  for (const d of rawDrivers) {
    const clean = sanitizeText(d, 140);
    if (clean) keyDrivers.push(clean);
    if (keyDrivers.length >= 5) break;
  }

  const rawHeadlines = Array.isArray(obj.headlines) ? obj.headlines : [];
  const headlines: NewsSocialHeadline[] = [];
  for (let i = 0; i < rawHeadlines.length; i++) {
    const entry = rawHeadlines[i];
    if (!entry || typeof entry !== 'object') continue;
    const h = entry as Record<string, unknown>;
    const title = sanitizeText(h.title, 200);
    if (!title) continue;

    const itemScore = clampScore(
      h.score,
      h.sentiment === 'bullish' ? 74 : h.sentiment === 'bearish' ? 28 : 50
    );
    const sentiment = sanitizeHeadlineSentiment(h.sentiment, itemScore);
    const channel = sanitizeChannel(h.channel);
    const source = sanitizeText(h.source, 64, channel === 'social' ? 'Social Pulse' : 'Market Wire');
    const publishedAt = sanitizeText(h.publishedAt, 48) || undefined;
    const summaryText = sanitizeText(h.summary, 220) || undefined;
    const url = isSafeHttpUrl(h.url) ? h.url : undefined;

    headlines.push({
      id: `hl-${i + 1}-${normalizedSymbol.toLowerCase()}`,
      title,
      source,
      channel,
      sentiment,
      score: itemScore,
      publishedAt,
      url,
      summary: summaryText,
    });

    if (headlines.length >= 8) break;
  }

  return {
    symbol: normalizedSymbol,
    score,
    label,
    bullishPercent,
    bearishPercent,
    neutralPercent,
    summary,
    newsPulseSummary,
    socialPulseSummary,
    keyDrivers,
    headlines,
    citations: sanitizeGroundingCitations(citations),
    model: sanitizeText(model, 80, 'gemini-4-hydrogen'),
    fetchedAt,
    disclaimer: DEFAULT_DISCLAIMER,
  };
}

export function scoreToGaugePoint(
  score: number,
  cx: number,
  cy: number,
  radius: number
): { x: number; y: number; angleRad: number } {
  const clamped = clampScore(score);
  // 0 -> PI (left), 50 -> PI/2 (top), 100 -> 0 (right)
  const angleRad = Math.PI * (1 - clamped / 100);
  const x = cx + Math.cos(angleRad) * radius;
  const y = cy - Math.sin(angleRad) * radius;
  return {
    x: Number(x.toFixed(2)),
    y: Number(y.toFixed(2)),
    angleRad,
  };
}

export function describeGaugeArc(
  cx: number,
  cy: number,
  radius: number,
  startScore: number,
  endScore: number
): string {
  const start = scoreToGaugePoint(startScore, cx, cy, radius);
  const end = scoreToGaugePoint(endScore, cx, cy, radius);
  return `M ${start.x} ${start.y} A ${radius} ${radius} 0 0 1 ${end.x} ${end.y}`;
}

export function computeGaugeNeedleGeometry(
  score: number,
  cx: number,
  cy: number,
  needleLength: number,
  baseHalfWidth = 5
): GaugeNeedleGeometry {
  const clamped = clampScore(score);
  const tip = scoreToGaugePoint(clamped, cx, cy, needleLength);
  const perpRad = tip.angleRad + Math.PI / 2;
  const baseLeftX = Number((cx + Math.cos(perpRad) * baseHalfWidth).toFixed(2));
  const baseLeftY = Number((cy - Math.sin(perpRad) * baseHalfWidth).toFixed(2));
  const baseRightX = Number((cx - Math.cos(perpRad) * baseHalfWidth).toFixed(2));
  const baseRightY = Number((cy + Math.sin(perpRad) * baseHalfWidth).toFixed(2));

  return {
    score: clamped,
    angleRad: tip.angleRad,
    angleDeg: Number(((tip.angleRad * 180) / Math.PI).toFixed(2)),
    tipX: tip.x,
    tipY: tip.y,
    baseLeftX,
    baseLeftY,
    baseRightX,
    baseRightY,
  };
}
