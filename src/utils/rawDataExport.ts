import {
  ATR,
  BollingerBands,
  EMA,
  MACD,
  RSI,
  SMA,
  VWAP,
} from 'technicalindicators';
import {
  calculateDeterministicIndicators,
  detectDecimals,
  roundPrice,
  type ComputedIndicator,
  type OhlcvCandle,
} from './indicators';
import type { BacktestResult } from './backtestingEngine';

export interface AlignedCandleIndicatorRow {
  time: number;
  timestampUtc: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  sma20: number | null;
  sma50: number | null;
  ema20: number | null;
  ema50: number | null;
  rsi14: number | null;
  macdLine: number | null;
  macdSignal: number | null;
  macdHistogram: number | null;
  bbUpper: number | null;
  bbMiddle: number | null;
  bbLower: number | null;
  atr14: number | null;
  vwap: number | null;
}

export interface RawCandlestickExportDataset {
  exportedAt: string;
  source: string;
  symbol: string;
  timeframe: string;
  title: string;
  candleCount: number;
  summaryIndicators: ComputedIndicator[];
  candles: AlignedCandleIndicatorRow[];
}

function alignRight<T>(totalLength: number, series: T[]): Array<T | null> {
  const pad = totalLength - series.length;
  if (pad <= 0) return series.slice(-totalLength);
  return [...Array<T | null>(pad).fill(null), ...series];
}

/**
 * Computes full bar-by-bar aligned technical indicator series for raw OHLCV candles
 * suitable for quantitative export to JSON or Excel (.xlsx).
 */
export function buildRawCandlesAndIndicatorsDataset(params: {
  candles: OhlcvCandle[];
  symbol?: string;
  timeframe?: string;
  title?: string;
  source?: string;
  summaryIndicators?: ComputedIndicator[];
}): RawCandlestickExportDataset {
  const { candles } = params;
  const symbol = (params.symbol || 'CHART').trim().toUpperCase();
  const timeframe = (params.timeframe || '4H').trim().toUpperCase();
  const title = params.title || `${symbol} (${timeframe}) Raw OHLCV & Indicators`;
  const source = params.source || 'ChartLedger';

  const n = candles.length;
  const closes = candles.map((c) => c.close);
  const highs = candles.map((c) => c.high);
  const lows = candles.map((c) => c.low);
  const volumes = candles.map((c) => c.volume);
  const decimals = n > 0 ? detectDecimals(closes[n - 1]) : 2;

  const sma20 = n >= 20 ? alignRight(n, SMA.calculate({ period: 20, values: closes })) : Array<number | null>(n).fill(null);
  const sma50 = n >= 50 ? alignRight(n, SMA.calculate({ period: 50, values: closes })) : Array<number | null>(n).fill(null);
  const ema20 = n >= 20 ? alignRight(n, EMA.calculate({ period: 20, values: closes })) : Array<number | null>(n).fill(null);
  const ema50 = n >= 50 ? alignRight(n, EMA.calculate({ period: 50, values: closes })) : Array<number | null>(n).fill(null);
  const rsi14 = n >= 15 ? alignRight(n, RSI.calculate({ period: 14, values: closes })) : Array<number | null>(n).fill(null);
  const macd =
    n >= 35
      ? alignRight(
          n,
          MACD.calculate({
            values: closes,
            fastPeriod: 12,
            slowPeriod: 26,
            signalPeriod: 9,
            SimpleMAOscillator: false,
            SimpleMASignal: false,
          })
        )
      : Array<null>(n).fill(null);
  const bb =
    n >= 20
      ? alignRight(n, BollingerBands.calculate({ period: 20, values: closes, stdDev: 2 }))
      : Array<null>(n).fill(null);
  const atr14 =
    n >= 15
      ? alignRight(n, ATR.calculate({ high: highs, low: lows, close: closes, period: 14 }))
      : Array<number | null>(n).fill(null);
  const hasVolume = volumes.some((v) => v > 0);
  const vwap =
    hasVolume && n >= 1
      ? alignRight(n, VWAP.calculate({ high: highs, low: lows, close: closes, volume: volumes }))
      : Array<number | null>(n).fill(null);

  const rows: AlignedCandleIndicatorRow[] = candles.map((c, i) => {
    const m = macd[i];
    const b = bb[i];
    return {
      time: c.time,
      timestampUtc: new Date(c.time * 1000).toISOString(),
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
      sma20: sma20[i] !== null ? roundPrice(sma20[i]!, decimals) : null,
      sma50: sma50[i] !== null ? roundPrice(sma50[i]!, decimals) : null,
      ema20: ema20[i] !== null ? roundPrice(ema20[i]!, decimals) : null,
      ema50: ema50[i] !== null ? roundPrice(ema50[i]!, decimals) : null,
      rsi14: rsi14[i] !== null ? roundPrice(rsi14[i]!, 2) : null,
      macdLine: m?.MACD !== undefined ? roundPrice(m.MACD, decimals) : null,
      macdSignal: m?.signal !== undefined ? roundPrice(m.signal, decimals) : null,
      macdHistogram: m?.histogram !== undefined ? roundPrice(m.histogram, decimals) : null,
      bbUpper: b?.upper !== undefined ? roundPrice(b.upper, decimals) : null,
      bbMiddle: b?.middle !== undefined ? roundPrice(b.middle, decimals) : null,
      bbLower: b?.lower !== undefined ? roundPrice(b.lower, decimals) : null,
      atr14: atr14[i] !== null ? roundPrice(atr14[i]!, decimals) : null,
      vwap: vwap[i] !== null ? roundPrice(vwap[i]!, decimals) : null,
    };
  });

  const summaryIndicators =
    params.summaryIndicators && params.summaryIndicators.length > 0
      ? params.summaryIndicators
      : candles.length >= 30
        ? calculateDeterministicIndicators(candles)
        : [];

  return {
    exportedAt: new Date().toISOString(),
    source,
    symbol,
    timeframe,
    title,
    candleCount: rows.length,
    summaryIndicators,
    candles: rows,
  };
}

// =============================================================================
// ZERO-DEPENDENCY STANDARDS-COMPLIANT OOXML (.xlsx) WORKBOOK GENERATOR
// Generates real Excel OpenXML (.xlsx) ZIP archives cleanly in browser & Node.js
// =============================================================================

export type ExcelCellValue = string | number | boolean | null | undefined;

export interface ExcelWorksheetSpec {
  name: string;
  headers: string[];
  rows: ExcelCellValue[][];
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function sanitizeSheetName(raw: string, fallbackIndex: number): string {
  const cleaned = raw.replace(/[\\/*?:[\]]/g, '').trim().slice(0, 31);
  return cleaned || `Sheet${fallbackIndex}`;
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function neutralizeFormulaString(val: string): string {
  // Neutralize spreadsheet formula injection on untrusted strings
  if (/^[=+\-@\t\r]/.test(val)) {
    return `'${val}`;
  }
  return val;
}

function colIndexToLetter(index: number): string {
  let n = index + 1;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function buildWorksheetXml(spec: ExcelWorksheetSpec): string {
  const allRows: Array<{ cells: ExcelCellValue[]; isHeader: boolean }> = [
    { cells: spec.headers, isHeader: true },
    ...spec.rows.map((r) => ({ cells: r, isHeader: false })),
  ];

  const rowsXml = allRows
    .map((rowObj, rIdx) => {
      const rowNum = rIdx + 1;
      const cellsXml = rowObj.cells
        .map((cell, cIdx) => {
          if (cell === null || cell === undefined || cell === '') return '';
          const ref = `${colIndexToLetter(cIdx)}${rowNum}`;
          const styleAttr = rowObj.isHeader ? ' s="1"' : '';

          if (typeof cell === 'number' && Number.isFinite(cell)) {
            return `<c r="${ref}"${styleAttr}><v>${cell}</v></c>`;
          }
          if (typeof cell === 'boolean') {
            return `<c r="${ref}" t="b"${styleAttr}><v>${cell ? 1 : 0}</v></c>`;
          }
          const safeText = escapeXml(neutralizeFormulaString(String(cell)));
          return `<c r="${ref}" t="inlineStr"${styleAttr}><is><t xml:space="preserve">${safeText}</t></is></c>`;
        })
        .filter(Boolean)
        .join('');
      return `<row r="${rowNum}">${cellsXml}</row>`;
    })
    .join('');

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>${rowsXml}</sheetData>
</worksheet>`;
}

function createStoredZip(entries: Array<{ name: string; content: string }>): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const dataBytes = encoder.encode(entry.content);
    const checksum = crc32(dataBytes);

    // Local file header (30 bytes + filename)
    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true); // Local file header signature
    lv.setUint16(4, 20, true); // Version needed
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 0, true); // Compression method: 0 (store)
    lv.setUint16(10, 0, true); // Mod time
    lv.setUint16(12, 0x5421, true); // Mod date
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, dataBytes);

    // Central directory header (46 bytes + filename)
    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true); // Central directory signature
    cv.setUint16(4, 20, true); // Version made by
    cv.setUint16(6, 20, true); // Version needed
    cv.setUint16(8, 0x0800, true); // UTF-8 flag
    cv.setUint16(10, 0, true); // Method: store
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x5421, true);
    cv.setUint32(16, checksum, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);
    centralParts.push(centralHeader);

    offset += localHeader.length + dataBytes.length;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true); // End of central directory signature
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalLength = offset + centralSize + eocd.length;
  const output = new Uint8Array(totalLength);
  let pos = 0;
  for (const part of localParts) {
    output.set(part, pos);
    pos += part.length;
  }
  for (const part of centralParts) {
    output.set(part, pos);
    pos += part.length;
  }
  output.set(eocd, pos);
  return output;
}

export function buildExcelXlsxBytes(sheets: ExcelWorksheetSpec[]): Uint8Array {
  const safeSheets = sheets.map((s, idx) => ({
    ...s,
    name: sanitizeSheetName(s.name, idx + 1),
  }));

  const contentTypesOverrides = safeSheets
    .map(
      (_s, idx) =>
        `<Override PartName="/xl/worksheets/sheet${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    )
    .join('\n  ');

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  ${contentTypesOverrides}
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const sheetsXml = safeSheets
    .map(
      (s, idx) =>
        `<sheet name="${escapeXml(s.name)}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`
    )
    .join('\n    ');

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    ${sheetsXml}
  </sheets>
</workbook>`;

  const wbRels = safeSheets
    .map(
      (_s, idx) =>
        `<Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${idx + 1}.xml"/>`
    )
    .join('\n  ');

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${wbRels}
  <Relationship Id="rId${safeSheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/></font>
  </fonts>
  <fills count="2">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
  </fills>
  <borders count="1">
    <border><left/><right/><top/><bottom/><diagonal/></border>
  </borders>
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="2">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
  </cellXfs>
</styleSheet>`;

  const entries: Array<{ name: string; content: string }> = [
    { name: '[Content_Types].xml', content: contentTypesXml },
    { name: '_rels/.rels', content: rootRelsXml },
    { name: 'xl/workbook.xml', content: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', content: workbookRelsXml },
    { name: 'xl/styles.xml', content: stylesXml },
  ];

  safeSheets.forEach((sheet, idx) => {
    entries.push({
      name: `xl/worksheets/sheet${idx + 1}.xml`,
      content: buildWorksheetXml(sheet),
    });
  });

  return createStoredZip(entries);
}

export function buildRawCandlesExcelBytes(dataset: RawCandlestickExportDataset): Uint8Array {
  const sheets: ExcelWorksheetSpec[] = [
    {
      name: 'Candles & Indicators',
      headers: [
        'Unix Time',
        'Timestamp (UTC)',
        'Open',
        'High',
        'Low',
        'Close',
        'Volume',
        'SMA(20)',
        'SMA(50)',
        'EMA(20)',
        'EMA(50)',
        'RSI(14)',
        'MACD Line',
        'MACD Signal',
        'MACD Hist',
        'BB Upper',
        'BB Middle',
        'BB Lower',
        'ATR(14)',
        'VWAP',
      ],
      rows: dataset.candles.map((r) => [
        r.time,
        r.timestampUtc,
        r.open,
        r.high,
        r.low,
        r.close,
        r.volume,
        r.sma20,
        r.sma50,
        r.ema20,
        r.ema50,
        r.rsi14,
        r.macdLine,
        r.macdSignal,
        r.macdHistogram,
        r.bbUpper,
        r.bbMiddle,
        r.bbLower,
        r.atr14,
        r.vwap,
      ]),
    },
    {
      name: 'Indicator Summary',
      headers: ['Indicator', 'Value', 'Source', 'Available', 'Interpretation'],
      rows: dataset.summaryIndicators.map((ind) => [
        ind.name,
        ind.value === null ? 'Unavailable' : ind.value,
        ind.sourceType,
        ind.available ? 'Yes' : 'No',
        ind.interpretation,
      ]),
    },
    {
      name: 'Metadata',
      headers: ['Field', 'Value'],
      rows: [
        ['Title', dataset.title],
        ['Symbol', dataset.symbol],
        ['Timeframe', dataset.timeframe],
        ['Candle Count', dataset.candleCount],
        ['Source', dataset.source],
        ['Exported At (UTC)', dataset.exportedAt],
      ],
    },
  ];
  return buildExcelXlsxBytes(sheets);
}

export function buildBacktestExcelBytes(result: BacktestResult): Uint8Array {
  const m = result.metrics;
  const sheets: ExcelWorksheetSpec[] = [
    {
      name: 'Performance Summary',
      headers: ['Metric', 'Value'],
      rows: [
        ['Strategy Name', result.config.name || result.config.strategyType],
        ['Strategy Type', result.config.strategyType],
        ['Symbol', result.config.symbol],
        ['Timeframe', result.config.timeframe],
        ['Candles Evaluated', m.candleCount],
        ['Initial Capital ($)', m.initialCapital],
        ['Final Equity ($)', m.finalEquity],
        ['Net Profit ($)', m.netProfit],
        ['Total Return (%)', m.totalReturnPercent],
        ['Buy & Hold Return (%)', m.buyAndHoldReturnPercent],
        ['Alpha vs Buy & Hold (%)', m.alphaPercent],
        ['Total Trades', m.totalTrades],
        ['Winning Trades', m.winningTrades],
        ['Losing Trades', m.losingTrades],
        ['Win Rate (%)', m.winRatePercent],
        ['Profit Factor', m.profitFactor],
        ['Max Drawdown (%)', m.maxDrawdownPercent],
        ['Annualized Sharpe Ratio', m.sharpeRatio],
        ['Average Win (%)', m.avgWinPercent],
        ['Average Loss (%)', m.avgLossPercent],
        ['Expectancy ($ / trade)', m.expectancyUsd],
        ['Total Fees Paid ($)', m.totalFeesPaid],
        ['Market Exposure (%)', m.exposurePercent],
      ],
    },
    {
      name: 'Candles & Indicators',
      headers: [
        'Unix Time',
        'Timestamp (UTC)',
        'Open',
        'High',
        'Low',
        'Close',
        'Volume',
        result.indicatorLabels.fastMaLabel,
        result.indicatorLabels.slowMaLabel,
        result.indicatorLabels.rsiLabel,
        'MACD Line',
        'MACD Signal',
        'MACD Hist',
        'BB Upper',
        'BB Middle',
        'BB Lower',
        'ATR(14)',
        'VWAP',
        'Signal',
        'Strategy Equity ($)',
      ],
      rows: result.bars.map((b) => [
        b.time,
        b.timestampUtc,
        b.open,
        b.high,
        b.low,
        b.close,
        b.volume,
        b.fastMa,
        b.slowMa,
        b.rsi,
        b.macdLine,
        b.macdSignal,
        b.macdHistogram,
        b.bbUpper,
        b.bbMiddle,
        b.bbLower,
        b.atr14,
        b.vwap,
        b.signal || '',
        b.equity,
      ]),
    },
    {
      name: 'Trades',
      headers: [
        'Trade #',
        'Entry (UTC)',
        'Exit (UTC)',
        'Entry Price',
        'Exit Price',
        'Quantity',
        'Gross P&L ($)',
        'Fees ($)',
        'Net P&L ($)',
        'Return (%)',
        'Bars Held',
        'Exit Reason',
      ],
      rows: result.trades.map((t) => [
        t.id,
        new Date(t.entryTime * 1000).toISOString(),
        new Date(t.exitTime * 1000).toISOString(),
        t.entryPrice,
        t.exitPrice,
        t.quantity,
        t.grossPnl,
        t.feesPaid,
        t.netPnl,
        t.returnPercent,
        t.holdingBars,
        t.exitReason,
      ]),
    },
  ];
  return buildExcelXlsxBytes(sheets);
}

export function triggerJsonDownload(data: unknown, filename: string): void {
  const safeName = filename.endsWith('.json') ? filename : `${filename}.json`;
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function triggerExcelDownload(bytes: Uint8Array, filename: string): void {
  const safeName = filename.endsWith('.xlsx') ? filename : `${filename}.xlsx`;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
