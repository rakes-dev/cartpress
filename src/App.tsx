import { useState, useRef, useMemo, useEffect, useCallback } from 'react';
import type {
  DiscoveredAsset,
  DiscoverResponse,
  DiscoverScope,
  OptimizationPolicy,
  OptimizedResult,
  ShopifyAdminStatus,
  ShopifyPushOptions,
  ShopifyPushResult,
  ShopifyTargetType,
} from './types.ts';
import { Header, type WorkspaceSection } from './components/Header.tsx';
import { PolicySidebar } from './components/PolicySidebar.tsx';
import { IngestionBar } from './components/IngestionBar.tsx';
import { MetricsStrip } from './components/MetricsStrip.tsx';
import { AssetQueue } from './components/AssetQueue.tsx';
import { ShopifyPushPanel } from './components/ShopifyPushPanel.tsx';
import { FidelityInspector, type InspectorTab } from './components/FidelityInspector.tsx';

const INITIAL_POLICY: OptimizationPolicy = {
  targetMinKB: 150,
  targetMaxKB: 200,
  format: 'webp',
  maxDimension: 1600,
  minQuality: 74,
  neverBloat: true,
  stripMetadata: true,
  generateResponsiveWidths: true,
};

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(`Failed to read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

export default function App() {
  const [activeSection, setActiveSection] = useState<WorkspaceSection>('fetcher');
  const [policy, setPolicy] = useState<OptimizationPolicy>(INITIAL_POLICY);
  const [assets, setAssets] = useState<DiscoveredAsset[]>([]);
  const [storeDomain, setStoreDomain] = useState<string | null>(null);
  const [detectedLabel, setDetectedLabel] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [inspectedAssetId, setInspectedAssetId] = useState<string | null>(null);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('compare');

  const [isDiscovering, setIsDiscovering] = useState(false);
  const [isBatchRunning, setIsBatchRunning] = useState(false);
  const [batchProgress, setBatchProgress] = useState({ done: 0, total: 0 });
  const [isExporting, setIsExporting] = useState(false);

  const [bearerToken, setBearerToken] = useState<string | null>(null);
  const [adminStatus, setAdminStatus] = useState<ShopifyAdminStatus>({
    connected: false,
    shopDomain: null,
    authMode: null,
    oauthConfigured: false,
    scopes: [],
  });
  const [oauthError, setOauthError] = useState<string | null>(null);
  const [pushOptions, setPushOptions] = useState<ShopifyPushOptions>({
    replaceOriginal: true,
    preservePosition: true,
  });
  const [targetOverrides, setTargetOverrides] = useState<
    Record<string, { targetType: ShopifyTargetType; productGid?: string; productTitle?: string }>
  >({});
  const [isPushingBatch, setIsPushingBatch] = useState(false);
  const [pushProgress, setPushProgress] = useState({ done: 0, total: 0 });

  const oauthPopupRef = useRef<Window | null>(null);
  const activeOptimizations = useRef(new Set<string>());
  const uploadedPayloadsRef = useRef<Map<string, string>>(new Map());
  const syncedUrlsRef = useRef<Set<string>>(new Set());

  const refreshAdminStatus = useCallback(async (token: string | null) => {
    try {
      const headers: Record<string, string> = {};
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch('/api/shopify/admin/status', { headers });
      if (res.ok) {
        const data = (await res.json()) as ShopifyAdminStatus;
        setAdminStatus(data);
      }
    } catch {
      // Ignore transient status check failures
    }
  }, []);

  useEffect(() => {
    void refreshAdminStatus(bearerToken);
  }, [bearerToken, refreshAdminStatus]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || !oauthPopupRef.current || event.source !== oauthPopupRef.current) return;

      if (event.data?.type === 'SHOPIFY_OAUTH_SUCCESS' && typeof event.data.bearerToken === 'string') {
        setOauthError(null);
        setBearerToken(event.data.bearerToken);
      } else if (event.data?.type === 'SHOPIFY_OAUTH_ERROR') {
        setOauthError(typeof event.data.error === 'string' ? event.data.error : 'OAuth connection failed');
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, []);

  const optimizedAssets = useMemo(
    () => assets.filter((a) => a.status === 'optimized' && a.result),
    [assets]
  );
  const exportableAssets = selectedIds.size
    ? optimizedAssets.filter((asset) => selectedIds.has(asset.id))
    : optimizedAssets;
  const pendingAssets = useMemo(
    () => assets.filter((a) => !a.alreadyOptimal && (a.status === 'pending' || a.status === 'error')),
    [assets]
  );

  const inspectedAsset = useMemo(
    () => assets.find((a) => a.id === inspectedAssetId) ?? optimizedAssets[0] ?? null,
    [assets, inspectedAssetId, optimizedAssets]
  );

  const handlePolicyChange = (nextPolicy: OptimizationPolicy) => {
    setPolicy(nextPolicy);
    const maxBytes = nextPolicy.targetMaxKB * 1024;
    setAssets((prev) =>
      prev.map((a) => {
        if (a.status === 'optimized') return a;
        if (syncedUrlsRef.current.has(a.canonicalUrl.split('?')[0].toLowerCase())) {
          return { ...a, alreadyOptimal: true, optimalReason: 'Already synced to Shopify' };
        }
        if (a.originalBytes !== undefined && a.originalBytes > 0) {
          const isPngOrGif = a.originalFormat === 'png' || a.originalFormat === 'gif';
          const optimal =
            a.originalBytes <= maxBytes &&
            (!isPngOrGif || a.originalBytes <= Math.round(nextPolicy.targetMaxKB * 0.7) * 1024);
          return {
            ...a,
            alreadyOptimal: optimal,
            optimalReason: optimal
              ? `Already ${(a.originalBytes / 1024).toFixed(0)} KB (≤ ${nextPolicy.targetMaxKB} KB)`
              : undefined,
          };
        }
        return a;
      })
    );
  };

  const handleNavigate = (section: WorkspaceSection) => {
    setActiveSection(section);
    if (section === 'inspector') {
      setInspectorTab('compare');
    }
    const el = document.getElementById(section);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const markPreviouslySynced = (incoming: DiscoveredAsset[]): DiscoveredAsset[] =>
    incoming.map((a) => {
      const key = a.canonicalUrl.split('?')[0].toLowerCase();
      if (syncedUrlsRef.current.has(key)) {
        return {
          ...a,
          alreadyOptimal: true,
          optimalReason: 'Already synced in session',
        };
      }
      return a;
    });

  const handleFetchGraphql = async (params: {
    scope: DiscoverScope;
    collectionGid?: string;
    searchQuery?: string;
    limit: number;
  }) => {
    setIsDiscovering(true);
    setErrorMessage(null);
    setWarnings([]);
    setSelectedIds(new Set());
    setInspectedAssetId(null);

    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;

      const response = await fetch('/api/shopify/admin/fetch', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          scope: params.scope,
          collectionGid: params.collectionGid,
          searchQuery: params.searchQuery,
          limit: params.limit,
          maxKBThreshold: policy.targetMaxKB,
        }),
      });

      const data = (await response.json()) as DiscoverResponse & { error?: string };
      if (!response.ok) {
        throw new Error(data.error || 'Failed to fetch media from Shopify GraphQL API');
      }

      setStoreDomain(data.storeDomain);
      setDetectedLabel(data.detectedLabel || data.storeDomain);
      setAssets(markPreviouslySynced(data.assets));
      setWarnings(data.warnings || []);
      if (data.assets.length === 0) {
        setErrorMessage(
          `No images matched this GraphQL query on ${data.storeDomain}. Try clearing the search filter or expanding the scope.`
        );
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to fetch store media');
    } finally {
      setIsDiscovering(false);
    }
  };

  const handleUploadFiles = async (files: FileList) => {
    setErrorMessage(null);
    setWarnings([]);
    const nextAssets: DiscoveredAsset[] = [];
    const skipped: string[] = [];

    for (const file of Array.from(files).slice(0, 50)) {
      if (!file.type.startsWith('image/') || file.size === 0 || file.size > 25 * 1024 * 1024) {
        skipped.push(file.name);
        continue;
      }
      let dataUrl: string;
      try {
        dataUrl = await readFileAsDataUrl(file);
      } catch {
        skipped.push(file.name);
        continue;
      }
      const id = `up_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      uploadedPayloadsRef.current.set(id, dataUrl);

      nextAssets.push({
        id,
        sourceUrl: dataUrl,
        canonicalUrl: dataUrl,
        filename: file.name,
        title: file.name.replace(/\.[^.]+$/, ''),
        alt: file.name,
        category: 'upload',
        groupKey: 'upload:local',
        groupTitle: 'Local Uploads',
        originalBytes: file.size,
        originalFormat: file.type.replace('image/', ''),
        alreadyOptimal: false,
        status: 'pending',
      });
    }

    const extra = Math.max(0, files.length - 50);
    setWarnings([
      ...skipped.map((name) => `Skipped ${name}. Choose a readable image up to 25 MiB.`),
      ...(extra ? [`Skipped ${extra} additional files. Add up to 50 images at a time.`] : []),
    ]);
    if (nextAssets.length > 0) {
      setStoreDomain((prev) => prev || 'Local Uploads');
      setDetectedLabel((prev) => prev || 'Local Uploads');
      setAssets((prev) => [...nextAssets, ...prev]);
    }
  };

  const optimizeOneAsset = async (asset: DiscoveredAsset): Promise<void> => {
    if (activeOptimizations.current.has(asset.id)) return;
    activeOptimizations.current.add(asset.id);
    setAssets((prev) =>
      prev.map((a) => (a.id === asset.id ? { ...a, status: 'processing', error: undefined } : a))
    );

    try {
      const uploadedData = uploadedPayloadsRef.current.get(asset.id);
      const endpoint = uploadedData ? '/api/optimize-upload' : '/api/optimize';
      const payload = uploadedData
        ? { dataBase64: uploadedData, filename: asset.filename, policy }
        : {
            canonicalUrl: asset.canonicalUrl,
            sourceUrl: asset.sourceUrl,
            filename: asset.filename,
            policy,
          };

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = (await res.json().catch(() => null)) as (OptimizedResult & { error?: string }) | null;
      if (!res.ok || !data) {
        throw new Error(data?.error || `Optimization failed (HTTP ${res.status})`);
      }

      setAssets((prev) =>
        prev.map((a) =>
          a.id === asset.id
            ? {
                ...a,
                status: 'optimized',
                sourceWidth: data.originalWidth,
                sourceHeight: data.originalHeight,
                originalBytes: data.originalBytes,
                originalFormat: data.originalFormat,
                result: data,
              }
            : a
        )
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Optimization error';
      setAssets((prev) =>
        prev.map((a) => (a.id === asset.id ? { ...a, status: 'error', error: msg } : a))
      );
    } finally {
      activeOptimizations.current.delete(asset.id);
    }
  };

  const handleBatchOptimize = async (ids: string[]) => {
    const queue = assets.filter((a) => ids.includes(a.id));
    if (queue.length === 0 || isBatchRunning) return;

    setIsBatchRunning(true);
    setBatchProgress({ done: 0, total: queue.length });

    const concurrency = 3;
    let cursor = 0;

    const worker = async () => {
      while (cursor < queue.length) {
        const index = cursor;
        cursor += 1;
        const item = queue[index];
        await optimizeOneAsset(item);
        setBatchProgress((prev) => ({ ...prev, done: prev.done + 1 }));
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(concurrency, queue.length) }, () => worker())
    );

    setIsBatchRunning(false);
  };

  const handleExportZip = async () => {
    if (exportableAssets.length === 0 || isExporting) return;

    setIsExporting(true);
    setErrorMessage(null);
    try {
      const response = await fetch('/api/export-zip', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: exportableAssets.map((a) => ({
            cacheId: a.result!.cacheId,
            title: a.title,
            sourceUrl: a.canonicalUrl.startsWith('http') ? a.canonicalUrl : a.filename,
          })),
        }),
      });

      if (!response.ok) {
        const errData = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || 'Failed to build ZIP archive');
      }

      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `cartpress-${(storeDomain || 'assets').replace(/[^a-z0-9.-]/gi, '_')}.zip`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'ZIP export failed');
    } finally {
      setIsExporting(false);
    }
  };

  const handlePrimaryHeaderAction = () => {
    if (exportableAssets.length > 0) {
      void handleExportZip();
    } else if (pendingAssets.length > 0) {
      void handleBatchOptimize(pendingAssets.map((a) => a.id));
    } else {
      handleNavigate('fetcher');
    }
  };

  const handleConnectOAuth = async (shopDomain: string) => {
    setOauthError(null);
    oauthPopupRef.current?.close();
    const popup = window.open('about:blank', 'shopify_oauth', 'width=620,height=720');
    if (!popup) {
      setOauthError('Allow popups for CartPress and try again.');
      return;
    }
    oauthPopupRef.current = popup;
    try {
      const res = await fetch(`/api/shopify/oauth/url?shop=${encodeURIComponent(shopDomain)}`);
      const data = (await res.json()) as { url?: string; error?: string };
      if (!res.ok || !data.url) {
        throw new Error(data.error || 'Could not initialize Shopify OAuth');
      }
      if (oauthPopupRef.current === popup && !popup.closed) popup.location.href = data.url;
    } catch (err) {
      if (oauthPopupRef.current === popup) {
        popup.close();
        oauthPopupRef.current = null;
        setOauthError(err instanceof Error ? err.message : 'OAuth error');
      }
    }
  };

  const handleDisconnectOAuth = async () => {
    try {
      const headers: Record<string, string> = {};
      if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;
      await fetch('/api/shopify/oauth/disconnect', { method: 'POST', headers });
    } finally {
      setBearerToken(null);
    }
  };

  const pushOneAsset = async (asset: DiscoveredAsset): Promise<void> => {
    if (!asset.result?.cacheId) return;
    setAssets((prev) =>
      prev.map((a) => (a.id === asset.id ? { ...a, pushStatus: 'pushing', pushError: undefined } : a))
    );

    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;

      const override = targetOverrides[asset.id];
      const res = await fetch('/api/shopify/admin/push', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          cacheId: asset.result.cacheId,
          alt: asset.alt || asset.title,
          sourceUrl: asset.sourceUrl,
          binding: asset.shopifyBinding,
          options: {
            ...pushOptions,
            targetOverride: override
              ? { targetType: override.targetType, productGid: override.productGid }
              : undefined,
          },
        }),
      });

      const data = (await res.json()) as ShopifyPushResult & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || 'Shopify push failed');
      }

      if (asset.canonicalUrl.startsWith('http')) {
        syncedUrlsRef.current.add(asset.canonicalUrl.split('?')[0].toLowerCase());
      }
      if (data.newCdnUrl) {
        syncedUrlsRef.current.add(data.newCdnUrl.split('?')[0].toLowerCase());
      }

      setAssets((prev) =>
        prev.map((a) =>
          a.id === asset.id
            ? { ...a, pushStatus: 'synced', pushError: undefined, pushResult: data }
            : a
        )
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Shopify upload error';
      setAssets((prev) =>
        prev.map((a) => (a.id === asset.id ? { ...a, pushStatus: 'error', pushError: msg } : a))
      );
    }
  };

  const handlePushBatch = async (assetIds: string[]) => {
    const queue = assets.filter((a) => assetIds.includes(a.id) && a.status === 'optimized' && a.result);
    if (queue.length === 0 || isPushingBatch) return;

    setIsPushingBatch(true);
    setPushProgress({ done: 0, total: queue.length });

    const concurrency = 2;
    let cursor = 0;

    const worker = async () => {
      while (cursor < queue.length) {
        const idx = cursor;
        cursor += 1;
        await pushOneAsset(queue[idx]);
        setPushProgress((prev) => ({ ...prev, done: prev.done + 1 }));
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(concurrency, queue.length) }, () => worker())
    );

    setIsPushingBatch(false);
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      <Header
        activeSection={activeSection}
        onNavigate={handleNavigate}
        optimizedCount={exportableAssets.length}
        pendingCount={pendingAssets.length}
        isExporting={isExporting}
        isBatchRunning={isBatchRunning}
        onPrimaryAction={handlePrimaryHeaderAction}
      />

      <div className="mx-auto flex w-full max-w-[1440px] flex-1 flex-col lg:flex-row">
        <PolicySidebar
          policy={policy}
          onChange={handlePolicyChange}
          disabled={isBatchRunning}
        />

        <main className="flex-1 min-w-0 p-4 sm:p-6 space-y-5">
          <IngestionBar
            adminStatus={adminStatus}
            bearerToken={bearerToken}
            isDiscovering={isDiscovering}
            targetMaxKB={policy.targetMaxKB}
            onFetchGraphql={handleFetchGraphql}
            onConnectOAuth={handleConnectOAuth}
            onDisconnect={handleDisconnectOAuth}
            onUploadFiles={handleUploadFiles}
            oauthError={oauthError}
            warnings={warnings}
            errorMessage={errorMessage}
          />

          <MetricsStrip
            assets={assets}
            storeDomain={storeDomain}
            detectedLabel={detectedLabel}
            targetMaxKB={policy.targetMaxKB}
          />

          <AssetQueue
            assets={assets}
            selectedIds={selectedIds}
            isDiscovering={isDiscovering}
            isBatchRunning={isBatchRunning}
            batchProgress={batchProgress}
            adminConnected={adminStatus.connected}
            targetMaxKB={policy.targetMaxKB}
            onToggleSelect={(id) => {
              setSelectedIds((prev) => {
                const next = new Set(prev);
                if (next.has(id)) next.delete(id);
                else next.add(id);
                return next;
              });
            }}
            onSelectAllFiltered={(ids) => setSelectedIds(new Set(ids))}
            onClearSelection={() => setSelectedIds(new Set())}
            onOptimizeSelected={(ids) => void handleBatchOptimize(ids)}
            onOptimizeSingle={(asset) => void optimizeOneAsset(asset)}
            onPushSingle={(asset) => void pushOneAsset(asset)}
            onInspect={(asset) => {
              setInspectedAssetId(asset.id);
              setInspectorTab('compare');
              setActiveSection('inspector');
              setTimeout(() => {
                document.getElementById('inspector')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }, 50);
            }}
            onQuickGraphqlFetch={() => void handleFetchGraphql({ scope: 'all', limit: 100 })}
          />

          <ShopifyPushPanel
            adminStatus={adminStatus}
            bearerToken={bearerToken}
            optimizedAssets={optimizedAssets}
            selectedIds={selectedIds}
            pushOptions={pushOptions}
            targetOverrides={targetOverrides}
            isPushingBatch={isPushingBatch}
            pushProgress={pushProgress}
            onChangeOptions={setPushOptions}
            onSetTargetOverride={(assetId, override) => {
              setTargetOverrides((prev) => {
                const next = { ...prev };
                if (override) next[assetId] = override;
                else delete next[assetId];
                return next;
              });
            }}
            onConnectOAuth={handleConnectOAuth}
            onDisconnect={handleDisconnectOAuth}
            onPushSingle={pushOneAsset}
            onPushBatch={handlePushBatch}
            oauthError={oauthError}
          />

          <FidelityInspector
            asset={inspectedAsset}
            initialTab={inspectorTab}
            onClose={
              inspectedAssetId
                ? () => setInspectedAssetId(null)
                : undefined
            }
          />
        </main>
      </div>

      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-[1440px] flex-col gap-2 px-4 py-4 text-xs text-slate-500 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <span>CartPress · Shopify CDN Image Optimization Studio</span>
          {assets.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setAssets([]);
                setSelectedIds(new Set());
                setInspectedAssetId(null);
                setStoreDomain(null);
                setWarnings([]);
                setErrorMessage(null);
                uploadedPayloadsRef.current.clear();
              }}
              className="text-left sm:text-right font-medium text-slate-600 hover:text-slate-900 hover:underline"
            >
              Clear workspace queue
            </button>
          )}
        </div>
      </footer>
    </div>
  );
}
