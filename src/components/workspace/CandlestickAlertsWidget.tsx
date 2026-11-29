import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Check,
  CheckCheck,
  Download,
  RefreshCw,
  SlidersHorizontal,
  Trash2,
  Zap,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import type {
  CandlestickMonitorConfig,
  CandlestickMonitorTimeframe,
} from '../../utils/candlestickAnomalyAlerts';
import { DEFAULT_CANDLESTICK_MONITOR_CONFIG } from '../../utils/candlestickAnomalyAlerts';
import { buildCsvString, triggerCsvDownload } from '../../utils/csvExport';

export interface CandlestickAlertEventRecord {
  id: string;
  symbol: string;
  timeframe: string;
  anomalyType: 'price_spike' | 'volatility_drop' | string;
  severity: 'medium' | 'high' | string;
  direction: 'up' | 'down' | 'compression' | string;
  metricValue: number;
  thresholdValue: number;
  triggerPrice: number;
  summary: string;
  candleTime: number;
  acknowledged: boolean;
  createdAt: string;
}

interface CandlestickAlertsWidgetProps {
  onNewAlertsDetected?: (events: CandlestickAlertEventRecord[]) => void;
  onUnacknowledgedChange?: (count: number) => void;
  onAnalyzeSymbol?: (symbol: string) => void;
  refreshSignal?: number;
}

export function CandlestickAlertsWidget({
  onNewAlertsDetected,
  onUnacknowledgedChange,
  onAnalyzeSymbol,
  refreshSignal = 0,
}: CandlestickAlertsWidgetProps) {
  const [config, setConfig] = useState<CandlestickMonitorConfig>(
    DEFAULT_CANDLESTICK_MONITOR_CONFIG
  );
  const [events, setEvents] = useState<CandlestickAlertEventRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [lastScannedAt, setLastScannedAt] = useState<string | null>(null);

  // Editable draft form fields
  const [draftEnabled, setDraftEnabled] = useState(true);
  const [draftSpikePct, setDraftSpikePct] = useState('2.5');
  const [draftDropPct, setDraftDropPct] = useState('35');
  const [draftTimeframe, setDraftTimeframe] = useState<CandlestickMonitorTimeframe>('4H');
  const [draftSymbols, setDraftSymbols] = useState('');

  const syncDraftFromConfig = useCallback((cfg: CandlestickMonitorConfig) => {
    setDraftEnabled(cfg.enabled);
    setDraftSpikePct(String(cfg.priceSpikeThresholdPercent));
    setDraftDropPct(String(cfg.volatilityDropThresholdPercent));
    setDraftTimeframe(cfg.timeframe);
    setDraftSymbols(cfg.symbols.join(', '));
  }, []);

  const loadAlerts = useCallback(async () => {
    try {
      const res = await apiFetch<{
        config: CandlestickMonitorConfig;
        events: CandlestickAlertEventRecord[];
        unacknowledgedCount: number;
      }>('/api/candlestick-alerts');
      setConfig(res.config);
      syncDraftFromConfig(res.config);
      setEvents(res.events);
      onUnacknowledgedChange?.(res.unacknowledgedCount);
    } catch (err) {
      console.error('Failed to load candlestick alerts:', err);
    } finally {
      setLoading(false);
    }
  }, [onUnacknowledgedChange, syncDraftFromConfig]);

  const runScan = useCallback(
    async (silent = false) => {
      setScanning(true);
      if (!silent) setNotice(null);
      try {
        const res = await apiFetch<{
          config: CandlestickMonitorConfig;
          scannedSymbols: string[];
          scannedAt: string;
          newlyDetected: CandlestickAlertEventRecord[];
          events: CandlestickAlertEventRecord[];
          unacknowledgedCount: number;
        }>('/api/candlestick-alerts/scan', {
          method: 'POST',
          body: JSON.stringify({}),
        });
        setConfig(res.config);
        setEvents(res.events);
        setLastScannedAt(res.scannedAt);
        onUnacknowledgedChange?.(res.unacknowledgedCount);
        if (res.newlyDetected.length > 0) {
          onNewAlertsDetected?.(res.newlyDetected);
          if (!silent) {
            setNotice(
              `Detected ${res.newlyDetected.length} new candlestick ${
                res.newlyDetected.length === 1 ? 'alert' : 'alerts'
              }.`
            );
          }
        } else if (!silent) {
          setNotice(
            `Scanned ${res.scannedSymbols.join(', ') || 'monitored pairs'} — no new threshold breaches.`
          );
          setTimeout(() => setNotice(null), 3500);
        }
      } catch (err) {
        if (!silent) {
          setNotice((err as Error).message || 'Candlestick scan failed.');
        }
      } finally {
        setScanning(false);
      }
    },
    [onNewAlertsDetected, onUnacknowledgedChange]
  );

  useEffect(() => {
    void loadAlerts();
  }, [loadAlerts, refreshSignal]);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingConfig(true);
    setNotice(null);
    try {
      const parsedSpike = Number(draftSpikePct);
      const parsedDrop = Number(draftDropPct);
      const symbolList = draftSymbols
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter((s) => s.length >= 2);

      const res = await apiFetch<{ config: CandlestickMonitorConfig }>(
        '/api/candlestick-alerts/config',
        {
          method: 'PUT',
          body: JSON.stringify({
            enabled: draftEnabled,
            priceSpikeThresholdPercent: Number.isFinite(parsedSpike) ? parsedSpike : 2.5,
            volatilityDropThresholdPercent: Number.isFinite(parsedDrop) ? parsedDrop : 35,
            timeframe: draftTimeframe,
            symbols: symbolList,
          }),
        }
      );
      setConfig(res.config);
      syncDraftFromConfig(res.config);
      setShowSettings(false);
      setNotice('Thresholds saved. Scanning live candlesticks...');
      await runScan(true);
      setNotice('Candlestick alert thresholds updated.');
      setTimeout(() => setNotice(null), 3000);
    } catch (err) {
      setNotice((err as Error).message || 'Failed to save thresholds.');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleAcknowledge = async (id: string) => {
    try {
      await apiFetch(`/api/candlestick-alerts/${id}/acknowledge`, { method: 'PATCH' });
      setEvents((prev) => {
        const next = prev.map((ev) => (ev.id === id ? { ...ev, acknowledged: true } : ev));
        onUnacknowledgedChange?.(next.filter((e) => !e.acknowledged).length);
        return next;
      });
    } catch (err) {
      console.error('Acknowledge error:', err);
    }
  };

  const handleAcknowledgeAll = async () => {
    try {
      await apiFetch('/api/candlestick-alerts/acknowledge-all', { method: 'POST' });
      setEvents((prev) => prev.map((ev) => ({ ...ev, acknowledged: true })));
      onUnacknowledgedChange?.(0);
    } catch (err) {
      console.error('Acknowledge all error:', err);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await apiFetch(`/api/candlestick-alerts/${id}`, { method: 'DELETE' });
      setEvents((prev) => {
        const next = prev.filter((ev) => ev.id !== id);
        onUnacknowledgedChange?.(next.filter((e) => !e.acknowledged).length);
        return next;
      });
    } catch (err) {
      console.error('Delete alert error:', err);
    }
  };

  const handleDownloadCsv = () => {
    const csv = buildCsvString(
      [
        'Symbol',
        'Timeframe',
        'Anomaly Type',
        'Severity',
        'Direction',
        'Metric (%)',
        'Threshold (%)',
        'Trigger Price (USD)',
        'Summary',
        'Acknowledged',
        'Detected At (UTC)',
      ],
      events.map((ev) => [
        ev.symbol,
        ev.timeframe,
        ev.anomalyType,
        ev.severity,
        ev.direction,
        ev.metricValue,
        ev.thresholdValue,
        ev.triggerPrice,
        ev.summary,
        ev.acknowledged,
        ev.createdAt,
      ])
    );
    triggerCsvDownload(csv, `chartledger-candlestick-alerts-${new Date().toISOString().slice(0, 10)}.csv`);
    setNotice('Exported candlestick alerts CSV.');
    setTimeout(() => setNotice(null), 2500);
  };

  const unacknowledgedCount = events.filter((e) => !e.acknowledged).length;

  return (
    <section
      data-testid="candlestick-alerts-widget"
      className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-[#111114]"
    >
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Zap className="h-4 w-4 text-amber-500" aria-hidden="true" />
            <h2 className="font-display text-base font-semibold text-zinc-950 dark:text-zinc-50">
              Candlestick Spike & Volatility Alerts
            </h2>
            {unacknowledgedCount > 0 && (
              <span
                data-testid="candlestick-alerts-unread-badge"
                className="rounded-full bg-amber-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-700 dark:text-amber-300"
              >
                {unacknowledgedCount} new
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            Automated OHLCV monitor ({config.timeframe}) · Price spike ≥{' '}
            <span className="font-mono font-medium text-zinc-700 dark:text-zinc-300">
              {config.priceSpikeThresholdPercent}%
            </span>{' '}
            · Volatility drop ≥{' '}
            <span className="font-mono font-medium text-zinc-700 dark:text-zinc-300">
              {config.volatilityDropThresholdPercent}%
            </span>
            {lastScannedAt && (
              <span className="ml-2 font-mono text-[10px] text-zinc-400">
                · Scanned {new Date(lastScannedAt).toLocaleTimeString()}
              </span>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {unacknowledgedCount > 0 && (
            <button
              type="button"
              onClick={() => void handleAcknowledgeAll()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-900"
            >
              <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
              Mark All Read
            </button>
          )}
          <button
            type="button"
            data-testid="candlestick-alerts-settings-toggle"
            aria-expanded={showSettings}
            onClick={() => setShowSettings((prev) => !prev)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-900"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            Thresholds
          </button>
          <button
            type="button"
            onClick={handleDownloadCsv}
            disabled={events.length === 0}
            aria-label="Download candlestick alerts as CSV"
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-900"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            Download as CSV
          </button>
          <button
            type="button"
            data-testid="refresh-widget-candlestick-alerts"
            onClick={() => void runScan(false)}
            disabled={scanning}
            aria-label="Scan candlestick data for price spikes and volatility drops"
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-60"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${scanning ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            {scanning ? 'Scanning...' : 'Scan Now'}
          </button>
        </div>
      </div>

      {notice && (
        <div className="mb-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
          {notice}
        </div>
      )}

      {/* Inline Threshold Configuration Form */}
      {showSettings && (
        <form
          data-testid="candlestick-alerts-config-form"
          onSubmit={handleSaveSettings}
          className="mb-4 grid grid-cols-1 gap-3 rounded-lg border border-zinc-200 bg-zinc-50 p-4 text-xs dark:border-zinc-800 dark:bg-[#09090B] sm:grid-cols-2 lg:grid-cols-5"
        >
          <label className="flex flex-col gap-1">
            <span className="font-medium text-zinc-700 dark:text-zinc-300">Price Spike (%)</span>
            <input
              type="number"
              step="0.1"
              min="0.2"
              max="50"
              data-testid="spike-threshold-input"
              value={draftSpikePct}
              onChange={(e) => setDraftSpikePct(e.target.value)}
              className="rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 font-mono text-xs text-zinc-950 dark:border-zinc-700 dark:bg-[#111114] dark:text-zinc-50"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-medium text-zinc-700 dark:text-zinc-300">
              Volatility Drop (%)
            </span>
            <input
              type="number"
              step="1"
              min="5"
              max="95"
              data-testid="volatility-drop-threshold-input"
              value={draftDropPct}
              onChange={(e) => setDraftDropPct(e.target.value)}
              className="rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 font-mono text-xs text-zinc-950 dark:border-zinc-700 dark:bg-[#111114] dark:text-zinc-50"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-medium text-zinc-700 dark:text-zinc-300">Candle Timeframe</span>
            <select
              value={draftTimeframe}
              onChange={(e) => setDraftTimeframe(e.target.value as CandlestickMonitorTimeframe)}
              className="rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 font-mono text-xs text-zinc-950 dark:border-zinc-700 dark:bg-[#111114] dark:text-zinc-50"
            >
              <option value="1H">1H</option>
              <option value="4H">4H</option>
              <option value="1D">1D</option>
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-medium text-zinc-700 dark:text-zinc-300">
              Symbols (blank = holdings)
            </span>
            <input
              type="text"
              value={draftSymbols}
              onChange={(e) => setDraftSymbols(e.target.value)}
              placeholder="BTCUSDT, ETHUSDT"
              className="rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 font-mono text-xs text-zinc-950 dark:border-zinc-700 dark:bg-[#111114] dark:text-zinc-50"
            />
          </label>
          <div className="flex flex-col justify-between gap-2">
            <label className="inline-flex items-center gap-2 pt-1 text-xs text-zinc-700 dark:text-zinc-300">
              <input
                type="checkbox"
                checked={draftEnabled}
                onChange={(e) => setDraftEnabled(e.target.checked)}
                className="rounded border-zinc-300 dark:border-zinc-700"
              />
              Auto-monitor enabled
            </label>
            <button
              type="submit"
              data-testid="save-candlestick-thresholds-btn"
              disabled={savingConfig}
              className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              {savingConfig ? 'Saving...' : 'Save Thresholds'}
            </button>
          </div>
        </form>
      )}

      {/* Alerts Feed */}
      {loading ? (
        <div className="py-6 text-center text-xs text-zinc-500">
          Loading candlestick alert monitor...
        </div>
      ) : events.length === 0 ? (
        <div className="rounded-lg border border-dashed border-zinc-200 px-4 py-6 text-center text-xs text-zinc-500 dark:border-zinc-800">
          No candlestick price spikes or volatility drops exceed your active thresholds yet. Click{' '}
          <strong className="text-zinc-700 dark:text-zinc-300">Scan Now</strong> or adjust
          thresholds to inspect live OHLCV feeds.
        </div>
      ) : (
        <div className="space-y-2">
          {events.slice(0, 8).map((ev) => {
            const isSpike = ev.anomalyType === 'price_spike';
            const isUp = ev.direction === 'up';
            return (
              <div
                key={ev.id}
                data-testid="candlestick-alert-item"
                className={`flex flex-wrap items-start justify-between gap-3 rounded-lg border px-3.5 py-3 text-xs transition-colors ${
                  ev.acknowledged
                    ? 'border-zinc-200/80 bg-zinc-50/50 opacity-75 dark:border-zinc-800/70 dark:bg-[#0D0D10]'
                    : 'border-amber-500/35 bg-amber-500/5 dark:border-amber-500/30 dark:bg-amber-950/15'
                }`}
              >
                <div className="flex min-w-0 flex-1 items-start gap-2.5">
                  <div
                    className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md ${
                      isSpike
                        ? isUp
                          ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                          : 'bg-red-500/15 text-red-600 dark:text-red-400'
                        : 'bg-purple-500/15 text-purple-600 dark:text-purple-400'
                    }`}
                  >
                    {isSpike ? (
                      isUp ? (
                        <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
                      ) : (
                        <ArrowDownRight className="h-4 w-4" aria-hidden="true" />
                      )
                    ) : (
                      <Activity className="h-4 w-4" aria-hidden="true" />
                    )}
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-semibold text-zinc-950 dark:text-zinc-50">
                        {ev.symbol}
                      </span>
                      <span className="font-mono text-[10px] text-zinc-500">{ev.timeframe}</span>
                      <span
                        className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-medium ${
                          isSpike
                            ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                            : 'bg-purple-500/15 text-purple-700 dark:text-purple-300'
                        }`}
                      >
                        {isSpike
                          ? `Price Spike ${isUp ? '+' : '-'}${ev.metricValue.toFixed(2)}%`
                          : `Volatility Drop -${ev.metricValue.toFixed(1)}%`}
                      </span>
                      {ev.severity === 'high' && (
                        <span className="inline-flex items-center gap-0.5 font-mono text-[10px] font-semibold text-red-600 dark:text-red-400">
                          <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                          High
                        </span>
                      )}
                      <span className="font-mono text-[10px] text-zinc-400">
                        {new Date(ev.createdAt).toLocaleString()}
                      </span>
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-zinc-700 dark:text-zinc-300">
                      {ev.summary}
                    </p>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  {onAnalyzeSymbol && (
                    <button
                      type="button"
                      onClick={() => onAnalyzeSymbol(ev.symbol)}
                      className="rounded-md border border-zinc-300 px-2 py-1 text-[11px] font-medium text-zinc-700 hover:border-emerald-500 hover:text-emerald-600 dark:border-zinc-700 dark:text-zinc-300 dark:hover:text-emerald-400"
                    >
                      Analyze
                    </button>
                  )}
                  {!ev.acknowledged && (
                    <button
                      type="button"
                      data-testid="acknowledge-candlestick-alert-btn"
                      onClick={() => void handleAcknowledge(ev.id)}
                      aria-label={`Acknowledge ${ev.symbol} alert`}
                      className="inline-flex items-center gap-1 rounded-md border border-zinc-300 px-2 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                    >
                      <Check className="h-3 w-3" aria-hidden="true" />
                      Ack
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleDelete(ev.id)}
                    aria-label={`Delete ${ev.symbol} alert`}
                    className="rounded-md p-1 text-zinc-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40 dark:hover:text-red-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
