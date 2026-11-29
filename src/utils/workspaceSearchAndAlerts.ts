import { evaluatePriceAlert, type PriceAlertCondition, type PriceAlertStatus } from './portfolioAndAlerts';

export interface SearchableInstrument {
  symbol: string;
  market: string;
  livePrice?: number | null;
  change24hPercent?: number | null;
  tags: Array<'Holding' | 'Watchlist' | 'Alert' | 'Market'>;
}

export interface SearchableReport {
  id: string;
  title: string;
  symbol?: string | null;
  market?: string | null;
  timeframe?: string | null;
  marketBias?: string | null;
  isFavorite?: boolean;
  createdAt: string;
}

export interface GlobalSearchResults {
  instruments: SearchableInstrument[];
  reports: SearchableReport[];
  totalCount: number;
}

export const DEFAULT_REFERENCE_INSTRUMENTS: ReadonlyArray<{ symbol: string; market: string }> = [
  { symbol: 'BTCUSDT', market: 'Crypto' },
  { symbol: 'ETHUSDT', market: 'Crypto' },
  { symbol: 'SOLUSDT', market: 'Crypto' },
  { symbol: 'BNBUSDT', market: 'Crypto' },
  { symbol: 'XRPUSDT', market: 'Crypto' },
  { symbol: 'EURUSD', market: 'Forex' },
  { symbol: 'SPX500', market: 'Indices' },
  { symbol: 'XAUUSD', market: 'Commodities' },
  { symbol: 'AAPL', market: 'Stocks' },
  { symbol: 'NVDA', market: 'Stocks' },
];

export function buildInstrumentSearchCatalog(params: {
  holdings?: Array<{
    symbol: string;
    market: string;
    livePrice?: number | null;
    change24hPercent?: number | null;
  }>;
  watchlist?: Array<{ symbol: string; market: string }>;
  alerts?: Array<{ symbol: string; market: string; livePrice?: number | null }>;
}): SearchableInstrument[] {
  const bySymbol = new Map<string, SearchableInstrument>();

  const upsert = (
    rawSym: string,
    market: string,
    tag: 'Holding' | 'Watchlist' | 'Alert' | 'Market',
    livePrice?: number | null,
    change24hPercent?: number | null
  ) => {
    const symbol = rawSym.trim().toUpperCase();
    if (!symbol) return;
    const existing = bySymbol.get(symbol);
    if (existing) {
      if (!existing.tags.includes(tag)) {
        existing.tags.push(tag);
      }
      if ((existing.livePrice === null || existing.livePrice === undefined) && livePrice != null) {
        existing.livePrice = livePrice;
      }
      if (
        (existing.change24hPercent === null || existing.change24hPercent === undefined) &&
        change24hPercent != null
      ) {
        existing.change24hPercent = change24hPercent;
      }
    } else {
      bySymbol.set(symbol, {
        symbol,
        market: market || 'Crypto',
        livePrice: livePrice ?? null,
        change24hPercent: change24hPercent ?? null,
        tags: [tag],
      });
    }
  };

  for (const h of params.holdings || []) {
    upsert(h.symbol, h.market, 'Holding', h.livePrice, h.change24hPercent);
  }
  for (const w of params.watchlist || []) {
    upsert(w.symbol, w.market, 'Watchlist');
  }
  for (const a of params.alerts || []) {
    upsert(a.symbol, a.market, 'Alert', a.livePrice);
  }
  for (const ref of DEFAULT_REFERENCE_INSTRUMENTS) {
    if (!bySymbol.has(ref.symbol)) {
      upsert(ref.symbol, ref.market, 'Market');
    }
  }

  return Array.from(bySymbol.values());
}

function scoreMatch(text: string, query: string): number {
  const lower = text.toLowerCase();
  if (lower === query) return 100;
  if (lower.startsWith(query)) return 75;
  if (lower.includes(query)) return 40;
  return 0;
}

export function searchWorkspaceItems(params: {
  query: string;
  instruments: SearchableInstrument[];
  reports: SearchableReport[];
  maxPerGroup?: number;
}): GlobalSearchResults {
  const maxPerGroup = params.maxPerGroup ?? 5;
  const q = params.query.trim().toLowerCase();

  if (!q) {
    // When focused with empty query, surface top active holdings/watchlist + most recent reports
    const prioritizedInstruments = [...params.instruments]
      .sort((a, b) => {
        const aOwned = a.tags.includes('Holding') ? 3 : a.tags.includes('Watchlist') ? 2 : a.tags.includes('Alert') ? 1 : 0;
        const bOwned = b.tags.includes('Holding') ? 3 : b.tags.includes('Watchlist') ? 2 : b.tags.includes('Alert') ? 1 : 0;
        return bOwned - aOwned;
      })
      .slice(0, maxPerGroup);

    const recentReports = params.reports.slice(0, maxPerGroup);
    return {
      instruments: prioritizedInstruments,
      reports: recentReports,
      totalCount: prioritizedInstruments.length + recentReports.length,
    };
  }

  const matchedInstruments = params.instruments
    .map((item) => {
      const symScore = scoreMatch(item.symbol, q);
      const mktScore = scoreMatch(item.market, q) * 0.5;
      const tagBoost = item.tags.includes('Holding') ? 12 : item.tags.includes('Watchlist') ? 6 : 0;
      const best = Math.max(symScore, mktScore);
      return { item, score: best > 0 ? best + tagBoost : 0 };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.item.symbol.localeCompare(b.item.symbol))
    .slice(0, maxPerGroup)
    .map((entry) => entry.item);

  const matchedReports = params.reports
    .map((report) => {
      const titleScore = scoreMatch(report.title, q);
      const symScore = scoreMatch(report.symbol || '', q);
      const biasScore = scoreMatch(report.marketBias || '', q) * 0.6;
      const tfScore = scoreMatch(report.timeframe || '', q) * 0.5;
      const mktScore = scoreMatch(report.market || '', q) * 0.4;
      const best = Math.max(titleScore, symScore, biasScore, tfScore, mktScore);
      const favBoost = report.isFavorite ? 5 : 0;
      return { report, score: best > 0 ? best + favBoost : 0 };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, maxPerGroup)
    .map((entry) => entry.report);

  return {
    instruments: matchedInstruments,
    reports: matchedReports,
    totalCount: matchedInstruments.length + matchedReports.length,
  };
}

export interface MonitoredPriceAlert {
  id: string;
  symbol: string;
  market: string;
  condition: PriceAlertCondition;
  targetPrice: number;
  note?: string;
  status: PriceAlertStatus;
  triggeredPrice?: number | null;
  triggeredAt?: string | null;
}

export interface TriggeredAlertNotification {
  dedupeKey: string;
  alertId: string;
  symbol: string;
  condition: PriceAlertCondition;
  targetPrice: number;
  triggeredPrice: number;
  note?: string;
  source: 'widget_monitor' | 'realtime_engine';
  triggeredAt: string;
}

/**
 * Evaluates active user price alerts against the latest market quotes emitted
 * by dashboard widgets (e.g., Asset Holdings & Performance or Market Sentiment)
 * and returns deduplicated trigger notifications ready for Toast + Browser API.
 */
export function detectCrossedAlertsFromQuotes(params: {
  alerts: MonitoredPriceAlert[];
  quotesBySymbol: Record<string, number>;
  notifiedKeys: ReadonlySet<string>;
  nowIso?: string;
}): TriggeredAlertNotification[] {
  const nowIso = params.nowIso ?? new Date().toISOString();
  const normalizedQuotes: Record<string, number> = {};
  for (const [sym, price] of Object.entries(params.quotesBySymbol)) {
    if (Number.isFinite(price) && price > 0) {
      normalizedQuotes[sym.trim().toUpperCase()] = price;
    }
  }

  const triggered: TriggeredAlertNotification[] = [];
  for (const alert of params.alerts) {
    if (alert.status !== 'active') continue;
    const sym = alert.symbol.trim().toUpperCase();
    const livePrice = normalizedQuotes[sym];
    if (livePrice === undefined) continue;

    const evalRes = evaluatePriceAlert(
      {
        condition: alert.condition,
        targetPrice: alert.targetPrice,
        status: alert.status,
      },
      livePrice
    );
    if (!evalRes.shouldTrigger) continue;

    const dedupeKey = `${alert.id}:${alert.condition}:${alert.targetPrice}`;
    if (params.notifiedKeys.has(dedupeKey)) continue;

    triggered.push({
      dedupeKey,
      alertId: alert.id,
      symbol: sym,
      condition: alert.condition,
      targetPrice: alert.targetPrice,
      triggeredPrice: livePrice,
      note: alert.note,
      source: 'widget_monitor',
      triggeredAt: nowIso,
    });
  }

  return triggered;
}

export function formatAlertPriceCompact(val: number): string {
  if (val >= 1000) {
    return val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  if (val >= 1) {
    return val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  }
  return val.toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 6 });
}

export function dispatchBrowserPriceAlertNotification(
  event: TriggeredAlertNotification
): boolean {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') {
    return false;
  }
  if (Notification.permission !== 'granted') {
    return false;
  }
  try {
    const title = `ChartLedger Alert: ${event.symbol} reached target`;
    const body = `${event.symbol} crossed ${event.condition} $${formatAlertPriceCompact(
      event.targetPrice
    )} (live $${formatAlertPriceCompact(event.triggeredPrice)}).${
      event.note ? ` ${event.note}` : ''
    }`;
    new Notification(title, {
      body,
      tag: event.dedupeKey,
    });
    return true;
  } catch {
    return false;
  }
}
