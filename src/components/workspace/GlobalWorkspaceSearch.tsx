import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BellPlus, FileText, Search, Star, TrendingUp, X } from 'lucide-react';
import {
  formatAlertPriceCompact,
  searchWorkspaceItems,
  type SearchableInstrument,
  type SearchableReport,
} from '../../utils/workspaceSearchAndAlerts';

interface GlobalWorkspaceSearchProps {
  instruments: SearchableInstrument[];
  reports: SearchableReport[];
  onSelectInstrument: (symbol: string) => void;
  onSetAlertForInstrument: (symbol: string, livePrice?: number | null) => void;
  onSelectReport: (reportId: string) => void;
}

type FlatResultItem =
  | { kind: 'instrument'; data: SearchableInstrument }
  | { kind: 'report'; data: SearchableReport };

export function GlobalWorkspaceSearch({
  instruments,
  reports,
  onSelectInstrument,
  onSetAlertForInstrument,
  onSelectReport,
}: GlobalWorkspaceSearchProps) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const results = useMemo(
    () =>
      searchWorkspaceItems({
        query,
        instruments,
        reports,
        maxPerGroup: 5,
      }),
    [query, instruments, reports]
  );

  const flatItems = useMemo<FlatResultItem[]>(
    () => [
      ...results.instruments.map((data) => ({ kind: 'instrument' as const, data })),
      ...results.reports.map((data) => ({ kind: 'report' as const, data })),
    ],
    [results]
  );

  useEffect(() => {
    setActiveIndex(0);
  }, [query, open]);

  // Global keyboard shortcut: Cmd/Ctrl + K or "/" outside inputs
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        inputRef.current?.focus();
        setOpen(true);
        return;
      }
      if (
        e.key === '/' &&
        document.activeElement?.tagName !== 'INPUT' &&
        document.activeElement?.tagName !== 'TEXTAREA' &&
        document.activeElement?.tagName !== 'SELECT'
      ) {
        e.preventDefault();
        inputRef.current?.focus();
        setOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Dismiss dropdown when clicking outside
  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, []);

  const handleActivate = (item: FlatResultItem) => {
    if (item.kind === 'instrument') {
      onSelectInstrument(item.data.symbol);
    } else {
      onSelectReport(item.data.id);
    }
    setOpen(false);
    setQuery('');
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      setOpen(false);
      inputRef.current?.blur();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      setActiveIndex((prev) => (flatItems.length === 0 ? 0 : (prev + 1) % flatItems.length));
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setOpen(true);
      setActiveIndex((prev) =>
        flatItems.length === 0 ? 0 : (prev - 1 + flatItems.length) % flatItems.length
      );
      return;
    }
    if (e.key === 'Enter' && open && flatItems[activeIndex]) {
      e.preventDefault();
      handleActivate(flatItems[activeIndex]);
    }
  };

  return (
    <div ref={containerRef} className="relative w-full max-w-md flex-1">
      <div className="relative flex items-center">
        <Search
          className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-zinc-400"
          aria-hidden="true"
        />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-controls="global-workspace-search-listbox"
          aria-autocomplete="list"
          aria-label="Search financial instruments or saved research reports"
          data-testid="global-workspace-search-input"
          value={query}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onKeyDown={handleInputKeyDown}
          placeholder="Search instruments or reports..."
          className="w-full rounded-lg border border-zinc-200 bg-zinc-50 py-1.5 pl-8 pr-14 text-xs text-zinc-950 placeholder:text-zinc-400 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-zinc-800 dark:bg-[#111114] dark:text-zinc-50 dark:placeholder:text-zinc-500 dark:focus:border-emerald-500 dark:focus:bg-[#18181B]"
        />
        {query ? (
          <button
            type="button"
            onClick={() => {
              setQuery('');
              inputRef.current?.focus();
            }}
            aria-label="Clear search query"
            className="absolute right-2 rounded p-0.5 text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        ) : (
          <kbd className="pointer-events-none absolute right-2 hidden rounded border border-zinc-200 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400 dark:border-zinc-700 sm:inline">
            ⌘K
          </kbd>
        )}
      </div>

      {open && (
        <div
          id="global-workspace-search-listbox"
          data-testid="global-workspace-search-results"
          role="listbox"
          aria-label="Global workspace search results"
          className="absolute left-0 right-0 top-full z-40 mt-1.5 max-h-[70vh] overflow-y-auto rounded-xl border border-zinc-200 bg-white p-2 shadow-2xl dark:border-zinc-800 dark:bg-[#111114]"
        >
          {results.totalCount === 0 ? (
            <div className="px-3 py-6 text-center text-xs text-zinc-500">
              No financial instruments or saved research reports match “{query}”.
            </div>
          ) : (
            <div className="space-y-2.5">
              {results.instruments.length > 0 && (
                <div>
                  <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                    Financial Instruments
                  </div>
                  <div className="space-y-0.5">
                    {results.instruments.map((inst, idx) => {
                      const isHighlighted = activeIndex === idx;
                      return (
                        <div
                          key={inst.symbol}
                          role="option"
                          aria-selected={isHighlighted}
                          data-testid={`search-result-instrument-${inst.symbol}`}
                          className={`flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-xs transition-colors ${
                            isHighlighted
                              ? 'bg-emerald-600/10 text-zinc-950 dark:bg-emerald-500/15 dark:text-zinc-50'
                              : 'hover:bg-zinc-100 dark:hover:bg-zinc-900'
                          }`}
                        >
                          <button
                            type="button"
                            onMouseEnter={() => setActiveIndex(idx)}
                            onClick={() => handleActivate({ kind: 'instrument', data: inst })}
                            className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                          >
                            <TrendingUp
                              className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
                              aria-hidden="true"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="truncate font-mono font-semibold text-zinc-950 dark:text-zinc-50">
                                {inst.symbol}
                              </div>
                              <div className="truncate text-[11px] text-zinc-500">
                                {inst.market} · {inst.tags.join(' / ')}
                              </div>
                            </div>
                          </button>

                          <div className="flex shrink-0 items-center gap-2">
                            {inst.livePrice != null && inst.livePrice > 0 && (
                              <span className="font-mono text-[11px] font-medium tabular-nums text-zinc-700 dark:text-zinc-300">
                                ${formatAlertPriceCompact(inst.livePrice)}
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onSetAlertForInstrument(inst.symbol, inst.livePrice);
                                setOpen(false);
                                setQuery('');
                              }}
                              aria-label={`Set price alert for ${inst.symbol}`}
                              title={`Set price alert for ${inst.symbol}`}
                              className="rounded p-1 text-zinc-400 hover:bg-zinc-200 hover:text-emerald-600 dark:hover:bg-zinc-800 dark:hover:text-emerald-400"
                            >
                              <BellPlus className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {results.reports.length > 0 && (
                <div>
                  <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                    Saved Research Reports
                  </div>
                  <div className="space-y-0.5">
                    {results.reports.map((report, idx) => {
                      const flatIdx = results.instruments.length + idx;
                      const isHighlighted = activeIndex === flatIdx;
                      return (
                        <button
                          key={report.id}
                          type="button"
                          role="option"
                          aria-selected={isHighlighted}
                          data-testid={`search-result-report-${report.id}`}
                          onMouseEnter={() => setActiveIndex(flatIdx)}
                          onClick={() => handleActivate({ kind: 'report', data: report })}
                          className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${
                            isHighlighted
                              ? 'bg-emerald-600/10 text-zinc-950 dark:bg-emerald-500/15 dark:text-zinc-50'
                              : 'hover:bg-zinc-100 dark:hover:bg-zinc-900'
                          }`}
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <FileText
                              className="h-3.5 w-3.5 shrink-0 text-zinc-400"
                              aria-hidden="true"
                            />
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 truncate font-medium text-zinc-950 dark:text-zinc-50">
                                <span className="truncate">{report.title}</span>
                                {report.isFavorite && (
                                  <Star
                                    className="h-3 w-3 shrink-0 fill-amber-400 text-amber-400"
                                    aria-hidden="true"
                                  />
                                )}
                              </div>
                              <div className="truncate text-[11px] text-zinc-500">
                                {report.symbol || 'Chart'} · {report.timeframe || 'TF'} ·{' '}
                                <span className="capitalize">{report.marketBias || 'neutral'}</span>
                              </div>
                            </div>
                          </div>
                          <span className="shrink-0 font-mono text-[10px] text-emerald-600 dark:text-emerald-400">
                            Open →
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
