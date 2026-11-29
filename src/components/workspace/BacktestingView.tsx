import { useCallback, useEffect, useState } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Activity,
  Check,
  Download,
  FileJson,
  FileSpreadsheet,
  Grid3X3,
  History,
  Loader2,
  Play,
  SlidersHorizontal,
  Trash2,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import type {
  BacktestResult,
  BacktestStrategyType,
  CustomIndicatorKind,
  CustomIndicatorRule,
  RuleComparator,
} from '../../utils/backtestingEngine';
import {
  buildBacktestExcelBytes,
  triggerExcelDownload,
  triggerJsonDownload,
} from '../../utils/rawDataExport';

interface SavedBacktestRun {
  id: string;
  name: string;
  symbol: string;
  timeframe: string;
  dataSource: string;
  strategyType: BacktestStrategyType;
  configJson: Record<string, unknown>;
  metricsJson: Record<string, unknown>;
  tradesCount: number;
  totalReturnPercent: number;
  winRatePercent: number;
  maxDrawdownPercent: number;
  sharpeRatio: number;
  createdAt: string;
}

interface BacktestRunResponse {
  run: SavedBacktestRun | null;
  dataSource: string;
  dataSourceLabel: string;
  result: BacktestResult;
}

interface BacktestingViewProps {
  theme: 'dark' | 'light';
  onOpenCorrelation?: () => void;
}

const STRATEGY_LABELS: Record<BacktestStrategyType, string> = {
  ma_crossover: 'EMA / SMA Crossover',
  rsi_reversion: 'RSI Mean Reversion',
  bollinger_bands: 'Bollinger Bands',
  macd_crossover: 'MACD Signal Crossover',
  custom_rules: 'Custom Indicator Rules',
};

const INDICATOR_KIND_OPTIONS: Array<{ value: CustomIndicatorKind; label: string }> = [
  { value: 'ema', label: 'EMA(period)' },
  { value: 'sma', label: 'SMA(period)' },
  { value: 'rsi', label: 'RSI(period)' },
  { value: 'bb_upper', label: 'Bollinger Upper' },
  { value: 'bb_lower', label: 'Bollinger Lower' },
  { value: 'close', label: 'Close Price' },
];

const COMPARATOR_OPTIONS: Array<{ value: RuleComparator; label: string }> = [
  { value: 'crosses_above', label: 'Crosses Above' },
  { value: 'crosses_below', label: 'Crosses Below' },
  { value: 'greater_than', label: 'Greater Than (>)' },
  { value: 'less_than', label: 'Less Than (<)' },
];

function formatUsd(val: number): string {
  const sign = val < 0 ? '-' : '';
  return `${sign}$${Math.abs(val).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatPrice(val: number): string {
  const abs = Math.abs(val);
  if (abs >= 100) return val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (abs >= 1) return val.toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 4 });
  return val.toLocaleString('en-US', { minimumFractionDigits: 6, maximumFractionDigits: 6 });
}

export function BacktestingView({ theme, onOpenCorrelation }: BacktestingViewProps) {
  const [name, setName] = useState('');
  const [dataSourceMode, setDataSourceMode] = useState<
    'fixture_btc' | 'fixture_eurusd' | 'fixture_spx' | 'live'
  >('fixture_btc');
  const [symbol, setSymbol] = useState('BTCUSDT');
  const [timeframe, setTimeframe] = useState<'1H' | '4H' | '1D'>('4H');
  const [candleCount, setCandleCount] = useState(180);
  const [strategyType, setStrategyType] = useState<BacktestStrategyType>('ma_crossover');

  // Capital & risk settings
  const [initialCapital, setInitialCapital] = useState(10000);
  const [positionSizePercent, setPositionSizePercent] = useState(100);
  const [feeBps, setFeeBps] = useState(10);
  const [stopLossPercent, setStopLossPercent] = useState('5');
  const [takeProfitPercent, setTakeProfitPercent] = useState('12');

  // Strategy-specific custom indicator parameters
  const [maType, setMaType] = useState<'EMA' | 'SMA'>('EMA');
  const [fastPeriod, setFastPeriod] = useState(9);
  const [slowPeriod, setSlowPeriod] = useState(21);
  const [rsiPeriod, setRsiPeriod] = useState(14);
  const [rsiOversold, setRsiOversold] = useState(32);
  const [rsiOverbought, setRsiOverbought] = useState(68);
  const [bbPeriod, setBbPeriod] = useState(20);
  const [bbStdDev, setBbStdDev] = useState(2);
  const [bbMode, setBbMode] = useState<'mean_reversion' | 'breakout'>('mean_reversion');
  const [macdFast, setMacdFast] = useState(12);
  const [macdSlow, setMacdSlow] = useState(26);
  const [macdSignal, setMacdSignal] = useState(9);

  // Custom rules builder state
  const [entryRule, setEntryRule] = useState<CustomIndicatorRule>({
    leftKind: 'ema',
    leftPeriod: 8,
    comparator: 'crosses_above',
    rightMode: 'indicator',
    rightKind: 'ema',
    rightPeriod: 21,
    rightValue: 30,
  });
  const [exitRule, setExitRule] = useState<CustomIndicatorRule>({
    leftKind: 'rsi',
    leftPeriod: 14,
    comparator: 'greater_than',
    rightMode: 'value',
    rightKind: 'ema',
    rightPeriod: 21,
    rightValue: 70,
  });

  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeResponse, setActiveResponse] = useState<BacktestRunResponse | null>(null);
  const [savedRuns, setSavedRuns] = useState<SavedBacktestRun[]>([]);
  const [loadingRuns, setLoadingRuns] = useState(true);
  const [exportNotice, setExportNotice] = useState<string | null>(null);

  const loadHistory = useCallback(async () => {
    setLoadingRuns(true);
    try {
      const data = await apiFetch<{ runs: SavedBacktestRun[] }>('/api/backtests');
      setSavedRuns(data.runs || []);
    } catch (err) {
      console.error('Failed to load backtest history:', err);
    } finally {
      setLoadingRuns(false);
    }
  }, []);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const handleRunBacktest = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setRunning(true);
    setError(null);

    try {
      const parsedSl = stopLossPercent.trim() ? Number(stopLossPercent) : null;
      const parsedTp = takeProfitPercent.trim() ? Number(takeProfitPercent) : null;

      const payload = {
        name: name.trim() || undefined,
        symbol:
          dataSourceMode === 'live'
            ? symbol.trim().toUpperCase() || 'BTCUSDT'
            : dataSourceMode === 'fixture_eurusd'
              ? 'EURUSD'
              : dataSourceMode === 'fixture_spx'
                ? 'SPX500'
                : 'BTCUSDT',
        timeframe,
        dataSourceMode,
        candleCount,
        strategyType,
        initialCapital,
        positionSizePercent,
        feeBps,
        stopLossPercent: parsedSl !== null && Number.isFinite(parsedSl) && parsedSl > 0 ? parsedSl : null,
        takeProfitPercent: parsedTp !== null && Number.isFinite(parsedTp) && parsedTp > 0 ? parsedTp : null,
        maType,
        fastPeriod,
        slowPeriod,
        rsiPeriod,
        rsiOversold,
        rsiOverbought,
        bbPeriod,
        bbStdDev,
        bbMode,
        macdFast,
        macdSlow,
        macdSignal,
        entryRule: strategyType === 'custom_rules' ? entryRule : undefined,
        exitRule: strategyType === 'custom_rules' ? exitRule : undefined,
        saveRun: true,
      };

      const res = await apiFetch<BacktestRunResponse>('/api/backtests/run', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setActiveResponse(res);
      if (res.run) {
        setSavedRuns((prev) => [res.run!, ...prev.filter((r) => r.id !== res.run!.id)].slice(0, 50));
      }
    } catch (err: any) {
      setError(err?.message || 'Backtest execution failed.');
    } finally {
      setRunning(false);
    }
  };

  const handleDeleteRun = async (id: string) => {
    try {
      await apiFetch(`/api/backtests/${id}`, { method: 'DELETE' });
      setSavedRuns((prev) => prev.filter((r) => r.id !== id));
    } catch (err) {
      console.error('Delete backtest run error:', err);
    }
  };

  const handleReplaySavedRun = async (run: SavedBacktestRun) => {
    const cfg = (run.configJson || {}) as Record<string, any>;
    setName(run.name);
    setStrategyType(run.strategyType);
    if (cfg.timeframe === '1H' || cfg.timeframe === '4H' || cfg.timeframe === '1D') {
      setTimeframe(cfg.timeframe);
    }
    if (
      cfg.dataSourceMode === 'live' ||
      cfg.dataSourceMode === 'fixture_btc' ||
      cfg.dataSourceMode === 'fixture_eurusd' ||
      cfg.dataSourceMode === 'fixture_spx'
    ) {
      setDataSourceMode(cfg.dataSourceMode);
    }
    if (typeof cfg.symbol === 'string') setSymbol(cfg.symbol);
    if (typeof cfg.initialCapital === 'number') setInitialCapital(cfg.initialCapital);
    if (typeof cfg.fastPeriod === 'number') setFastPeriod(cfg.fastPeriod);
    if (typeof cfg.slowPeriod === 'number') setSlowPeriod(cfg.slowPeriod);
    if (cfg.maType === 'SMA' || cfg.maType === 'EMA') setMaType(cfg.maType);
    if (typeof cfg.rsiPeriod === 'number') setRsiPeriod(cfg.rsiPeriod);
    if (typeof cfg.rsiOversold === 'number') setRsiOversold(cfg.rsiOversold);
    if (typeof cfg.rsiOverbought === 'number') setRsiOverbought(cfg.rsiOverbought);
    if (typeof cfg.bbPeriod === 'number') setBbPeriod(cfg.bbPeriod);
    if (typeof cfg.bbStdDev === 'number') setBbStdDev(cfg.bbStdDev);
    if (typeof cfg.macdFast === 'number') setMacdFast(cfg.macdFast);
    if (typeof cfg.macdSlow === 'number') setMacdSlow(cfg.macdSlow);
    if (typeof cfg.macdSignal === 'number') setMacdSignal(cfg.macdSignal);
    setStopLossPercent(cfg.stopLossPercent ? String(cfg.stopLossPercent) : '');
    setTakeProfitPercent(cfg.takeProfitPercent ? String(cfg.takeProfitPercent) : '');

    // Execute replay without creating a duplicate row
    setRunning(true);
    setError(null);
    try {
      const res = await apiFetch<BacktestRunResponse>('/api/backtests/run', {
        method: 'POST',
        body: JSON.stringify({
          ...cfg,
          name: run.name,
          symbol: run.symbol,
          timeframe: cfg.timeframe || '4H',
          strategyType: run.strategyType,
          dataSourceMode: cfg.dataSourceMode || 'fixture_btc',
          saveRun: false,
        }),
      });
      setActiveResponse(res);
    } catch (err: any) {
      setError(err?.message || 'Failed to replay backtest run.');
    } finally {
      setRunning(false);
    }
  };

  const handleExportJson = () => {
    if (!activeResponse) return;
    const { result, dataSource, dataSourceLabel } = activeResponse;
    const safeSym = result.config.symbol.replace(/[^a-zA-Z0-9_-]+/g, '_').toLowerCase();
    const dateStamp = new Date().toISOString().slice(0, 10);
    triggerJsonDownload(
      {
        exportedAt: new Date().toISOString(),
        dataSource,
        dataSourceLabel,
        strategy: result.config,
        indicatorLabels: result.indicatorLabels,
        performanceMetrics: result.metrics,
        trades: result.trades,
        candlesAndIndicators: result.bars,
      },
      `chartledger-backtest-${safeSym}-${result.config.timeframe.toLowerCase()}-${dateStamp}.json`
    );
    setExportNotice('Exported JSON');
    setTimeout(() => setExportNotice(null), 2500);
  };

  const handleExportExcel = () => {
    if (!activeResponse) return;
    const { result } = activeResponse;
    const safeSym = result.config.symbol.replace(/[^a-zA-Z0-9_-]+/g, '_').toLowerCase();
    const dateStamp = new Date().toISOString().slice(0, 10);
    const bytes = buildBacktestExcelBytes(result);
    triggerExcelDownload(
      bytes,
      `chartledger-backtest-${safeSym}-${result.config.timeframe.toLowerCase()}-${dateStamp}.xlsx`
    );
    setExportNotice('Exported Excel (.xlsx)');
    setTimeout(() => setExportNotice(null), 2500);
  };

  const metrics = activeResponse?.result.metrics;
  const chartStrokeGrid = theme === 'dark' ? '#27272A' : '#E4E4E7';
  const chartTickColor = theme === 'dark' ? '#A1A1AA' : '#52525B';

  return (
    <div data-testid="backtesting-view" className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-display text-2xl font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
            Indicator Backtesting Engine
          </h2>
          <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
            Test custom technical indicator parameters against historical OHLCV price data, inspect performance metrics, and export raw series to JSON or Excel.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onOpenCorrelation && (
            <button
              type="button"
              data-testid="backtest-open-correlation-btn"
              onClick={onOpenCorrelation}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-3 py-2 text-xs font-medium text-zinc-700 transition-colors hover:border-emerald-500 hover:text-emerald-600 dark:border-zinc-700 dark:bg-[#111114] dark:text-zinc-200 dark:hover:border-emerald-500 dark:hover:text-emerald-400"
            >
              <Grid3X3 className="h-3.5 w-3.5" aria-hidden="true" />
              Market Correlation
            </button>
          )}
          {activeResponse && (
            <>
              {exportNotice && (
                <span className="inline-flex items-center gap-1 font-mono text-xs text-emerald-600 dark:text-emerald-400">
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  {exportNotice}
                </span>
              )}
              <button
                type="button"
                data-testid="backtest-export-json-btn"
                onClick={handleExportJson}
                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-3 py-2 text-xs font-medium text-zinc-700 transition-colors hover:border-emerald-500 hover:text-emerald-600 dark:border-zinc-700 dark:bg-[#111114] dark:text-zinc-200 dark:hover:border-emerald-500 dark:hover:text-emerald-400"
              >
                <FileJson className="h-3.5 w-3.5" aria-hidden="true" />
                Export JSON
              </button>
              <button
                type="button"
                data-testid="backtest-export-xlsx-btn"
                onClick={handleExportExcel}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-600/40 bg-emerald-600/10 px-3 py-2 text-xs font-semibold text-emerald-700 transition-colors hover:bg-emerald-600/20 dark:border-emerald-500/40 dark:text-emerald-300"
              >
                <FileSpreadsheet className="h-3.5 w-3.5" aria-hidden="true" />
                Export Excel (.xlsx)
              </button>
            </>
          )}
        </div>
      </div>

      {/* Main 2-column Layout: Strategy Configurator + Results */}
      <div className="grid gap-6 xl:grid-cols-12">
        {/* Left: Strategy Builder Form */}
        <form
          onSubmit={(e) => void handleRunBacktest(e)}
          data-testid="backtest-config-form"
          className="space-y-4 rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-[#111114] xl:col-span-4"
        >
          <div className="flex items-center gap-2 border-b border-zinc-200 pb-3 dark:border-zinc-800">
            <SlidersHorizontal className="h-4 w-4 text-emerald-500" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Strategy & Indicator Setup
            </h3>
          </div>

          <div className="space-y-3">
            <div>
              <label
                htmlFor="bt-name"
                className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400"
              >
                Strategy Label (Optional)
              </label>
              <input
                id="bt-name"
                data-testid="backtest-name-input"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g., Fast EMA Breakout v1"
                className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-xs text-zinc-900 focus:border-emerald-500 focus:outline-none dark:border-zinc-700 dark:bg-[#09090B] dark:text-zinc-100"
              />
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div className="col-span-2">
                <label
                  htmlFor="bt-source"
                  className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400"
                >
                  Historical Data Source
                </label>
                <select
                  id="bt-source"
                  data-testid="backtest-source-select"
                  value={dataSourceMode}
                  onChange={(e) => setDataSourceMode(e.target.value as any)}
                  className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-[#09090B] dark:text-zinc-100"
                >
                  <option value="fixture_btc">BTC/USDT Multi-Cycle Historical Fixture</option>
                  <option value="fixture_eurusd">EUR/USD Mean-Reverting Range Fixture</option>
                  <option value="fixture_spx">SPX500 Swing Pullback Fixture</option>
                  <option value="live">Live Crypto OHLCV Feed (Binance Spot)</option>
                </select>
              </div>

              {dataSourceMode === 'live' && (
                <div className="col-span-2">
                  <label
                    htmlFor="bt-symbol"
                    className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400"
                  >
                    Crypto Pair Symbol
                  </label>
                  <input
                    id="bt-symbol"
                    data-testid="backtest-symbol-input"
                    type="text"
                    value={symbol}
                    onChange={(e) => setSymbol(e.target.value.toUpperCase())}
                    placeholder="BTCUSDT, ETHUSDT, SOLUSDT"
                    className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-1.5 font-mono text-xs text-zinc-900 dark:border-zinc-700 dark:bg-[#09090B] dark:text-zinc-100"
                  />
                </div>
              )}

              <div>
                <label
                  htmlFor="bt-tf"
                  className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400"
                >
                  Timeframe
                </label>
                <select
                  id="bt-tf"
                  data-testid="backtest-timeframe-select"
                  value={timeframe}
                  onChange={(e) => setTimeframe(e.target.value as '1H' | '4H' | '1D')}
                  className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 font-mono text-xs text-zinc-900 dark:border-zinc-700 dark:bg-[#09090B] dark:text-zinc-100"
                >
                  <option value="1H">1H</option>
                  <option value="4H">4H</option>
                  <option value="1D">1D</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="bt-bars"
                  className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400"
                >
                  Historical Bars
                </label>
                <select
                  id="bt-bars"
                  value={candleCount}
                  onChange={(e) => setCandleCount(Number(e.target.value))}
                  disabled={dataSourceMode === 'live'}
                  className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 font-mono text-xs text-zinc-900 disabled:opacity-50 dark:border-zinc-700 dark:bg-[#09090B] dark:text-zinc-100"
                >
                  <option value={120}>120 bars</option>
                  <option value={180}>180 bars</option>
                  <option value={240}>240 bars</option>
                </select>
              </div>
            </div>

            {/* Strategy Type */}
            <div>
              <label
                htmlFor="bt-strategy"
                className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400"
              >
                Technical Indicator Strategy
              </label>
              <select
                id="bt-strategy"
                data-testid="backtest-strategy-select"
                value={strategyType}
                onChange={(e) => setStrategyType(e.target.value as BacktestStrategyType)}
                className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-900 dark:border-zinc-700 dark:bg-[#09090B] dark:text-zinc-100"
              >
                {Object.entries(STRATEGY_LABELS).map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </div>

            {/* Strategy-specific custom indicator inputs */}
            <div className="rounded-lg border border-zinc-200 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-[#0B0B0E]">
              <p className="mb-2 font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                Indicator Parameters
              </p>

              {strategyType === 'ma_crossover' && (
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label htmlFor="bt-matype" className="block text-[10px] text-zinc-500">
                      MA Type
                    </label>
                    <select
                      id="bt-matype"
                      value={maType}
                      onChange={(e) => setMaType(e.target.value as 'EMA' | 'SMA')}
                      className="mt-1 w-full rounded-md border border-zinc-300 bg-white px-2 py-1 font-mono text-xs dark:border-zinc-700 dark:bg-[#111114]"
                    >
                      <option value="EMA">EMA</option>
                      <option value="SMA">SMA</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="bt-fast" className="block text-[10px] text-zinc-500">
                      Fast Period
                    </label>
                    <input
                      id="bt-fast"
                      data-testid="backtest-fast-period"
                      type="number"
                      min={2}
                      max={80}
                      value={fastPeriod}
                      onChange={(e) => setFastPeriod(Number(e.target.value))}
                      className="mt-1 w-full rounded-md border border-zinc-300 bg-white px-2 py-1 font-mono text-xs dark:border-zinc-700 dark:bg-[#111114]"
                    />
                  </div>
                  <div>
                    <label htmlFor="bt-slow" className="block text-[10px] text-zinc-500">
                      Slow Period
                    </label>
                    <input
                      id="bt-slow"
                      data-testid="backtest-slow-period"
                      type="number"
                      min={3}
                      max={150}
                      value={slowPeriod}
                      onChange={(e) => setSlowPeriod(Number(e.target.value))}
                      className="mt-1 w-full rounded-md border border-zinc-300 bg-white px-2 py-1 font-mono text-xs dark:border-zinc-700 dark:bg-[#111114]"
                    />
                  </div>
                </div>
              )}

              {strategyType === 'rsi_reversion' && (
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label htmlFor="bt-rsi-p" className="block text-[10px] text-zinc-500">
                      RSI Period
                    </label>
                    <input
                      id="bt-rsi-p"
                      type="number"
                      min={2}
                      max={50}
                      value={rsiPeriod}
                      onChange={(e) => setRsiPeriod(Number(e.target.value))}
                      className="mt-1 w-full rounded-md border border-zinc-300 bg-white px-2 py-1 font-mono text-xs dark:border-zinc-700 dark:bg-[#111114]"
                    />
                  </div>
                  <div>
                    <label htmlFor="bt-rsi-os" className="block text-[10px] text-zinc-500">
                      Buy ≤
                    </label>
                    <input
                      id="bt-rsi-os"
                      type="number"
                      min={5}
                      max={49}
                      value={rsiOversold}
                      onChange={(e) => setRsiOversold(Number(e.target.value))}
                      className="mt-1 w-full rounded-md border border-zinc-300 bg-white px-2 py-1 font-mono text-xs dark:border-zinc-700 dark:bg-[#111114]"
                    />
                  </div>
                  <div>
                    <label htmlFor="bt-rsi-ob" className="block text-[10px] text-zinc-500">
                      Sell ≥
                    </label>
                    <input
                      id="bt-rsi-ob"
                      type="number"
                      min={51}
                      max={95}
                      value={rsiOverbought}
                      onChange={(e) => setRsiOverbought(Number(e.target.value))}
                      className="mt-1 w-full rounded-md border border-zinc-300 bg-white px-2 py-1 font-mono text-xs dark:border-zinc-700 dark:bg-[#111114]"
                    />
                  </div>
                </div>
              )}

              {strategyType === 'bollinger_bands' && (
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label htmlFor="bt-bb-p" className="block text-[10px] text-zinc-500">
                      Period
                    </label>
                    <input
                      id="bt-bb-p"
                      type="number"
                      min={5}
                      max={80}
                      value={bbPeriod}
                      onChange={(e) => setBbPeriod(Number(e.target.value))}
                      className="mt-1 w-full rounded-md border border-zinc-300 bg-white px-2 py-1 font-mono text-xs dark:border-zinc-700 dark:bg-[#111114]"
                    />
                  </div>
                  <div>
                    <label htmlFor="bt-bb-sd" className="block text-[10px] text-zinc-500">
                      StdDev
                    </label>
                    <input
                      id="bt-bb-sd"
                      type="number"
                      step="0.1"
                      min={0.5}
                      max={4}
                      value={bbStdDev}
                      onChange={(e) => setBbStdDev(Number(e.target.value))}
                      className="mt-1 w-full rounded-md border border-zinc-300 bg-white px-2 py-1 font-mono text-xs dark:border-zinc-700 dark:bg-[#111114]"
                    />
                  </div>
                  <div>
                    <label htmlFor="bt-bb-mode" className="block text-[10px] text-zinc-500">
                      Mode
                    </label>
                    <select
                      id="bt-bb-mode"
                      value={bbMode}
                      onChange={(e) => setBbMode(e.target.value as 'mean_reversion' | 'breakout')}
                      className="mt-1 w-full rounded-md border border-zinc-300 bg-white px-2 py-1 text-[11px] dark:border-zinc-700 dark:bg-[#111114]"
                    >
                      <option value="mean_reversion">Reversion</option>
                      <option value="breakout">Breakout</option>
                    </select>
                  </div>
                </div>
              )}

              {strategyType === 'macd_crossover' && (
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label htmlFor="bt-mf" className="block text-[10px] text-zinc-500">
                      Fast
                    </label>
                    <input
                      id="bt-mf"
                      type="number"
                      min={2}
                      max={50}
                      value={macdFast}
                      onChange={(e) => setMacdFast(Number(e.target.value))}
                      className="mt-1 w-full rounded-md border border-zinc-300 bg-white px-2 py-1 font-mono text-xs dark:border-zinc-700 dark:bg-[#111114]"
                    />
                  </div>
                  <div>
                    <label htmlFor="bt-ms" className="block text-[10px] text-zinc-500">
                      Slow
                    </label>
                    <input
                      id="bt-ms"
                      type="number"
                      min={4}
                      max={100}
                      value={macdSlow}
                      onChange={(e) => setMacdSlow(Number(e.target.value))}
                      className="mt-1 w-full rounded-md border border-zinc-300 bg-white px-2 py-1 font-mono text-xs dark:border-zinc-700 dark:bg-[#111114]"
                    />
                  </div>
                  <div>
                    <label htmlFor="bt-msig" className="block text-[10px] text-zinc-500">
                      Signal
                    </label>
                    <input
                      id="bt-msig"
                      type="number"
                      min={2}
                      max={50}
                      value={macdSignal}
                      onChange={(e) => setMacdSignal(Number(e.target.value))}
                      className="mt-1 w-full rounded-md border border-zinc-300 bg-white px-2 py-1 font-mono text-xs dark:border-zinc-700 dark:bg-[#111114]"
                    />
                  </div>
                </div>
              )}

              {strategyType === 'custom_rules' && (
                <div className="space-y-3 text-xs">
                  {/* Entry Rule */}
                  <div className="space-y-1.5">
                    <span className="font-mono text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
                      ENTRY CONDITION (BUY)
                    </span>
                    <div className="grid grid-cols-2 gap-1.5">
                      <select
                        aria-label="Entry left indicator"
                        value={entryRule.leftKind}
                        onChange={(e) =>
                          setEntryRule((r) => ({ ...r, leftKind: e.target.value as CustomIndicatorKind }))
                        }
                        className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-[11px] dark:border-zinc-700 dark:bg-[#111114]"
                      >
                        {INDICATOR_KIND_OPTIONS.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                      <input
                        type="number"
                        aria-label="Entry left period"
                        min={2}
                        max={100}
                        disabled={entryRule.leftKind === 'close'}
                        value={entryRule.leftPeriod}
                        onChange={(e) =>
                          setEntryRule((r) => ({ ...r, leftPeriod: Number(e.target.value) }))
                        }
                        className="rounded-md border border-zinc-300 bg-white px-2 py-1 font-mono text-[11px] disabled:opacity-40 dark:border-zinc-700 dark:bg-[#111114]"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      <select
                        aria-label="Entry comparator"
                        value={entryRule.comparator}
                        onChange={(e) =>
                          setEntryRule((r) => ({ ...r, comparator: e.target.value as RuleComparator }))
                        }
                        className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-[11px] dark:border-zinc-700 dark:bg-[#111114]"
                      >
                        {COMPARATOR_OPTIONS.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                      <select
                        aria-label="Entry target type"
                        value={entryRule.rightMode}
                        onChange={(e) =>
                          setEntryRule((r) => ({
                            ...r,
                            rightMode: e.target.value as 'indicator' | 'value',
                          }))
                        }
                        className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-[11px] dark:border-zinc-700 dark:bg-[#111114]"
                      >
                        <option value="indicator">Indicator</option>
                        <option value="value">Threshold Value</option>
                      </select>
                    </div>
                    {entryRule.rightMode === 'indicator' ? (
                      <div className="grid grid-cols-2 gap-1.5">
                        <select
                          aria-label="Entry right indicator"
                          value={entryRule.rightKind || 'ema'}
                          onChange={(e) =>
                            setEntryRule((r) => ({
                              ...r,
                              rightKind: e.target.value as CustomIndicatorKind,
                            }))
                          }
                          className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-[11px] dark:border-zinc-700 dark:bg-[#111114]"
                        >
                          {INDICATOR_KIND_OPTIONS.map((o) => (
                            <option key={o.value} value={o.value}>
                              {o.label}
                            </option>
                          ))}
                        </select>
                        <input
                          type="number"
                          aria-label="Entry right period"
                          min={2}
                          max={100}
                          disabled={entryRule.rightKind === 'close'}
                          value={entryRule.rightPeriod || 21}
                          onChange={(e) =>
                            setEntryRule((r) => ({ ...r, rightPeriod: Number(e.target.value) }))
                          }
                          className="rounded-md border border-zinc-300 bg-white px-2 py-1 font-mono text-[11px] disabled:opacity-40 dark:border-zinc-700 dark:bg-[#111114]"
                        />
                      </div>
                    ) : (
                      <input
                        type="number"
                        aria-label="Entry threshold value"
                        step="0.5"
                        value={entryRule.rightValue ?? 30}
                        onChange={(e) =>
                          setEntryRule((r) => ({ ...r, rightValue: Number(e.target.value) }))
                        }
                        className="w-full rounded-md border border-zinc-300 bg-white px-2 py-1 font-mono text-[11px] dark:border-zinc-700 dark:bg-[#111114]"
                      />
                    )}
                  </div>

                  {/* Exit Rule */}
                  <div className="space-y-1.5 border-t border-zinc-200 pt-2.5 dark:border-zinc-800">
                    <span className="font-mono text-[10px] font-semibold text-red-500 dark:text-red-400">
                      EXIT CONDITION (SELL)
                    </span>
                    <div className="grid grid-cols-2 gap-1.5">
                      <select
                        aria-label="Exit left indicator"
                        value={exitRule.leftKind}
                        onChange={(e) =>
                          setExitRule((r) => ({ ...r, leftKind: e.target.value as CustomIndicatorKind }))
                        }
                        className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-[11px] dark:border-zinc-700 dark:bg-[#111114]"
                      >
                        {INDICATOR_KIND_OPTIONS.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                      <input
                        type="number"
                        aria-label="Exit left period"
                        min={2}
                        max={100}
                        disabled={exitRule.leftKind === 'close'}
                        value={exitRule.leftPeriod}
                        onChange={(e) =>
                          setExitRule((r) => ({ ...r, leftPeriod: Number(e.target.value) }))
                        }
                        className="rounded-md border border-zinc-300 bg-white px-2 py-1 font-mono text-[11px] disabled:opacity-40 dark:border-zinc-700 dark:bg-[#111114]"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      <select
                        aria-label="Exit comparator"
                        value={exitRule.comparator}
                        onChange={(e) =>
                          setExitRule((r) => ({ ...r, comparator: e.target.value as RuleComparator }))
                        }
                        className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-[11px] dark:border-zinc-700 dark:bg-[#111114]"
                      >
                        {COMPARATOR_OPTIONS.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                      <select
                        aria-label="Exit target type"
                        value={exitRule.rightMode}
                        onChange={(e) =>
                          setExitRule((r) => ({
                            ...r,
                            rightMode: e.target.value as 'indicator' | 'value',
                          }))
                        }
                        className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-[11px] dark:border-zinc-700 dark:bg-[#111114]"
                      >
                        <option value="value">Threshold Value</option>
                        <option value="indicator">Indicator</option>
                      </select>
                    </div>
                    {exitRule.rightMode === 'indicator' ? (
                      <div className="grid grid-cols-2 gap-1.5">
                        <select
                          aria-label="Exit right indicator"
                          value={exitRule.rightKind || 'ema'}
                          onChange={(e) =>
                            setExitRule((r) => ({
                              ...r,
                              rightKind: e.target.value as CustomIndicatorKind,
                            }))
                          }
                          className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-[11px] dark:border-zinc-700 dark:bg-[#111114]"
                        >
                          {INDICATOR_KIND_OPTIONS.map((o) => (
                            <option key={o.value} value={o.value}>
                              {o.label}
                            </option>
                          ))}
                        </select>
                        <input
                          type="number"
                          aria-label="Exit right period"
                          min={2}
                          max={100}
                          disabled={exitRule.rightKind === 'close'}
                          value={exitRule.rightPeriod || 21}
                          onChange={(e) =>
                            setExitRule((r) => ({ ...r, rightPeriod: Number(e.target.value) }))
                          }
                          className="rounded-md border border-zinc-300 bg-white px-2 py-1 font-mono text-[11px] disabled:opacity-40 dark:border-zinc-700 dark:bg-[#111114]"
                        />
                      </div>
                    ) : (
                      <input
                        type="number"
                        aria-label="Exit threshold value"
                        step="0.5"
                        value={exitRule.rightValue ?? 70}
                        onChange={(e) =>
                          setExitRule((r) => ({ ...r, rightValue: Number(e.target.value) }))
                        }
                        className="w-full rounded-md border border-zinc-300 bg-white px-2 py-1 font-mono text-[11px] dark:border-zinc-700 dark:bg-[#111114]"
                      />
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Risk & Execution Parameters */}
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label htmlFor="bt-capital" className="block text-[11px] text-zinc-600 dark:text-zinc-400">
                  Initial Capital ($)
                </label>
                <input
                  id="bt-capital"
                  data-testid="backtest-capital-input"
                  type="number"
                  min={100}
                  step={100}
                  value={initialCapital}
                  onChange={(e) => setInitialCapital(Number(e.target.value))}
                  className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 font-mono text-xs dark:border-zinc-700 dark:bg-[#09090B]"
                />
              </div>
              <div>
                <label htmlFor="bt-fee" className="block text-[11px] text-zinc-600 dark:text-zinc-400">
                  Fee (bps / side)
                </label>
                <input
                  id="bt-fee"
                  type="number"
                  min={0}
                  max={500}
                  step="any"
                  value={feeBps}
                  onChange={(e) => setFeeBps(Number(e.target.value))}
                  className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 font-mono text-xs dark:border-zinc-700 dark:bg-[#09090B]"
                />
              </div>
              <div>
                <label htmlFor="bt-sl" className="block text-[11px] text-zinc-600 dark:text-zinc-400">
                  Stop-Loss (%)
                </label>
                <input
                  id="bt-sl"
                  type="number"
                  min={0}
                  max={90}
                  step="any"
                  value={stopLossPercent}
                  onChange={(e) => setStopLossPercent(e.target.value)}
                  placeholder="Optional"
                  className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 font-mono text-xs dark:border-zinc-700 dark:bg-[#09090B]"
                />
              </div>
              <div>
                <label htmlFor="bt-tp" className="block text-[11px] text-zinc-600 dark:text-zinc-400">
                  Take-Profit (%)
                </label>
                <input
                  id="bt-tp"
                  type="number"
                  min={0}
                  max={500}
                  step="any"
                  value={takeProfitPercent}
                  onChange={(e) => setTakeProfitPercent(e.target.value)}
                  placeholder="Optional"
                  className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 font-mono text-xs dark:border-zinc-700 dark:bg-[#09090B]"
                />
              </div>
              <div className="col-span-2">
                <div className="flex items-center justify-between text-[11px] text-zinc-600 dark:text-zinc-400">
                  <label htmlFor="bt-size">Position Allocation</label>
                  <span className="font-mono font-semibold text-zinc-900 dark:text-zinc-100">
                    {positionSizePercent}%
                  </span>
                </div>
                <input
                  id="bt-size"
                  type="range"
                  min={10}
                  max={100}
                  step={5}
                  value={positionSizePercent}
                  onChange={(e) => setPositionSizePercent(Number(e.target.value))}
                  className="mt-1 w-full accent-emerald-600"
                />
              </div>
            </div>
          </div>

          {error && (
            <p
              role="alert"
              className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-400"
            >
              {error}
            </p>
          )}

          <button
            type="submit"
            data-testid="run-backtest-btn"
            disabled={running}
            className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-500 disabled:opacity-50"
          >
            {running ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Play className="h-4 w-4" aria-hidden="true" />
            )}
            {running ? 'Running Backtest...' : 'Run Backtest'}
          </button>
        </form>

        {/* Right: Results, Performance Metrics, Equity Curve, Trade Log */}
        <div className="space-y-5 xl:col-span-8">
          {!activeResponse ? (
            <div className="flex min-h-[420px] flex-col items-center justify-center rounded-xl border border-dashed border-zinc-300 bg-white/60 p-8 text-center dark:border-zinc-800 dark:bg-[#111114]/60">
              <Activity className="h-9 w-9 text-emerald-500/80" aria-hidden="true" />
              <h3 className="mt-3 text-base font-semibold text-zinc-900 dark:text-zinc-100">
                Configure & Run Your First Backtest
              </h3>
              <p className="mt-1.5 max-w-md text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                Choose a historical dataset, adjust your custom technical indicator periods and risk bounds, then click{' '}
                <strong className="text-zinc-900 dark:text-zinc-200">Run Backtest</strong> to evaluate return, drawdown, Sharpe ratio, win rate, and export raw OHLCV + indicator datasets.
              </p>
              <button
                type="button"
                onClick={() => void handleRunBacktest()}
                disabled={running}
                className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
              >
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
                Run Quick BTC/USDT Backtest
              </button>
            </div>
          ) : (
            <>
              {/* Summary Header Banner */}
              <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#111114]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-base font-semibold text-zinc-950 dark:text-zinc-50">
                      {activeResponse.result.config.name}
                    </h3>
                    <p className="mt-0.5 font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                      {activeResponse.dataSourceLabel} · {metrics!.candleCount} candles · Fees{' '}
                      {activeResponse.result.config.feeBps} bps
                    </p>
                  </div>
                  <span
                    className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-mono text-xs font-semibold ${
                      metrics!.totalReturnPercent >= 0
                        ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                        : 'bg-red-500/10 text-red-600 dark:text-red-400'
                    }`}
                  >
                    {metrics!.totalReturnPercent >= 0 ? (
                      <TrendingUp className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <TrendingDown className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    {metrics!.totalReturnPercent >= 0 ? '+' : ''}
                    {metrics!.totalReturnPercent.toFixed(2)}% ({formatUsd(metrics!.netProfit)})
                  </span>
                </div>

                {/* Performance KPI Grid */}
                <div
                  data-testid="backtest-metrics-summary"
                  className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4"
                >
                  <div className="rounded-lg border border-zinc-200 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-[#0B0B0E]">
                    <div className="text-[11px] text-zinc-500">Final Equity</div>
                    <div className="mt-1 font-mono text-base font-bold tabular-nums text-zinc-950 dark:text-zinc-50">
                      {formatUsd(metrics!.finalEquity)}
                    </div>
                    <div className="mt-0.5 font-mono text-[10px] text-zinc-500">
                      Start {formatUsd(metrics!.initialCapital)}
                    </div>
                  </div>

                  <div className="rounded-lg border border-zinc-200 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-[#0B0B0E]">
                    <div className="text-[11px] text-zinc-500">Win Rate</div>
                    <div className="mt-1 font-mono text-base font-bold tabular-nums text-zinc-950 dark:text-zinc-50">
                      {metrics!.winRatePercent.toFixed(1)}%
                    </div>
                    <div className="mt-0.5 font-mono text-[10px] text-zinc-500">
                      {metrics!.winningTrades}W / {metrics!.losingTrades}L ({metrics!.totalTrades} trades)
                    </div>
                  </div>

                  <div className="rounded-lg border border-zinc-200 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-[#0B0B0E]">
                    <div className="text-[11px] text-zinc-500">Max Drawdown</div>
                    <div className="mt-1 font-mono text-base font-bold tabular-nums text-red-600 dark:text-red-400">
                      -{metrics!.maxDrawdownPercent.toFixed(2)}%
                    </div>
                    <div className="mt-0.5 font-mono text-[10px] text-zinc-500">
                      Exposure {metrics!.exposurePercent.toFixed(1)}%
                    </div>
                  </div>

                  <div className="rounded-lg border border-zinc-200 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-[#0B0B0E]">
                    <div className="text-[11px] text-zinc-500">Sharpe / PF</div>
                    <div className="mt-1 font-mono text-base font-bold tabular-nums text-zinc-950 dark:text-zinc-50">
                      {metrics!.sharpeRatio.toFixed(2)}{' '}
                      <span className="text-xs font-normal text-zinc-500">
                        · {metrics!.profitFactor.toFixed(2)}
                      </span>
                    </div>
                    <div className="mt-0.5 font-mono text-[10px] text-zinc-500">
                      Alpha {metrics!.alphaPercent >= 0 ? '+' : ''}
                      {metrics!.alphaPercent.toFixed(2)}% vs B&H
                    </div>
                  </div>
                </div>
              </div>

              {/* Equity Curve Chart */}
              <div
                data-testid="backtest-equity-chart"
                className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#111114]"
              >
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                      Strategy Equity Curve vs. Buy & Hold
                    </h4>
                    <p className="text-[11px] text-zinc-500">
                      Buy & Hold benchmark: {metrics!.buyAndHoldReturnPercent >= 0 ? '+' : ''}
                      {metrics!.buyAndHoldReturnPercent.toFixed(2)}% · Expectancy:{' '}
                      {formatUsd(metrics!.expectancyUsd)}/trade · Fees paid: {formatUsd(metrics!.totalFeesPaid)}
                    </p>
                  </div>
                </div>

                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart
                      data={activeResponse.result.equityCurve}
                      margin={{ top: 8, right: 12, left: 4, bottom: 0 }}
                    >
                      <defs>
                        <linearGradient id="btEquityFill" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#10B981" stopOpacity={0.28} />
                          <stop offset="95%" stopColor="#10B981" stopOpacity={0.02} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke={chartStrokeGrid} />
                      <XAxis
                        dataKey="label"
                        tick={{ fontSize: 10, fill: chartTickColor }}
                        minTickGap={24}
                      />
                      <YAxis
                        tick={{ fontSize: 10, fill: chartTickColor }}
                        tickFormatter={(v) => `$${Math.round(v).toLocaleString()}`}
                        width={68}
                        domain={['auto', 'auto']}
                      />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: theme === 'dark' ? '#18181B' : '#FFFFFF',
                          borderColor: theme === 'dark' ? '#3F3F46' : '#E4E4E7',
                          borderRadius: '8px',
                          fontSize: '11px',
                        }}
                        formatter={(val: any, name: any) => [
                          formatUsd(Number(val)),
                          name === 'equity' ? 'Strategy Equity' : 'Buy & Hold',
                        ]}
                      />
                      <Legend
                        wrapperStyle={{ fontSize: '11px' }}
                        formatter={(v) => (v === 'equity' ? 'Strategy Equity' : 'Buy & Hold')}
                      />
                      <Area
                        type="monotone"
                        dataKey="equity"
                        stroke="#10B981"
                        strokeWidth={2}
                        fill="url(#btEquityFill)"
                      />
                      <Area
                        type="monotone"
                        dataKey="buyAndHoldEquity"
                        stroke="#71717A"
                        strokeWidth={1.5}
                        strokeDasharray="4 4"
                        fill="transparent"
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </div>

              {/* Simulated Trade Ledger */}
              <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#111114]">
                <div className="mb-3 flex items-center justify-between">
                  <h4 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                    Simulated Trade Log ({activeResponse.result.trades.length})
                  </h4>
                  <span className="font-mono text-[11px] text-zinc-500">
                    Avg Win +{metrics!.avgWinPercent.toFixed(2)}% · Avg Loss {metrics!.avgLossPercent.toFixed(2)}%
                  </span>
                </div>

                {activeResponse.result.trades.length === 0 ? (
                  <p className="py-6 text-center text-xs text-zinc-500">
                    No trades were triggered under the selected thresholds. Try loosening indicator periods or thresholds.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table
                      data-testid="backtest-trades-table"
                      className="w-full min-w-[600px] border-collapse text-left text-xs"
                    >
                      <thead>
                        <tr className="border-b border-zinc-200 font-mono text-[10px] uppercase tracking-wider text-zinc-500 dark:border-zinc-800">
                          <th className="py-2 pr-3">#</th>
                          <th className="py-2 pr-3">Entry</th>
                          <th className="py-2 pr-3">Exit</th>
                          <th className="py-2 pr-3 text-right">Bars</th>
                          <th className="py-2 pr-3">Reason</th>
                          <th className="py-2 pr-3 text-right">Return</th>
                          <th className="py-2 text-right">Net P&L</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-200/70 font-mono text-[11px] dark:divide-zinc-800/70">
                        {activeResponse.result.trades.slice(0, 25).map((t) => (
                          <tr key={t.id} className="hover:bg-zinc-50 dark:hover:bg-zinc-900/40">
                            <td className="py-2 pr-3 text-zinc-500">{t.id}</td>
                            <td className="py-2 pr-3">
                              <div className="text-zinc-900 dark:text-zinc-100">
                                {formatPrice(t.entryPrice)}
                              </div>
                              <div className="text-[10px] text-zinc-500">
                                {new Date(t.entryTime * 1000).toISOString().slice(0, 16).replace('T', ' ')}
                              </div>
                            </td>
                            <td className="py-2 pr-3">
                              <div className="text-zinc-900 dark:text-zinc-100">
                                {formatPrice(t.exitPrice)}
                              </div>
                              <div className="text-[10px] text-zinc-500">
                                {new Date(t.exitTime * 1000).toISOString().slice(0, 16).replace('T', ' ')}
                              </div>
                            </td>
                            <td className="py-2 pr-3 text-right tabular-nums text-zinc-600 dark:text-zinc-400">
                              {t.holdingBars}
                            </td>
                            <td className="py-2 pr-3">
                              <span
                                className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                  t.exitReason === 'take_profit'
                                    ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                                    : t.exitReason === 'stop_loss'
                                      ? 'bg-red-500/15 text-red-600 dark:text-red-400'
                                      : 'bg-zinc-500/15 text-zinc-600 dark:text-zinc-300'
                                }`}
                              >
                                {t.exitReason.replace('_', ' ')}
                              </span>
                            </td>
                            <td
                              className={`py-2 pr-3 text-right font-semibold tabular-nums ${
                                t.returnPercent >= 0
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-red-600 dark:text-red-400'
                              }`}
                            >
                              {t.returnPercent >= 0 ? '+' : ''}
                              {t.returnPercent.toFixed(2)}%
                            </td>
                            <td
                              className={`py-2 text-right font-semibold tabular-nums ${
                                t.netPnl >= 0
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-red-600 dark:text-red-400'
                              }`}
                            >
                              {t.netPnl >= 0 ? '+' : ''}
                              {formatUsd(t.netPnl)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Saved Backtest History */}
      <div className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-[#111114]">
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <History className="h-4 w-4 text-emerald-500" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Saved Backtest Runs ({savedRuns.length})
            </h3>
          </div>
          <span className="font-mono text-[11px] text-zinc-500">Persisted to your workspace</span>
        </div>

        {loadingRuns ? (
          <div className="flex items-center gap-2 py-4 text-xs text-zinc-500">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            Loading saved backtest runs...
          </div>
        ) : savedRuns.length === 0 ? (
          <p className="py-4 text-xs text-zinc-500">
            No saved runs yet. Run a backtest above to save performance snapshots and replay them anytime.
          </p>
        ) : (
          <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
            {savedRuns.map((run) => (
              <div
                key={run.id}
                data-testid="saved-backtest-card"
                className="flex flex-col justify-between rounded-lg border border-zinc-200 bg-zinc-50/70 p-3.5 dark:border-zinc-800 dark:bg-[#0B0B0E]"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                        {run.name}
                      </div>
                      <div className="mt-0.5 font-mono text-[10px] text-zinc-500">
                        {run.symbol} · {run.timeframe} · {STRATEGY_LABELS[run.strategyType] || run.strategyType}
                      </div>
                    </div>
                    <span
                      className={`shrink-0 font-mono text-xs font-bold tabular-nums ${
                        run.totalReturnPercent >= 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-red-600 dark:text-red-400'
                      }`}
                    >
                      {run.totalReturnPercent >= 0 ? '+' : ''}
                      {run.totalReturnPercent.toFixed(2)}%
                    </span>
                  </div>
                  <div className="mt-2.5 flex flex-wrap gap-x-3 gap-y-1 font-mono text-[10px] text-zinc-500">
                    <span>Win {run.winRatePercent.toFixed(1)}%</span>
                    <span>DD -{run.maxDrawdownPercent.toFixed(2)}%</span>
                    <span>Sharpe {run.sharpeRatio.toFixed(2)}</span>
                    <span>{run.tradesCount} trades</span>
                  </div>
                </div>
                <div className="mt-3 flex items-center justify-between border-t border-zinc-200 pt-2.5 dark:border-zinc-800">
                  <button
                    type="button"
                    onClick={() => void handleReplaySavedRun(run)}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600 hover:underline dark:text-emerald-400"
                  >
                    <Download className="h-3 w-3 rotate-180" aria-hidden="true" />
                    Load & Replay
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete backtest ${run.name}`}
                    onClick={() => void handleDeleteRun(run.id)}
                    className="rounded p-1 text-zinc-400 hover:bg-red-500/10 hover:text-red-500"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
