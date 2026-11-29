import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Download,
  FlaskConical,
  Grid3X3,
  Loader2,
  RefreshCw,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { triggerCsvDownload } from '../../utils/csvExport';
import {
  buildCorrelationMatrixCsv,
  CORRELATION_ASSET_CATALOG,
  DEFAULT_CORRELATION_SYMBOLS,
  formatRegimeLabel,
  makePairKey,
  type CorrelationAssetDescriptor,
  type CorrelationCell,
  type CorrelationMatrixResult,
  type CorrelationMethod,
} from '../../utils/marketCorrelation';

interface MarketCorrelationViewProps {
  theme: 'dark' | 'light';
  onOpenBacktesting?: () => void;
}

interface CorrelationApiResponse extends CorrelationMatrixResult {
  dataSourceMode: 'backtest_fixtures' | 'live_crypto';
  userBacktestSymbols: string[];
  computedAt: string;
}

interface CatalogApiResponse {
  catalog: CorrelationAssetDescriptor[];
  defaultSymbols: string[];
  userBacktestSymbols: string[];
}

function getHeatmapCellColors(
  value: number,
  isSelf: boolean,
  theme: 'dark' | 'light'
): { backgroundColor: string; color: string } {
  if (isSelf) {
    return theme === 'dark'
      ? { backgroundColor: '#18181B', color: '#71717A' }
      : { backgroundColor: '#F4F4F5', color: '#71717A' };
  }
  const abs = Math.min(1, Math.abs(value));
  const alpha = 0.14 + abs * 0.72;
  if (value >= 0.05) {
    const bg = `rgba(16, 185, 129, ${alpha.toFixed(2)})`;
    const fg =
      abs >= 0.55
        ? '#FFFFFF'
        : theme === 'dark'
          ? '#D1FAE5'
          : '#064E3B';
    return { backgroundColor: bg, color: fg };
  }
  if (value <= -0.05) {
    const bg = `rgba(244, 63, 94, ${alpha.toFixed(2)})`;
    const fg =
      abs >= 0.55
        ? '#FFFFFF'
        : theme === 'dark'
          ? '#FFE4E6'
          : '#881337';
    return { backgroundColor: bg, color: fg };
  }
  return theme === 'dark'
    ? { backgroundColor: 'rgba(63, 63, 70, 0.35)', color: '#D4D4D8' }
    : { backgroundColor: 'rgba(228, 228, 231, 0.55)', color: '#3F3F46' };
}

function formatCorr(val: number): string {
  const prefix = val > 0 ? '+' : '';
  return `${prefix}${val.toFixed(2)}`;
}

export function MarketCorrelationView({
  theme,
  onOpenBacktesting,
}: MarketCorrelationViewProps) {
  const [catalog, setCatalog] = useState<CorrelationAssetDescriptor[]>(CORRELATION_ASSET_CATALOG);
  const [userBacktestSymbols, setUserBacktestSymbols] = useState<string[]>([]);
  const [selectedSymbols, setSelectedSymbols] = useState<string[]>(DEFAULT_CORRELATION_SYMBOLS);
  const [method, setMethod] = useState<CorrelationMethod>('pearson');
  const [timeframe, setTimeframe] = useState<'1H' | '4H' | '1D'>('4H');
  const [candleCount, setCandleCount] = useState<number>(180);
  const [rollingWindow, setRollingWindow] = useState<number>(24);
  const [dataSourceMode, setDataSourceMode] = useState<'backtest_fixtures' | 'live_crypto'>(
    'backtest_fixtures'
  );

  const [matrixResult, setMatrixResult] = useState<CorrelationApiResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedPair, setSelectedPair] = useState<{ a: string; b: string } | null>(null);

  const fetchMatrix = useCallback(
    async (override?: {
      symbols?: string[];
      method?: CorrelationMethod;
      timeframe?: '1H' | '4H' | '1D';
      candleCount?: number;
      rollingWindow?: number;
      dataSourceMode?: 'backtest_fixtures' | 'live_crypto';
    }) => {
      const syms = override?.symbols ?? selectedSymbols;
      if (syms.length < 2) {
        setError('Select at least 2 assets to compute the correlation heatmap.');
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const res = await apiFetch<CorrelationApiResponse>('/api/correlations/matrix', {
          method: 'POST',
          body: JSON.stringify({
            symbols: syms,
            method: override?.method ?? method,
            timeframe: override?.timeframe ?? timeframe,
            candleCount: override?.candleCount ?? candleCount,
            rollingWindow: override?.rollingWindow ?? rollingWindow,
            dataSourceMode: override?.dataSourceMode ?? dataSourceMode,
          }),
        });
        setMatrixResult(res);
        setUserBacktestSymbols(res.userBacktestSymbols || []);

        // Ensure selectedPair points to a valid off-diagonal pair
        setSelectedPair((prev) => {
          if (
            prev &&
            prev.a !== prev.b &&
            res.symbols.includes(prev.a) &&
            res.symbols.includes(prev.b)
          ) {
            return prev;
          }
          if (res.summary.strongestPositivePair) {
            return {
              a: res.summary.strongestPositivePair.symbolA,
              b: res.summary.strongestPositivePair.symbolB,
            };
          }
          if (res.symbols.length >= 2) {
            return { a: res.symbols[0], b: res.symbols[1] };
          }
          return null;
        });
      } catch (err: any) {
        setError(err?.message || 'Failed to compute asset correlation matrix.');
      } finally {
        setLoading(false);
      }
    },
    [selectedSymbols, method, timeframe, candleCount, rollingWindow, dataSourceMode]
  );

  // Load catalog + initial backtest-aligned correlation matrix on mount
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const catRes = await apiFetch<CatalogApiResponse>('/api/correlations/catalog');
        if (!active) return;
        if (catRes.catalog?.length) setCatalog(catRes.catalog);
        setUserBacktestSymbols(catRes.userBacktestSymbols || []);
      } catch {
        // Catalog fallback already populated
      }
      if (active) {
        void fetchMatrix();
      }
    })();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const allAvailableAssets = useMemo(() => {
    const known = new Set(catalog.map((c) => c.symbol));
    const extras: CorrelationAssetDescriptor[] = userBacktestSymbols
      .filter((s) => !known.has(s))
      .map((s) => ({
        id: s,
        symbol: s,
        name: `${s} (Backtested)`,
        market: 'Crypto',
      }));
    return [...catalog, ...extras];
  }, [catalog, userBacktestSymbols]);

  const handleToggleSymbol = (sym: string) => {
    setSelectedSymbols((prev) => {
      const exists = prev.includes(sym);
      let next: string[];
      if (exists) {
        if (prev.length <= 2) return prev; // minimum 2 assets
        next = prev.filter((s) => s !== sym);
      } else {
        if (prev.length >= 10) return prev;
        next = [...prev, sym];
      }
      void fetchMatrix({ symbols: next });
      return next;
    });
  };

  const handleLoadBacktestedAssets = () => {
    if (userBacktestSymbols.length === 0) return;
    const merged = Array.from(
      new Set([...userBacktestSymbols, ...DEFAULT_CORRELATION_SYMBOLS])
    ).slice(0, 7);
    setSelectedSymbols(merged);
    void fetchMatrix({ symbols: merged });
  };

  const handleExportCsv = () => {
    if (!matrixResult) return;
    const csv = buildCorrelationMatrixCsv(matrixResult);
    const stamp = new Date().toISOString().slice(0, 10);
    triggerCsvDownload(
      csv,
      `chartledger-correlation-${matrixResult.method}-${matrixResult.timeframe.toLowerCase()}-${stamp}.csv`
    );
  };

  // Resolve details for the active pair drill-down
  const activeCell: CorrelationCell | null = useMemo(() => {
    if (!matrixResult || !selectedPair) return null;
    const rIdx = matrixResult.symbols.indexOf(selectedPair.a);
    const cIdx = matrixResult.symbols.indexOf(selectedPair.b);
    if (rIdx < 0 || cIdx < 0) return null;
    return matrixResult.matrix[rIdx]?.[cIdx] ?? null;
  }, [matrixResult, selectedPair]);

  const rollingSeries = useMemo(() => {
    if (!matrixResult || !selectedPair || selectedPair.a === selectedPair.b) return [];
    const key = makePairKey(selectedPair.a, selectedPair.b);
    return matrixResult.rollingByPair[key] || [];
  }, [matrixResult, selectedPair]);

  const isDark = theme === 'dark';

  return (
    <div data-testid="market-correlation-view" className="space-y-6">
      {/* Header & Primary Controls */}
      <div className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-[#111114]">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <Grid3X3 className="h-4 w-4 text-emerald-500" aria-hidden="true" />
              <h2 className="font-display text-lg font-bold tracking-tight text-zinc-950 dark:text-zinc-50">
                Market Correlation Matrix
              </h2>
            </div>
            <p className="mt-1 max-w-2xl text-xs text-zinc-600 dark:text-zinc-400">
              Calculate cross-asset return correlations using the exact historical price series from
              the backtesting engine. Identify diversification hedges and concentrated risk clusters
              across crypto, equities, FX, and commodities.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onOpenBacktesting && (
              <button
                type="button"
                onClick={onOpenBacktesting}
                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                <FlaskConical className="h-3.5 w-3.5" aria-hidden="true" />
                Backtesting Engine
              </button>
            )}
            <button
              type="button"
              data-testid="correlation-export-csv-btn"
              onClick={handleExportCsv}
              disabled={!matrixResult}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 transition-colors hover:border-emerald-500 hover:text-emerald-600 disabled:opacity-40 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:border-emerald-500 dark:hover:text-emerald-400"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              Export CSV
            </button>
            <button
              type="button"
              data-testid="correlation-recalculate-btn"
              onClick={() => void fetchMatrix()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 disabled:opacity-50"
            >
              {loading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {loading ? 'Calculating...' : 'Recalculate'}
            </button>
          </div>
        </div>

        {/* Configuration Controls */}
        <div className="mt-5 grid grid-cols-1 gap-3 border-t border-zinc-200 pt-4 sm:grid-cols-2 lg:grid-cols-5 dark:border-zinc-800">
          <label className="block text-xs">
            <span className="font-medium text-zinc-600 dark:text-zinc-400">Historical Data Source</span>
            <select
              aria-label="Historical data source"
              data-testid="correlation-source-select"
              value={dataSourceMode}
              onChange={(e) => {
                const next = e.target.value as 'backtest_fixtures' | 'live_crypto';
                setDataSourceMode(next);
                void fetchMatrix({ dataSourceMode: next });
              }}
              className="mt-1 w-full rounded-lg border border-zinc-300 bg-zinc-50 px-2.5 py-1.5 text-xs text-zinc-950 focus:border-emerald-500 focus:outline-none dark:border-zinc-700 dark:bg-[#0D0D10] dark:text-zinc-100"
            >
              <option value="backtest_fixtures">Backtesting Engine History</option>
              <option value="live_crypto">Live Crypto + Backtest Basket</option>
            </select>
          </label>

          <label className="block text-xs">
            <span className="font-medium text-zinc-600 dark:text-zinc-400">Correlation Method</span>
            <select
              aria-label="Correlation method"
              data-testid="correlation-method-select"
              value={method}
              onChange={(e) => {
                const next = e.target.value as CorrelationMethod;
                setMethod(next);
                void fetchMatrix({ method: next });
              }}
              className="mt-1 w-full rounded-lg border border-zinc-300 bg-zinc-50 px-2.5 py-1.5 text-xs text-zinc-950 focus:border-emerald-500 focus:outline-none dark:border-zinc-700 dark:bg-[#0D0D10] dark:text-zinc-100"
            >
              <option value="pearson">Pearson (Linear r)</option>
              <option value="spearman">Spearman (Rank ρ)</option>
            </select>
          </label>

          <label className="block text-xs">
            <span className="font-medium text-zinc-600 dark:text-zinc-400">Timeframe</span>
            <select
              aria-label="Correlation timeframe"
              data-testid="correlation-timeframe-select"
              value={timeframe}
              onChange={(e) => {
                const next = e.target.value as '1H' | '4H' | '1D';
                setTimeframe(next);
                void fetchMatrix({ timeframe: next });
              }}
              className="mt-1 w-full rounded-lg border border-zinc-300 bg-zinc-50 px-2.5 py-1.5 text-xs text-zinc-950 focus:border-emerald-500 focus:outline-none dark:border-zinc-700 dark:bg-[#0D0D10] dark:text-zinc-100"
            >
              <option value="1H">1H Candles</option>
              <option value="4H">4H Candles</option>
              <option value="1D">1D Candles</option>
            </select>
          </label>

          <label className="block text-xs">
            <span className="font-medium text-zinc-600 dark:text-zinc-400">Lookback Bars</span>
            <select
              aria-label="Lookback bars"
              data-testid="correlation-bars-select"
              value={candleCount}
              onChange={(e) => {
                const next = Number(e.target.value);
                setCandleCount(next);
                void fetchMatrix({ candleCount: next });
              }}
              className="mt-1 w-full rounded-lg border border-zinc-300 bg-zinc-50 px-2.5 py-1.5 text-xs text-zinc-950 focus:border-emerald-500 focus:outline-none dark:border-zinc-700 dark:bg-[#0D0D10] dark:text-zinc-100"
            >
              <option value={90}>90 Bars</option>
              <option value={180}>180 Bars</option>
              <option value={240}>240 Bars</option>
            </select>
          </label>

          <label className="block text-xs">
            <span className="font-medium text-zinc-600 dark:text-zinc-400">Rolling Window</span>
            <select
              aria-label="Rolling correlation window"
              data-testid="correlation-window-select"
              value={rollingWindow}
              onChange={(e) => {
                const next = Number(e.target.value);
                setRollingWindow(next);
                void fetchMatrix({ rollingWindow: next });
              }}
              className="mt-1 w-full rounded-lg border border-zinc-300 bg-zinc-50 px-2.5 py-1.5 text-xs text-zinc-950 focus:border-emerald-500 focus:outline-none dark:border-zinc-700 dark:bg-[#0D0D10] dark:text-zinc-100"
            >
              <option value={14}>14 Bars</option>
              <option value={24}>24 Bars</option>
              <option value={36}>36 Bars</option>
            </select>
          </label>
        </div>

        {/* Asset Basket Selector */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-200 pt-4 dark:border-zinc-800">
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Asset basket">
            <span className="mr-1 text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
              Assets ({selectedSymbols.length}):
            </span>
            {allAvailableAssets.map((asset) => {
              const active = selectedSymbols.includes(asset.symbol);
              const fromBacktest = userBacktestSymbols.includes(asset.symbol);
              return (
                <button
                  key={asset.symbol}
                  type="button"
                  data-testid={`correlation-asset-toggle-${asset.symbol}`}
                  aria-pressed={active}
                  onClick={() => handleToggleSymbol(asset.symbol)}
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-mono text-[11px] font-medium transition-colors ${
                    active
                      ? 'border-emerald-500 bg-emerald-600/15 text-emerald-700 dark:text-emerald-300'
                      : 'border-zinc-200 bg-zinc-50 text-zinc-500 hover:border-zinc-300 hover:text-zinc-800 dark:border-zinc-800 dark:bg-[#0D0D10] dark:text-zinc-400 dark:hover:text-zinc-200'
                  }`}
                >
                  <span>{asset.symbol}</span>
                  {fromBacktest && (
                    <span
                      title="Present in your saved backtest runs"
                      className="h-1.5 w-1.5 rounded-full bg-emerald-500"
                    />
                  )}
                </button>
              );
            })}
          </div>

          {userBacktestSymbols.length > 0 && (
            <button
              type="button"
              onClick={handleLoadBacktestedAssets}
              className="text-[11px] font-medium text-emerald-600 hover:underline dark:text-emerald-400"
            >
              Prioritize My Backtested Assets ({userBacktestSymbols.length})
            </button>
          )}
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300"
        >
          {error}
        </div>
      )}

      {/* KPI Summary Strip */}
      {matrixResult && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#111114]">
            <div className="flex items-center justify-between text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
              <span>Diversification Score</span>
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
            </div>
            <div
              data-testid="correlation-diversification-score"
              className="mt-2 font-mono text-2xl font-bold tabular-nums text-zinc-950 dark:text-zinc-50"
            >
              {matrixResult.summary.diversificationScore}
              <span className="text-sm font-normal text-zinc-500"> / 100</span>
            </div>
            <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
              Higher score indicates stronger cross-asset hedge balance
            </p>
          </div>

          <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#111114]">
            <div className="flex items-center justify-between text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
              <span>Avg Pairwise Correlation</span>
              <span className="font-mono uppercase">{matrixResult.method}</span>
            </div>
            <div
              data-testid="correlation-avg-pairwise"
              className="mt-2 font-mono text-2xl font-bold tabular-nums text-zinc-950 dark:text-zinc-50"
            >
              {formatCorr(matrixResult.summary.averagePairwiseCorrelation)}
            </div>
            <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
              Across {matrixResult.summary.pairCount} unique asset pairs ({matrixResult.timeframe})
            </p>
          </div>

          <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#111114]">
            <div className="flex items-center justify-between text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
              <span>Strongest Positive Pair</span>
              <TrendingUp className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
            </div>
            {matrixResult.summary.strongestPositivePair ? (
              <>
                <div
                  data-testid="correlation-strongest-positive"
                  className="mt-2 font-mono text-lg font-bold tabular-nums text-emerald-600 dark:text-emerald-400"
                >
                  {matrixResult.summary.strongestPositivePair.symbolA} /{' '}
                  {matrixResult.summary.strongestPositivePair.symbolB}{' '}
                  <span>{formatCorr(matrixResult.summary.strongestPositivePair.correlation)}</span>
                </div>
                <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                  R² = {(matrixResult.summary.strongestPositivePair.rSquared * 100).toFixed(1)}%
                  shared variance
                </p>
              </>
            ) : (
              <div className="mt-2 text-sm text-zinc-500">—</div>
            )}
          </div>

          <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#111114]">
            <div className="flex items-center justify-between text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
              <span>Strongest Inverse / Hedge</span>
              <TrendingDown className="h-3.5 w-3.5 text-rose-500" aria-hidden="true" />
            </div>
            {matrixResult.summary.strongestNegativePair ? (
              <>
                <div
                  data-testid="correlation-strongest-negative"
                  className="mt-2 font-mono text-lg font-bold tabular-nums text-rose-600 dark:text-rose-400"
                >
                  {matrixResult.summary.strongestNegativePair.symbolA} /{' '}
                  {matrixResult.summary.strongestNegativePair.symbolB}{' '}
                  <span>{formatCorr(matrixResult.summary.strongestNegativePair.correlation)}</span>
                </div>
                <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                  {formatRegimeLabel(matrixResult.summary.strongestNegativePair.regime)}
                </p>
              </>
            ) : (
              <div className="mt-2 text-sm text-zinc-500">—</div>
            )}
          </div>
        </div>
      )}

      {/* Main Content Grid: Correlation Heatmap + Selected Pair Drill-Down */}
      {matrixResult && (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
          {/* Interactive Heatmap Matrix */}
          <div className="rounded-xl border border-zinc-200 bg-white p-5 xl:col-span-7 dark:border-zinc-800 dark:bg-[#111114]">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                  Cross-Asset Correlation Heatmap
                </h3>
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  Click any cell to inspect its {matrixResult.rollingWindow}-bar rolling correlation
                </p>
              </div>
              {/* Diverging Color Legend */}
              <div className="flex items-center gap-2 font-mono text-[10px] text-zinc-500 dark:text-zinc-400">
                <span>-1.0</span>
                <div
                  aria-hidden="true"
                  className="h-2.5 w-28 rounded-sm"
                  style={{
                    background:
                      'linear-gradient(90deg, rgba(244,63,94,0.85) 0%, rgba(113,113,122,0.25) 50%, rgba(16,185,129,0.85) 100%)',
                  }}
                />
                <span>+1.0</span>
              </div>
            </div>

            <div className="overflow-x-auto pb-1">
              <table
                data-testid="correlation-heatmap-table"
                className="w-full border-separate border-spacing-1 text-center font-mono text-xs"
              >
                <thead>
                  <tr>
                    <th className="p-1.5 text-left text-[10px] font-medium text-zinc-400">
                      Asset
                    </th>
                    {matrixResult.symbols.map((sym) => (
                      <th
                        key={`col-${sym}`}
                        scope="col"
                        className="min-w-[68px] p-1.5 text-[11px] font-semibold text-zinc-700 dark:text-zinc-300"
                      >
                        {sym}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {matrixResult.matrix.map((row, rIdx) => {
                    const rowSym = matrixResult.symbols[rIdx];
                    return (
                      <tr key={`row-${rowSym}`}>
                        <th
                          scope="row"
                          className="whitespace-nowrap pr-2 text-left text-[11px] font-semibold text-zinc-700 dark:text-zinc-300"
                        >
                          {rowSym}
                        </th>
                        {row.map((cell, cIdx) => {
                          const isSelf = rIdx === cIdx;
                          const isSelected =
                            selectedPair &&
                            ((selectedPair.a === cell.rowSymbol &&
                              selectedPair.b === cell.colSymbol) ||
                              (selectedPair.a === cell.colSymbol &&
                                selectedPair.b === cell.rowSymbol));
                          const colors = getHeatmapCellColors(cell.value, isSelf, theme);
                          return (
                            <td key={`${cell.rowSymbol}-${cell.colSymbol}`} className="p-0">
                              <button
                                type="button"
                                disabled={isSelf}
                                data-testid={`heatmap-cell-${cell.rowSymbol}-${cell.colSymbol}`}
                                aria-label={`Inspect ${cell.rowSymbol} and ${cell.colSymbol} correlation ${formatCorr(cell.value)}`}
                                title={`${cell.rowSymbol} vs ${cell.colSymbol}: ${formatCorr(cell.value)} (${formatRegimeLabel(cell.regime)}, n=${cell.sampleSize})`}
                                onClick={() =>
                                  !isSelf &&
                                  setSelectedPair({ a: cell.rowSymbol, b: cell.colSymbol })
                                }
                                style={colors}
                                className={`flex h-12 w-full flex-col items-center justify-center rounded-md tabular-nums transition-all ${
                                  isSelf
                                    ? 'cursor-default opacity-80'
                                    : 'cursor-pointer hover:brightness-110'
                                } ${
                                  isSelected && !isSelf
                                    ? 'ring-2 ring-zinc-950 ring-offset-1 dark:ring-white dark:ring-offset-[#111114]'
                                    : ''
                                }`}
                              >
                                <span className="text-xs font-semibold">
                                  {isSelf ? '1.00' : formatCorr(cell.value)}
                                </span>
                              </button>
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Selected Pair Drill-Down + Rolling Correlation Chart */}
          <div
            data-testid="correlation-pair-drilldown"
            className="flex flex-col justify-between rounded-xl border border-zinc-200 bg-white p-5 xl:col-span-5 dark:border-zinc-800 dark:bg-[#111114]"
          >
            <div>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <span className="text-[11px] font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                    Selected Pair Drill-Down
                  </span>
                  <h3
                    data-testid="correlation-selected-pair-heading"
                    className="mt-0.5 font-mono text-base font-bold text-zinc-950 dark:text-zinc-50"
                  >
                    {selectedPair ? `${selectedPair.a} × ${selectedPair.b}` : 'Select a pair'}
                  </h3>
                </div>
                {activeCell && (
                  <span
                    className={`rounded-md border px-2 py-1 font-mono text-xs font-bold tabular-nums ${
                      activeCell.value >= 0.25
                        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                        : activeCell.value <= -0.25
                          ? 'border-rose-500/40 bg-rose-500/10 text-rose-600 dark:text-rose-400'
                          : 'border-zinc-300 bg-zinc-100 text-zinc-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300'
                    }`}
                  >
                    {matrixResult.method === 'spearman' ? 'ρ' : 'r'} = {formatCorr(activeCell.value)}
                  </span>
                )}
              </div>

              {activeCell && (
                <div className="mt-3 grid grid-cols-3 gap-2 rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-xs dark:border-zinc-800 dark:bg-[#0D0D10]">
                  <div>
                    <div className="text-[10px] text-zinc-500">Regime</div>
                    <div className="mt-0.5 font-medium text-zinc-900 dark:text-zinc-100">
                      {formatRegimeLabel(activeCell.regime)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-zinc-500">Shared Variance (R²)</div>
                    <div className="mt-0.5 font-mono font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                      {(activeCell.rSquared * 100).toFixed(1)}%
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-zinc-500">Aligned Returns</div>
                    <div className="mt-0.5 font-mono font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                      {activeCell.sampleSize} bars
                    </div>
                  </div>
                </div>
              )}

              {/* Rolling Correlation Line Chart */}
              <div className="mt-4">
                <div className="mb-2 flex items-center justify-between text-[11px] text-zinc-500 dark:text-zinc-400">
                  <span className="font-medium text-zinc-700 dark:text-zinc-300">
                    {matrixResult.rollingWindow}-Bar Rolling Correlation
                  </span>
                  <span className="font-mono">Range: -1.0 to +1.0</span>
                </div>
                <div className="h-[220px] w-full">
                  {rollingSeries.length > 0 ? (
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={rollingSeries} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
                        <CartesianGrid
                          strokeDasharray="3 3"
                          stroke={isDark ? '#27272A' : '#E4E4E7'}
                        />
                        <XAxis
                          dataKey="label"
                          tick={{ fontSize: 10, fill: isDark ? '#A1A1AA' : '#52525B' }}
                          minTickGap={24}
                        />
                        <YAxis
                          domain={[-1, 1]}
                          ticks={[-1, -0.5, 0, 0.5, 1]}
                          tick={{ fontSize: 10, fill: isDark ? '#A1A1AA' : '#52525B' }}
                        />
                        <Tooltip
                          contentStyle={{
                            backgroundColor: isDark ? '#18181B' : '#FFFFFF',
                            borderColor: isDark ? '#27272A' : '#E4E4E7',
                            borderRadius: '8px',
                            fontSize: '11px',
                          }}
                          formatter={(val: any) => [formatCorr(Number(val)), 'Rolling Corr']}
                        />
                        <ReferenceLine y={0} stroke={isDark ? '#52525B' : '#A1A1AA'} />
                        <ReferenceLine
                          y={0.7}
                          stroke="#10B981"
                          strokeDasharray="4 4"
                          strokeOpacity={0.5}
                        />
                        <ReferenceLine
                          y={-0.7}
                          stroke="#F43F5E"
                          strokeDasharray="4 4"
                          strokeOpacity={0.5}
                        />
                        <Line
                          type="monotone"
                          dataKey="correlation"
                          stroke={activeCell && activeCell.value < 0 ? '#F43F5E' : '#10B981'}
                          strokeWidth={2}
                          dot={false}
                          isAnimationActive={false}
                        />
                      </LineChart>
                    </ResponsiveContainer>
                  ) : (
                    <div className="flex h-full items-center justify-center rounded-lg border border-dashed border-zinc-300 text-xs text-zinc-500 dark:border-zinc-700">
                      Select an off-diagonal cell to view rolling correlation.
                    </div>
                  )}
                </div>
              </div>
            </div>

            <p className="mt-3 text-[11px] text-zinc-500 dark:text-zinc-400">
              Historical correlations shift across market regimes and are provided for portfolio
              research only—not investment advice.
            </p>
          </div>
        </div>
      )}

      {/* Asset Basket Statistics & Backtest Provenance Table */}
      {matrixResult && (
        <div className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-[#111114]">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                Historical Basket Return & Volatility Breakdown
              </h3>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                Data provenance aligned with the Backtesting Engine ({matrixResult.timeframe})
              </p>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-zinc-200 text-[11px] text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                  <th className="py-2 pr-4 font-medium">Asset</th>
                  <th className="py-2 pr-4 font-medium">Market</th>
                  <th className="py-2 pr-4 font-medium">Historical Source</th>
                  <th className="py-2 pr-4 text-right font-medium">Period Return</th>
                  <th className="py-2 pr-4 text-right font-medium">Ann. Volatility</th>
                  <th className="py-2 text-right font-medium">Avg Corr w/ Basket</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
                {matrixResult.assetStats.map((stat) => (
                  <tr key={stat.symbol} className="hover:bg-zinc-50/70 dark:hover:bg-zinc-900/40">
                    <td className="py-2.5 pr-4 font-mono font-semibold text-zinc-950 dark:text-zinc-100">
                      <div className="flex items-center gap-2">
                        <span>{stat.symbol}</span>
                        {stat.inUserBacktests && (
                          <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-sans text-[10px] font-medium text-emerald-700 dark:text-emerald-400">
                            Backtested
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-2.5 pr-4 text-zinc-600 dark:text-zinc-400">{stat.market}</td>
                    <td className="py-2.5 pr-4 text-[11px] text-zinc-500 dark:text-zinc-400">
                      {stat.sourceLabel}
                    </td>
                    <td
                      className={`py-2.5 pr-4 text-right font-mono font-medium tabular-nums ${
                        stat.periodReturnPercent >= 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {stat.periodReturnPercent >= 0 ? '+' : ''}
                      {stat.periodReturnPercent.toFixed(2)}%
                    </td>
                    <td className="py-2.5 pr-4 text-right font-mono tabular-nums text-zinc-700 dark:text-zinc-300">
                      {stat.annualizedVolatilityPercent.toFixed(1)}%
                    </td>
                    <td className="py-2.5 text-right font-mono font-medium tabular-nums text-zinc-800 dark:text-zinc-200">
                      {formatCorr(stat.avgCorrelationWithBasket)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
