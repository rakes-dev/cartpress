import crypto from 'node:crypto';
import type {
  AssetCategory,
  DetectedTargetKind,
  DiscoveredAsset,
  DiscoverResponse,
  DiscoverScope,
  ShopifyBinding,
} from '../src/types.ts';
import { safeFetch, safeHead, validateSafePublicUrl } from './ssrf.ts';

interface ShopifyProductImage {
  id?: number;
  product_id?: number;
  position?: number;
  variant_ids?: number[];
  src?: string;
  width?: number;
  height?: number;
  alt?: string | null;
}

interface ShopifyProduct {
  id?: number;
  title?: string;
  handle?: string;
  product_type?: string;
  images?: ShopifyProductImage[];
}

interface ShopifyCollection {
  id?: number;
  title?: string;
  handle?: string;
  image?: {
    src?: string;
    width?: number;
    height?: number;
    alt?: string | null;
  } | null;
}

const SIZE_SUFFIX_REGEX =
  /_(\d+x\d*|x\d+|pico|icon|thumb|small|compact|medium|large|grande|1024x1024|2048x2048|master)(@2x|@3x)?(?=\.(jpe?g|png|webp|avif|gif)(\?|$))/i;

const RASTER_EXT_REGEX = /\.(jpe?g|png|webp|avif|gif)(\?|$)/i;
const SKIP_EXT_REGEX = /\.(svg|ico|woff2?|ttf|eot|css|js|mp4|webm)(\?|$)/i;

export interface ParsedShopifyTarget {
  origin: string;
  pathname: string;
  kind: DetectedTargetKind;
  handle?: string;
  label: string;
}

export function parseShopifyTargetInput(input: string): ParsedShopifyTarget {
  let trimmed = input.trim();
  if (!trimmed) {
    throw new Error('Enter a Shopify store, collection, product, or page URL');
  }
  if (!/^https?:\/\//i.test(trimmed)) {
    trimmed = `https://${trimmed}`;
  }
  const url = new URL(trimmed);
  const origin = `${url.protocol}//${url.host}`;
  const cleanPath = url.pathname.replace(/\/+$/, '') || '/';

  // Match optional locale prefix like /en-us/collections/summer -> collections/summer
  const collectionMatch = cleanPath.match(/(?:^|\/)collections\/([^/?#]+)(?:\/|$)/i);
  if (collectionMatch) {
    const handle = decodeURIComponent(collectionMatch[1]);
    return {
      origin,
      pathname: cleanPath,
      kind: 'collection',
      handle,
      label: `Collection: ${handle}`,
    };
  }

  const productMatch = cleanPath.match(/(?:^|\/)products\/([^/?#]+)(?:\/|$)/i);
  if (productMatch) {
    const handle = decodeURIComponent(productMatch[1]);
    return {
      origin,
      pathname: cleanPath,
      kind: 'product',
      handle,
      label: `Product: ${handle}`,
    };
  }

  if (/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:pages|blogs|articles)\//i.test(cleanPath)) {
    return {
      origin,
      pathname: cleanPath,
      kind: 'page',
      label: `Page: ${cleanPath}`,
    };
  }

  return {
    origin,
    pathname: cleanPath,
    kind: 'store',
    label: url.host,
  };
}

export function canonicalizeShopifyImageUrl(
  rawUrl: string,
  storeOrigin?: string
): {
  sourceUrl: string;
  canonicalUrl: string;
  filename: string;
} {
  let resolved = rawUrl.trim();
  if (resolved.startsWith('//')) {
    resolved = `https:${resolved}`;
  } else if (resolved.startsWith('/') && storeOrigin) {
    resolved = `${storeOrigin}${resolved}`;
  }

  const parsed = new URL(resolved);
  const sourceUrl = parsed.toString();

  // Strip width/height/crop query parameters to inspect & fetch true master image on Shopify CDN
  const masterUrl = new URL(sourceUrl);
  masterUrl.searchParams.delete('width');
  masterUrl.searchParams.delete('height');
  masterUrl.searchParams.delete('crop');
  masterUrl.searchParams.delete('pad_color');
  masterUrl.pathname = masterUrl.pathname.replace(SIZE_SUFFIX_REGEX, '');

  const pathSegments = masterUrl.pathname.split('/').filter(Boolean);
  const rawName = pathSegments[pathSegments.length - 1] || 'shopify-asset.jpg';
  const filename = decodeURIComponent(rawName).replace(/[^a-zA-Z0-9._-]/g, '_');

  return {
    sourceUrl,
    canonicalUrl: masterUrl.toString(),
    filename,
  };
}

function makeAssetId(canonicalUrl: string): string {
  return crypto.createHash('sha1').update(canonicalUrl).digest('hex').slice(0, 12);
}

function isLikelyRasterImageUrl(urlStr: string): boolean {
  if (SKIP_EXT_REGEX.test(urlStr)) return false;
  if (RASTER_EXT_REGEX.test(urlStr)) return true;
  if (urlStr.includes('cdn.shopify.com/s/files/') || urlStr.includes('/cdn/shop/')) {
    return true;
  }
  return false;
}

function formatFromMimeOrFilename(contentType: string, filename: string): string | undefined {
  const ct = contentType.toLowerCase();
  if (ct.includes('webp')) return 'webp';
  if (ct.includes('avif')) return 'avif';
  if (ct.includes('jpeg') || ct.includes('jpg')) return 'jpeg';
  if (ct.includes('png')) return 'png';
  if (ct.includes('gif')) return 'gif';
  const extMatch = filename.toLowerCase().match(/\.(jpe?g|png|webp|avif|gif)$/);
  if (extMatch) {
    return extMatch[1] === 'jpg' ? 'jpeg' : extMatch[1];
  }
  return undefined;
}

export function evaluateWebReadiness(
  bytes: number | undefined,
  format: string | undefined,
  maxKBThreshold: number
): { alreadyOptimal: boolean; optimalReason?: string } {
  if (bytes === undefined || bytes <= 0) {
    return { alreadyOptimal: false };
  }
  const thresholdBytes = maxKBThreshold * 1024;
  if (bytes > thresholdBytes) {
    return { alreadyOptimal: false };
  }
  // If PNG/GIF is close to the 200KB ceiling (> 140KB), converting to WebP/AVIF still yields major mobile gains
  if ((format === 'png' || format === 'gif') && bytes > Math.round(maxKBThreshold * 0.7) * 1024) {
    return { alreadyOptimal: false };
  }
  const kb = (bytes / 1024).toFixed(0);
  return {
    alreadyOptimal: true,
    optimalReason: `Already ${kb} KB (≤ ${maxKBThreshold} KB)`,
  };
}

async function probeAssetSizes(assets: DiscoveredAsset[], maxKBThreshold: number): Promise<void> {
  if (assets.length === 0) return;

  const concurrency = 12;
  let cursor = 0;

  const worker = async () => {
    while (cursor < assets.length) {
      const idx = cursor;
      cursor += 1;
      const asset = assets[idx];
      try {
        let headRes;
        try {
          headRes = await safeHead(asset.canonicalUrl, 4500);
        } catch {
          if (asset.sourceUrl !== asset.canonicalUrl) {
            headRes = await safeHead(asset.sourceUrl, 4500);
          }
        }
        if (headRes) {
          const fmt = formatFromMimeOrFilename(headRes.contentType, asset.filename);
          asset.originalBytes = headRes.contentLength;
          asset.originalFormat = fmt;
          const readiness = evaluateWebReadiness(headRes.contentLength, fmt, maxKBThreshold);
          asset.alreadyOptimal = readiness.alreadyOptimal;
          asset.optimalReason = readiness.optimalReason;
        }
      } catch {
        // Leave originalBytes undefined so asset stays eligible for optimization
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, assets.length) }, () => worker()));
}

function extractCdnImagesFromHtml(
  html: string,
  baseOrigin: string,
  groupKey: string,
  groupTitle: string,
  addAsset: (
    rawUrl: string,
    category: AssetCategory,
    title: string,
    alt: string,
    width?: number,
    height?: number,
    shopifyBinding?: ShopifyBinding,
    groupKey?: string,
    groupTitle?: string
  ) => void
) {
  const cdnPatterns = [
    /(?:https?:)?\/\/cdn\.shopify\.com\/s\/files\/[^\s"'<>\\`)]+/gi,
    /(?:https?:)?\/\/[a-z0-9.-]+\/cdn\/shop\/[^\s"'<>\\`)]+/gi,
    /["'](\/cdn\/shop\/(?:files|products|articles|collections)\/[^\s"'<>\\`)]+)["']/gi,
  ];

  for (const regex of cdnPatterns) {
    let match: RegExpExecArray | null;
    while ((match = regex.exec(html)) !== null) {
      const candidate = (match[1] || match[0]).replace(/\\u0026/g, '&').replace(/&amp;/g, '&');
      if (/favicon|apple-touch-icon/i.test(candidate)) continue;
      addAsset(
        candidate,
        'storefront',
        'Storefront CDN Asset',
        'Storefront theme image',
        undefined,
        undefined,
        { targetType: 'shopify_file' },
        groupKey,
        groupTitle
      );
    }
  }
}

export async function discoverShopifyStoreImages(
  storeInput: string,
  options: {
    limit?: number;
    scope?: DiscoverScope;
    maxKBThreshold?: number;
  } = {}
): Promise<DiscoverResponse> {
  const target = parseShopifyTargetInput(storeInput);
  const validatedOrigin = await validateSafePublicUrl(target.origin);
  const baseOrigin = `${validatedOrigin.protocol}//${validatedOrigin.host}`;
  const clampedLimit = Math.max(1, Math.min(250, options.limit ?? 100));
  const scope: DiscoverScope = options.scope ?? 'all';
  const maxKBThreshold = options.maxKBThreshold ?? 200;

  const deduped = new Map<string, DiscoveredAsset>();
  const warnings: string[] = [];
  let detectedLabel = target.label;

  const addAsset = (
    rawUrl: string,
    category: AssetCategory,
    title: string,
    alt: string,
    width?: number,
    height?: number,
    shopifyBinding?: ShopifyBinding,
    groupKey?: string,
    groupTitle?: string
  ) => {
    if (deduped.size >= clampedLimit) return;
    if (!rawUrl || rawUrl.startsWith('data:') || !isLikelyRasterImageUrl(rawUrl)) return;

    try {
      const { sourceUrl, canonicalUrl, filename } = canonicalizeShopifyImageUrl(rawUrl, baseOrigin);
      const dedupeKey = canonicalUrl.split('?')[0].toLowerCase();
      if (deduped.has(dedupeKey)) return;

      deduped.set(dedupeKey, {
        id: makeAssetId(canonicalUrl),
        sourceUrl,
        canonicalUrl,
        filename,
        title: title || filename,
        alt: alt || title || filename,
        category,
        groupKey: groupKey || category,
        groupTitle: groupTitle || 'Shopify Media',
        sourceWidth: width && width > 0 ? width : undefined,
        sourceHeight: height && height > 0 ? height : undefined,
        status: 'pending',
        shopifyBinding,
      });
    } catch {
      // Skip malformed URLs
    }
  };

  const addProductImages = (product: ShopifyProduct, overrideGroupTitle?: string) => {
    const images = Array.isArray(product.images) ? product.images : [];
    const prodTitle = product.title || 'Product';
    const gKey = `product:${product.handle || product.id || prodTitle}`;
    const gTitle = overrideGroupTitle || prodTitle;

    for (let idx = 0; idx < images.length; idx++) {
      if (deduped.size >= clampedLimit) break;
      const img = images[idx];
      if (!img?.src) continue;
      const label = images.length > 1 ? `${prodTitle} (${idx + 1})` : prodTitle;
      addAsset(
        img.src,
        'product',
        label,
        img.alt || prodTitle,
        img.width,
        img.height,
        {
          targetType: 'product_media',
          productId: product.id,
          productHandle: product.handle,
          productTitle: prodTitle,
          productImageId: img.id,
          position: img.position ?? idx + 1,
          variantIds: Array.isArray(img.variant_ids) ? img.variant_ids : undefined,
        },
        gKey,
        gTitle
      );
    }
  };

  // CASE A: Direct Shopify Product URL (/products/<handle>)
  if (target.kind === 'product' && target.handle) {
    try {
      const prodRes = await safeFetch(`${baseOrigin}/products/${encodeURIComponent(target.handle)}.json`, {
        maxBytes: 6 * 1024 * 1024,
        timeoutMs: 12000,
        accept: 'application/json',
      });
      const json = JSON.parse(prodRes.buffer.toString('utf8')) as { product?: ShopifyProduct };
      if (json.product) {
        detectedLabel = json.product.title || target.label;
        addProductImages(json.product);
      }
    } catch (err) {
      warnings.push(
        `Product JSON endpoint unavailable (${err instanceof Error ? err.message : 'blocked'}). Scanning product page HTML.`
      );
    }

    if (deduped.size < clampedLimit) {
      try {
        const htmlRes = await safeFetch(`${baseOrigin}${target.pathname}`, {
          maxBytes: 8 * 1024 * 1024,
          timeoutMs: 12000,
          accept: 'text/html,application/xhtml+xml',
        });
        extractCdnImagesFromHtml(
          htmlRes.buffer.toString('utf8'),
          baseOrigin,
          `page:${target.handle}`,
          `${detectedLabel} · Page & Theme Media`,
          addAsset
        );
      } catch {
        // Ignore if HTML fetch fails when JSON already returned product images
      }
    }
  }
  // CASE B: Direct Shopify Collection URL (/collections/<handle>)
  else if (target.kind === 'collection' && target.handle) {
    let collectionTitle = target.handle;
    try {
      const colMetaRes = await safeFetch(`${baseOrigin}/collections/${encodeURIComponent(target.handle)}.json`, {
        maxBytes: 4 * 1024 * 1024,
        timeoutMs: 10000,
        accept: 'application/json',
      });
      const colJson = JSON.parse(colMetaRes.buffer.toString('utf8')) as { collection?: ShopifyCollection };
      if (colJson.collection) {
        collectionTitle = colJson.collection.title || target.handle;
        detectedLabel = `Collection: ${collectionTitle}`;
        if (colJson.collection.image?.src) {
          addAsset(
            colJson.collection.image.src,
            'collection',
            `Collection Cover: ${collectionTitle}`,
            colJson.collection.image.alt || collectionTitle,
            colJson.collection.image.width,
            colJson.collection.image.height,
            {
              targetType: 'collection_image',
              collectionId: colJson.collection.id,
              collectionHandle: colJson.collection.handle,
              collectionTitle,
            },
            `collection:${target.handle}`,
            `Collection: ${collectionTitle}`
          );
        }
      }
    } catch {
      // /collections/<handle>.json may be disabled on some custom storefronts
    }

    try {
      const pageLimit = Math.min(250, Math.max(50, clampedLimit));
      const maxPages = clampedLimit > 100 ? 3 : 2;
      for (let page = 1; page <= maxPages; page++) {
        if (deduped.size >= clampedLimit) break;
        const url = `${baseOrigin}/collections/${encodeURIComponent(target.handle)}/products.json?limit=${pageLimit}&page=${page}`;
        const res = await safeFetch(url, {
          maxBytes: 12 * 1024 * 1024,
          timeoutMs: 12000,
          accept: 'application/json',
        });
        const json = JSON.parse(res.buffer.toString('utf8')) as { products?: ShopifyProduct[] };
        const products = Array.isArray(json.products) ? json.products : [];
        if (products.length === 0) break;

        for (const product of products) {
          if (deduped.size >= clampedLimit) break;
          addProductImages(product);
        }
        if (products.length < pageLimit) break;
      }
    } catch (err) {
      warnings.push(
        `Collection products JSON unavailable (${err instanceof Error ? err.message : 'blocked'}). Scanning collection HTML.`
      );
    }

    if (deduped.size < clampedLimit) {
      try {
        const htmlRes = await safeFetch(`${baseOrigin}${target.pathname}`, {
          maxBytes: 8 * 1024 * 1024,
          timeoutMs: 12000,
          accept: 'text/html,application/xhtml+xml',
        });
        extractCdnImagesFromHtml(
          htmlRes.buffer.toString('utf8'),
          baseOrigin,
          `collection-html:${target.handle}`,
          `Collection Page Banners (${collectionTitle})`,
          addAsset
        );
      } catch {
        // Optional HTML fallback
      }
    }
  }
  // CASE C: Direct Shopify Page / Blog / Article URL
  else if (target.kind === 'page') {
    const htmlRes = await safeFetch(`${baseOrigin}${target.pathname}`, {
      maxBytes: 8 * 1024 * 1024,
      timeoutMs: 12000,
      accept: 'text/html,application/xhtml+xml',
    });
    extractCdnImagesFromHtml(
      htmlRes.buffer.toString('utf8'),
      baseOrigin,
      `page:${target.pathname}`,
      `Page: ${target.pathname}`,
      addAsset
    );
  }
  // CASE D: Full Storefront Root Scan (honoring scope filter)
  else {
    if (scope === 'all' || scope === 'products') {
      try {
        const pageLimit = Math.min(250, Math.max(50, clampedLimit));
        const maxPages = clampedLimit > 100 ? 3 : 2;
        for (let page = 1; page <= maxPages; page++) {
          if (deduped.size >= clampedLimit) break;
          const productsUrl = `${baseOrigin}/products.json?limit=${pageLimit}&page=${page}`;
          const res = await safeFetch(productsUrl, {
            maxBytes: 12 * 1024 * 1024,
            timeoutMs: 12000,
            accept: 'application/json',
          });
          const json = JSON.parse(res.buffer.toString('utf8')) as { products?: ShopifyProduct[] };
          const products = Array.isArray(json.products) ? json.products : [];
          if (products.length === 0) break;

          for (const product of products) {
            if (deduped.size >= clampedLimit) break;
            addProductImages(product);
          }
          if (products.length < pageLimit) break;
        }
      } catch (err) {
        warnings.push(
          `Product catalog endpoint unavailable (${err instanceof Error ? err.message : 'blocked'}).`
        );
      }
    }

    if ((scope === 'all' || scope === 'collections') && deduped.size < clampedLimit) {
      try {
        const collectionsUrl = `${baseOrigin}/collections.json?limit=100`;
        const res = await safeFetch(collectionsUrl, {
          maxBytes: 6 * 1024 * 1024,
          timeoutMs: 10000,
          accept: 'application/json',
        });
        const json = JSON.parse(res.buffer.toString('utf8')) as { collections?: ShopifyCollection[] };
        const collections = Array.isArray(json.collections) ? json.collections : [];
        for (const col of collections) {
          if (deduped.size >= clampedLimit) break;
          if (col.image?.src) {
            addAsset(
              col.image.src,
              'collection',
              col.title ? `Collection: ${col.title}` : 'Collection Banner',
              col.image.alt || col.title || '',
              col.image.width,
              col.image.height,
              {
                targetType: 'collection_image',
                collectionId: col.id,
                collectionHandle: col.handle,
                collectionTitle: col.title,
              },
              'collections:covers',
              'Collection Covers'
            );
          }
        }
      } catch {
        // Optional endpoint
      }
    }

    if ((scope === 'all' || scope === 'storefront') && deduped.size < clampedLimit) {
      try {
        const htmlRes = await safeFetch(baseOrigin, {
          maxBytes: 8 * 1024 * 1024,
          timeoutMs: 12000,
          accept: 'text/html,application/xhtml+xml',
        });
        extractCdnImagesFromHtml(
          htmlRes.buffer.toString('utf8'),
          baseOrigin,
          'storefront:theme',
          'Storefront & Theme CDN Assets',
          addAsset
        );
      } catch (err) {
        if (deduped.size === 0) {
          warnings.push(
            `Could not scan storefront HTML (${err instanceof Error ? err.message : 'network error'}).`
          );
        }
      }
    }
  }

  const assets = Array.from(deduped.values());
  await probeAssetSizes(assets, maxKBThreshold);

  const optimalSkippedCount = assets.filter((a) => a.alreadyOptimal).length;
  const counts = {
    product: assets.filter((a) => a.category === 'product').length,
    collection: assets.filter((a) => a.category === 'collection').length,
    storefront: assets.filter((a) => a.category === 'storefront').length,
    direct: 0,
  };

  return {
    storeDomain: validatedOrigin.host,
    detectedKind: target.kind,
    detectedLabel,
    totalFound: assets.length,
    optimalSkippedCount,
    counts,
    assets,
    warnings,
  };
}

export async function parseDirectCdnUrls(
  urls: string[],
  maxKBThreshold = 200
): Promise<DiscoverResponse> {
  const deduped = new Map<string, DiscoveredAsset>();
  const warnings: string[] = [];

  for (const raw of urls.slice(0, 250)) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    try {
      const normalized = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed;
      await validateSafePublicUrl(normalized);
      const { sourceUrl, canonicalUrl, filename } = canonicalizeShopifyImageUrl(normalized);
      const key = canonicalUrl.split('?')[0].toLowerCase();
      if (!deduped.has(key)) {
        deduped.set(key, {
          id: makeAssetId(canonicalUrl),
          sourceUrl,
          canonicalUrl,
          filename,
          title: filename,
          alt: filename,
          category: 'direct',
          groupKey: 'direct:cdn',
          groupTitle: 'Direct CDN Batch',
          status: 'pending',
          shopifyBinding: {
            targetType: 'shopify_file',
          },
        });
      }
    } catch (err) {
      warnings.push(
        `Skipped invalid URL "${trimmed}": ${err instanceof Error ? err.message : 'invalid'}`
      );
    }
  }

  const assets = Array.from(deduped.values());
  await probeAssetSizes(assets, maxKBThreshold);

  return {
    storeDomain: 'Direct CDN Batch',
    detectedKind: 'direct',
    detectedLabel: 'Direct CDN URLs',
    totalFound: assets.length,
    optimalSkippedCount: assets.filter((a) => a.alreadyOptimal).length,
    counts: {
      product: 0,
      collection: 0,
      storefront: 0,
      direct: assets.length,
    },
    assets,
    warnings,
  };
}
