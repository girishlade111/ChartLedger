import type { ChartNoteScreenAnchor } from './chartAnnotations';
import { formatChartNoteTime } from './chartAnnotations';
import type { PatternScreenGeometry } from './chartPatterns';
import {
  formatFibPrice,
  type FibRetracementScreenGeometry,
} from './fibonacciRetracement';
import type { TrendLineScreenSegment } from './trendLines';

export interface ComposeChartSnapshotInput {
  chartCanvas: HTMLCanvasElement;
  displayWidth: number;
  displayHeight: number;
  theme: 'dark' | 'light';
  title?: string;
  symbol?: string;
  timeframe?: string;
  trendLines: TrendLineScreenSegment[];
  notes: ChartNoteScreenAnchor[];
  fibRetracements?: FibRetracementScreenGeometry[];
  patterns?: PatternScreenGeometry[];
  rsiInfo?: {
    enabled: boolean;
    period: number;
    latestValue: number | null;
    zone: 'overbought' | 'oversold' | 'neutral' | null;
  };
}

export interface ComposedChartSnapshot {
  dataUrl: string;
  width: number;
  height: number;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

/**
 * Composites the lightweight-charts canvas at 2x HiDPI resolution together with
 * all user-drawn trend lines, time-anchored text notes, RSI legend badge, and
 * a crisp technical report header bar into a standalone PNG data URL.
 */
export function composeHighResChartSnapshot(
  input: ComposeChartSnapshotInput
): ComposedChartSnapshot {
  const scale = 2; // 2x HiDPI high-resolution export
  const headerHeight = 44;
  const logicalWidth = Math.max(320, Math.round(input.displayWidth || input.chartCanvas.width || 640));
  const logicalHeight = Math.max(240, Math.round(input.displayHeight || input.chartCanvas.height || 340));
  const totalLogicalHeight = logicalHeight + headerHeight;

  const outCanvas = document.createElement('canvas');
  outCanvas.width = logicalWidth * scale;
  outCanvas.height = totalLogicalHeight * scale;

  const ctx = outCanvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context is unavailable for chart snapshot.');
  }

  ctx.scale(scale, scale);

  const isDark = input.theme === 'dark';
  const bgColor = isDark ? '#111114' : '#FFFFFF';
  const headerBg = isDark ? '#09090B' : '#F8FAFC';
  const borderColor = isDark ? '#27272A' : '#E4E4E7';
  const textPrimary = isDark ? '#FAFAFA' : '#09090B';
  const textMuted = isDark ? '#A1A1AA' : '#52525B';

  // 1. Background fill
  ctx.fillStyle = bgColor;
  ctx.fillRect(0, 0, logicalWidth, totalLogicalHeight);

  // 2. Top Publication Header Strip
  ctx.fillStyle = headerBg;
  ctx.fillRect(0, 0, logicalWidth, headerHeight);
  ctx.strokeStyle = borderColor;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, headerHeight - 0.5);
  ctx.lineTo(logicalWidth, headerHeight - 0.5);
  ctx.stroke();

  const labelLeft = [
    'ChartLedger',
    input.symbol ? input.symbol.toUpperCase() : null,
    input.timeframe ? input.timeframe.toUpperCase() : null,
  ]
    .filter(Boolean)
    .join(' · ');

  ctx.font = '600 13px "Inter", system-ui, sans-serif';
  ctx.fillStyle = textPrimary;
  ctx.textBaseline = 'middle';
  ctx.fillText(labelLeft, 14, headerHeight / 2);

  const metaParts: string[] = [];
  if (input.trendLines.length > 0) {
    metaParts.push(
      `${input.trendLines.length} ${input.trendLines.length === 1 ? 'trend line' : 'trend lines'}`
    );
  }
  if (input.notes.length > 0) {
    metaParts.push(`${input.notes.length} ${input.notes.length === 1 ? 'note' : 'notes'}`);
  }
  if (input.fibRetracements && input.fibRetracements.length > 0) {
    metaParts.push(`${input.fibRetracements.length} Fib`);
  }
  if (input.rsiInfo?.enabled) {
    metaParts.push(`RSI(${input.rsiInfo.period})`);
  }
  metaParts.push(new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC');

  const metaRight = metaParts.join(' · ');
  ctx.font = '500 11px "JetBrains Mono", monospace';
  ctx.fillStyle = textMuted;
  const rightWidth = ctx.measureText(metaRight).width;
  if (rightWidth < logicalWidth - 220) {
    ctx.fillText(metaRight, logicalWidth - rightWidth - 14, headerHeight / 2);
  }

  // 3. Draw lightweight-charts base canvas (candlesticks + volume + price lines + RSI pane)
  ctx.save();
  ctx.translate(0, headerHeight);
  ctx.drawImage(input.chartCanvas, 0, 0, logicalWidth, logicalHeight);

  // 3.5 Composite AI Chart Pattern Overlays if active
  if (input.patterns && input.patterns.length > 0) {
    for (const pg of input.patterns) {
      ctx.save();
      // Shaded highlight zone
      ctx.fillStyle = pg.fillColor;
      ctx.fillRect(
        pg.zoneLeft,
        pg.zoneTop,
        Math.max(8, pg.zoneRight - pg.zoneLeft),
        Math.max(8, pg.zoneBottom - pg.zoneTop)
      );
      ctx.strokeStyle = pg.color;
      ctx.globalAlpha = 0.45;
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1;
      ctx.strokeRect(
        pg.zoneLeft,
        pg.zoneTop,
        Math.max(8, pg.zoneRight - pg.zoneLeft),
        Math.max(8, pg.zoneBottom - pg.zoneTop)
      );
      ctx.globalAlpha = 1;
      ctx.setLineDash([]);

      // Guide lines (Neckline / Support / Resistance)
      for (const g of pg.guideLines) {
        ctx.strokeStyle = pg.color;
        ctx.lineWidth = 1.5;
        ctx.setLineDash(g.style === 'dashed' ? [5, 4] : []);
        ctx.beginPath();
        ctx.moveTo(g.x1, g.y1);
        ctx.lineTo(g.x2, g.y2);
        ctx.stroke();
      }
      ctx.setLineDash([]);

      // Vertex polyline
      if (pg.vertices.length >= 2) {
        ctx.strokeStyle = pg.color;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(pg.vertices[0].x, pg.vertices[0].y);
        for (let vi = 1; vi < pg.vertices.length; vi++) {
          ctx.lineTo(pg.vertices[vi].x, pg.vertices[vi].y);
        }
        ctx.stroke();

        for (const v of pg.vertices) {
          ctx.beginPath();
          ctx.arc(v.x, v.y, 3.5, 0, Math.PI * 2);
          ctx.fillStyle = pg.color;
          ctx.fill();
          ctx.strokeStyle = bgColor;
          ctx.lineWidth = 1.4;
          ctx.stroke();
        }
      }

      // Pattern label badge
      const labelText = `${pg.pattern.name} · ${pg.pattern.confidence}%`;
      ctx.font = '600 10px "Inter", system-ui, sans-serif';
      const tw = ctx.measureText(labelText).width;
      const bw = tw + 14;
      const bh = 18;
      const bx = Math.max(6, Math.min(pg.badgeX - bw / 2, logicalWidth - bw - 6));
      const by = Math.max(6, pg.badgeY - bh / 2);
      drawRoundedRect(ctx, bx, by, bw, bh, 4);
      ctx.fillStyle = pg.color;
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.textBaseline = 'middle';
      ctx.fillText(labelText, bx + 7, by + bh / 2);
      ctx.restore();
    }
  }

  // 4. Composite User-Drawn Trend Lines
  for (let i = 0; i < input.trendLines.length; i++) {
    const seg = input.trendLines[i];
    ctx.save();
    ctx.strokeStyle = seg.color;
    ctx.lineWidth = 2.25;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(seg.x1, seg.y1);
    ctx.lineTo(seg.x2, seg.y2);
    ctx.stroke();

    // Endpoint anchors
    for (const [cx, cy] of [
      [seg.x1, seg.y1],
      [seg.x2, seg.y2],
    ]) {
      ctx.beginPath();
      ctx.arc(cx, cy, 3.8, 0, Math.PI * 2);
      ctx.fillStyle = bgColor;
      ctx.fill();
      ctx.strokeStyle = seg.color;
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    ctx.restore();
  }

  // 4.5 Composite User-Drawn Fibonacci Retracements
  if (input.fibRetracements && input.fibRetracements.length > 0) {
    for (const fib of input.fibRetracements) {
      ctx.save();
      if (fib.goldenBandTopY !== null && fib.goldenBandBottomY !== null) {
        ctx.fillStyle = isDark
          ? 'rgba(217, 119, 6, 0.14)'
          : 'rgba(217, 119, 6, 0.10)';
        ctx.fillRect(
          fib.leftX,
          fib.goldenBandTopY,
          Math.max(4, fib.rightX - fib.leftX),
          Math.max(2, fib.goldenBandBottomY - fib.goldenBandTopY)
        );
      }

      // Diagonal anchor reference line
      ctx.strokeStyle = isDark ? 'rgba(161, 161, 170, 0.65)' : 'rgba(82, 82, 91, 0.55)';
      ctx.lineWidth = 1.25;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(fib.x1, fib.y1);
      ctx.lineTo(fib.x2, fib.y2);
      ctx.stroke();
      ctx.setLineDash([]);

      // Horizontal support/resistance levels + labels
      for (const lvl of fib.levels) {
        ctx.strokeStyle = lvl.color;
        ctx.lineWidth = lvl.ratio === 0.618 || lvl.ratio === 0.5 ? 1.6 : 1.15;
        ctx.setLineDash(lvl.ratio === 0 || lvl.ratio === 1 ? [] : [4, 3]);
        ctx.beginPath();
        ctx.moveTo(fib.leftX, lvl.y);
        ctx.lineTo(fib.rightX, lvl.y);
        ctx.stroke();
        ctx.setLineDash([]);

        const tag = `${lvl.label} · ${formatFibPrice(lvl.price)}`;
        ctx.font = '600 9.5px "JetBrains Mono", monospace';
        const tw = ctx.measureText(tag).width;
        const tx = Math.max(fib.leftX + 4, fib.rightX - tw - 6);
        const ty = lvl.y - 6;
        ctx.fillStyle = isDark ? 'rgba(17, 17, 20, 0.85)' : 'rgba(255, 255, 255, 0.90)';
        ctx.fillRect(tx - 3, ty - 7, tw + 6, 13);
        ctx.fillStyle = lvl.color;
        ctx.textBaseline = 'middle';
        ctx.fillText(tag, tx, ty);
      }

      // Anchor handles
      for (const [cx, cy] of [
        [fib.x1, fib.y1],
        [fib.x2, fib.y2],
      ]) {
        ctx.beginPath();
        ctx.arc(cx, cy, 3.6, 0, Math.PI * 2);
        ctx.fillStyle = bgColor;
        ctx.fill();
        ctx.strokeStyle = fib.color;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  // 5. Composite Time-Anchored Text Notes (pins + floating callout pills)
  for (const note of input.notes) {
    ctx.save();
    const stemTopY = Math.max(18, note.y - 22);

    // Dashed vertical leader
    ctx.setLineDash([3, 2]);
    ctx.strokeStyle = note.color;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(note.x, note.y);
    ctx.lineTo(note.x, stemTopY);
    ctx.stroke();
    ctx.setLineDash([]);

    // Anchor circle
    ctx.beginPath();
    ctx.arc(note.x, note.y, 4, 0, Math.PI * 2);
    ctx.fillStyle = note.color;
    ctx.fill();
    ctx.strokeStyle = bgColor;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Callout pill
    const pillText = note.text.length > 34 ? `${note.text.slice(0, 33)}…` : note.text;
    const subTime = formatChartNoteTime(note.time);
    ctx.font = '600 11px "Inter", system-ui, sans-serif';
    const textW = ctx.measureText(pillText).width;
    ctx.font = '500 9.5px "JetBrains Mono", monospace';
    const timeW = ctx.measureText(subTime).width;

    const pillW = Math.min(220, Math.max(textW, timeW) + 28);
    const pillH = 34;
    const pillX = Math.max(8, Math.min(note.x - 16, logicalWidth - pillW - 8));
    const pillY = Math.max(6, stemTopY - pillH - 2);

    drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 6);
    ctx.fillStyle = isDark ? 'rgba(24, 24, 27, 0.96)' : 'rgba(255, 255, 255, 0.96)';
    ctx.fill();
    ctx.strokeStyle = note.color;
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Color dot
    ctx.beginPath();
    ctx.arc(pillX + 10, pillY + 12, 3.2, 0, Math.PI * 2);
    ctx.fillStyle = note.color;
    ctx.fill();

    // Note text
    ctx.font = '600 11px "Inter", system-ui, sans-serif';
    ctx.fillStyle = textPrimary;
    ctx.textBaseline = 'middle';
    ctx.fillText(pillText, pillX + 18, pillY + 12, pillW - 24);

    // Timestamp subtitle
    ctx.font = '500 9.5px "JetBrains Mono", monospace';
    ctx.fillStyle = textMuted;
    ctx.fillText(subTime + ' UTC', pillX + 18, pillY + 25, pillW - 24);
    ctx.restore();
  }

  // 6. Composite RSI Legend Badge if active
  if (input.rsiInfo?.enabled) {
    const valStr =
      input.rsiInfo.latestValue !== null ? ` ${input.rsiInfo.latestValue.toFixed(2)}` : '';
    const zoneStr = input.rsiInfo.zone ? ` · ${input.rsiInfo.zone}` : '';
    const badgeText = `RSI(${input.rsiInfo.period})${valStr}${zoneStr} · 70/30`;

    ctx.save();
    ctx.font = '600 10.5px "JetBrains Mono", monospace';
    const badgeW = ctx.measureText(badgeText).width + 24;
    const badgeH = 20;
    const badgeX = 12;
    const badgeY = Math.max(12, logicalHeight - 48);

    drawRoundedRect(ctx, badgeX, badgeY, badgeW, badgeH, 4);
    ctx.fillStyle = isDark ? 'rgba(17, 17, 20, 0.92)' : 'rgba(255, 255, 255, 0.92)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(168, 85, 247, 0.5)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(badgeX + 9, badgeY + badgeH / 2, 3, 0, Math.PI * 2);
    ctx.fillStyle = '#A855F7';
    ctx.fill();

    ctx.fillStyle = isDark ? '#D8B4FE' : '#7E22CE';
    ctx.textBaseline = 'middle';
    ctx.fillText(badgeText, badgeX + 17, badgeY + badgeH / 2);
    ctx.restore();
  }

  ctx.restore();

  return {
    dataUrl: outCanvas.toDataURL('image/png'),
    width: outCanvas.width,
    height: outCanvas.height,
  };
}
