export type OutputFormat = 'auto' | 'webp' | 'avif' | 'jpeg' | 'png';

export type AssetCategory = 'product' | 'collection' | 'storefront' | 'direct' | 'upload';

export type AssetStatus = 'pending' | 'processing' | 'optimized' | 'error';

export type ShopifyTargetType = 'product_media' | 'collection_image' | 'shopify_file';

export type PushStatus = 'idle' | 'pushing' | 'synced' | 'error';

export interface ShopifyBinding {
  targetType: ShopifyTargetType;
  productId?: number;
  productGid?: string;
  mediaImageId?: string;
  productHandle?: string;
  productTitle?: string;
  productImageId?: number;
  variantIds?: number[];
  position?: number;
  collectionId?: number;
  collectionGid?: string;
  collectionHandle?: string;
  collectionTitle?: string;
  fileId?: string;
}

export interface ShopifyPushResult {
  targetType: ShopifyTargetType;
  shopifyResourceId: string;
  newCdnUrl?: string;
  replacedOldMedia: boolean;
  pushedAt: string;
  detail: string;
}

export interface OptimizationPolicy {
  targetMinKB: number;
  targetMaxKB: number;
  format: OutputFormat;
  maxDimension: number; // 0 means original dimensions
  minQuality: number;   // perceptual quality floor (e.g. 60-90)
  neverBloat: boolean;
  stripMetadata: boolean;
  generateResponsiveWidths: boolean;
}

export type DiscoverScope = 'all' | 'products' | 'collections' | 'storefront';

export type DetectedTargetKind = 'store' | 'collection' | 'product' | 'page' | 'direct';

export interface DiscoveredAsset {
  id: string;
  sourceUrl: string;
  canonicalUrl: string;
  filename: string;
  title: string;
  alt: string;
  category: AssetCategory;
  groupKey?: string;
  groupTitle?: string;
  sourceWidth?: number;
  sourceHeight?: number;
  originalBytes?: number;
  originalFormat?: string;
  hasAlpha?: boolean;
  alreadyOptimal?: boolean;
  optimalReason?: string;
  status: AssetStatus;
  error?: string;
  result?: OptimizedResult;
  shopifyBinding?: ShopifyBinding;
  pushStatus?: PushStatus;
  pushError?: string;
  pushResult?: ShopifyPushResult;
}

export interface ResponsiveVariantInfo {
  width: number;
  height: number;
  bytes: number;
  quality: number;
}

export interface OptimizedResult {
  cacheId: string;
  format: Exclude<OutputFormat, 'auto'>;
  mimeType: string;
  extension: string;
  originalBytes: number;
  originalWidth: number;
  originalHeight: number;
  originalFormat: string;
  optimizedBytes: number;
  optimizedWidth: number;
  optimizedHeight: number;
  qualityUsed: number;
  psnrDb: number;
  fidelityLabel: 'Visually Lossless' | 'High Fidelity' | 'Balanced Web' | 'Compact';
  savingsPercent: number;
  budgetOutcome: 'in-target' | 'under-budget-optimal' | 'best-effort-floor';
  processingMs: number;
  responsiveVariants?: ResponsiveVariantInfo[];
}

export interface DiscoverResponse {
  storeDomain: string;
  detectedKind?: DetectedTargetKind;
  detectedLabel?: string;
  totalFound: number;
  optimalSkippedCount?: number;
  counts: {
    product: number;
    collection: number;
    storefront: number;
    direct: number;
  };
  assets: DiscoveredAsset[];
  warnings: string[];
}

export interface ShopifyAdminStatus {
  connected: boolean;
  shopDomain: string | null;
  authMode: 'oauth' | 'env' | null;
  oauthConfigured: boolean;
  scopes: string[];
}

export interface AdminProductSummary {
  id: string;
  numericId: number;
  title: string;
  handle: string;
  mediaCount: number;
  featuredImageUrl?: string;
}

export interface AdminCollectionSummary {
  id: string;
  title: string;
  handle: string;
  productsCount: number;
}

export interface ShopifyPushOptions {
  replaceOriginal: boolean;
  preservePosition: boolean;
  targetOverride?: {
    targetType: ShopifyTargetType;
    productGid?: string;
  };
}
