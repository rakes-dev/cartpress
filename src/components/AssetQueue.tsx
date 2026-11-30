import React, { useState, useMemo } from 'react';
import {
  CheckSquare,
  Square,
  Download,
  Eye,
  Play,
  RefreshCw,
  Search,
  LayoutGrid,
  List,
  Layers,
  Loader2,
  AlertCircle,
  CheckCircle2,
  UploadCloud,
} from 'lucide-react';
import type { AssetCategory, AssetStatus, DiscoveredAsset } from '../types.ts';
import { formatBytes, formatDimensions } from '../utils/format.ts';
import { AssetThumbnail } from './AssetThumbnail.tsx';

interface AssetQueueProps {
  assets: DiscoveredAsset[];
  selectedIds: Set<string>;
  isDiscovering: boolean;
  isBatchRunning: boolean;
  batchProgress: { done: number; total: number };
  adminConnected: boolean;
  targetMaxKB: number;
  onToggleSelect: (id: string) => void;
  onSelectAllFiltered: (ids: string[]) => void;
  onClearSelection: () => void;
  onOptimizeSelected: (ids: string[]) => void;
  onOptimizeSingle: (asset: DiscoveredAsset) => void;
  onPushSingle: (asset: DiscoveredAsset) => void;
  onInspect: (asset: DiscoveredAsset) => void;
  onQuickGraphqlFetch: () => void;
}

interface AssetGroup {
  key: string;
  title: string;
  items: DiscoveredAsset[];
  totalRawBytes: number;
  unoptimizedIds: string[];
}

function getThumbUrl(asset: DiscoveredAsset): string {
  if (asset.result?.cacheId) {
    return `/api/cache/${asset.result.cacheId}/optimized`;
  }
  if (asset.canonicalUrl.startsWith('data:') || asset.canonicalUrl.startsWith('blob:')) {
    return asset.canonicalUrl;
  }
  return `/api/image/proxy?url=${encodeURIComponent(asset.sourceUrl)}&w=240`;
}

export const AssetQueue: React.FC<AssetQueueProps> = ({
  assets,
  selectedIds,
  isDiscovering,
  isBatchRunning,
  batchProgress,
  adminConnected,
  targetMaxKB,
  onToggleSelect,
  onSelectAllFiltered,
  onClearSelection,
  onOptimizeSelected,
  onOptimizeSingle,
  onPushSingle,
  onInspect,
  onQuickGraphqlFetch,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'all' | AssetCategory>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | AssetStatus>('all');
  const [hideAlreadyOptimal, setHideAlreadyOptimal] = useState(true);
  const [sortBy, setSortBy] = useState<'group' | 'size-desc'>('group');
  const [viewMode, setViewMode] = useState<'grouped' | 'table' | 'grid'>('grouped');

  const alreadyOptimalCount = useMemo(
    () => assets.filter((a) => a.alreadyOptimal && a.status !== 'optimized').length,
    [assets]
  );

  const filteredAssets = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = assets.filter((a) => {
      if (hideAlreadyOptimal && a.alreadyOptimal && a.status !== 'optimized') return false;
      if (categoryFilter !== 'all' && a.category !== categoryFilter) return false;
      if (statusFilter !== 'all' && a.status !== statusFilter) return false;
      if (
        q &&
        !a.title.toLowerCase().includes(q) &&
        !a.filename.toLowerCase().includes(q) &&
        !(a.groupTitle || '').toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });

    if (sortBy === 'size-desc') {
      return [...list].sort(
        (a, b) =>
          (b.result?.originalBytes ?? b.originalBytes ?? 0) -
          (a.result?.originalBytes ?? a.originalBytes ?? 0)
      );
    }
    return list;
  }, [assets, hideAlreadyOptimal, searchQuery, categoryFilter, statusFilter, sortBy]);

  const groupedAssets = useMemo<AssetGroup[]>(() => {
    const map = new Map<string, AssetGroup>();
    for (const asset of filteredAssets) {
      const key = asset.groupKey || asset.category;
      const title = asset.groupTitle || (asset.category === 'collection' ? 'Collection Covers' : 'Shopify Media');
      let grp = map.get(key);
      if (!grp) {
        grp = { key, title, items: [], totalRawBytes: 0, unoptimizedIds: [] };
        map.set(key, grp);
      }
      grp.items.push(asset);
      grp.totalRawBytes += asset.result?.originalBytes ?? asset.originalBytes ?? 0;
      if (asset.status !== 'optimized' && !asset.alreadyOptimal) {
        grp.unoptimizedIds.push(asset.id);
      }
    }
    return Array.from(map.values());
  }, [filteredAssets]);

  // Only target assets that actually need optimization (skipping already-optimal and already-compressed unless selected)
  const eligibleFilteredIds = useMemo(
    () =>
      filteredAssets
        .filter((a) => a.status !== 'optimized' && !a.alreadyOptimal)
        .map((a) => a.id),
    [filteredAssets]
  );

  const filteredIds = useMemo(() => filteredAssets.map((a) => a.id), [filteredAssets]);
  const allFilteredSelected =
    filteredIds.length > 0 && filteredIds.every((id) => selectedIds.has(id));

  const selectedEligibleIds = useMemo(
    () =>
      filteredAssets
        .filter((a) => selectedIds.has(a.id) && !a.alreadyOptimal)
        .map((a) => a.id),
    [filteredAssets, selectedIds]
  );

  const renderRow = (asset: DiscoveredAsset) => {
    const isSelected = selectedIds.has(asset.id);
    const r = asset.result;
    const rawBytes = r?.originalBytes ?? asset.originalBytes;
    const isBloated = rawBytes !== undefined && rawBytes > targetMaxKB * 1024;

    return (
      <tr
        key={asset.id}
        className={`transition-colors hover:bg-slate-50/80 ${
          isSelected ? 'bg-emerald-50/40' : ''
        }`}
      >
        <td className="py-2 pl-4 pr-2 align-middle">
          <button
            type="button"
            aria-label={`Select ${asset.title}`}
            onClick={() => onToggleSelect(asset.id)}
            className="flex items-center justify-center text-slate-400 hover:text-slate-800"
          >
            {isSelected ? (
              <CheckSquare className="h-4 w-4 text-emerald-700" aria-hidden="true" />
            ) : (
              <Square className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
        </td>

        <td className="py-2 px-3 align-middle">
          <div className="flex items-center gap-3 min-w-[220px] max-w-[360px]">
            <AssetThumbnail
              src={getThumbUrl(asset)}
              alt={asset.alt || asset.title}
              className="h-10 w-10 rounded-md border border-slate-200 shrink-0"
            />
            <div className="min-w-0">
              <div className="font-medium text-slate-900 truncate">{asset.title}</div>
              <div className="flex items-center gap-1.5 text-[11px] text-slate-500 truncate">
                <span className="font-mono truncate max-w-[150px]">{asset.filename}</span>
                <span aria-hidden="true">·</span>
                <span className="capitalize">{asset.category}</span>
                {(r?.originalWidth || asset.sourceWidth) && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      {formatDimensions(
                        r?.originalWidth ?? asset.sourceWidth,
                        r?.originalHeight ?? asset.sourceHeight
                      )}
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>
        </td>

        <td className="py-2 px-3 text-right align-middle font-mono tabular-nums whitespace-nowrap">
          {rawBytes !== undefined ? (
            <div>
              <div className={isBloated && !r ? 'font-semibold text-amber-800' : 'text-slate-600'}>
                {formatBytes(rawBytes)}
              </div>
              <div className="text-[11px] text-slate-400 uppercase">
                {r?.originalFormat || asset.originalFormat || 'CDN'}
              </div>
            </div>
          ) : (
            <span className="text-slate-400">Unknown size</span>
          )}
        </td>

        <td className="py-2 px-3 text-right align-middle font-mono tabular-nums whitespace-nowrap">
          {r ? (
            <div>
              <div className="font-semibold text-slate-900">{formatBytes(r.optimizedBytes)}</div>
              <div className="text-[11px] text-emerald-700">
                -{r.savingsPercent}% · {r.extension.toUpperCase()} ·{' '}
                {formatDimensions(r.optimizedWidth, r.optimizedHeight)}
              </div>
            </div>
          ) : asset.alreadyOptimal ? (
            <span className="text-emerald-700 text-[11px] font-sans font-medium">
              {asset.optimalReason || 'Already Optimal'}
            </span>
          ) : (
            <span className="text-slate-400">—</span>
          )}
        </td>

        <td className="py-2 px-3 text-right align-middle font-mono tabular-nums whitespace-nowrap">
          {r ? (
            <div>
              <div className="text-slate-900">{r.psnrDb.toFixed(1)} dB</div>
              <div className="text-[11px] text-slate-500">
                Q{r.qualityUsed} · {r.fidelityLabel}
              </div>
            </div>
          ) : (
            <span className="text-slate-400">—</span>
          )}
        </td>

        <td className="py-2 px-3 align-middle whitespace-nowrap">
          {asset.status === 'processing' && (
            <span className="inline-flex items-center gap-1.5 text-slate-600">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-700" aria-hidden="true" />
              <span>Compressing</span>
            </span>
          )}
          {asset.status === 'optimized' && r && (
            <div className="space-y-0.5">
              <span
                className={`inline-flex items-center gap-1.5 ${
                  r.budgetOutcome === 'best-effort-floor' ? 'text-amber-700' : 'text-emerald-700'
                }`}
              >
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>
                  {r.budgetOutcome === 'in-target'
                    ? 'In Budget'
                    : r.budgetOutcome === 'under-budget-optimal'
                      ? 'Optimal'
                      : 'Quality Floor'}
                </span>
              </span>
              {asset.pushStatus === 'synced' && (
                <div className="text-[11px] font-medium text-emerald-700">Synced to Shopify</div>
              )}
              {asset.pushStatus === 'pushing' && (
                <div className="text-[11px] text-slate-500">Uploading...</div>
              )}
              {asset.pushStatus === 'error' && (
                <div
                  className="text-[11px] text-red-700 truncate max-w-[120px]"
                  title={asset.pushError}
                >
                  Sync error
                </div>
              )}
            </div>
          )}
          {asset.status === 'pending' && (
            <span className={asset.alreadyOptimal ? 'text-emerald-700 font-medium' : 'text-slate-500'}>
              {asset.alreadyOptimal
                ? 'Web-Optimal'
                : isBloated
                  ? `Needs Optimization`
                  : 'Queued'}
            </span>
          )}
          {asset.status === 'error' && (
            <span title={asset.error} className="inline-flex items-center gap-1 text-red-700">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate max-w-[120px]">{asset.error || 'Failed'}</span>
            </span>
          )}
        </td>

        <td className="py-2 pl-3 pr-4 text-right align-middle whitespace-nowrap">
          <div className="inline-flex items-center justify-end gap-1.5">
            {r && (
              <>
                <button
                  type="button"
                  onClick={() => onInspect(asset)}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors min-h-[32px]"
                >
                  <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Inspect</span>
                </button>
                {adminConnected && (
                  <button
                    type="button"
                    disabled={asset.pushStatus === 'pushing'}
                    onClick={() => onPushSingle(asset)}
                    className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50/70 px-2.5 py-1 text-xs font-medium text-emerald-800 hover:bg-emerald-100/70 disabled:opacity-40 transition-colors min-h-[32px]"
                    title="Upload directly to Shopify"
                  >
                    <UploadCloud className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{asset.pushStatus === 'synced' ? 'Re-push' : 'Push'}</span>
                  </button>
                )}
                <a
                  href={`/api/cache/${r.cacheId}/optimized?download=1`}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors min-h-[32px]"
                  title="Download optimized image"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              </>
            )}
            <button
              type="button"
              disabled={asset.status === 'processing'}
              onClick={() => onOptimizeSingle(asset)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:border-emerald-700 hover:text-emerald-700 disabled:opacity-40 transition-colors min-h-[32px]"
              title={r ? 'Re-optimize with current policy' : 'Optimize image'}
            >
              {r ? (
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <>
                  <Play className="h-3 w-3" aria-hidden="true" />
                  <span>Compress</span>
                </>
              )}
            </button>
          </div>
        </td>
      </tr>
    );
  };

  return (
    <section id="queue" className="rounded-xl border border-slate-200 bg-white overflow-hidden">
      {/* Toolbar */}
      <div className="border-b border-slate-200 p-4 sm:px-5 space-y-3">
        <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative w-full sm:w-60">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
                aria-hidden="true"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter product, group, filename..."
                aria-label="Filter assets"
                className="w-full rounded-lg border border-slate-200 bg-white pl-8.5 pr-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-emerald-700 focus:outline-none focus:ring-1 focus:ring-emerald-700 min-h-[36px]"
              />
            </div>

            <div className="inline-flex items-center gap-1 rounded-lg bg-slate-100 p-1">
              {(['all', 'product', 'collection', 'storefront'] as const).map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategoryFilter(cat)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium capitalize transition-colors whitespace-nowrap ${
                    categoryFilter === cat
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {cat === 'all' ? 'All' : cat}
                </button>
              ))}
            </div>

            <div className="inline-flex items-center gap-1 rounded-lg bg-slate-100 p-1">
              {(['all', 'pending', 'optimized', 'error'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium capitalize transition-colors whitespace-nowrap ${
                    statusFilter === st
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>

            <select
              aria-label="Sort assets"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as 'group' | 'size-desc')}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:border-emerald-700 focus:outline-none min-h-[36px]"
            >
              <option value="group">Organized Order</option>
              <option value="size-desc">Largest File First</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 cursor-pointer min-h-[36px] whitespace-nowrap">
              <input
                type="checkbox"
                checked={hideAlreadyOptimal}
                onChange={(e) => setHideAlreadyOptimal(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-emerald-700 focus:ring-emerald-700"
              />
              <span>Only &gt; {targetMaxKB} KB</span>
            </label>

            <div className="inline-flex items-center gap-1 rounded-lg bg-slate-100 p-1">
              <button
                type="button"
                aria-label="Grouped by product or collection"
                title="Grouped by Product / Collection"
                onClick={() => setViewMode('grouped')}
                className={`rounded-md p-1.5 transition-colors ${
                  viewMode === 'grouped'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                <Layers className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label="Flat table view"
                title="Flat Table"
                onClick={() => setViewMode('table')}
                className={`rounded-md p-1.5 transition-colors ${
                  viewMode === 'table'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                <List className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label="Grid view"
                title="Visual Grid"
                onClick={() => setViewMode('grid')}
                className={`rounded-md p-1.5 transition-colors ${
                  viewMode === 'grid'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                <LayoutGrid className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <button
              type="button"
              disabled={
                isBatchRunning ||
                (selectedEligibleIds.length === 0 && eligibleFilteredIds.length === 0)
              }
              onClick={() => {
                const target =
                  selectedEligibleIds.length > 0 ? selectedEligibleIds : eligibleFilteredIds;
                onOptimizeSelected(target);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-emerald-800 disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap shrink-0 min-h-[36px]"
            >
              {isBatchRunning ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  <span className="font-mono tabular-nums">
                    {batchProgress.done}/{batchProgress.total}
                  </span>
                </>
              ) : (
                <>
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>
                    {selectedEligibleIds.length > 0
                      ? `Optimize Selected (${selectedEligibleIds.length})`
                      : `Optimize Unoptimized (${eligibleFilteredIds.length})`}
                  </span>
                </>
              )}
            </button>
          </div>
        </div>

        {alreadyOptimalCount > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
            <span>
              <strong className="font-semibold text-slate-900 font-mono tabular-nums">
                {alreadyOptimalCount}
              </strong>{' '}
              already-optimized Shopify CDN {alreadyOptimalCount === 1 ? 'image' : 'images'} (≤{' '}
              {targetMaxKB} KB) {hideAlreadyOptimal ? 'hidden from optimization queue' : 'shown in queue'}.
            </span>
            <button
              type="button"
              onClick={() => setHideAlreadyOptimal((v) => !v)}
              className="font-medium text-emerald-700 hover:underline whitespace-nowrap"
            >
              {hideAlreadyOptimal ? 'Show optimal assets' : 'Hide optimal assets'}
            </button>
          </div>
        )}

        {isBatchRunning && batchProgress.total > 0 && (
          <div className="space-y-1">
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
              <div
                className="h-full bg-emerald-700 transition-transform duration-150 origin-left"
                style={{
                  transform: `scaleX(${Math.min(1, batchProgress.done / batchProgress.total)})`,
                }}
              />
            </div>
          </div>
        )}
      </div>

      {/* Loading Skeleton */}
      {isDiscovering && (
        <div className="divide-y divide-slate-100">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="flex items-center gap-4 px-5 py-3 animate-pulse">
              <div className="h-4 w-4 rounded bg-slate-200" />
              <div className="h-10 w-10 rounded-md bg-slate-200 shrink-0" />
              <div className="flex-1 space-y-2">
                <div className="h-3.5 w-48 rounded bg-slate-200" />
                <div className="h-3 w-32 rounded bg-slate-100" />
              </div>
              <div className="h-3.5 w-20 rounded bg-slate-200" />
              <div className="h-3.5 w-24 rounded bg-slate-200" />
            </div>
          ))}
        </div>
      )}

      {/* Empty State */}
      {!isDiscovering && assets.length === 0 && (
        <div className="px-6 py-16 text-center">
          <h3 className="font-display text-base font-semibold text-slate-900">
            No Shopify store media queued yet
          </h3>
          <p className="mx-auto mt-1.5 max-w-md text-sm text-slate-500 leading-relaxed">
            {adminConnected
              ? `Query your connected store's Products, Collections, and Content > Files via Shopify Admin GraphQL. Assets already ≤ ${targetMaxKB} KB are filtered out automatically.`
              : `Connect your Shopify store above to query products, collections, and Content > Files directly via Admin GraphQL API.`}
          </p>
          {adminConnected && (
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
              <button
                type="button"
                onClick={onQuickGraphqlFetch}
                className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 transition-colors min-h-[40px]"
              >
                Fetch Store Media via GraphQL
              </button>
            </div>
          )}
        </div>
      )}

      {/* Filtered Empty State */}
      {!isDiscovering && assets.length > 0 && filteredAssets.length === 0 && (
        <div className="px-6 py-12 text-center">
          <p className="text-sm font-medium text-slate-700">
            {hideAlreadyOptimal && alreadyOptimalCount === assets.length
              ? `All ${assets.length} discovered images are already web-optimal (≤ ${targetMaxKB} KB).`
              : 'No assets match the current filter.'}
          </p>
          <button
            type="button"
            onClick={() => {
              setSearchQuery('');
              setCategoryFilter('all');
              setStatusFilter('all');
              if (hideAlreadyOptimal && alreadyOptimalCount === assets.length) {
                setHideAlreadyOptimal(false);
              }
            }}
            className="mt-3 text-xs font-semibold text-emerald-700 hover:underline"
          >
            {hideAlreadyOptimal && alreadyOptimalCount === assets.length
              ? 'Show already-optimal assets'
              : 'Reset filters'}
          </button>
        </div>
      )}

      {/* Grouped or Flat Table View */}
      {!isDiscovering && filteredAssets.length > 0 && (viewMode === 'grouped' || viewMode === 'table') && (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-500">
                <th className="w-10 py-2.5 pl-4 pr-2">
                  <button
                    type="button"
                    aria-label={allFilteredSelected ? 'Deselect all' : 'Select all'}
                    onClick={() => {
                      if (allFilteredSelected) {
                        onClearSelection();
                      } else {
                        onSelectAllFiltered(filteredIds);
                      }
                    }}
                    className="flex items-center justify-center text-slate-500 hover:text-slate-900"
                  >
                    {allFilteredSelected ? (
                      <CheckSquare className="h-4 w-4 text-emerald-700" aria-hidden="true" />
                    ) : (
                      <Square className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>
                </th>
                <th className="py-2.5 px-3">Asset</th>
                <th className="py-2.5 px-3 text-right">Original</th>
                <th className="py-2.5 px-3 text-right">Optimized</th>
                <th className="py-2.5 px-3 text-right">Fidelity</th>
                <th className="py-2.5 px-3">State</th>
                <th className="py-2.5 pl-3 pr-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {viewMode === 'grouped' && sortBy === 'group'
                ? groupedAssets.map((grp) => (
                    <React.Fragment key={grp.key}>
                      <tr className="bg-slate-50/90 border-y border-slate-200/80">
                        <td colSpan={7} className="px-4 py-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="font-display text-xs font-semibold text-slate-900 truncate">
                                {grp.title}
                              </span>
                              <span className="font-mono text-[11px] text-slate-500 tabular-nums whitespace-nowrap">
                                {grp.items.length} {grp.items.length === 1 ? 'image' : 'images'}
                                {grp.totalRawBytes > 0 ? ` · ${formatBytes(grp.totalRawBytes)} raw` : ''}
                              </span>
                            </div>
                            {grp.unoptimizedIds.length > 0 && (
                              <button
                                type="button"
                                disabled={isBatchRunning}
                                onClick={() => onOptimizeSelected(grp.unoptimizedIds)}
                                className="text-[11px] font-semibold text-emerald-700 hover:text-emerald-800 hover:underline disabled:opacity-40 whitespace-nowrap"
                              >
                                Optimize group ({grp.unoptimizedIds.length})
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                      {grp.items.map((asset) => renderRow(asset))}
                    </React.Fragment>
                  ))
                : filteredAssets.map((asset) => renderRow(asset))}
            </tbody>
          </table>
        </div>
      )}

      {/* Grid View */}
      {!isDiscovering && filteredAssets.length > 0 && viewMode === 'grid' && (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4 p-4 sm:p-5">
          {filteredAssets.map((asset) => {
            const r = asset.result;
            const isSelected = selectedIds.has(asset.id);
            const rawBytes = r?.originalBytes ?? asset.originalBytes;
            return (
              <div
                key={asset.id}
                className={`rounded-lg border transition-colors overflow-hidden bg-white ${
                  isSelected ? 'border-emerald-700' : 'border-slate-200'
                }`}
              >
                <div className="relative aspect-[4/3] checkerboard-bg border-b border-slate-100">
                  <AssetThumbnail
                    src={getThumbUrl(asset)}
                    alt={asset.alt || asset.title}
                    className="h-full w-full object-contain"
                  />
                  <button
                    type="button"
                    aria-label={`Select ${asset.title}`}
                    onClick={() => onToggleSelect(asset.id)}
                    className="absolute top-2.5 left-2.5 rounded bg-white/95 p-1.5 border border-slate-200 text-slate-600 hover:text-slate-900"
                  >
                    {isSelected ? (
                      <CheckSquare className="h-4 w-4 text-emerald-700" aria-hidden="true" />
                    ) : (
                      <Square className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>
                </div>

                <div className="p-3.5 space-y-2.5">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900 truncate">{asset.title}</h3>
                    <div className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-500">
                      <span className="truncate">{asset.groupTitle || asset.category}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono shrink-0">{formatBytes(rawBytes)}</span>
                    </div>
                  </div>

                  {r ? (
                    <div className="flex items-center justify-between border-t border-slate-100 pt-2.5 font-mono text-xs tabular-nums">
                      <div>
                        <span className="text-slate-400 line-through mr-1.5">
                          {formatBytes(r.originalBytes)}
                        </span>
                        <span className="font-semibold text-emerald-700">
                          {formatBytes(r.optimizedBytes)}
                        </span>
                      </div>
                      <span className="text-slate-600">
                        {r.psnrDb.toFixed(1)} dB · -{r.savingsPercent}%
                      </span>
                    </div>
                  ) : (
                    <div className="border-t border-slate-100 pt-2.5 text-xs text-slate-500">
                      {asset.status === 'processing'
                        ? 'Compressing image...'
                        : asset.status === 'error'
                          ? asset.error || 'Compression error'
                          : asset.alreadyOptimal
                            ? asset.optimalReason || 'Already Web-Optimal'
                            : 'Needs Optimization'}
                    </div>
                  )}

                  <div className="flex items-center gap-2 pt-1">
                    {r ? (
                      <>
                        <button
                          type="button"
                          onClick={() => onInspect(asset)}
                          className="flex-1 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 min-h-[36px]"
                        >
                          Inspect Quality
                        </button>
                        <a
                          href={`/api/cache/${r.cacheId}/optimized?download=1`}
                          className="inline-flex items-center justify-center rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 min-h-[36px]"
                          title="Download"
                        >
                          <Download className="h-3.5 w-3.5" aria-hidden="true" />
                        </a>
                      </>
                    ) : (
                      <button
                        type="button"
                        disabled={asset.status === 'processing'}
                        onClick={() => onOptimizeSingle(asset)}
                        className="flex-1 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 min-h-[36px]"
                      >
                        {asset.status === 'processing' ? 'Compressing...' : 'Optimize'}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
