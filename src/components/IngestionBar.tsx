import React, { useState, useRef, useEffect } from 'react';
import { Upload, Search, Loader2, Store, CheckCircle2, LogOut, RefreshCw } from 'lucide-react';
import type { AdminCollectionSummary, DiscoverScope, ShopifyAdminStatus } from '../types.ts';

export type IngestionMode = 'graphql' | 'upload';

interface IngestionBarProps {
  adminStatus: ShopifyAdminStatus;
  bearerToken: string | null;
  isDiscovering: boolean;
  targetMaxKB: number;
  onFetchGraphql: (params: {
    scope: DiscoverScope;
    collectionGid?: string;
    searchQuery?: string;
    limit: number;
  }) => Promise<void>;
  onConnectOAuth: (shopDomain: string) => Promise<void>;
  onDisconnect: () => Promise<void>;
  onUploadFiles: (files: FileList) => Promise<void>;
  oauthError: string | null;
  warnings: string[];
  errorMessage: string | null;
}

const SCOPE_OPTIONS: Array<{ value: DiscoverScope; label: string }> = [
  { value: 'all', label: 'All Store Media' },
  { value: 'products', label: 'Products' },
  { value: 'collections', label: 'Collections' },
  { value: 'storefront', label: 'Content > Files' },
];

export const IngestionBar: React.FC<IngestionBarProps> = ({
  adminStatus,
  bearerToken,
  isDiscovering,
  targetMaxKB,
  onFetchGraphql,
  onConnectOAuth,
  onDisconnect,
  onUploadFiles,
  oauthError,
  warnings,
  errorMessage,
}) => {
  const [mode, setMode] = useState<IngestionMode>('graphql');
  const [shopInput, setShopInput] = useState('');
  const [isConnecting, setIsConnecting] = useState(false);

  const [scope, setScope] = useState<DiscoverScope>('all');
  const [collectionGid, setCollectionGid] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState('');
  const [limit, setLimit] = useState(100);

  const [collections, setCollections] = useState<AdminCollectionSummary[]>([]);
  const [isLoadingCollections, setIsLoadingCollections] = useState(false);
  const [collectionsError, setCollectionsError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadCollections = async () => {
    if (!adminStatus.connected) return;
    setIsLoadingCollections(true);
    setCollectionsError(null);
    try {
      const headers: Record<string, string> = {};
      if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;
      const res = await fetch('/api/shopify/admin/collections', { headers });
      const data = (await res.json()) as { collections?: AdminCollectionSummary[]; error?: string };
      if (!res.ok) {
        throw new Error(data.error || 'Could not load Shopify collections');
      }
      setCollections(data.collections || []);
    } catch (err) {
      setCollectionsError(err instanceof Error ? err.message : 'Failed to load collections');
    } finally {
      setIsLoadingCollections(false);
    }
  };

  useEffect(() => {
    if (adminStatus.connected) {
      void loadCollections();
    } else {
      setCollections([]);
      setCollectionGid('');
    }
  }, [adminStatus.connected, bearerToken]);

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

  const handleGraphqlSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminStatus.connected || isDiscovering) return;
    void onFetchGraphql({
      scope,
      collectionGid: collectionGid || undefined,
      searchQuery: searchQuery.trim() || undefined,
      limit,
    });
  };

  return (
    <section id="fetcher" className="rounded-xl border border-slate-200 bg-white p-5 sm:p-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="font-display text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
            Fetch Shopify Store Media via GraphQL API
          </h1>
          <p className="mt-1 text-sm text-slate-600 max-w-2xl">
            Pull products, collections, and Content &gt; Files directly from your Shopify Admin GraphQL API. Assets already at or below{' '}
            <span className="font-mono text-xs text-slate-800">{targetMaxKB} KB</span> are filtered out automatically.
          </p>
        </div>

        <div className="inline-flex items-center gap-1 rounded-lg bg-slate-100 p-1 self-start sm:self-auto shrink-0">
          <button
            type="button"
            onClick={() => setMode('graphql')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors duration-150 whitespace-nowrap min-h-[36px] ${
              mode === 'graphql' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Store className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Shopify GraphQL API</span>
          </button>
          <button
            type="button"
            onClick={() => setMode('upload')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors duration-150 whitespace-nowrap min-h-[36px] ${
              mode === 'upload' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Upload Local</span>
          </button>
        </div>
      </div>

      {mode === 'graphql' && !adminStatus.connected && (
        <div className="mt-5 rounded-lg border border-slate-200 bg-slate-50/70 p-4 sm:p-5 space-y-3.5">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Connect your Shopify Store to query Admin GraphQL
              </h2>
              <p className="mt-0.5 text-xs text-slate-600 leading-relaxed">
                {adminStatus.oauthConfigured
                  ? 'Authorize your *.myshopify.com store via OAuth to fetch exact MediaImage sizes, variants, collections, and files.'
                  : 'Configure SHOPIFY_STORE_DOMAIN and SHOPIFY_ADMIN_ACCESS_TOKEN (or SHOPIFY_CLIENT_ID and SHOPIFY_CLIENT_SECRET for OAuth) in AI Studio Secrets.'}
              </p>
            </div>

            {adminStatus.oauthConfigured && (
              <form onSubmit={handleConnectSubmit} className="flex flex-col sm:flex-row gap-2 shrink-0">
                <input
                  type="text"
                  value={shopInput}
                  onChange={(e) => setShopInput(e.target.value)}
                  placeholder="your-store.myshopify.com"
                  aria-label="Shopify myshopify.com domain"
                  className="w-full sm:w-60 rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-emerald-700 focus:outline-none focus:ring-1 focus:ring-emerald-700 min-h-[40px]"
                />
                <button
                  type="submit"
                  disabled={isConnecting || !shopInput.trim()}
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap min-h-[40px]"
                >
                  {isConnecting ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      <span>Connecting...</span>
                    </>
                  ) : (
                    <span>Connect Shopify Store</span>
                  )}
                </button>
              </form>
            )}
          </div>

          {oauthError && (
            <div role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
              {oauthError}
            </div>
          )}
        </div>
      )}

      {mode === 'graphql' && adminStatus.connected && (
        <form onSubmit={handleGraphqlSubmit} className="mt-5 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50/70 px-3.5 py-2.5">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0" aria-hidden="true" />
              <span className="font-mono font-semibold text-slate-900">{adminStatus.shopDomain}</span>
              <span className="text-slate-400" aria-hidden="true">·</span>
              <span className="text-slate-600">
                {adminStatus.authMode === 'oauth' ? 'OAuth Admin GraphQL' : 'Server Admin GraphQL'}
              </span>
            </div>

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => void loadCollections()}
                disabled={isLoadingCollections}
                className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900"
              >
                <RefreshCw className={`h-3 w-3 ${isLoadingCollections ? 'animate-spin' : ''}`} aria-hidden="true" />
                <span>Refresh Collections</span>
              </button>
              {adminStatus.authMode === 'oauth' && (
                <button
                  type="button"
                  onClick={() => void onDisconnect()}
                  className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-red-700"
                >
                  <LogOut className="h-3 w-3" aria-hidden="true" />
                  <span>Disconnect</span>
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-12">
            <div className="lg:col-span-4">
              <label className="block text-[11px] font-medium text-slate-500 mb-1">
                Collection Filter {collections.length > 0 ? `(${collections.length})` : ''}
              </label>
              <select
                aria-label="Filter by Shopify collection"
                value={collectionGid}
                onChange={(e) => setCollectionGid(e.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 focus:border-emerald-700 focus:outline-none focus:ring-1 focus:ring-emerald-700 min-h-[42px]"
              >
                <option value="">
                  {isLoadingCollections && collections.length === 0
                    ? 'Loading all collections...'
                    : 'All Collections & Store Scope'}
                </option>
                {collections.map((col) => (
                  <option key={col.id} value={col.id}>
                    {col.title} ({col.productsCount} products)
                  </option>
                ))}
              </select>
            </div>

            <div className="lg:col-span-4">
              <label className="block text-[11px] font-medium text-slate-500 mb-1">
                GraphQL Search Query (Optional)
              </label>
              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Product title, tag, or filename..."
                  aria-label="GraphQL query filter"
                  className="w-full rounded-lg border border-slate-200 bg-white pl-8.5 pr-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-emerald-700 focus:outline-none focus:ring-1 focus:ring-emerald-700 min-h-[42px]"
                />
              </div>
            </div>

            <div className="lg:col-span-2">
              <label className="block text-[11px] font-medium text-slate-500 mb-1">
                Max Assets
              </label>
              <select
                aria-label="Maximum images to fetch"
                value={limit}
                onChange={(e) => setLimit(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs tabular-nums text-slate-700 focus:border-emerald-700 focus:outline-none focus:ring-1 focus:ring-emerald-700 min-h-[42px]"
              >
                <option value={50}>Up to 50</option>
                <option value={100}>Up to 100</option>
                <option value={250}>Up to 250</option>
                <option value={500}>Up to 500</option>
              </select>
            </div>

            <div className="lg:col-span-2 flex items-end">
              <button
                type="submit"
                disabled={isDiscovering}
                className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap min-h-[42px]"
              >
                {isDiscovering ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    <span>Querying...</span>
                  </>
                ) : (
                  <span>Fetch Store Media</span>
                )}
              </button>
            </div>
          </div>

          {!collectionGid && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
              <div className="inline-flex items-center gap-1 rounded-lg bg-slate-100 p-1">
                {SCOPE_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    disabled={isDiscovering}
                    onClick={() => setScope(opt.value)}
                    className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                      scope === opt.value
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <span className="text-[11px] text-slate-500">
                Reads exact <span className="font-mono">MediaImage.originalSource.fileSize</span> directly from Shopify Admin.
              </span>
            </div>
          )}
        </form>
      )}

      {mode === 'upload' && (
        <div className="mt-5">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                void onUploadFiles(e.target.files);
                e.target.value = '';
              }
            }}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="w-full rounded-lg border border-dashed border-slate-300 bg-slate-50/70 px-6 py-7 text-center transition-colors hover:border-emerald-700 hover:bg-emerald-50/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700"
          >
            <Upload className="mx-auto h-6 w-6 text-slate-400" aria-hidden="true" />
            <p className="mt-2 text-sm font-medium text-slate-800">
              Select high-resolution product images from your device
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Supports JPEG, PNG, WebP, AVIF, TIFF up to 25 MB each
            </p>
          </button>
        </div>
      )}

      {(errorMessage || collectionsError) && (
        <div role="alert" className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800">
          {errorMessage || collectionsError}
        </div>
      )}

      {warnings.length > 0 && (
        <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900 space-y-1">
          {warnings.map((w, i) => (
            <p key={i}>{w}</p>
          ))}
        </div>
      )}
    </section>
  );
};
