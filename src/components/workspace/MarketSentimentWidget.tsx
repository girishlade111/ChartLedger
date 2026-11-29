import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  Download,
  ExternalLink,
  MessageSquare,
  Newspaper,
  RefreshCw,
  Search,
  Sparkles,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { buildMarketSentimentCsv, triggerCsvDownload } from '../../utils/csvExport';
import {
  isValidSentimentSymbol,
  normalizeSentimentSymbol,
  type AiMarketSentimentReport,
  type HeadlineChannel,
} from '../../utils/aiNewsSentiment';
import type {
  PortfolioMarketSentiment,
  SentimentLabel,
  SignalVote,
} from '../../utils/marketSentiment';
import { SentimentGaugeChart } from './SentimentGaugeChart';

interface SentimentResponse {
  sentiment: PortfolioMarketSentiment;
  timeframe: '4h' | '1d';
  fetchedAt: string;
}

interface AiSentimentApiResponse {
  report: AiMarketSentimentReport;
  cached: boolean;
}

interface MarketSentimentWidgetProps {
  refreshTrigger?: number;
  activeSymbol?: string;
  availableSymbols?: string[];
  onSelectActiveSymbol?: (symbol: string) => void;
  onAnalyzeSymbol: (symbol: string) => void;
}

const DEFAULT_QUICK_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'AAPL', 'NVDA'];

function sentimentColorClass(label: SentimentLabel): string {
  if (label === 'Strong Bullish' || label === 'Bullish') {
    return 'text-emerald-600 dark:text-emerald-400';
  }
  if (label === 'Strong Bearish' || label === 'Bearish') {
    return 'text-red-600 dark:text-red-400';
  }
  if (label === 'Neutral') {
    return 'text-amber-600 dark:text-amber-400';
  }
  return 'text-zinc-500';
}

function voteColorClass(vote: SignalVote): string {
  if (vote === 'bullish') return 'text-emerald-600 dark:text-emerald-400';
  if (vote === 'bearish') return 'text-red-600 dark:text-red-400';
  return 'text-zinc-500';
}

function scoreBarFillClass(score: number): string {
  if (score >= 55) return 'bg-emerald-500';
  if (score <= 45) return 'bg-red-500';
  return 'bg-amber-500';
}

function escapeCsvCell(val: string | number | undefined): string {
  const s = String(val ?? '');
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function buildAiSentimentCsv(report: AiMarketSentimentReport): string {
  const lines = [
    'Symbol,Overall Score,Sentiment Label,Bullish %,Neutral %,Bearish %,Fetched At',
    [
      report.symbol,
      report.score,
      report.label,
      report.bullishPercent,
      report.neutralPercent,
      report.bearishPercent,
      report.fetchedAt,
    ]
      .map(escapeCsvCell)
      .join(','),
    '',
    'Channel,Source,Sentiment,Score,Published,Headline,URL',
    ...report.headlines.map((h) =>
      [h.channel, h.source, h.sentiment, h.score, h.publishedAt || '', h.title, h.url || '']
        .map(escapeCsvCell)
        .join(',')
    ),
  ];
  return lines.join('\n');
}

export function MarketSentimentWidget({
  refreshTrigger = 0,
  activeSymbol,
  availableSymbols = [],
  onSelectActiveSymbol,
  onAnalyzeSymbol,
}: MarketSentimentWidgetProps) {
  const [activeTab, setActiveTab] = useState<'ai' | 'portfolio'>('ai');

  // Active asset state (synced with WorkspaceShell activeSymbol when provided)
  const [localSymbol, setLocalSymbol] = useState<string>(
    normalizeSentimentSymbol(activeSymbol || '') || 'BTCUSDT'
  );
  const [symbolInput, setSymbolInput] = useState('');
  const [channelFilter, setChannelFilter] = useState<'all' | HeadlineChannel>('all');

  useEffect(() => {
    const normalized = normalizeSentimentSymbol(activeSymbol || '');
    if (normalized) {
      setLocalSymbol(normalized);
    }
  }, [activeSymbol]);

  const currentSymbol = localSymbol;

  const quickSymbols = useMemo(() => {
    const merged = [
      currentSymbol,
      ...availableSymbols.map((s) => normalizeSentimentSymbol(s)),
      ...DEFAULT_QUICK_SYMBOLS,
    ].filter((s) => isValidSentimentSymbol(s));

    const seenCanonical = new Set<string>();
    const unique: string[] = [];
    for (const sym of merged) {
      const canonical = sym.replace(/[^A-Z0-9]/g, '');
      if (!canonical || seenCanonical.has(canonical)) continue;
      seenCanonical.add(canonical);
      unique.push(sym);
      if (unique.length >= 6) break;
    }
    return unique;
  }, [currentSymbol, availableSymbols]);

  const handleChooseSymbol = useCallback(
    (raw: string) => {
      const normalized = normalizeSentimentSymbol(raw);
      if (!isValidSentimentSymbol(normalized)) return;
      setLocalSymbol(normalized);
      onSelectActiveSymbol?.(normalized);
    },
    [onSelectActiveSymbol]
  );

  // Real-time AI News & Social Sentiment state
  const [aiReport, setAiReport] = useState<AiMarketSentimentReport | null>(null);
  const [aiCached, setAiCached] = useState(false);
  const [aiLoading, setAiLoading] = useState(true);
  const [aiRefreshing, setAiRefreshing] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  const loadAiSentiment = useCallback(
    async (symbolToLoad: string, silent = false, forceFresh = false) => {
      if (!silent) setAiLoading(true);
      else setAiRefreshing(true);
      setAiError(null);
      try {
        const res = await apiFetch<AiSentimentApiResponse>(
          `/api/sentiment/news-social?symbol=${encodeURIComponent(symbolToLoad)}${
            forceFresh ? '&fresh=1' : ''
          }`
        );
        setAiReport(res.report);
        setAiCached(Boolean(res.cached));
      } catch (err: any) {
        setAiReport(null);
        setAiError(
          err?.message ||
            'Unable to aggregate live news and social sentiment for this asset.'
        );
      } finally {
        setAiLoading(false);
        setAiRefreshing(false);
      }
    },
    []
  );

  useEffect(() => {
    void loadAiSentiment(currentSymbol, false, false);
  }, [currentSymbol, loadAiSentiment]);

  // Existing Portfolio Technical Sentiment state (preserved for full backwards compatibility)
  const [timeframe, setTimeframe] = useState<'4h' | '1d'>('4h');
  const [data, setData] = useState<SentimentResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadSentiment = useCallback(
    async (tf = timeframe, silent = false, forceFresh = false) => {
      if (!silent) setLoading(true);
      else setRefreshing(true);
      setError(null);
      try {
        const res = await apiFetch<SentimentResponse>(
          `/api/portfolio/sentiment?timeframe=${tf}${forceFresh ? '&fresh=1' : ''}`
        );
        setData(res);
      } catch (err: any) {
        setError(err.message || 'Unable to compute technical market sentiment.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [timeframe]
  );

  useEffect(() => {
    void loadSentiment(timeframe, refreshTrigger > 0, false);
  }, [timeframe, refreshTrigger, loadSentiment]);

  const sentiment = data?.sentiment;
  const overallScore = sentiment?.overallScore ?? null;

  const filteredHeadlines = useMemo(() => {
    if (!aiReport) return [];
    if (channelFilter === 'all') return aiReport.headlines;
    return aiReport.headlines.filter((h) => h.channel === channelFilter);
  }, [aiReport, channelFilter]);

  const canDownloadCsv =
    (activeTab === 'ai' && Boolean(aiReport)) ||
    Boolean(sentiment && sentiment.totalHoldingsCount > 0);

  const handleDownloadCsv = () => {
    const dateStamp = new Date().toISOString().slice(0, 10);
    if (activeTab === 'ai' && aiReport) {
      const filename = `chartledger-ai-sentiment-${aiReport.symbol.toLowerCase()}-${dateStamp}.csv`;
      triggerCsvDownload(buildAiSentimentCsv(aiReport), filename);
      setExportNotice(`Exported ${filename}`);
      return;
    }
    if (sentiment && sentiment.totalHoldingsCount > 0) {
      const filename = `chartledger-market-sentiment-${timeframe}-${dateStamp}.csv`;
      const csv = buildMarketSentimentCsv(sentiment, timeframe);
      triggerCsvDownload(csv, filename);
      setExportNotice(`Exported ${filename}`);
    }
  };

  const handleRefresh = () => {
    if (activeTab === 'ai') {
      void loadAiSentiment(currentSymbol, true, true);
    } else {
      void loadSentiment(timeframe, true, true);
    }
  };

  const isCurrentlyRefreshing = activeTab === 'ai' ? aiRefreshing || aiLoading : refreshing;

  return (
    <section
      data-testid="market-sentiment-widget"
      aria-label="Market Sentiment"
      className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-[#111114]"
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Activity
              className="h-4 w-4 text-emerald-600 dark:text-emerald-400"
              aria-hidden="true"
            />
            <h2 className="font-display text-base font-semibold text-zinc-950 dark:text-zinc-50">
              Market Sentiment
            </h2>
            {activeTab === 'ai' && (
              <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                <Sparkles className="h-3 w-3" aria-hidden="true" />
                Live News & Social AI
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-zinc-500">
            {activeTab === 'ai'
              ? `Real-time AI sentiment gauge aggregating news headlines and social media pulse for ${currentSymbol}.`
              : 'Weighted bullish/bearish technical score across your active holdings using SMA(20/50), EMA(20/50), RSI(14), and MACD(12,26,9).'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* View Mode Toggle */}
          <div
            role="tablist"
            aria-label="Market sentiment view mode"
            className="inline-flex rounded-lg border border-zinc-200 bg-zinc-50 p-0.5 dark:border-zinc-800 dark:bg-[#09090B]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'ai'}
              data-testid="sentiment-tab-ai"
              onClick={() => setActiveTab('ai')}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                activeTab === 'ai'
                  ? 'bg-emerald-600 text-white'
                  : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100'
              }`}
            >
              AI News & Social
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'portfolio'}
              data-testid="sentiment-tab-portfolio"
              onClick={() => setActiveTab('portfolio')}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                activeTab === 'portfolio'
                  ? 'bg-emerald-600 text-white'
                  : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100'
              }`}
            >
              Portfolio Technicals
            </button>
          </div>

          {activeTab === 'portfolio' && (
            <div
              role="group"
              aria-label="Technical indicator timeframe"
              className="inline-flex rounded-lg border border-zinc-200 bg-zinc-50 p-0.5 dark:border-zinc-800 dark:bg-[#09090B]"
            >
              {(['4h', '1d'] as const).map((tf) => (
                <button
                  key={tf}
                  type="button"
                  onClick={() => setTimeframe(tf)}
                  className={`rounded-md px-2.5 py-1 font-mono text-[11px] font-medium uppercase transition-colors ${
                    timeframe === tf
                      ? 'bg-emerald-600 text-white'
                      : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100'
                  }`}
                >
                  {tf}
                </button>
              ))}
            </div>
          )}

          <button
            type="button"
            data-testid="csv-download-market-sentiment"
            onClick={handleDownloadCsv}
            disabled={!canDownloadCsv}
            aria-label="Download Market Sentiment as CSV"
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-900"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            Download as CSV
          </button>

          <button
            type="button"
            data-testid="refresh-widget-market-sentiment"
            onClick={handleRefresh}
            disabled={isCurrentlyRefreshing}
            aria-label="Refresh market sentiment"
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-900"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${isCurrentlyRefreshing ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            Refresh
          </button>
        </div>
      </div>

      {exportNotice && (
        <p role="status" className="mt-2.5 text-xs font-medium text-emerald-600 dark:text-emerald-400">
          {exportNotice}
        </p>
      )}

      {/* TAB 1: REAL-TIME AI NEWS & SOCIAL SENTIMENT GAUGE */}
      {activeTab === 'ai' ? (
        <div className="mt-4 space-y-4">
          {/* Active Asset Selector Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-zinc-200 bg-zinc-50/70 px-3 py-2.5 dark:border-zinc-800/80 dark:bg-[#0B0B0E]">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 font-mono text-[11px] font-medium uppercase text-zinc-500">
                Active Asset:
              </span>
              {quickSymbols.map((sym) => {
                const isSelected = sym === currentSymbol;
                return (
                  <button
                    key={sym}
                    type="button"
                    data-testid={`ai-sentiment-chip-${sym}`}
                    onClick={() => handleChooseSymbol(sym)}
                    className={`rounded-md px-2 py-1 font-mono text-[11px] font-semibold transition-colors ${
                      isSelected
                        ? 'bg-zinc-950 text-white dark:bg-zinc-100 dark:text-zinc-950'
                        : 'border border-zinc-200 bg-white text-zinc-700 hover:border-emerald-500/50 hover:text-emerald-700 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-300 dark:hover:text-emerald-300'
                    }`}
                  >
                    {sym}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-2">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const norm = normalizeSentimentSymbol(symbolInput);
                  if (isValidSentimentSymbol(norm)) {
                    handleChooseSymbol(norm);
                    setSymbolInput('');
                  }
                }}
                className="flex items-center gap-1.5"
              >
                <div className="relative">
                  <Search
                    className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400"
                    aria-hidden="true"
                  />
                  <input
                    type="text"
                    data-testid="ai-sentiment-symbol-input"
                    value={symbolInput}
                    onChange={(e) => setSymbolInput(e.target.value)}
                    placeholder="Ticker (e.g. TSLA)"
                    aria-label="Enter asset symbol for AI sentiment"
                    className="w-32 rounded-md border border-zinc-300 bg-white py-1 pl-7 pr-2 font-mono text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                  />
                </div>
                <button
                  type="submit"
                  className="rounded-md bg-zinc-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-zinc-800 dark:bg-zinc-200 dark:text-zinc-950 dark:hover:bg-white"
                >
                  Track
                </button>
              </form>

              <button
                type="button"
                onClick={() => onAnalyzeSymbol(currentSymbol)}
                className="hidden rounded-md border border-zinc-300 px-2.5 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-100 sm:inline-flex dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                Analyze {currentSymbol}
              </button>
            </div>
          </div>

          {/* Gauge + Synthesis Grid */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <div className="lg:col-span-5">
              <SentimentGaugeChart
                score={aiReport ? aiReport.score : null}
                label={aiReport?.label}
                symbol={currentSymbol}
                bullishPercent={aiReport?.bullishPercent}
                neutralPercent={aiReport?.neutralPercent}
                bearishPercent={aiReport?.bearishPercent}
                loading={aiLoading}
              />
            </div>

            <div className="flex flex-col justify-between gap-3 lg:col-span-7">
              {aiLoading ? (
                <div className="flex h-full flex-col justify-center rounded-xl border border-zinc-200 bg-zinc-50/60 p-5 dark:border-zinc-800/80 dark:bg-[#0B0B0E]">
                  <div className="flex items-center gap-2 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                    <Sparkles className="h-4 w-4 animate-pulse" aria-hidden="true" />
                    Aggregating live news wires and social media chatter for {currentSymbol}…
                  </div>
                  <div className="mt-3 space-y-2">
                    <div className="h-3 w-4/5 animate-pulse rounded bg-zinc-200 dark:bg-zinc-800" />
                    <div className="h-3 w-3/5 animate-pulse rounded bg-zinc-200 dark:bg-zinc-800" />
                    <div className="h-3 w-2/3 animate-pulse rounded bg-zinc-200 dark:bg-zinc-800" />
                  </div>
                </div>
              ) : aiError ? (
                <div
                  role="alert"
                  data-testid="ai-sentiment-error"
                  className="flex h-full flex-col justify-between rounded-xl border border-amber-500/30 bg-amber-500/5 p-4"
                >
                  <div>
                    <div className="flex items-center gap-2 text-xs font-semibold text-amber-700 dark:text-amber-300">
                      <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                      Live AI Sentiment Feed Unavailable
                    </div>
                    <p className="mt-1.5 text-xs leading-relaxed text-zinc-700 dark:text-zinc-300">
                      {aiError}
                    </p>
                  </div>
                  <div className="mt-4 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void loadAiSentiment(currentSymbol, false, true)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
                    >
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                      Retry Live AI Feed
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTab('portfolio')}
                      className="rounded-lg border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                    >
                      View Portfolio Technicals
                    </button>
                  </div>
                </div>
              ) : aiReport ? (
                <>
                  <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-4 dark:border-zinc-800/80 dark:bg-[#0B0B0E]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[11px] font-semibold uppercase tracking-wide text-zinc-500">
                        AI Sentiment Brief · {aiReport.symbol}
                      </span>
                      <span className="font-mono text-[10px] text-zinc-500">
                        {aiCached ? 'Cached · ' : 'Live · '}
                        {new Date(aiReport.fetchedAt).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>
                    <p className="mt-2 text-xs leading-relaxed text-zinc-800 dark:text-zinc-200">
                      {aiReport.summary}
                    </p>

                    <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <div className="rounded-lg border border-zinc-200/80 bg-white p-2.5 dark:border-zinc-800 dark:bg-[#111114]">
                        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-zinc-700 dark:text-zinc-300">
                          <Newspaper className="h-3.5 w-3.5 text-sky-500" aria-hidden="true" />
                          News Wire Pulse
                        </div>
                        <p className="mt-1 text-[11px] leading-relaxed text-zinc-600 dark:text-zinc-400">
                          {aiReport.newsPulseSummary}
                        </p>
                      </div>
                      <div className="rounded-lg border border-zinc-200/80 bg-white p-2.5 dark:border-zinc-800 dark:bg-[#111114]">
                        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-zinc-700 dark:text-zinc-300">
                          <MessageSquare
                            className="h-3.5 w-3.5 text-violet-500"
                            aria-hidden="true"
                          />
                          Social Media Pulse
                        </div>
                        <p className="mt-1 text-[11px] leading-relaxed text-zinc-600 dark:text-zinc-400">
                          {aiReport.socialPulseSummary}
                        </p>
                      </div>
                    </div>

                    {aiReport.keyDrivers.length > 0 && (
                      <div className="mt-3">
                        <div className="font-mono text-[10px] font-semibold uppercase text-zinc-500">
                          Key Drivers
                        </div>
                        <ul className="mt-1.5 space-y-1">
                          {aiReport.keyDrivers.map((driver, idx) => (
                            <li
                              key={`${driver}-${idx}`}
                              className="flex items-start gap-2 text-xs text-zinc-700 dark:text-zinc-300"
                            >
                              <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
                              <span>{driver}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                </>
              ) : null}
            </div>
          </div>

          {/* Aggregated News & Social Headlines Feed */}
          {aiReport && aiReport.headlines.length > 0 && (
            <div
              data-testid="ai-sentiment-headlines"
              className="rounded-xl border border-zinc-200 bg-zinc-50/50 p-4 dark:border-zinc-800/80 dark:bg-[#0B0B0E]"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-display text-xs font-semibold uppercase tracking-wide text-zinc-700 dark:text-zinc-300">
                  Aggregated News & Social Headlines ({filteredHeadlines.length})
                </h3>
                <div className="inline-flex rounded-md border border-zinc-200 bg-white p-0.5 dark:border-zinc-800 dark:bg-[#111114]">
                  {(['all', 'news', 'social'] as const).map((ch) => (
                    <button
                      key={ch}
                      type="button"
                      onClick={() => setChannelFilter(ch)}
                      className={`rounded px-2 py-0.5 text-[11px] font-medium capitalize transition-colors ${
                        channelFilter === ch
                          ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
                          : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
                      }`}
                    >
                      {ch}
                    </button>
                  ))}
                </div>
              </div>

              <div className="mt-3 grid grid-cols-1 gap-2.5 md:grid-cols-2">
                {filteredHeadlines.map((item) => {
                  const toneBadge =
                    item.sentiment === 'bullish'
                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                      : item.sentiment === 'bearish'
                        ? 'bg-red-500/15 text-red-700 dark:text-red-300'
                        : 'bg-amber-500/15 text-amber-700 dark:text-amber-300';

                  return (
                    <article
                      key={item.id}
                      className="rounded-lg border border-zinc-200 bg-white p-3 dark:border-zinc-800 dark:bg-[#111114]"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1 font-mono text-[10px] font-semibold uppercase text-zinc-500">
                          {item.channel === 'social' ? (
                            <MessageSquare className="h-3 w-3 text-violet-500" aria-hidden="true" />
                          ) : (
                            <Newspaper className="h-3 w-3 text-sky-500" aria-hidden="true" />
                          )}
                          {item.source}
                          {item.publishedAt ? ` · ${item.publishedAt}` : ''}
                        </span>
                        <span
                          className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold capitalize ${toneBadge}`}
                        >
                          {item.sentiment} {item.score}
                        </span>
                      </div>

                      <div className="mt-1.5">
                        {item.url ? (
                          <a
                            href={item.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-start gap-1 text-xs font-semibold text-zinc-900 hover:text-emerald-600 dark:text-zinc-100 dark:hover:text-emerald-400"
                          >
                            <span>{item.title}</span>
                            <ExternalLink
                              className="mt-0.5 h-3 w-3 shrink-0 opacity-60"
                              aria-hidden="true"
                            />
                          </a>
                        ) : (
                          <p className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                            {item.title}
                          </p>
                        )}
                      </div>

                      {item.summary && (
                        <p className="mt-1 text-[11px] leading-relaxed text-zinc-600 dark:text-zinc-400">
                          {item.summary}
                        </p>
                      )}
                    </article>
                  );
                })}
              </div>
            </div>
          )}

          {/* Grounding Citations Footer */}
          {aiReport && aiReport.citations.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-500">
              <span className="font-mono font-semibold uppercase text-zinc-500">Sources:</span>
              {aiReport.citations.slice(0, 6).map((c) => (
                <a
                  key={c.uri}
                  href={c.uri}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded border border-zinc-200 px-2 py-0.5 text-[11px] text-zinc-600 hover:border-emerald-500/50 hover:text-emerald-600 dark:border-zinc-800 dark:text-zinc-400 dark:hover:text-emerald-400"
                >
                  <span className="max-w-[160px] truncate">{c.title}</span>
                  <ExternalLink className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                </a>
              ))}
            </div>
          )}

          <p className="text-[11px] text-zinc-500">
            {aiReport?.disclaimer ||
              'Real-time news and social media sentiment aggregation is informational research only and not financial advice.'}
          </p>
        </div>
      ) : (
        /* TAB 2: PORTFOLIO TECHNICAL SENTIMENT (PRESERVED) */
        <>
          {error && (
            <p role="alert" className="mt-3 text-xs font-medium text-red-600 dark:text-red-400">
              {error}
            </p>
          )}

          {loading ? (
            <div className="py-10 text-center text-xs text-zinc-500">
              Computing deterministic technical indicators for your active holdings...
            </div>
          ) : !sentiment || sentiment.totalHoldingsCount === 0 ? (
            <div className="mt-4 rounded-lg border border-dashed border-zinc-300 py-8 text-center dark:border-zinc-800">
              <Activity className="mx-auto mb-2 h-6 w-6 text-zinc-400" aria-hidden="true" />
              <p className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                No active holdings to score yet.
              </p>
              <p className="mt-1 text-xs text-zinc-500">
                Add crypto positions in Asset Holdings above to compute your weighted bullish/bearish
                technical sentiment score.
              </p>
            </div>
          ) : (
            <div className="mt-4 space-y-4">
              {/* Aggregate Sentiment Gauge Card */}
              <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-4 dark:border-zinc-800/80 dark:bg-[#0B0B0E]">
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <div>
                    <div className="text-[11px] text-zinc-500">
                      Portfolio Weighted Technical Score ({timeframe.toUpperCase()} Candles)
                    </div>
                    <div className="mt-1 flex items-baseline gap-2.5">
                      <span className="font-mono text-2xl font-bold tabular-nums text-zinc-950 dark:text-zinc-50">
                        {overallScore !== null ? `${overallScore}` : '—'}
                        <span className="text-xs font-normal text-zinc-500"> / 100</span>
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 font-display text-sm font-semibold ${sentimentColorClass(
                          sentiment.overallLabel
                        )}`}
                      >
                        {(sentiment.overallLabel === 'Strong Bullish' ||
                          sentiment.overallLabel === 'Bullish') && (
                          <TrendingUp className="h-4 w-4" aria-hidden="true" />
                        )}
                        {(sentiment.overallLabel === 'Strong Bearish' ||
                          sentiment.overallLabel === 'Bearish') && (
                          <TrendingDown className="h-4 w-4" aria-hidden="true" />
                        )}
                        {sentiment.overallLabel}
                      </span>
                    </div>
                  </div>

                  <div className="text-right font-mono text-[11px] tabular-nums text-zinc-500">
                    <div>
                      <span className="text-emerald-600 dark:text-emerald-400">
                        {sentiment.bullishSignals} Bullish
                      </span>
                      {' · '}
                      <span>{sentiment.neutralSignals} Neutral</span>
                      {' · '}
                      <span className="text-red-600 dark:text-red-400">
                        {sentiment.bearishSignals} Bearish
                      </span>
                    </div>
                    <div className="mt-0.5">
                      {sentiment.scoredHoldingsCount}/{sentiment.totalHoldingsCount} holdings scored
                      via live OHLCV
                    </div>
                  </div>
                </div>

                {/* Sentiment Scale Bar */}
                <div className="mt-3.5">
                  <div className="relative h-2.5 w-full overflow-hidden rounded-full bg-gradient-to-r from-red-600 via-amber-500 to-emerald-500">
                    {overallScore !== null && (
                      <div
                        role="progressbar"
                        aria-label="Overall bullish/bearish market sentiment score"
                        aria-valuenow={overallScore}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        style={{ left: `calc(${Math.min(98, Math.max(2, overallScore))}% - 3px)` }}
                        className="absolute top-0 h-full w-1.5 rounded-full bg-white shadow ring-1 ring-zinc-950/60"
                      />
                    )}
                  </div>
                  <div className="mt-1.5 flex justify-between font-mono text-[10px] text-zinc-500">
                    <span>0 · Strong Bearish</span>
                    <span>50 · Neutral</span>
                    <span>100 · Strong Bullish</span>
                  </div>
                </div>
              </div>

              {/* Per-Holding Indicator Breakdown */}
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {sentiment.assets.map((asset) => (
                  <div
                    key={asset.symbol}
                    className="rounded-lg border border-zinc-200 bg-white p-3.5 dark:border-zinc-800 dark:bg-[#0D0D10]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <button
                          type="button"
                          onClick={() => onAnalyzeSymbol(asset.symbol)}
                          className="font-mono text-xs font-semibold text-zinc-950 hover:text-emerald-600 dark:text-zinc-50 dark:hover:text-emerald-400"
                        >
                          {asset.symbol}
                        </button>
                        <span className="ml-2 font-mono text-[11px] tabular-nums text-zinc-500">
                          {asset.weightPercent}% weight
                        </span>
                      </div>
                      <div className="text-right font-mono text-xs font-semibold tabular-nums">
                        <span className={sentimentColorClass(asset.label)}>
                          {asset.score !== null ? `${asset.score}/100 · ${asset.label}` : 'Unavailable'}
                        </span>
                      </div>
                    </div>

                    {asset.available && asset.score !== null ? (
                      <>
                        <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                          <div
                            className={`h-full transition-all ${scoreBarFillClass(asset.score)}`}
                            style={{ width: `${Math.max(4, asset.score)}%` }}
                          />
                        </div>
                        <div className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px]">
                          {asset.signals.map((sig) => (
                            <div
                              key={sig.name}
                              className="flex items-center justify-between gap-1 border-b border-zinc-100 pb-1 dark:border-zinc-800/70"
                            >
                              <span className="text-zinc-500">{sig.name}</span>
                              <span
                                className={`font-mono font-medium tabular-nums ${voteColorClass(
                                  sig.vote
                                )}`}
                              >
                                {sig.reading}
                              </span>
                            </div>
                          ))}
                        </div>
                      </>
                    ) : (
                      <p className="mt-2 text-[11px] text-zinc-500">
                        {asset.reason || 'Live OHLCV data unavailable for deterministic scoring.'}
                      </p>
                    )}
                  </div>
                ))}
              </div>

              <p className="text-[11px] text-zinc-500">
                Educational indicator summary derived from public OHLCV candles ({timeframe.toUpperCase()}). Not
                investment advice or a trade signal.
              </p>
            </div>
          )}
        </>
      )}
    </section>
  );
}
