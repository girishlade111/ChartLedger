import { detectDecimals, roundPrice, type OhlcvCandle } from './indicators';

export type ChartPatternType =
  | 'head_and_shoulders'
  | 'inverse_head_and_shoulders'
  | 'double_top'
  | 'double_bottom'
  | 'ascending_triangle'
  | 'descending_triangle'
  | 'bull_flag'
  | 'rising_wedge'
  | 'falling_wedge';

export interface SwingPivot {
  candleIndex: number;
  time: number;
  price: number;
  kind: 'high' | 'low';
}

export interface PatternVertex {
  label: string;
  candleIndex: number;
  time: number;
  price: number;
}

export interface PatternGuideLine {
  label: string;
  startTime: number;
  startPrice: number;
  endTime: number;
  endPrice: number;
  style: 'solid' | 'dashed';
}

export interface DetectedChartPattern {
  id: string;
  type: ChartPatternType;
  name: string;
  direction: 'bullish' | 'bearish' | 'neutral';
  confidence: number; // 0 - 100
  status: 'forming' | 'confirmed' | 'watch';
  startTime: number;
  endTime: number;
  vertices: PatternVertex[];
  guideLines: PatternGuideLine[];
  breakoutLevel: number | null;
  targetPrice: number | null;
  invalidationPrice: number | null;
  rationale: string;
  source: 'gemini_ai' | 'structural_engine';
}

export interface PatternScreenGeometry {
  pattern: DetectedChartPattern;
  color: string;
  fillColor: string;
  zoneLeft: number;
  zoneRight: number;
  zoneTop: number;
  zoneBottom: number;
  vertices: Array<{ label: string; x: number; y: number; price: number }>;
  guideLines: Array<{
    label: string;
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    style: 'solid' | 'dashed';
  }>;
  badgeX: number;
  badgeY: number;
}

const VALID_PATTERN_TYPES = new Set<ChartPatternType>([
  'head_and_shoulders',
  'inverse_head_and_shoulders',
  'double_top',
  'double_bottom',
  'ascending_triangle',
  'descending_triangle',
  'bull_flag',
  'rising_wedge',
  'falling_wedge',
]);

export const PATTERN_DISPLAY_NAMES: Record<ChartPatternType, string> = {
  head_and_shoulders: 'Head and Shoulders',
  inverse_head_and_shoulders: 'Inverse Head and Shoulders',
  double_top: 'Double Top',
  double_bottom: 'Double Bottom',
  ascending_triangle: 'Ascending Triangle',
  descending_triangle: 'Descending Triangle',
  bull_flag: 'Bull Flag',
  rising_wedge: 'Rising Wedge',
  falling_wedge: 'Falling Wedge',
};

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

/**
 * Extracts local swing highs and swing lows from OHLCV candles using a symmetric
 * lookback window, then merges consecutive same-type pivots keeping the stronger extreme.
 */
export function extractSwingPivots(candles: OhlcvCandle[], lookback = 3): SwingPivot[] {
  if (!Array.isArray(candles) || candles.length < lookback * 2 + 1) return [];
  const win = clamp(Math.round(lookback), 2, 8);
  const raw: SwingPivot[] = [];

  for (let i = win; i < candles.length - win; i++) {
    const curr = candles[i];
    let isHigh = true;
    let isLow = true;

    for (let j = i - win; j <= i + win; j++) {
      if (j === i) continue;
      if (candles[j].high > curr.high) isHigh = false;
      if (candles[j].low < curr.low) isLow = false;
      if (!isHigh && !isLow) break;
    }

    if (isHigh) {
      raw.push({
        candleIndex: i,
        time: curr.time,
        price: curr.high,
        kind: 'high',
      });
    } else if (isLow) {
      raw.push({
        candleIndex: i,
        time: curr.time,
        price: curr.low,
        kind: 'low',
      });
    }
  }

  // Enforce alternating high/low pivots by keeping the sharpest extreme when duplicates occur
  const merged: SwingPivot[] = [];
  for (const pivot of raw) {
    const last = merged[merged.length - 1];
    if (!last || last.kind !== pivot.kind) {
      merged.push(pivot);
    } else if (pivot.kind === 'high' && pivot.price > last.price) {
      merged[merged.length - 1] = pivot;
    } else if (pivot.kind === 'low' && pivot.price < last.price) {
      merged[merged.length - 1] = pivot;
    }
  }

  return merged;
}

function findLowestCandleBetween(
  candles: OhlcvCandle[],
  startIdx: number,
  endIdx: number
): { candleIndex: number; time: number; price: number } {
  let bestIdx = clamp(startIdx, 0, candles.length - 1);
  let bestPrice = candles[bestIdx].low;
  const hi = clamp(endIdx, bestIdx, candles.length - 1);
  for (let i = bestIdx; i <= hi; i++) {
    if (candles[i].low < bestPrice) {
      bestPrice = candles[i].low;
      bestIdx = i;
    }
  }
  return { candleIndex: bestIdx, time: candles[bestIdx].time, price: bestPrice };
}

function findHighestCandleBetween(
  candles: OhlcvCandle[],
  startIdx: number,
  endIdx: number
): { candleIndex: number; time: number; price: number } {
  let bestIdx = clamp(startIdx, 0, candles.length - 1);
  let bestPrice = candles[bestIdx].high;
  const hi = clamp(endIdx, bestIdx, candles.length - 1);
  for (let i = bestIdx; i <= hi; i++) {
    if (candles[i].high > bestPrice) {
      bestPrice = candles[i].high;
      bestIdx = i;
    }
  }
  return { candleIndex: bestIdx, time: candles[bestIdx].time, price: bestPrice };
}

/**
 * Pure geometric chart-pattern detector identifying Head and Shoulders,
 * Inverse Head and Shoulders, Double Bottoms, Double Tops, and Triangles.
 * Used both for deterministic unit tests / local previews and as structured
 * pivot candidate evidence supplied to Gemini AI pattern recognition.
 */
export function detectStructuralChartPatterns(
  candles: OhlcvCandle[],
  maxPatterns = 3
): DetectedChartPattern[] {
  if (!Array.isArray(candles) || candles.length < 20) return [];

  const lookback = candles.length >= 90 ? 3 : 2;
  const pivots = extractSwingPivots(candles, lookback);
  const highs = pivots.filter((p) => p.kind === 'high');
  const lows = pivots.filter((p) => p.kind === 'low');

  const lastClose = candles[candles.length - 1].close;
  const decimals = detectDecimals(lastClose);
  const candidates: DetectedChartPattern[] = [];

  // 1. Head and Shoulders (3 peaks: LS < Head > RS, shoulders roughly balanced)
  for (let i = highs.length - 3; i >= 0; i--) {
    const ls = highs[i];
    const head = highs[i + 1];
    const rs = highs[i + 2];
    if (rs.candleIndex - ls.candleIndex < 8) continue;

    const shoulderAvg = (ls.price + rs.price) / 2;
    const shoulderDiffPct = Math.abs(ls.price - rs.price) / Math.max(shoulderAvg, 1e-9);
    const headProminence = (head.price - Math.max(ls.price, rs.price)) / Math.max(head.price, 1e-9);

    if (head.price > ls.price && head.price > rs.price && headProminence >= 0.012 && shoulderDiffPct <= 0.045) {
      const trough1 = findLowestCandleBetween(candles, ls.candleIndex, head.candleIndex);
      const trough2 = findLowestCandleBetween(candles, head.candleIndex, rs.candleIndex);
      const necklineAvg = (trough1.price + trough2.price) / 2;
      const patternHeight = head.price - necklineAvg;
      if (patternHeight <= 0) continue;

      const confirmed = lastClose < Math.min(trough1.price, trough2.price);
      const confidence = Math.round(
        clamp(68 + (0.045 - shoulderDiffPct) * 320 + Math.min(headProminence * 180, 14) + (confirmed ? 6 : 0), 60, 94)
      );

      candidates.push({
        id: `pat-hs-${ls.candleIndex}-${head.candleIndex}-${rs.candleIndex}`,
        type: 'head_and_shoulders',
        name: 'Head and Shoulders',
        direction: 'bearish',
        confidence,
        status: confirmed ? 'confirmed' : 'forming',
        startTime: ls.time,
        endTime: candles[Math.min(candles.length - 1, rs.candleIndex + 4)].time,
        vertices: [
          { label: 'Left Shoulder', candleIndex: ls.candleIndex, time: ls.time, price: roundPrice(ls.price, decimals) },
          { label: 'Neckline L', candleIndex: trough1.candleIndex, time: trough1.time, price: roundPrice(trough1.price, decimals) },
          { label: 'Head', candleIndex: head.candleIndex, time: head.time, price: roundPrice(head.price, decimals) },
          { label: 'Neckline R', candleIndex: trough2.candleIndex, time: trough2.time, price: roundPrice(trough2.price, decimals) },
          { label: 'Right Shoulder', candleIndex: rs.candleIndex, time: rs.time, price: roundPrice(rs.price, decimals) },
        ],
        guideLines: [
          {
            label: 'Neckline',
            startTime: trough1.time,
            startPrice: roundPrice(trough1.price, decimals),
            endTime: candles[Math.min(candles.length - 1, rs.candleIndex + 4)].time,
            endPrice: roundPrice(trough2.price, decimals),
            style: 'dashed',
          },
        ],
        breakoutLevel: roundPrice(necklineAvg, decimals),
        targetPrice: roundPrice(Math.max(0.0001, necklineAvg - patternHeight), decimals),
        invalidationPrice: roundPrice(rs.price, decimals),
        rationale: `Bearish reversal structure with central Head (${roundPrice(head.price, decimals)}) flanked by balanced shoulders near ${roundPrice(shoulderAvg, decimals)} and neckline support around ${roundPrice(necklineAvg, decimals)}.`,
        source: 'structural_engine',
      });
      break;
    }
  }

  // 2. Inverse Head and Shoulders (3 troughs: LS > Head < RS)
  for (let i = lows.length - 3; i >= 0; i--) {
    const ls = lows[i];
    const head = lows[i + 1];
    const rs = lows[i + 2];
    if (rs.candleIndex - ls.candleIndex < 8) continue;

    const shoulderAvg = (ls.price + rs.price) / 2;
    const shoulderDiffPct = Math.abs(ls.price - rs.price) / Math.max(shoulderAvg, 1e-9);
    const headDepth = (Math.min(ls.price, rs.price) - head.price) / Math.max(shoulderAvg, 1e-9);

    if (head.price < ls.price && head.price < rs.price && headDepth >= 0.012 && shoulderDiffPct <= 0.045) {
      const peak1 = findHighestCandleBetween(candles, ls.candleIndex, head.candleIndex);
      const peak2 = findHighestCandleBetween(candles, head.candleIndex, rs.candleIndex);
      const necklineAvg = (peak1.price + peak2.price) / 2;
      const patternHeight = necklineAvg - head.price;
      if (patternHeight <= 0) continue;

      const confirmed = lastClose > Math.max(peak1.price, peak2.price);
      const confidence = Math.round(
        clamp(68 + (0.045 - shoulderDiffPct) * 320 + Math.min(headDepth * 180, 14) + (confirmed ? 6 : 0), 60, 94)
      );

      candidates.push({
        id: `pat-ihs-${ls.candleIndex}-${head.candleIndex}-${rs.candleIndex}`,
        type: 'inverse_head_and_shoulders',
        name: 'Inverse Head and Shoulders',
        direction: 'bullish',
        confidence,
        status: confirmed ? 'confirmed' : 'forming',
        startTime: ls.time,
        endTime: candles[Math.min(candles.length - 1, rs.candleIndex + 4)].time,
        vertices: [
          { label: 'Left Shoulder', candleIndex: ls.candleIndex, time: ls.time, price: roundPrice(ls.price, decimals) },
          { label: 'Neckline L', candleIndex: peak1.candleIndex, time: peak1.time, price: roundPrice(peak1.price, decimals) },
          { label: 'Head', candleIndex: head.candleIndex, time: head.time, price: roundPrice(head.price, decimals) },
          { label: 'Neckline R', candleIndex: peak2.candleIndex, time: peak2.time, price: roundPrice(peak2.price, decimals) },
          { label: 'Right Shoulder', candleIndex: rs.candleIndex, time: rs.time, price: roundPrice(rs.price, decimals) },
        ],
        guideLines: [
          {
            label: 'Neckline',
            startTime: peak1.time,
            startPrice: roundPrice(peak1.price, decimals),
            endTime: candles[Math.min(candles.length - 1, rs.candleIndex + 4)].time,
            endPrice: roundPrice(peak2.price, decimals),
            style: 'dashed',
          },
        ],
        breakoutLevel: roundPrice(necklineAvg, decimals),
        targetPrice: roundPrice(necklineAvg + patternHeight, decimals),
        invalidationPrice: roundPrice(rs.price, decimals),
        rationale: `Bullish bottoming formation with deep Head trough (${roundPrice(head.price, decimals)}), balanced shoulders near ${roundPrice(shoulderAvg, decimals)}, and neckline resistance at ${roundPrice(necklineAvg, decimals)}.`,
        source: 'structural_engine',
      });
      break;
    }
  }

  // 3. Double Bottom (W-formation: 2 similar lows separated by a clear rebound peak)
  for (let i = lows.length - 2; i >= 0; i--) {
    const low1 = lows[i];
    const low2 = lows[i + 1];
    if (low2.candleIndex - low1.candleIndex < 5) continue;

    const avgLow = (low1.price + low2.price) / 2;
    const diffPct = Math.abs(low1.price - low2.price) / Math.max(avgLow, 1e-9);
    const midPeak = findHighestCandleBetween(candles, low1.candleIndex, low2.candleIndex);
    const bouncePct = (midPeak.price - avgLow) / Math.max(avgLow, 1e-9);

    if (diffPct <= 0.032 && bouncePct >= 0.018) {
      const patternHeight = midPeak.price - avgLow;
      const confirmed = lastClose > midPeak.price;
      const confidence = Math.round(
        clamp(66 + (0.032 - diffPct) * 420 + Math.min(bouncePct * 160, 12) + (confirmed ? 7 : 0), 58, 93)
      );

      candidates.push({
        id: `pat-db-${low1.candleIndex}-${low2.candleIndex}`,
        type: 'double_bottom',
        name: 'Double Bottom',
        direction: 'bullish',
        confidence,
        status: confirmed ? 'confirmed' : 'forming',
        startTime: low1.time,
        endTime: candles[Math.min(candles.length - 1, low2.candleIndex + 4)].time,
        vertices: [
          { label: 'Bottom 1', candleIndex: low1.candleIndex, time: low1.time, price: roundPrice(low1.price, decimals) },
          { label: 'Neckline Peak', candleIndex: midPeak.candleIndex, time: midPeak.time, price: roundPrice(midPeak.price, decimals) },
          { label: 'Bottom 2', candleIndex: low2.candleIndex, time: low2.time, price: roundPrice(low2.price, decimals) },
        ],
        guideLines: [
          {
            label: 'Neckline',
            startTime: low1.time,
            startPrice: roundPrice(midPeak.price, decimals),
            endTime: candles[Math.min(candles.length - 1, low2.candleIndex + 4)].time,
            endPrice: roundPrice(midPeak.price, decimals),
            style: 'dashed',
          },
          {
            label: 'Support Floor',
            startTime: low1.time,
            startPrice: roundPrice(low1.price, decimals),
            endTime: low2.time,
            endPrice: roundPrice(low2.price, decimals),
            style: 'solid',
          },
        ],
        breakoutLevel: roundPrice(midPeak.price, decimals),
        targetPrice: roundPrice(midPeak.price + patternHeight, decimals),
        invalidationPrice: roundPrice(Math.min(low1.price, low2.price), decimals),
        rationale: `Double Bottom demand base tested twice near ${roundPrice(avgLow, decimals)} with intervening neckline resistance at ${roundPrice(midPeak.price, decimals)}.`,
        source: 'structural_engine',
      });
      break;
    }
  }

  // 4. Double Top (M-formation: 2 similar highs separated by a clear reaction trough)
  for (let i = highs.length - 2; i >= 0; i--) {
    const high1 = highs[i];
    const high2 = highs[i + 1];
    if (high2.candleIndex - high1.candleIndex < 5) continue;

    const avgHigh = (high1.price + high2.price) / 2;
    const diffPct = Math.abs(high1.price - high2.price) / Math.max(avgHigh, 1e-9);
    const midTrough = findLowestCandleBetween(candles, high1.candleIndex, high2.candleIndex);
    const pullbackPct = (avgHigh - midTrough.price) / Math.max(avgHigh, 1e-9);

    if (diffPct <= 0.032 && pullbackPct >= 0.018) {
      const patternHeight = avgHigh - midTrough.price;
      const confirmed = lastClose < midTrough.price;
      const confidence = Math.round(
        clamp(66 + (0.032 - diffPct) * 420 + Math.min(pullbackPct * 160, 12) + (confirmed ? 7 : 0), 58, 93)
      );

      candidates.push({
        id: `pat-dt-${high1.candleIndex}-${high2.candleIndex}`,
        type: 'double_top',
        name: 'Double Top',
        direction: 'bearish',
        confidence,
        status: confirmed ? 'confirmed' : 'forming',
        startTime: high1.time,
        endTime: candles[Math.min(candles.length - 1, high2.candleIndex + 4)].time,
        vertices: [
          { label: 'Top 1', candleIndex: high1.candleIndex, time: high1.time, price: roundPrice(high1.price, decimals) },
          { label: 'Neckline Trough', candleIndex: midTrough.candleIndex, time: midTrough.time, price: roundPrice(midTrough.price, decimals) },
          { label: 'Top 2', candleIndex: high2.candleIndex, time: high2.time, price: roundPrice(high2.price, decimals) },
        ],
        guideLines: [
          {
            label: 'Neckline',
            startTime: high1.time,
            startPrice: roundPrice(midTrough.price, decimals),
            endTime: candles[Math.min(candles.length - 1, high2.candleIndex + 4)].time,
            endPrice: roundPrice(midTrough.price, decimals),
            style: 'dashed',
          },
          {
            label: 'Resistance Cap',
            startTime: high1.time,
            startPrice: roundPrice(high1.price, decimals),
            endTime: high2.time,
            endPrice: roundPrice(high2.price, decimals),
            style: 'solid',
          },
        ],
        breakoutLevel: roundPrice(midTrough.price, decimals),
        targetPrice: roundPrice(Math.max(0.0001, midTrough.price - patternHeight), decimals),
        invalidationPrice: roundPrice(Math.max(high1.price, high2.price), decimals),
        rationale: `Double Top supply zone rejected twice near ${roundPrice(avgHigh, decimals)} with neckline breakdown trigger at ${roundPrice(midTrough.price, decimals)}.`,
        source: 'structural_engine',
      });
      break;
    }
  }

  // 5. Ascending Triangle (flat highs + rising lows)
  if (highs.length >= 2 && lows.length >= 2) {
    const h1 = highs[highs.length - 2];
    const h2 = highs[highs.length - 1];
    const l1 = lows[lows.length - 2];
    const l2 = lows[lows.length - 1];
    const highDiff = Math.abs(h2.price - h1.price) / Math.max(h1.price, 1e-9);
    const lowRise = (l2.price - l1.price) / Math.max(l1.price, 1e-9);
    if (highDiff <= 0.022 && lowRise >= 0.014 && h2.candleIndex > l1.candleIndex) {
      const resistance = (h1.price + h2.price) / 2;
      const height = resistance - l1.price;
      const startIdx = Math.min(h1.candleIndex, l1.candleIndex);
      const endIdx = Math.max(h2.candleIndex, l2.candleIndex);
      if (height > 0 && endIdx - startIdx >= 6) {
        const confirmed = lastClose > resistance;
        candidates.push({
          id: `pat-at-${startIdx}-${endIdx}`,
          type: 'ascending_triangle',
          name: 'Ascending Triangle',
          direction: 'bullish',
          confidence: Math.round(clamp(64 + lowRise * 250 + (confirmed ? 8 : 0), 60, 89)),
          status: confirmed ? 'confirmed' : 'forming',
          startTime: candles[startIdx].time,
          endTime: candles[endIdx].time,
          vertices: [
            { label: 'Low 1', candleIndex: l1.candleIndex, time: l1.time, price: roundPrice(l1.price, decimals) },
            { label: 'Resistance 1', candleIndex: h1.candleIndex, time: h1.time, price: roundPrice(h1.price, decimals) },
            { label: 'Higher Low', candleIndex: l2.candleIndex, time: l2.time, price: roundPrice(l2.price, decimals) },
            { label: 'Resistance 2', candleIndex: h2.candleIndex, time: h2.time, price: roundPrice(h2.price, decimals) },
          ],
          guideLines: [
            {
              label: 'Horizontal Resistance',
              startTime: h1.time,
              startPrice: roundPrice(resistance, decimals),
              endTime: candles[Math.min(candles.length - 1, endIdx + 3)].time,
              endPrice: roundPrice(resistance, decimals),
              style: 'dashed',
            },
            {
              label: 'Rising Support',
              startTime: l1.time,
              startPrice: roundPrice(l1.price, decimals),
              endTime: l2.time,
              endPrice: roundPrice(l2.price, decimals),
              style: 'solid',
            },
          ],
          breakoutLevel: roundPrice(resistance, decimals),
          targetPrice: roundPrice(resistance + height, decimals),
          invalidationPrice: roundPrice(l2.price, decimals),
          rationale: `Compression between flat overhead resistance (${roundPrice(resistance, decimals)}) and rising higher lows (${roundPrice(l1.price, decimals)} → ${roundPrice(l2.price, decimals)}).`,
          source: 'structural_engine',
        });
      }
    }
  }

  // 6. Descending Triangle (falling highs + flat lows)
  if (highs.length >= 2 && lows.length >= 2) {
    const h1 = highs[highs.length - 2];
    const h2 = highs[highs.length - 1];
    const l1 = lows[lows.length - 2];
    const l2 = lows[lows.length - 1];
    const lowDiff = Math.abs(l2.price - l1.price) / Math.max(l1.price, 1e-9);
    const highDrop = (h1.price - h2.price) / Math.max(h1.price, 1e-9);
    if (lowDiff <= 0.022 && highDrop >= 0.014 && l2.candleIndex > h1.candleIndex) {
      const support = (l1.price + l2.price) / 2;
      const height = h1.price - support;
      const startIdx = Math.min(h1.candleIndex, l1.candleIndex);
      const endIdx = Math.max(h2.candleIndex, l2.candleIndex);
      if (height > 0 && endIdx - startIdx >= 6) {
        const confirmed = lastClose < support;
        candidates.push({
          id: `pat-dtri-${startIdx}-${endIdx}`,
          type: 'descending_triangle',
          name: 'Descending Triangle',
          direction: 'bearish',
          confidence: Math.round(clamp(64 + highDrop * 250 + (confirmed ? 8 : 0), 60, 89)),
          status: confirmed ? 'confirmed' : 'forming',
          startTime: candles[startIdx].time,
          endTime: candles[endIdx].time,
          vertices: [
            { label: 'High 1', candleIndex: h1.candleIndex, time: h1.time, price: roundPrice(h1.price, decimals) },
            { label: 'Support 1', candleIndex: l1.candleIndex, time: l1.time, price: roundPrice(l1.price, decimals) },
            { label: 'Lower High', candleIndex: h2.candleIndex, time: h2.time, price: roundPrice(h2.price, decimals) },
            { label: 'Support 2', candleIndex: l2.candleIndex, time: l2.time, price: roundPrice(l2.price, decimals) },
          ],
          guideLines: [
            {
              label: 'Horizontal Support',
              startTime: l1.time,
              startPrice: roundPrice(support, decimals),
              endTime: candles[Math.min(candles.length - 1, endIdx + 3)].time,
              endPrice: roundPrice(support, decimals),
              style: 'dashed',
            },
            {
              label: 'Falling Resistance',
              startTime: h1.time,
              startPrice: roundPrice(h1.price, decimals),
              endTime: h2.time,
              endPrice: roundPrice(h2.price, decimals),
              style: 'solid',
            },
          ],
          breakoutLevel: roundPrice(support, decimals),
          targetPrice: roundPrice(Math.max(0.0001, support - height), decimals),
          invalidationPrice: roundPrice(h2.price, decimals),
          rationale: `Bearish squeeze with falling lower highs (${roundPrice(h1.price, decimals)} → ${roundPrice(h2.price, decimals)}) pressing into horizontal support at ${roundPrice(support, decimals)}.`,
          source: 'structural_engine',
        });
      }
    }
  }

  // Sort by confidence descending, de-duplicate by pattern type
  const seenTypes = new Set<ChartPatternType>();
  const unique = candidates
    .sort((a, b) => b.confidence - a.confidence)
    .filter((p) => {
      if (seenTypes.has(p.type)) return false;
      seenTypes.add(p.type);
      return true;
    });

  return unique.slice(0, maxPatterns);
}

/**
 * Validates and grounds raw AI-returned pattern objects onto the exact OHLCV candle
 * array so every vertex timestamp and price stays strictly within real chart bounds.
 */
export function sanitizeAndGroundPatterns(
  rawPatterns: unknown,
  candles: OhlcvCandle[],
  source: 'gemini_ai' | 'structural_engine' = 'gemini_ai'
): DetectedChartPattern[] {
  if (!Array.isArray(rawPatterns) || candles.length < 5) return [];

  const minLow = Math.min(...candles.map((c) => c.low));
  const maxHigh = Math.max(...candles.map((c) => c.high));
  const span = Math.max(maxHigh - minLow, minLow * 0.05, 1e-6);
  const priceFloor = Math.max(0.000001, minLow - span * 0.8);
  const priceCeiling = maxHigh + span * 0.8;
  const decimals = detectDecimals(candles[candles.length - 1].close);

  const out: DetectedChartPattern[] = [];

  for (let i = 0; i < rawPatterns.length && out.length < 4; i++) {
    const raw = rawPatterns[i] as Record<string, unknown> | null;
    if (!raw || typeof raw !== 'object') continue;

    const rawType = String(raw.type || '').trim() as ChartPatternType;
    const type: ChartPatternType = VALID_PATTERN_TYPES.has(rawType)
      ? rawType
      : 'double_bottom';

    const rawVertices = Array.isArray(raw.vertices) ? raw.vertices : [];
    const vertices: PatternVertex[] = [];
    for (const rv of rawVertices) {
      if (!rv || typeof rv !== 'object') continue;
      const v = rv as Record<string, unknown>;
      const rawIdx = Number(v.candleIndex);
      if (!Number.isFinite(rawIdx)) continue;
      const candleIndex = clamp(Math.round(rawIdx), 0, candles.length - 1);
      const candle = candles[candleIndex];
      const rawPrice = Number(v.price);
      const price =
        Number.isFinite(rawPrice) && rawPrice >= candle.low * 0.92 && rawPrice <= candle.high * 1.08
          ? roundPrice(rawPrice, decimals)
          : roundPrice(candle.close, decimals);
      const label = String(v.label || `P${vertices.length + 1}`)
        .trim()
        .slice(0, 28);
      vertices.push({
        label: label || `P${vertices.length + 1}`,
        candleIndex,
        time: candle.time,
        price,
      });
    }

    if (vertices.length < 2) continue;
    vertices.sort((a, b) => a.candleIndex - b.candleIndex);

    const startCandle = candles[vertices[0].candleIndex];
    const endIdx = Math.min(candles.length - 1, vertices[vertices.length - 1].candleIndex + 2);
    const endCandle = candles[endIdx];

    const guideLines: PatternGuideLine[] = [];
    if (Array.isArray(raw.guideLines)) {
      for (const rg of raw.guideLines) {
        if (!rg || typeof rg !== 'object') continue;
        const g = rg as Record<string, unknown>;
        const sIdx = Number(g.startIndex);
        const eIdx = Number(g.endIndex);
        const sPrice = Number(g.startPrice);
        const ePrice = Number(g.endPrice);
        if (
          !Number.isFinite(sIdx) ||
          !Number.isFinite(eIdx) ||
          !Number.isFinite(sPrice) ||
          !Number.isFinite(ePrice)
        ) {
          continue;
        }
        const safeSIdx = clamp(Math.round(sIdx), 0, candles.length - 1);
        const safeEIdx = clamp(Math.round(eIdx), 0, candles.length - 1);
        if (safeSIdx === safeEIdx) continue;
        guideLines.push({
          label: String(g.label || 'Neckline').trim().slice(0, 28),
          startTime: candles[safeSIdx].time,
          startPrice: roundPrice(clamp(sPrice, priceFloor, priceCeiling), decimals),
          endTime: candles[safeEIdx].time,
          endPrice: roundPrice(clamp(ePrice, priceFloor, priceCeiling), decimals),
          style: g.style === 'solid' ? 'solid' : 'dashed',
        });
      }
    }

    const dirRaw = String(raw.direction || '').toLowerCase();
    const direction: 'bullish' | 'bearish' | 'neutral' =
      dirRaw === 'bullish' || dirRaw === 'bearish' || dirRaw === 'neutral'
        ? dirRaw
        : type === 'double_bottom' ||
            type === 'inverse_head_and_shoulders' ||
            type === 'ascending_triangle' ||
            type === 'bull_flag' ||
            type === 'falling_wedge'
          ? 'bullish'
          : 'bearish';

    const statusRaw = String(raw.status || '').toLowerCase();
    const status: 'forming' | 'confirmed' | 'watch' =
      statusRaw === 'confirmed' || statusRaw === 'forming' || statusRaw === 'watch'
        ? statusRaw
        : 'forming';

    const confidenceNum = Number(raw.confidence);
    const confidence = Number.isFinite(confidenceNum)
      ? Math.round(clamp(confidenceNum, 35, 98))
      : 72;

    const parseOptPrice = (val: unknown): number | null => {
      const n = Number(val);
      if (!Number.isFinite(n) || n <= 0 || n < priceFloor || n > priceCeiling) return null;
      return roundPrice(n, decimals);
    };

    const name =
      typeof raw.name === 'string' && raw.name.trim().length > 2
        ? raw.name.trim().slice(0, 48)
        : PATTERN_DISPLAY_NAMES[type];

    const rationale =
      typeof raw.rationale === 'string' && raw.rationale.trim().length > 5
        ? raw.rationale.trim().slice(0, 280)
        : `${name} pattern identified across ${vertices.length} structural pivots (non-advisory technical observation).`;

    out.push({
      id: `pat-${source}-${type}-${vertices[0].candleIndex}-${vertices[vertices.length - 1].candleIndex}-${i}`,
      type,
      name,
      direction,
      confidence,
      status,
      startTime: startCandle.time,
      endTime: endCandle.time,
      vertices,
      guideLines,
      breakoutLevel: parseOptPrice(raw.breakoutLevel),
      targetPrice: parseOptPrice(raw.targetPrice),
      invalidationPrice: parseOptPrice(raw.invalidationPrice),
      rationale,
      source,
    });
  }

  return out;
}

/**
 * Projects a DetectedChartPattern from data coordinates (time, price) onto
 * pixel coordinates synchronized with lightweight-charts pan/zoom.
 */
export function computePatternScreenGeometry(
  pattern: DetectedChartPattern,
  timeToX: (time: number) => number | null,
  priceToY: (price: number) => number | null,
  chartWidth: number,
  chartHeight: number
): PatternScreenGeometry | null {
  const screenVertices: Array<{ label: string; x: number; y: number; price: number }> = [];
  for (const v of pattern.vertices) {
    const x = timeToX(v.time);
    const y = priceToY(v.price);
    if (x === null || y === null || !Number.isFinite(x) || !Number.isFinite(y)) continue;
    screenVertices.push({ label: v.label, x, y, price: v.price });
  }

  if (screenVertices.length < 2) return null;

  const screenGuides: PatternScreenGeometry['guideLines'] = [];
  for (const g of pattern.guideLines) {
    const x1 = timeToX(g.startTime);
    const y1 = priceToY(g.startPrice);
    const x2 = timeToX(g.endTime);
    const y2 = priceToY(g.endPrice);
    if (
      x1 === null ||
      y1 === null ||
      x2 === null ||
      y2 === null ||
      !Number.isFinite(x1) ||
      !Number.isFinite(y1) ||
      !Number.isFinite(x2) ||
      !Number.isFinite(y2)
    ) {
      continue;
    }
    screenGuides.push({ label: g.label, x1, y1, x2, y2, style: g.style });
  }

  const allXs = screenVertices.map((v) => v.x);
  const allYs = screenVertices.map((v) => v.y);
  const zoneLeft = clamp(Math.min(...allXs) - 10, 4, Math.max(4, chartWidth - 20));
  const zoneRight = clamp(Math.max(...allXs) + 10, zoneLeft + 16, Math.max(20, chartWidth - 4));
  const zoneTop = clamp(Math.min(...allYs) - 14, 6, Math.max(6, chartHeight - 24));
  const zoneBottom = clamp(Math.max(...allYs) + 14, zoneTop + 18, Math.max(24, chartHeight - 28));

  const color =
    pattern.direction === 'bullish'
      ? '#10B981' // emerald-500
      : pattern.direction === 'bearish'
        ? '#F43F5E' // rose-500
        : '#F59E0B'; // amber-500

  const fillColor =
    pattern.direction === 'bullish'
      ? 'rgba(16, 185, 129, 0.08)'
      : pattern.direction === 'bearish'
        ? 'rgba(244, 63, 94, 0.08)'
        : 'rgba(245, 158, 11, 0.08)';

  const badgeX = clamp((zoneLeft + zoneRight) / 2, 74, Math.max(74, chartWidth - 96));
  const badgeY = Math.max(16, zoneTop - 8);

  return {
    pattern,
    color,
    fillColor,
    zoneLeft,
    zoneRight,
    zoneTop,
    zoneBottom,
    vertices: screenVertices,
    guideLines: screenGuides,
    badgeX,
    badgeY,
  };
}
