import React from 'react';
import {
  classifyAiSentimentLabel,
  computeGaugeNeedleGeometry,
  describeGaugeArc,
  scoreToGaugePoint,
  type AiSentimentLabel,
} from '../../utils/aiNewsSentiment';

interface SentimentGaugeChartProps {
  score: number | null;
  label?: AiSentimentLabel;
  symbol: string;
  bullishPercent?: number;
  neutralPercent?: number;
  bearishPercent?: number;
  loading?: boolean;
}

const GAUGE_SEGMENTS: Array<{
  start: number;
  end: number;
  color: string;
  label: string;
}> = [
  { start: 0, end: 24, color: '#dc2626', label: 'Strong Bearish' },
  { start: 25.5, end: 42, color: '#f97316', label: 'Bearish' },
  { start: 43.5, end: 56.5, color: '#eab308', label: 'Neutral' },
  { start: 58, end: 74.5, color: '#10b981', label: 'Bullish' },
  { start: 76, end: 100, color: '#059669', label: 'Strong Bullish' },
];

function labelBadgeClass(label: AiSentimentLabel): string {
  if (label === 'Strong Bullish' || label === 'Bullish') {
    return 'bg-emerald-500/15 text-emerald-700 ring-1 ring-emerald-500/30 dark:text-emerald-300';
  }
  if (label === 'Strong Bearish' || label === 'Bearish') {
    return 'bg-red-500/15 text-red-700 ring-1 ring-red-500/30 dark:text-red-300';
  }
  return 'bg-amber-500/15 text-amber-700 ring-1 ring-amber-500/30 dark:text-amber-300';
}

export function SentimentGaugeChart({
  score,
  label,
  symbol,
  bullishPercent,
  neutralPercent,
  bearishPercent,
  loading = false,
}: SentimentGaugeChartProps) {
  const cx = 140;
  const cy = 132;
  const radius = 102;
  const effectiveScore = score !== null && Number.isFinite(score) ? score : 50;
  const resolvedLabel = label || (score !== null ? classifyAiSentimentLabel(score) : 'Neutral');
  const needle = computeGaugeNeedleGeometry(effectiveScore, cx, cy, radius - 32, 4.6);
  const ticks = [0, 25, 50, 75, 100];

  return (
    <div
      data-testid="ai-sentiment-gauge"
      data-sentiment-score={score !== null ? String(score) : ''}
      className="flex flex-col items-center rounded-xl border border-zinc-200 bg-zinc-50/90 p-4 dark:border-zinc-800/80 dark:bg-[#0B0B0E]"
    >
      <div className="flex w-full flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] font-mono text-zinc-500">
        <span className="font-semibold text-zinc-700 dark:text-zinc-300">{symbol} LIVE GAUGE</span>
        <span className="text-[10px]">0 = BEAR · 100 = BULL</span>
      </div>

      <svg
        viewBox="0 0 280 156"
        role="img"
        aria-label={
          score !== null
            ? `${symbol} market sentiment gauge: ${score} out of 100 (${resolvedLabel})`
            : `${symbol} market sentiment gauge awaiting live AI score`
        }
        className="mt-1 h-40 w-full max-w-[270px] overflow-visible"
      >
        {/* Subtle outer track */}
        <path
          d={describeGaugeArc(cx, cy, radius, 0, 100)}
          fill="none"
          stroke="currentColor"
          strokeWidth={18}
          strokeLinecap="butt"
          className="text-zinc-200 dark:text-zinc-800/90"
        />

        {/* Colored sentiment zones */}
        {GAUGE_SEGMENTS.map((seg) => (
          <path
            key={seg.label}
            d={describeGaugeArc(cx, cy, radius, seg.start, seg.end)}
            fill="none"
            stroke={seg.color}
            strokeWidth={14}
            strokeLinecap="butt"
            opacity={score !== null ? 0.92 : 0.35}
          />
        ))}

        {/* Major scale ticks */}
        {ticks.map((t) => {
          const inner = scoreToGaugePoint(t, cx, cy, radius - 13);
          const outer = scoreToGaugePoint(t, cx, cy, radius - 7);
          const txt = scoreToGaugePoint(t, cx, cy, radius - 22);
          return (
            <g key={t}>
              <line
                x1={inner.x}
                y1={inner.y}
                x2={outer.x}
                y2={outer.y}
                stroke="currentColor"
                strokeWidth={1.25}
                className="text-zinc-400 dark:text-zinc-600"
              />
              <text
                x={txt.x}
                y={txt.y + 3}
                textAnchor="middle"
                className="fill-zinc-500 font-mono text-[9px]"
              >
                {t}
              </text>
            </g>
          );
        })}

        {/* Animated / live needle */}
        <g
          className={loading ? 'opacity-40 transition-opacity' : 'transition-all duration-500'}
        >
          <polygon
            points={`${needle.tipX},${needle.tipY} ${needle.baseLeftX},${needle.baseLeftY} ${needle.baseRightX},${needle.baseRightY}`}
            className={
              score !== null
                ? 'fill-zinc-900 dark:fill-zinc-100'
                : 'fill-zinc-400 dark:fill-zinc-600'
            }
          />
          <circle
            cx={cx}
            cy={cy}
            r={7.5}
            className="fill-zinc-900 dark:fill-zinc-100"
          />
          <circle
            cx={cx}
            cy={cy}
            r={3.2}
            className="fill-white dark:fill-[#0B0B0E]"
          />
        </g>

        {/* Left / Right pole labels */}
        <text
          x={26}
          y={150}
          textAnchor="start"
          className="fill-red-600 font-mono text-[10px] font-semibold dark:fill-red-400"
        >
          BEARISH
        </text>
        <text
          x={254}
          y={150}
          textAnchor="end"
          className="fill-emerald-600 font-mono text-[10px] font-semibold dark:fill-emerald-400"
        >
          BULLISH
        </text>
      </svg>

      {/* Numeric Score & Sentiment Classification */}
      <div className="mt-1 flex flex-col items-center gap-1.5">
        <div className="flex items-baseline gap-1.5 font-mono">
          <span
            data-testid="ai-sentiment-score-value"
            className="text-3xl font-bold tabular-nums text-zinc-950 dark:text-zinc-50"
          >
            {loading ? '…' : score !== null ? score : '—'}
          </span>
          <span className="text-xs text-zinc-500">/ 100</span>
        </div>
        <span
          data-testid="ai-sentiment-label"
          className={`inline-flex items-center rounded-md px-2.5 py-0.5 font-display text-xs font-semibold ${
            score !== null
              ? labelBadgeClass(resolvedLabel)
              : 'bg-zinc-200/80 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400'
          }`}
        >
          {loading ? 'Aggregating Live Feed…' : score !== null ? resolvedLabel : 'Awaiting Live Feed'}
        </span>
      </div>

      {/* Bullish / Neutral / Bearish Distribution Strip */}
      {typeof bullishPercent === 'number' &&
        typeof neutralPercent === 'number' &&
        typeof bearishPercent === 'number' && (
          <div className="mt-4 w-full space-y-1.5">
            <div className="flex h-2 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
              <div
                style={{ width: `${Math.max(0, bearishPercent)}%` }}
                className="bg-red-500 transition-all duration-300"
                title={`Bearish ${bearishPercent}%`}
              />
              <div
                style={{ width: `${Math.max(0, neutralPercent)}%` }}
                className="bg-amber-400 transition-all duration-300"
                title={`Neutral ${neutralPercent}%`}
              />
              <div
                style={{ width: `${Math.max(0, bullishPercent)}%` }}
                className="bg-emerald-500 transition-all duration-300"
                title={`Bullish ${bullishPercent}%`}
              />
            </div>
            <div className="flex items-center justify-between font-mono text-[10px] tabular-nums">
              <span className="text-red-600 dark:text-red-400">Bear {bearishPercent}%</span>
              <span className="text-amber-600 dark:text-amber-400">Neutral {neutralPercent}%</span>
              <span className="text-emerald-600 dark:text-emerald-400">Bull {bullishPercent}%</span>
            </div>
          </div>
        )}
    </div>
  );
}
