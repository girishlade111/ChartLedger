import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyAiSentimentLabel,
  computeGaugeNeedleGeometry,
  describeGaugeArc,
  extractJsonFromModelText,
  isSafeHttpUrl,
  isValidSentimentSymbol,
  normalizeSentimentBreakdown,
  normalizeSentimentSymbol,
  sanitizeAiSentimentPayload,
  scoreToGaugePoint,
} from '../../src/utils/aiNewsSentiment.ts';
import {
  computeFibonacciRetracementLevels,
  computeFibScreenGeometry,
  createFibRetracementId,
  formatFibSummary,
  isValidFibRetracement,
} from '../../src/utils/fibonacciRetracement.ts';
import {
  parseChartAnnotationsPayload,
  serializeChartAnnotationsPayload,
} from '../../src/utils/chartAnnotations.ts';

describe('AI News & Social Sentiment Pure Logic', () => {
  it('normalizes and validates asset symbols safely', () => {
    assert.equal(normalizeSentimentSymbol('  btc/usdt  '), 'BTC/USDT');
    assert.equal(normalizeSentimentSymbol('nvda<script>'), 'NVDASCRIPT');
    assert.equal(isValidSentimentSymbol('BTCUSDT'), true);
    assert.equal(isValidSentimentSymbol('ETH/USD'), true);
    assert.equal(isValidSentimentSymbol('X'), false);
    assert.equal(isValidSentimentSymbol('   '), false);
  });

  it('classifies bullish, neutral, and bearish labels across 0-100 scale', () => {
    assert.equal(classifyAiSentimentLabel(12), 'Strong Bearish');
    assert.equal(classifyAiSentimentLabel(35), 'Bearish');
    assert.equal(classifyAiSentimentLabel(50), 'Neutral');
    assert.equal(classifyAiSentimentLabel(68), 'Bullish');
    assert.equal(classifyAiSentimentLabel(88), 'Strong Bullish');
  });

  it('blocks non-http/https URLs to prevent script injection in citations and headlines', () => {
    assert.equal(isSafeHttpUrl('https://reuters.com/markets/btc'), true);
    assert.equal(isSafeHttpUrl('http://example.com/news'), true);
    assert.equal(isSafeHttpUrl('javascript:alert(1)'), false);
    assert.equal(isSafeHttpUrl('data:text/html,<script>'), false);
    assert.equal(isSafeHttpUrl(''), false);
  });

  it('extracts JSON from raw strings and markdown code fences', () => {
    const raw = '```json\n{"score": 72, "summary": "Bullish momentum"}\n```';
    const parsed = extractJsonFromModelText(raw) as Record<string, unknown>;
    assert.equal(parsed.score, 72);
    assert.equal(parsed.summary, 'Bullish momentum');
  });

  it('normalizes bullish/bearish/neutral percentages cleanly to sum to 100', () => {
    const res = normalizeSentimentBreakdown(60, 20, 20, 70);
    assert.equal(res.bullishPercent + res.bearishPercent + res.neutralPercent, 100);
    assert.equal(res.bullishPercent, 60);

    const resUnnormalized = normalizeSentimentBreakdown(3, 1, 1, 70);
    assert.equal(
      resUnnormalized.bullishPercent +
        resUnnormalized.bearishPercent +
        resUnnormalized.neutralPercent,
      100
    );
    assert.equal(resUnnormalized.bullishPercent, 60);
  });

  it('sanitizes AI sentiment payloads, clamps out-of-range scores, and strips unsafe links', () => {
    const report = sanitizeAiSentimentPayload(
      {
        score: 142,
        bullishPercent: 70,
        bearishPercent: 15,
        neutralPercent: 15,
        summary: 'Strong institutional inflows and positive ETF commentary.',
        newsPulseSummary: 'Major wires cite accelerating spot volume.',
        socialPulseSummary: 'Retail and trader forums lean decisively bullish.',
        keyDrivers: ['Spot ETF net inflows', 'Low exchange reserves'],
        headlines: [
          {
            title: 'Bitcoin breaks above key resistance amid ETF demand',
            source: 'Bloomberg',
            channel: 'news',
            sentiment: 'bullish',
            score: 84,
            url: 'https://bloomberg.com/btc-etf',
          },
          {
            title: 'Suspicious link post',
            source: 'X / Trader Feed',
            channel: 'social',
            sentiment: 'bearish',
            score: -20,
            url: 'javascript:alert(1)',
          },
        ],
      },
      'btcusdt',
      [
        { title: 'Reuters Markets', uri: 'https://reuters.com/markets' },
        { title: 'Malicious', uri: 'javascript:void(0)' },
      ],
      'gemini-4-hydrogen'
    );

    assert.equal(report.symbol, 'BTCUSDT');
    assert.equal(report.score, 100);
    assert.equal(report.label, 'Strong Bullish');
    assert.equal(report.headlines.length, 2);
    assert.equal(report.headlines[0].url, 'https://bloomberg.com/btc-etf');
    assert.equal(report.headlines[1].url, undefined);
    assert.equal(report.headlines[1].score, 0);
    assert.equal(report.citations.length, 1);
    assert.equal(report.citations[0].uri, 'https://reuters.com/markets');
  });

  it('computes exact semicircular gauge arc and needle coordinates at 0, 50, and 100', () => {
    const cx = 140;
    const cy = 132;
    const r = 100;

    const left = scoreToGaugePoint(0, cx, cy, r);
    const top = scoreToGaugePoint(50, cx, cy, r);
    const right = scoreToGaugePoint(100, cx, cy, r);

    assert.equal(left.x, 40);
    assert.equal(left.y, 132);
    assert.equal(top.x, 140);
    assert.equal(top.y, 32);
    assert.equal(right.x, 240);
    assert.equal(right.y, 132);

    const arc = describeGaugeArc(cx, cy, r, 0, 100);
    assert.match(arc, /^M 40 132 A 100 100 0 0 1 240 132$/);

    const needleMid = computeGaugeNeedleGeometry(50, cx, cy, 80);
    assert.equal(needleMid.tipX, 140);
    assert.equal(needleMid.tipY, 52);
    assert.equal(needleMid.angleDeg, 90);
  });
});

describe('Fibonacci Retracement Pure Logic & Persistence', () => {
  it('projects all 7 institutional support levels on an upswing (low to high)', () => {
    const levels = computeFibonacciRetracementLevels(100, 200);
    assert.equal(levels.length, 7);

    const byLabel = new Map(levels.map((l) => [l.label, l]));
    assert.equal(byLabel.get('0.0%')?.price, 200);
    assert.equal(byLabel.get('23.6%')?.price, 176.4);
    assert.equal(byLabel.get('38.2%')?.price, 161.8);
    assert.equal(byLabel.get('50.0%')?.price, 150);
    assert.equal(byLabel.get('61.8%')?.price, 138.2);
    assert.equal(byLabel.get('78.6%')?.price, 121.4);
    assert.equal(byLabel.get('100.0%')?.price, 100);

    assert.equal(byLabel.get('61.8%')?.role, 'support');
    assert.equal(byLabel.get('61.8%')?.isGoldenZone, true);
    assert.equal(byLabel.get('0.0%')?.role, 'anchor');
  });

  it('projects all 7 resistance levels on a downswing (high to low)', () => {
    const levels = computeFibonacciRetracementLevels(200, 100);
    const byLabel = new Map(levels.map((l) => [l.label, l]));

    assert.equal(byLabel.get('0.0%')?.price, 100);
    assert.equal(byLabel.get('38.2%')?.price, 138.2);
    assert.equal(byLabel.get('50.0%')?.price, 150);
    assert.equal(byLabel.get('61.8%')?.price, 161.8);
    assert.equal(byLabel.get('100.0%')?.price, 200);
    assert.equal(byLabel.get('61.8%')?.role, 'resistance');
  });

  it('projects screen geometry safely within chart bounds avoiding right price axis', () => {
    const fib = {
      id: createFibRetracementId(),
      start: { time: 1700000000, price: 100 },
      end: { time: 1700086400, price: 200 },
      color: '#d97706',
      createdAt: new Date().toISOString(),
    };

    assert.equal(isValidFibRetracement(fib), true);

    const geom = computeFibScreenGeometry(
      fib,
      (pt) => ({
        x: pt.time === 1700000000 ? 120 : 580,
        y: pt.price === 100 ? 300 : 60,
      }),
      (price) => 300 - ((price - 100) / 100) * 240,
      640,
      360
    );

    assert.ok(geom);
    assert.equal(geom.levels.length, 7);
    assert.equal(geom.direction, 'retracement_from_high');
    assert.ok(geom.rightX <= 640 - 78, 'Right edge should respect right price-scale gutter');
    assert.ok(
      geom.goldenBandTopY !== null &&
        geom.goldenBandBottomY !== null &&
        geom.goldenBandBottomY > geom.goldenBandTopY
    );
    assert.match(formatFibSummary(fib), /Fib Low→High/);
  });

  it('round-trips v3 chart annotations with Fibonacci retracements while preserving v1 and v2 backward compatibility', () => {
    const fib = {
      id: 'fib-test-1',
      start: { time: 1700000000, price: 82000 },
      end: { time: 1700050000, price: 92000 },
      color: '#d97706',
      createdAt: '2026-11-29T10:00:00.000Z',
    };

    const serialized = serializeChartAnnotationsPayload([], [], [fib]);
    assert.ok(serialized);
    const parsedV3 = parseChartAnnotationsPayload(serialized);
    assert.equal(parsedV3.fibRetracements.length, 1);
    assert.equal(parsedV3.fibRetracements[0].id, 'fib-test-1');
    assert.equal(parsedV3.trendLines.length, 0);
    assert.equal(parsedV3.notes.length, 0);

    // Legacy v2 payload without fibRetracements
    const legacyV2 = JSON.stringify({
      version: 2,
      trendLines: [],
      notes: [
        {
          id: 'cn_1',
          time: 1700000000,
          price: 85000,
          text: 'Support retest',
          color: '#10b981',
          createdAt: '2026-11-29T09:00:00.000Z',
        },
      ],
    });
    const parsedV2 = parseChartAnnotationsPayload(legacyV2);
    assert.equal(parsedV2.notes.length, 1);
    assert.deepEqual(parsedV2.fibRetracements, []);
  });
});
