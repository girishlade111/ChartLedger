import React from 'react';
import { BellRing, ClipboardList, ExternalLink, X } from 'lucide-react';
import {
  formatAlertPriceCompact,
  type TriggeredAlertNotification,
} from '../../utils/workspaceSearchAndAlerts';

interface PriceAlertToastStackProps {
  toasts: TriggeredAlertNotification[];
  onDismiss: (dedupeKey: string) => void;
  onOpenAlerts: () => void;
  onOpenAlertHistory: () => void;
  onAnalyzeSymbol: (symbol: string) => void;
}

export function PriceAlertToastStack({
  toasts,
  onDismiss,
  onOpenAlerts,
  onOpenAlertHistory,
  onAnalyzeSymbol,
}: PriceAlertToastStackProps) {
  if (toasts.length === 0) return null;

  return (
    <div
      data-testid="price-alert-toast-stack"
      role="region"
      aria-label="Price alert notifications"
      aria-live="polite"
      className="pointer-events-none fixed bottom-5 right-5 z-50 flex w-[calc(100vw-2.5rem)] max-w-sm flex-col gap-2.5"
    >
      {toasts.map((toast) => (
        <div
          key={toast.dedupeKey}
          data-testid="price-alert-toast"
          role="status"
          className="pointer-events-auto rounded-xl border border-emerald-500/50 bg-white/95 p-4 shadow-xl backdrop-blur dark:bg-[#111114]/95"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <div className="mt-0.5 rounded-lg bg-emerald-600/15 p-1.5 text-emerald-600 dark:text-emerald-400">
                <BellRing className="h-4 w-4" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-display text-xs font-bold text-zinc-950 dark:text-zinc-50">
                    Price Target Reached
                  </span>
                  <span className="font-mono text-[10px] font-semibold uppercase text-emerald-600 dark:text-emerald-400">
                    {toast.symbol}
                  </span>
                </div>
                <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-300">
                  Crossed <span className="font-semibold">{toast.condition}</span>{' '}
                  <span className="font-mono font-semibold tabular-nums text-zinc-950 dark:text-zinc-50">
                    ${formatAlertPriceCompact(toast.targetPrice)}
                  </span>{' '}
                  · Live{' '}
                  <span className="font-mono font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
                    ${formatAlertPriceCompact(toast.triggeredPrice)}
                  </span>
                </p>
                {toast.note && (
                  <p className="mt-1 truncate text-[11px] text-zinc-500">{toast.note}</p>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={() => onDismiss(toast.dedupeKey)}
              aria-label={`Dismiss ${toast.symbol} price alert notification`}
              className="rounded p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-900 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-200/80 pt-2.5 text-[11px] dark:border-zinc-800">
            <span className="text-zinc-500">
              {toast.source === 'widget_monitor' ? 'Widget Live Monitor' : 'Real-Time Alert Engine'}
            </span>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => {
                  onOpenAlerts();
                  onDismiss(toast.dedupeKey);
                }}
                className="font-medium text-zinc-600 hover:text-zinc-950 dark:text-zinc-300 dark:hover:text-zinc-50"
              >
                Alerts
              </button>
              <button
                type="button"
                onClick={() => {
                  onOpenAlertHistory();
                  onDismiss(toast.dedupeKey);
                }}
                className="inline-flex items-center gap-1 font-medium text-zinc-600 hover:text-zinc-950 dark:text-zinc-300 dark:hover:text-zinc-50"
              >
                <ClipboardList className="h-3 w-3" aria-hidden="true" />
                History
              </button>
              <button
                type="button"
                onClick={() => {
                  onAnalyzeSymbol(toast.symbol);
                  onDismiss(toast.dedupeKey);
                }}
                className="inline-flex items-center gap-1 font-semibold text-emerald-600 hover:underline dark:text-emerald-400"
              >
                Analyze
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}
