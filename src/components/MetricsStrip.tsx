import React from 'react';
import type { DiscoveredAsset } from '../types.ts';
import { formatBytes } from '../utils/format.ts';

interface MetricsStripProps {
  assets: DiscoveredAsset[];
  storeDomain: string | null;
  detectedLabel: string | null;
  targetMaxKB: number;
}

export const MetricsStrip: React.FC<MetricsStripProps> = ({
  assets,
  storeDomain,
  detectedLabel,
  targetMaxKB,
}) => {
  const optimizedAssets = assets.filter((a) => a.status === 'optimized' && a.result);
  const alreadyOptimalCount = assets.filter((a) => a.alreadyOptimal && a.status !== 'optimized').length;
  const needsOptCount = assets.filter((a) => !a.alreadyOptimal && a.status !== 'optimized').length;
  const optimizedCount = optimizedAssets.length;

  const originalTotalBytes = optimizedAssets.reduce((sum, a) => sum + (a.result?.originalBytes || 0), 0);
  const optimizedTotalBytes = optimizedAssets.reduce((sum, a) => sum + (a.result?.optimizedBytes || 0), 0);
  const bytesSaved = Math.max(0, originalTotalBytes - optimizedTotalBytes);
  const savingsPct =
    originalTotalBytes > 0 ? ((bytesSaved / originalTotalBytes) * 100).toFixed(1) : null;

  const avgPsnr =
    optimizedAssets.length > 0
      ? (
          optimizedAssets.reduce((sum, a) => sum + (a.result?.psnrDb || 0), 0) /
          optimizedAssets.length
        ).toFixed(1)
      : null;

  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 rounded-xl border border-slate-200 bg-white">
      <div className="p-4 sm:px-5">
        <div className="text-xs font-medium text-slate-500">
          Needs Optimization (&gt; {targetMaxKB} KB)
        </div>
        <div className="mt-1 flex items-baseline gap-2">
          <span className="font-mono text-xl font-semibold text-slate-900 tabular-nums">
            {assets.length > 0 ? needsOptCount : 0}
          </span>
          <span className="text-xs text-slate-500 truncate">
            {assets.length > 0
              ? `${alreadyOptimalCount} already optimal${detectedLabel || storeDomain ? ` · ${detectedLabel || storeDomain}` : ''}`
              : 'No store loaded'}
          </span>
        </div>
      </div>

      <div className="p-4 sm:px-5">
        <div className="text-xs font-medium text-slate-500">Processed Raw Weight</div>
        <div className="mt-1 flex items-baseline gap-2">
          <span className="font-mono text-xl font-semibold text-slate-900 tabular-nums">
            {optimizedCount > 0 ? formatBytes(originalTotalBytes) : '—'}
          </span>
          <span className="font-mono text-xs text-slate-500 tabular-nums">
            {optimizedCount > 0 ? `${optimizedCount} compressed` : 'Pending'}
          </span>
        </div>
      </div>

      <div className="p-4 sm:px-5">
        <div className="text-xs font-medium text-slate-500">Optimized Weight</div>
        <div className="mt-1 flex items-baseline gap-2">
          <span className="font-mono text-xl font-semibold text-emerald-700 tabular-nums">
            {optimizedCount > 0 ? formatBytes(optimizedTotalBytes) : '—'}
          </span>
          {avgPsnr && (
            <span className="font-mono text-xs text-slate-500 tabular-nums">
              {avgPsnr} dB avg
            </span>
          )}
        </div>
      </div>

      <div className="p-4 sm:px-5">
        <div className="text-xs font-medium text-slate-500">Net Bandwidth Saved</div>
        <div className="mt-1 flex items-baseline gap-2">
          <span className="font-mono text-xl font-semibold text-slate-900 tabular-nums">
            {savingsPct ? `${savingsPct}%` : '—'}
          </span>
          {bytesSaved > 0 && (
            <span className="font-mono text-xs text-emerald-700 tabular-nums">
              -{formatBytes(bytesSaved)}
            </span>
          )}
        </div>
      </div>
    </div>
  );
};
