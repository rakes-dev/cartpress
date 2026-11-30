import React, { useState } from 'react';
import {
  Download,
  Monitor,
  Tablet,
  Smartphone,
  Copy,
  Check,
  MoveHorizontal,
  X,
} from 'lucide-react';
import type { DiscoveredAsset } from '../types.ts';
import { buildShopifyCdnResizedUrl, estimateLoadTimeMs, formatBytes, formatDimensions } from '../utils/format.ts';

export type InspectorTab = 'compare' | 'devices' | 'snippets';

interface FidelityInspectorProps {
  asset: DiscoveredAsset | null;
  initialTab?: InspectorTab;
  onClose?: () => void;
}

export const FidelityInspector: React.FC<FidelityInspectorProps> = ({
  asset,
  initialTab = 'compare',
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<InspectorTab>(initialTab);
  const [splitPct, setSplitPct] = useState(50);
  const [zoom, setZoom] = useState<'fit' | '100' | '200'>('fit');
  const [device, setDevice] = useState<'desktop' | 'tablet' | 'mobile'>('desktop');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  React.useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab, asset?.id]);

  if (!asset || !asset.result) {
    return (
      <section
        id="inspector"
        className="rounded-xl border border-slate-200 bg-white p-8 text-center"
      >
        <h2 className="font-display text-base font-semibold text-slate-900">
          Fidelity Inspector & Responsive Preview
        </h2>
        <p className="mx-auto mt-1.5 max-w-lg text-sm text-slate-500">
          Optimize any discovered Shopify image and click <span className="font-medium text-slate-700">Inspect</span> to compare original vs compressed pixels side-by-side, verify multi-device rendering, and copy responsive <span className="font-mono text-xs">&lt;picture&gt;</span> tags.
        </p>
      </section>
    );
  }

  const r = asset.result;
  const originalUrl = `/api/cache/${r.cacheId}/original`;
  const optimizedUrl = `/api/cache/${r.cacheId}/optimized`;

  const baseName = asset.filename.replace(/\.[^.]+$/, '');
  const variantWidths = r.responsiveVariants?.map((v) => v.width) ?? [480, 960, 1600];
  const srcsetLocal = [
    ...variantWidths.map((w) => `responsive-variants/${baseName}-${w}w.${r.extension} ${w}w`),
    `optimized-images/${baseName}.${r.extension} ${r.optimizedWidth}w`,
  ].join(', ');

  const pictureHtmlSnippet = `<picture>
  <source
    type="${r.mimeType}"
    srcset="${srcsetLocal}"
    sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 800px"
  />
  <img
    src="optimized-images/${baseName}.${r.extension}"
    alt="${asset.alt.replace(/"/g, '&quot;')}"
    width="${r.optimizedWidth}"
    height="${r.optimizedHeight}"
    loading="lazy"
    decoding="async"
  />
</picture>`;

  const shopifyCdnSnippet = asset.canonicalUrl.startsWith('http')
    ? `<img
  src="${buildShopifyCdnResizedUrl(asset.canonicalUrl, r.optimizedWidth)}"
  srcset="
    ${buildShopifyCdnResizedUrl(asset.canonicalUrl, 480)} 480w,
    ${buildShopifyCdnResizedUrl(asset.canonicalUrl, 960)} 960w,
    ${buildShopifyCdnResizedUrl(asset.canonicalUrl, r.optimizedWidth)} ${r.optimizedWidth}w
  "
  sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 800px"
  alt="${asset.alt.replace(/"/g, '&quot;')}"
  width="${r.optimizedWidth}"
  height="${r.optimizedHeight}"
  loading="lazy"
  decoding="async"
/>`
    : pictureHtmlSnippet;

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // Clipboard fallback ignored cleanly
    }
  };

  const deviceFrameWidth =
    device === 'desktop' ? 'max-w-[780px]' : device === 'tablet' ? 'max-w-[480px]' : 'max-w-[320px]';
  const renderedTargetCssWidth = device === 'desktop' ? 720 : device === 'tablet' ? 440 : 300;
  const effectiveDensity = (r.optimizedWidth / renderedTargetCssWidth).toFixed(2);

  return (
    <section id="inspector" className="rounded-xl border border-slate-200 bg-white overflow-hidden">
      {/* Header */}
      <div className="flex flex-col gap-3 border-b border-slate-200 p-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="font-display text-base font-semibold text-slate-900 truncate">
              {asset.title}
            </h2>
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-xs text-slate-500 tabular-nums">
            <span>
              {formatBytes(r.originalBytes)} ({r.originalFormat.toUpperCase()} {formatDimensions(r.originalWidth, r.originalHeight)})
            </span>
            <span aria-hidden="true">→</span>
            <span className="font-semibold text-emerald-700">
              {formatBytes(r.optimizedBytes)} ({r.extension.toUpperCase()} {formatDimensions(r.optimizedWidth, r.optimizedHeight)})
            </span>
            <span aria-hidden="true">·</span>
            <span>{r.psnrDb.toFixed(1)} dB ({r.fidelityLabel})</span>
            <span aria-hidden="true">·</span>
            <span>Q{r.qualityUsed}</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="inline-flex items-center gap-1 rounded-lg bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => setActiveTab('compare')}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                activeTab === 'compare' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Split Compare
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('devices')}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                activeTab === 'devices' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Device Preview
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('snippets')}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                activeTab === 'snippets' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              CDN Snippets
            </button>
          </div>

          <a
            href={`/api/cache/${r.cacheId}/optimized?download=1`}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 transition-colors min-h-[36px] whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Download .{r.extension}</span>
          </a>

          {onClose && (
            <button
              type="button"
              aria-label="Close inspector"
              onClick={onClose}
              className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-50"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Tab 1: Split Curtain Comparison */}
      {activeTab === 'compare' && (
        <div className="p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-4 text-xs text-slate-600">
              <span>
                Left: <strong className="font-semibold text-slate-900">Original</strong> ({formatBytes(r.originalBytes)})
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Right: <strong className="font-semibold text-emerald-700">Optimized</strong> ({formatBytes(r.optimizedBytes)})
              </span>
            </div>

            <div className="flex items-center gap-3">
              <div className="inline-flex items-center gap-1 rounded-lg bg-slate-100 p-1">
                {(['fit', '100', '200'] as const).map((z) => (
                  <button
                    key={z}
                    type="button"
                    onClick={() => setZoom(z)}
                    className={`rounded-md px-2.5 py-1 text-xs font-mono font-medium transition-colors ${
                      zoom === z ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {z === 'fit' ? 'Fit' : `${z}%`}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="relative mx-auto w-full max-w-[920px] overflow-auto rounded-lg border border-slate-200 checkerboard-bg">
            <div
              className="relative mx-auto select-none"
              style={{
                width: zoom === 'fit' ? '100%' : zoom === '100' ? `${Math.min(1600, r.optimizedWidth)}px` : `${Math.min(2400, r.optimizedWidth * 2)}px`,
                minHeight: '360px',
                maxHeight: zoom === 'fit' ? '520px' : 'none',
              }}
            >
              {/* Optimized (Right / Base) */}
              <img
                src={optimizedUrl}
                alt={`Optimized ${asset.title}`}
                className="block w-full h-full object-contain mx-auto max-h-[520px]"
                style={zoom !== 'fit' ? { maxHeight: 'none' } : undefined}
              />

              {/* Original (Left / Clipped) */}
              <div
                className="absolute inset-0 overflow-hidden"
                style={{ clipPath: `inset(0 ${100 - splitPct}% 0 0)` }}
              >
                <img
                  src={originalUrl}
                  alt={`Original ${asset.title}`}
                  className="block w-full h-full object-contain mx-auto max-h-[520px]"
                  style={zoom !== 'fit' ? { maxHeight: 'none' } : undefined}
                />
              </div>

              {/* Divider Line */}
              <div
                className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-emerald-600 shadow-sm"
                style={{ left: `${splitPct}%` }}
              >
                <div className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 flex h-8 w-8 items-center justify-center rounded-full border border-emerald-700 bg-white text-emerald-700 shadow-md">
                  <MoveHorizontal className="h-4 w-4" aria-hidden="true" />
                </div>
              </div>

              {/* Full-area range input for smooth keyboard & pointer dragging */}
              <input
                type="range"
                min={0}
                max={100}
                value={splitPct}
                aria-label="Before and after split comparison slider"
                onChange={(e) => setSplitPct(Number(e.target.value))}
                className="absolute inset-0 h-full w-full cursor-ew-resize opacity-0"
              />
            </div>
          </div>
        </div>
      )}

      {/* Tab 2: Multi-Device Viewport Preview */}
      {activeTab === 'devices' && (
        <div className="p-4 sm:p-5 space-y-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="inline-flex items-center gap-1 rounded-lg bg-slate-100 p-1 self-start">
              <button
                type="button"
                onClick={() => setDevice('desktop')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  device === 'desktop' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Monitor className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Desktop (1440px)</span>
              </button>
              <button
                type="button"
                onClick={() => setDevice('tablet')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  device === 'tablet' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Tablet className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Tablet (768px)</span>
              </button>
              <button
                type="button"
                onClick={() => setDevice('mobile')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  device === 'mobile' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Smartphone className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Mobile (390px)</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs text-slate-600 tabular-nums">
              <span>Pixel Density: <strong className="text-slate-900">{effectiveDensity}x</strong></span>
              <span aria-hidden="true">·</span>
              <span>4G Transfer: <strong className="text-emerald-700">{estimateLoadTimeMs(r.optimizedBytes, 12)}</strong></span>
              <span aria-hidden="true">·</span>
              <span>Slow 3G: <strong className="text-slate-900">{estimateLoadTimeMs(r.optimizedBytes, 1.5)}</strong></span>
              <span aria-hidden="true">·</span>
              <span className="text-slate-400">vs {estimateLoadTimeMs(r.originalBytes, 1.5)} original</span>
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 sm:p-6">
            <div className={`mx-auto ${deviceFrameWidth} rounded-xl border border-slate-200 bg-white overflow-hidden shadow-xs transition-all duration-200`}>
              <div className="aspect-[4/3] checkerboard-bg border-b border-slate-100">
                <img
                  src={optimizedUrl}
                  alt={asset.alt || asset.title}
                  className="h-full w-full object-contain"
                />
              </div>
              <div className="p-4 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-slate-900 truncate">{asset.title}</div>
                  <div className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
                    Served at {formatBytes(r.optimizedBytes)} · {r.extension.toUpperCase()}
                  </div>
                </div>
                <span className="text-xs font-medium text-emerald-700 whitespace-nowrap">
                  {Number(effectiveDensity) >= 1.5 ? 'Retina Crisp' : 'Native 1x'}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Tab 3: Responsive HTML & Shopify CDN Snippets */}
      {activeTab === 'snippets' && (
        <div id="snippets" className="p-4 sm:p-5 grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-slate-900">
                Self-Hosted Responsive &lt;picture&gt; (Included in ZIP)
              </h3>
              <button
                type="button"
                onClick={() => void copyText('picture', pictureHtmlSnippet)}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                {copiedKey === 'picture' ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Copy HTML</span>
                  </>
                )}
              </button>
            </div>
            <pre className="overflow-x-auto rounded-lg border border-slate-200 bg-slate-950 p-3.5 font-mono text-[11px] leading-relaxed text-slate-100">
              <code>{pictureHtmlSnippet}</code>
            </pre>
          </div>

          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-slate-900">
                Shopify CDN Srcset URLs (Multi-Device Widths)
              </h3>
              <button
                type="button"
                onClick={() => void copyText('cdn', shopifyCdnSnippet)}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                {copiedKey === 'cdn' ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Copy CDN Tag</span>
                  </>
                )}
              </button>
            </div>
            <pre className="overflow-x-auto rounded-lg border border-slate-200 bg-slate-950 p-3.5 font-mono text-[11px] leading-relaxed text-slate-100">
              <code>{shopifyCdnSnippet}</code>
            </pre>
          </div>
        </div>
      )}
    </section>
  );
};
