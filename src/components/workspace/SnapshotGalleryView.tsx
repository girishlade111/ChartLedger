import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Camera,
  Download,
  ExternalLink,
  Image as ImageIcon,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { apiDownloadBlob, apiFetch, getAuthToken } from '../../lib/api';

export interface ChartSnapshotRecord {
  id: string;
  analysisId: string | null;
  title: string;
  symbol: string;
  timeframe: string;
  mimeType: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  trendLinesCount: number;
  notesCount: number;
  rsiEnabled: boolean;
  imageUrl: string;
  createdAt: string;
}

interface SnapshotGalleryViewProps {
  onGoToNewAnalysis?: () => void;
  refreshSignal?: number;
}

export function SnapshotGalleryView({
  onGoToNewAnalysis,
  refreshSignal = 0,
}: SnapshotGalleryViewProps) {
  const [snapshots, setSnapshots] = useState<ChartSnapshotRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<ChartSnapshotRecord | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);

  const token = getAuthToken();

  const loadSnapshots = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ snapshots: ChartSnapshotRecord[] }>('/api/snapshots');
      setSnapshots(res.snapshots);
    } catch (err) {
      console.error('Failed to load snapshot gallery:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSnapshots();
  }, [loadSnapshots, refreshSignal]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return snapshots;
    return snapshots.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        s.symbol.toLowerCase().includes(q) ||
        s.timeframe.toLowerCase().includes(q)
    );
  }, [snapshots, query]);

  const buildAuthImageUrl = (snap: ChartSnapshotRecord) =>
    token ? `${snap.imageUrl}?token=${encodeURIComponent(token)}` : snap.imageUrl;

  const handleDownload = async (snap: ChartSnapshotRecord) => {
    setDownloadingId(snap.id);
    try {
      const safeName = `chartledger-snapshot-${snap.symbol.replace(/[^a-zA-Z0-9_-]+/g, '_').toLowerCase()}-${snap.id.slice(0, 6)}.png`;
      const { blob, filename } = await apiDownloadBlob(snap.imageUrl, safeName);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      console.error('Snapshot download error:', err);
    } finally {
      setDownloadingId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setDeletingId(id);
    try {
      await apiFetch(`/api/snapshots/${id}`, { method: 'DELETE' });
      setSnapshots((prev) => prev.filter((s) => s.id !== id));
      if (selected?.id === id) setSelected(null);
    } catch (err) {
      console.error('Snapshot delete error:', err);
    } finally {
      setDeletingId(null);
    }
  };

  const formatKb = (bytes: number) => `${Math.max(1, Math.round(bytes / 1024))} KB`;

  return (
    <div data-testid="snapshot-gallery-view" className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
            Chart Snapshot Gallery
          </h2>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            High-resolution annotated candlestick chart captures including your custom trend lines,
            time-anchored notes, and RSI overlays.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400"
              aria-hidden="true"
            />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter snapshots..."
              aria-label="Filter chart snapshots"
              className="w-48 rounded-lg border border-zinc-300 bg-white py-1.5 pl-8 pr-3 text-xs text-zinc-950 focus:border-emerald-500 focus:outline-none dark:border-zinc-700 dark:bg-[#111114] dark:text-zinc-50"
            />
          </div>
          <button
            type="button"
            onClick={() => void loadSnapshots()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-[#111114] dark:text-zinc-200 dark:hover:bg-zinc-900"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </button>
        </div>
      </div>

      {loading ? (
        <div className="rounded-xl border border-zinc-200 bg-white p-10 text-center text-xs text-zinc-500 dark:border-zinc-800 dark:bg-[#111114]">
          Loading saved chart snapshots...
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-dashed border-zinc-300 bg-white p-10 text-center dark:border-zinc-800 dark:bg-[#111114]">
          <ImageIcon className="mx-auto mb-3 h-8 w-8 text-zinc-400" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            {snapshots.length === 0 ? 'No chart snapshots saved yet' : 'No snapshots match your filter'}
          </h3>
          <p className="mx-auto mt-1 max-w-md text-xs text-zinc-500 dark:text-zinc-400">
            Open any chart analysis, draw trend lines or pin text notes on the candlestick chart, and
            click <strong className="text-zinc-700 dark:text-zinc-200">Snapshot</strong> in the chart
            toolbar to archive a high-resolution image here.
          </p>
          {onGoToNewAnalysis && snapshots.length === 0 && (
            <button
              type="button"
              onClick={onGoToNewAnalysis}
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-emerald-500"
            >
              <Camera className="h-3.5 w-3.5" aria-hidden="true" />
              Open Chart Analysis
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
          {filtered.map((snap) => (
            <article
              key={snap.id}
              data-testid="snapshot-card"
              className="flex flex-col overflow-hidden rounded-xl border border-zinc-200 bg-white transition-colors hover:border-zinc-300 dark:border-zinc-800 dark:bg-[#111114] dark:hover:border-zinc-700"
            >
              <button
                type="button"
                onClick={() => setSelected(snap)}
                aria-label={`Inspect ${snap.title}`}
                className="group relative aspect-[16/10] w-full overflow-hidden border-b border-zinc-200 bg-zinc-950 text-left dark:border-zinc-800"
              >
                <img
                  src={buildAuthImageUrl(snap)}
                  alt={snap.title}
                  className="h-full w-full object-contain transition-transform duration-200 group-hover:scale-[1.02]"
                />
                <span className="absolute bottom-2 right-2 rounded bg-black/75 px-2 py-0.5 font-mono text-[10px] text-zinc-200 backdrop-blur">
                  {snap.width && snap.height ? `${snap.width}×${snap.height}` : formatKb(snap.sizeBytes)}
                </span>
              </button>

              <div className="flex flex-1 flex-col justify-between gap-3 p-4">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-500">
                    <span className="font-mono font-semibold text-zinc-900 dark:text-zinc-100">
                      {snap.symbol} · {snap.timeframe}
                    </span>
                    <span className="font-mono">{new Date(snap.createdAt).toLocaleDateString()}</span>
                  </div>
                  <h3 className="line-clamp-1 text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                    {snap.title}
                  </h3>
                  <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-zinc-500 dark:text-zinc-400">
                    <span>
                      {snap.trendLinesCount} {snap.trendLinesCount === 1 ? 'line' : 'lines'}
                    </span>
                    <span>·</span>
                    <span>
                      {snap.notesCount} {snap.notesCount === 1 ? 'note' : 'notes'}
                    </span>
                    {snap.rsiEnabled && (
                      <>
                        <span>·</span>
                        <span className="text-purple-600 dark:text-purple-400">RSI(14)</span>
                      </>
                    )}
                    <span>·</span>
                    <span>{formatKb(snap.sizeBytes)}</span>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 border-t border-zinc-100 pt-3 dark:border-zinc-800/80">
                  <button
                    type="button"
                    onClick={() => setSelected(snap)}
                    className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 hover:underline dark:text-emerald-400"
                  >
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                    Inspect
                  </button>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleDownload(snap)}
                      disabled={downloadingId === snap.id}
                      aria-label={`Download ${snap.title} PNG`}
                      className="inline-flex items-center gap-1 rounded-md border border-zinc-300 px-2 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                    >
                      <Download className="h-3 w-3" aria-hidden="true" />
                      PNG
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(snap.id)}
                      disabled={deletingId === snap.id}
                      aria-label={`Delete ${snap.title}`}
                      className="rounded-md border border-zinc-300 p-1 text-zinc-500 hover:border-red-300 hover:bg-red-50 hover:text-red-600 disabled:opacity-50 dark:border-zinc-700 dark:hover:border-red-900 dark:hover:bg-red-950/40 dark:hover:text-red-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}

      {/* High-Resolution Lightbox Modal */}
      {selected && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={selected.title}
          data-testid="snapshot-lightbox"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
          onClick={() => setSelected(null)}
        >
          <div
            className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-zinc-700 bg-white shadow-2xl dark:bg-[#111114]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
              <div>
                <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                  {selected.title}
                </h3>
                <p className="font-mono text-[11px] text-zinc-500">
                  {selected.symbol} · {selected.timeframe} ·{' '}
                  {selected.width && selected.height ? `${selected.width}×${selected.height}px` : ''}{' '}
                  · {selected.trendLinesCount} lines · {selected.notesCount} notes
                  {selected.rsiEnabled ? ' · RSI(14)' : ''}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleDownload(selected)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  Download High-Res PNG
                </button>
                <button
                  type="button"
                  onClick={() => setSelected(null)}
                  aria-label="Close snapshot preview"
                  className="rounded-lg border border-zinc-300 p-1.5 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-auto bg-zinc-950 p-4">
              <img
                src={buildAuthImageUrl(selected)}
                alt={selected.title}
                className="mx-auto max-h-[75vh] w-auto rounded-lg object-contain"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
