import React, { useState } from 'react';
import {
  ArrowUpRight,
  CheckCircle2,
  AlertCircle,
  Loader2,
  UploadCloud,
  Store,
  Search,
  LogOut,
} from 'lucide-react';
import type {
  AdminProductSummary,
  DiscoveredAsset,
  ShopifyAdminStatus,
  ShopifyPushOptions,
  ShopifyTargetType,
} from '../types.ts';
import { formatBytes } from '../utils/format.ts';

interface ShopifyPushPanelProps {
  adminStatus: ShopifyAdminStatus;
  bearerToken: string | null;
  optimizedAssets: DiscoveredAsset[];
  selectedIds: Set<string>;
  pushOptions: ShopifyPushOptions;
  targetOverrides: Record<string, { targetType: ShopifyTargetType; productGid?: string; productTitle?: string }>;
  isPushingBatch: boolean;
  pushProgress: { done: number; total: number };
  onChangeOptions: (next: ShopifyPushOptions) => void;
  onSetTargetOverride: (
    assetId: string,
    override: { targetType: ShopifyTargetType; productGid?: string; productTitle?: string } | null
  ) => void;
  onConnectOAuth: (shopDomain: string) => Promise<void>;
  onDisconnect: () => Promise<void>;
  onPushSingle: (asset: DiscoveredAsset) => Promise<void>;
  onPushBatch: (assetIds: string[]) => Promise<void>;
  oauthError: string | null;
}

function describeDefaultTarget(asset: DiscoveredAsset): string {
  const b = asset.shopifyBinding;
  if (!b) return 'Shopify Content > Files';
  if (b.targetType === 'product_media') {
    const pos = b.position ? ` · Pos ${b.position}` : '';
    return `Product: ${b.productTitle || `#${b.productId || 'Matched'}`}${pos}`;
  }
  if (b.targetType === 'collection_image') {
    return `Collection: ${b.collectionTitle || `#${b.collectionId || 'Matched'}`}`;
  }
  return 'Shopify Content > Files';
}

export const ShopifyPushPanel: React.FC<ShopifyPushPanelProps> = ({
  adminStatus,
  bearerToken,
  optimizedAssets,
  selectedIds,
  pushOptions,
  targetOverrides,
  isPushingBatch,
  pushProgress,
  onChangeOptions,
  onSetTargetOverride,
  onConnectOAuth,
  onDisconnect,
  onPushSingle,
  onPushBatch,
  oauthError,
}) => {
  const [shopInput, setShopInput] = useState('');
  const [isConnecting, setIsConnecting] = useState(false);

  const [assigningAssetId, setAssigningAssetId] = useState<string | null>(null);
  const [productQuery, setProductQuery] = useState('');
  const [adminProducts, setAdminProducts] = useState<AdminProductSummary[]>([]);
  const [isLoadingProducts, setIsLoadingProducts] = useState(false);
  const [productsError, setProductsError] = useState<string | null>(null);

  const handleConnectSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!shopInput.trim() || isConnecting) return;
    setIsConnecting(true);
    try {
      await onConnectOAuth(shopInput.trim());
    } finally {
      setIsConnecting(false);
    }
  };

  const fetchAdminProducts = async (query: string) => {
    setIsLoadingProducts(true);
    setProductsError(null);
    try {
      const headers: Record<string, string> = {};
      if (bearerToken) {
        headers.Authorization = `Bearer ${bearerToken}`;
      }
      const res = await fetch(`/api/shopify/admin/products?q=${encodeURIComponent(query)}`, {
        headers,
      });
      const data = (await res.json()) as { products?: AdminProductSummary[]; error?: string };
      if (!res.ok) {
        throw new Error(data.error || 'Could not load Shopify products');
      }
      setAdminProducts(data.products || []);
    } catch (err) {
      setProductsError(err instanceof Error ? err.message : 'Failed to load products');
    } finally {
      setIsLoadingProducts(false);
    }
  };

  const openTargetPicker = (assetId: string) => {
    if (assigningAssetId === assetId) {
      setAssigningAssetId(null);
      return;
    }
    setAssigningAssetId(assetId);
    void fetchAdminProducts(productQuery);
  };

  const selectedOptimized = optimizedAssets.filter((a) => selectedIds.has(a.id));
  const batchTargetAssets = selectedOptimized.length > 0 ? selectedOptimized : optimizedAssets;
  const syncedCount = optimizedAssets.filter((a) => a.pushStatus === 'synced').length;

  return (
    <section id="pipeline" className="rounded-xl border border-slate-200 bg-white overflow-hidden">
      {/* Header & Connection Status */}
      <div className="border-b border-slate-200 p-5 flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h2 className="font-display text-base font-semibold text-slate-900">
            Shopify Upload & Replacement Pipeline
          </h2>
          <p className="mt-1 text-xs text-slate-500 max-w-2xl leading-relaxed">
            Stages compressed images directly to Shopify CDN and attaches them to the exact product gallery, variant, collection cover, or Shopify Files record before removing oversized originals.
          </p>
        </div>

        {adminStatus.connected ? (
          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <div className="text-right">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="font-mono">{adminStatus.shopDomain}</span>
              </div>
              <div className="text-[11px] text-slate-500">
                {adminStatus.authMode === 'oauth' ? 'OAuth Admin Session' : 'Server Admin Config'}
                <span aria-hidden="true"> · </span>
                <span>{syncedCount} synced</span>
              </div>
            </div>

            {adminStatus.authMode === 'oauth' && (
              <button
                type="button"
                onClick={() => void onDisconnect()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 min-h-[36px]"
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Disconnect</span>
              </button>
            )}
          </div>
        ) : (
          <form onSubmit={handleConnectSubmit} className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0">
            <div className="relative">
              <Store className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" aria-hidden="true" />
              <input
                type="text"
                value={shopInput}
                onChange={(e) => setShopInput(e.target.value)}
                placeholder="your-store.myshopify.com"
                aria-label="Shopify myshopify.com domain"
                className="w-full sm:w-56 rounded-lg border border-slate-200 bg-white pl-8.5 pr-3 py-1.5 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-emerald-700 focus:outline-none focus:ring-1 focus:ring-emerald-700 min-h-[38px]"
              />
            </div>
            <button
              type="submit"
              disabled={isConnecting || !shopInput.trim() || !adminStatus.oauthConfigured}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap min-h-[38px]"
            >
              {isConnecting ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  <span>Connecting...</span>
                </>
              ) : (
                <span>Connect Shopify Admin</span>
              )}
            </button>
          </form>
        )}
      </div>

      {/* Setup guidance when neither OAuth nor Server Secrets are configured */}
      {!adminStatus.connected && (
        <div className="border-b border-slate-200 bg-slate-50/70 px-5 py-3.5 text-xs text-slate-600 space-y-1">
          {oauthError && (
            <p className="text-red-700 font-medium pb-1">{oauthError}</p>
          )}
          {adminStatus.oauthConfigured ? (
            <p>
              Enter your store&apos;s <span className="font-mono text-slate-800">*.myshopify.com</span> domain above to authorize <span className="font-mono text-slate-800">write_products</span> and <span className="font-mono text-slate-800">write_files</span> via Shopify OAuth.
            </p>
          ) : (
            <p>
              To push optimized images directly into Shopify Admin, configure either{' '}
              <span className="font-mono text-slate-800">SHOPIFY_CLIENT_ID</span> &amp;{' '}
              <span className="font-mono text-slate-800">SHOPIFY_CLIENT_SECRET</span> (for 1-click OAuth) or{' '}
              <span className="font-mono text-slate-800">SHOPIFY_STORE_DOMAIN</span> &amp;{' '}
              <span className="font-mono text-slate-800">SHOPIFY_ADMIN_ACCESS_TOKEN</span> in Secrets.
            </p>
          )}
        </div>
      )}

      {/* Safety Options & Batch Push Bar */}
      <div className="border-b border-slate-200 px-5 py-3.5 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-700">
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={pushOptions.replaceOriginal}
              disabled={isPushingBatch}
              onChange={(e) =>
                onChangeOptions({ ...pushOptions, replaceOriginal: e.target.checked })
              }
              className="h-4 w-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-700"
            />
            <span>Remove oversized original after verified attachment</span>
          </label>

          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={pushOptions.preservePosition}
              disabled={isPushingBatch}
              onChange={(e) =>
                onChangeOptions({ ...pushOptions, preservePosition: e.target.checked })
              }
              className="h-4 w-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-700"
            />
            <span>Preserve gallery position &amp; variant links</span>
          </label>
        </div>

        <button
          type="button"
          disabled={!adminStatus.connected || batchTargetAssets.length === 0 || isPushingBatch}
          onClick={() => void onPushBatch(batchTargetAssets.map((a) => a.id))}
          className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-emerald-800 disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap shrink-0 min-h-[38px]"
        >
          {isPushingBatch ? (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              <span className="font-mono tabular-nums">
                Pushing {pushProgress.done}/{pushProgress.total}
              </span>
            </>
          ) : (
            <>
              <UploadCloud className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {selectedOptimized.length > 0
                  ? `Push Selected to Shopify (${selectedOptimized.length})`
                  : `Push All Optimized (${optimizedAssets.length})`}
              </span>
            </>
          )}
        </button>
      </div>

      {/* Optimized Assets Target Mapping Table */}
      {optimizedAssets.length === 0 ? (
        <div className="px-6 py-10 text-center text-xs text-slate-500">
          Compress one or more images in the Batch Queue above to map and push them to your Shopify products, collections, or Content &gt; Files.
        </div>
      ) : (
        <div className="divide-y divide-slate-100">
          {optimizedAssets.map((asset) => {
            const override = targetOverrides[asset.id];
            const effectiveLabel = override
              ? override.targetType === 'product_media'
                ? `Assigned Product: ${override.productTitle || override.productGid}`
                : 'Assigned: Shopify Content > Files'
              : describeDefaultTarget(asset);

            const isAssigning = assigningAssetId === asset.id;

            return (
              <div key={asset.id} className="px-5 py-3 space-y-3">
                <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-slate-900 truncate">
                        {asset.title}
                      </span>
                      <span className="font-mono text-[11px] text-emerald-700 tabular-nums shrink-0">
                        {formatBytes(asset.result?.optimizedBytes)} · {asset.result?.extension.toUpperCase()}
                      </span>
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500">
                      <span>{effectiveLabel}</span>
                      {asset.pushResult?.detail && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-emerald-700 font-medium">{asset.pushResult.detail}</span>
                        </>
                      )}
                      {asset.pushError && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-red-700">{asset.pushError}</span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {adminStatus.connected && (
                      <button
                        type="button"
                        onClick={() => openTargetPicker(asset.id)}
                        className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 min-h-[32px]"
                      >
                        {isAssigning ? 'Close Target' : 'Change Target'}
                      </button>
                    )}

                    {asset.pushResult?.newCdnUrl && (
                      <a
                        href={asset.pushResult.newCdnUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 min-h-[32px]"
                      >
                        <span>CDN</span>
                        <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                      </a>
                    )}

                    {asset.pushStatus === 'pushing' ? (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs text-slate-600">
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-700" aria-hidden="true" />
                        <span>Uploading...</span>
                      </span>
                    ) : asset.pushStatus === 'synced' ? (
                      <button
                        type="button"
                        disabled={!adminStatus.connected || isPushingBatch}
                        onClick={() => void onPushSingle(asset)}
                        className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50/70 px-2.5 py-1 text-xs font-medium text-emerald-800 hover:bg-emerald-100/70 min-h-[32px]"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Synced</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={!adminStatus.connected || isPushingBatch}
                        onClick={() => void onPushSingle(asset)}
                        className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed min-h-[32px]"
                      >
                        {asset.pushStatus === 'error' ? (
                          <AlertCircle className="h-3.5 w-3.5 text-red-300" aria-hidden="true" />
                        ) : (
                          <UploadCloud className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        <span>{asset.pushStatus === 'error' ? 'Retry Push' : 'Push to Shopify'}</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Inline Admin Product / Files Target Selector */}
                {isAssigning && adminStatus.connected && (
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 flex-1 min-w-[200px]">
                        <div className="relative flex-1 max-w-xs">
                          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" aria-hidden="true" />
                          <input
                            type="text"
                            value={productQuery}
                            onChange={(e) => setProductQuery(e.target.value)}
                            placeholder="Search Shopify Admin products..."
                            className="w-full rounded-md border border-slate-200 bg-white pl-8 pr-2.5 py-1 text-xs text-slate-900 focus:border-emerald-700 focus:outline-none"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => void fetchAdminProducts(productQuery)}
                          className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                        >
                          Search
                        </button>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            onSetTargetOverride(asset.id, { targetType: 'shopify_file' });
                            setAssigningAssetId(null);
                          }}
                          className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:border-emerald-700 hover:text-emerald-700"
                        >
                          Use Content &gt; Files
                        </button>
                        {override && (
                          <button
                            type="button"
                            onClick={() => {
                              onSetTargetOverride(asset.id, null);
                              setAssigningAssetId(null);
                            }}
                            className="text-xs text-slate-500 hover:text-slate-900 underline"
                          >
                            Reset Auto
                          </button>
                        )}
                      </div>
                    </div>

                    {productsError && <p className="text-xs text-red-700">{productsError}</p>}

                    {isLoadingProducts ? (
                      <p className="text-xs text-slate-500">Loading products from {adminStatus.shopDomain}...</p>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 max-h-48 overflow-y-auto">
                        {adminProducts.map((prod) => (
                          <button
                            key={prod.id}
                            type="button"
                            onClick={() => {
                              onSetTargetOverride(asset.id, {
                                targetType: 'product_media',
                                productGid: prod.id,
                                productTitle: prod.title,
                              });
                              setAssigningAssetId(null);
                            }}
                            className="flex items-center justify-between gap-2 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-left hover:border-emerald-700 transition-colors"
                          >
                            <span className="text-xs font-medium text-slate-800 truncate">{prod.title}</span>
                            <span className="font-mono text-[11px] text-slate-400 shrink-0 tabular-nums">
                              {prod.mediaCount} img
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
