import crypto from 'node:crypto';
import type {
  AdminCollectionSummary,
  AdminProductSummary,
  DiscoveredAsset,
  DiscoverResponse,
  DiscoverScope,
  ShopifyAdminStatus,
  ShopifyBinding,
  ShopifyPushOptions,
  ShopifyPushResult,
} from '../src/types.ts';
import { getCachedImageEntry } from './optimizer.ts';
import { canonicalizeShopifyImageUrl, evaluateWebReadiness } from './shopify.ts';
import { safeHead, validateSafePublicUrl } from './ssrf.ts';

const SHOPIFY_API_VERSION = '2025-01';
const SHOPIFY_SCOPES = ['read_products', 'write_products', 'read_files', 'write_files'];

interface ShopifySession {
  bearerToken: string;
  shopDomain: string;
  accessToken: string;
  scopes: string[];
  createdAt: number;
}

interface PendingOAuthState {
  shopDomain: string;
  createdAt: number;
}

const sessionStore = new Map<string, ShopifySession>();
const pendingStates = new Map<string, PendingOAuthState>();

function pruneExpiredStates() {
  const now = Date.now();
  for (const [state, info] of pendingStates.entries()) {
    if (now - info.createdAt > 10 * 60 * 1000) {
      pendingStates.delete(state);
    }
  }
}

export function normalizeMyshopifyDomain(input: string): string {
  let cleaned = input.trim().toLowerCase();
  cleaned = cleaned.replace(/^https?:\/\//, '').split('/')[0].split('?')[0];
  if (!cleaned) {
    throw new Error('Enter your Shopify store domain (e.g. your-store.myshopify.com)');
  }
  if (!cleaned.includes('.')) {
    cleaned = `${cleaned}.myshopify.com`;
  }
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(cleaned)) {
    throw new Error('Shopify Admin connections require your *.myshopify.com domain');
  }
  return cleaned;
}

export function getEnvShopifyCredentials(): { shopDomain: string; accessToken: string } | null {
  const rawShop = process.env.SHOPIFY_STORE_DOMAIN?.trim();
  const accessToken = process.env.SHOPIFY_ADMIN_ACCESS_TOKEN?.trim();
  if (!rawShop || !accessToken) return null;
  try {
    const shopDomain = normalizeMyshopifyDomain(rawShop);
    return { shopDomain, accessToken };
  } catch {
    return null;
  }
}

export function isShopifyOAuthConfigured(): boolean {
  return Boolean(process.env.SHOPIFY_CLIENT_ID?.trim() && process.env.SHOPIFY_CLIENT_SECRET?.trim());
}

export function getRedirectUri(): string {
  const appUrl = (process.env.APP_URL || 'http://localhost:3000').replace(/\/+$/, '');
  return `${appUrl}/api/shopify/oauth/callback`;
}

export function createShopifyOAuthUrl(shopInput: string): string {
  const clientId = process.env.SHOPIFY_CLIENT_ID?.trim();
  const clientSecret = process.env.SHOPIFY_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    throw new Error(
      'Shopify OAuth is not configured. Set SHOPIFY_CLIENT_ID and SHOPIFY_CLIENT_SECRET in AI Studio Secrets, or configure SHOPIFY_STORE_DOMAIN and SHOPIFY_ADMIN_ACCESS_TOKEN.'
    );
  }

  const shopDomain = normalizeMyshopifyDomain(shopInput);
  pruneExpiredStates();

  const state = crypto.randomBytes(24).toString('hex');
  pendingStates.set(state, { shopDomain, createdAt: Date.now() });

  const params = new URLSearchParams({
    client_id: clientId,
    scope: SHOPIFY_SCOPES.join(','),
    redirect_uri: getRedirectUri(),
    state,
  });

  return `https://${shopDomain}/admin/oauth/authorize?${params.toString()}`;
}

export function verifyShopifyHmac(query: Record<string, unknown>, clientSecret: string): boolean {
  const providedHmac = typeof query.hmac === 'string' ? query.hmac : '';
  if (!providedHmac) return false;

  const entries: string[] = [];
  for (const key of Object.keys(query).sort()) {
    if (key === 'hmac' || key === 'signature') continue;
    const val = query[key];
    const strVal = Array.isArray(val) ? val.join(',') : String(val ?? '');
    entries.push(`${key}=${strVal}`);
  }

  const message = entries.join('&');
  const computed = crypto.createHmac('sha256', clientSecret).update(message).digest('hex');

  try {
    const a = Buffer.from(computed, 'hex');
    const b = Buffer.from(providedHmac, 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export async function completeShopifyOAuthCallback(query: Record<string, unknown>): Promise<ShopifySession> {
  const clientId = process.env.SHOPIFY_CLIENT_ID?.trim();
  const clientSecret = process.env.SHOPIFY_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    throw new Error('Shopify OAuth client credentials are not configured on the server.');
  }

  const state = typeof query.state === 'string' ? query.state : '';
  const code = typeof query.code === 'string' ? query.code : '';
  const shop = typeof query.shop === 'string' ? query.shop : '';

  pruneExpiredStates();
  const stateRecord = pendingStates.get(state);
  if (!stateRecord) {
    throw new Error('Invalid or expired OAuth state parameter.');
  }
  pendingStates.delete(state);

  const shopDomain = normalizeMyshopifyDomain(shop);
  if (shopDomain !== stateRecord.shopDomain) {
    throw new Error('OAuth shop domain mismatch.');
  }

  if (!verifyShopifyHmac(query, clientSecret)) {
    throw new Error('Shopify OAuth HMAC verification failed.');
  }

  if (!code) {
    throw new Error('Missing authorization code from Shopify.');
  }

  const tokenRes = await fetch(`https://${shopDomain}/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(15000),
    body: JSON.stringify({
      client_id: clientId,
      client_secret: clientSecret,
      code,
    }),
  });

  if (!tokenRes.ok) {
    const text = await tokenRes.text();
    throw new Error(`Shopify token exchange failed (${tokenRes.status}): ${text.slice(0, 200)}`);
  }

  const tokenData = (await tokenRes.json()) as { access_token?: string; scope?: string };
  if (!tokenData.access_token) {
    throw new Error('Shopify did not return an Admin access token.');
  }

  const bearerToken = crypto.randomBytes(32).toString('hex');
  const session: ShopifySession = {
    bearerToken,
    shopDomain,
    accessToken: tokenData.access_token,
    scopes: tokenData.scope ? tokenData.scope.split(',').map((s) => s.trim()) : SHOPIFY_SCOPES,
    createdAt: Date.now(),
  };

  sessionStore.set(bearerToken, session);
  return session;
}

export function resolveAdminAuth(authHeader?: string): {
  shopDomain: string;
  accessToken: string;
  authMode: 'oauth' | 'env';
  scopes: string[];
} | null {
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    const session = sessionStore.get(token);
    if (session) {
      return {
        shopDomain: session.shopDomain,
        accessToken: session.accessToken,
        authMode: 'oauth',
        scopes: session.scopes,
      };
    }
  }

  const envCreds = getEnvShopifyCredentials();
  if (envCreds) {
    return {
      shopDomain: envCreds.shopDomain,
      accessToken: envCreds.accessToken,
      authMode: 'env',
      scopes: SHOPIFY_SCOPES,
    };
  }

  return null;
}

export function revokeBearerSession(authHeader?: string) {
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    sessionStore.delete(token);
  }
}

export function getShopifyAdminStatus(authHeader?: string): ShopifyAdminStatus {
  const auth = resolveAdminAuth(authHeader);
  return {
    connected: Boolean(auth),
    shopDomain: auth?.shopDomain ?? null,
    authMode: auth?.authMode ?? null,
    oauthConfigured: isShopifyOAuthConfigured(),
    scopes: auth?.scopes ?? [],
  };
}

async function shopifyGraphql<T>(
  shopDomain: string,
  accessToken: string,
  query: string,
  variables: Record<string, unknown> = {}
): Promise<T> {
  const validShop = normalizeMyshopifyDomain(shopDomain);
  const endpoint = `https://${validShop}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`;

  const response = await fetch(endpoint, {
    method: 'POST',
    signal: AbortSignal.timeout(20000),
    headers: {
      'Content-Type': 'application/json',
      'X-Shopify-Access-Token': accessToken,
    },
    body: JSON.stringify({ query, variables }),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Shopify Admin API HTTP ${response.status}: ${errText.slice(0, 240)}`);
  }

  const payload = (await response.json()) as {
    data?: T;
    errors?: Array<{ message?: string }>;
  };

  if (payload.errors && payload.errors.length > 0) {
    throw new Error(payload.errors.map((e) => e.message || 'GraphQL error').join('; '));
  }

  if (!payload.data) {
    throw new Error('Shopify Admin API returned an empty response');
  }

  return payload.data;
}

export async function listAdminProducts(
  shopDomain: string,
  accessToken: string,
  searchQuery = ''
): Promise<AdminProductSummary[]> {
  const gql = `
    query listProducts($query: String) {
      products(first: 25, query: $query, sortKey: UPDATED_AT, reverse: true) {
        nodes {
          id
          title
          handle
          media(first: 1) {
            nodes {
              ... on MediaImage {
                image {
                  url
                }
              }
            }
          }
          mediaCount {
            count
          }
        }
      }
    }
  `;

  const data = await shopifyGraphql<{
    products: {
      nodes: Array<{
        id: string;
        title: string;
        handle: string;
        media?: { nodes?: Array<{ image?: { url?: string } }> };
        mediaCount?: { count?: number };
      }>;
    };
  }>(shopDomain, accessToken, gql, {
    query: searchQuery.trim() ? searchQuery.trim() : null,
  });

  return data.products.nodes.map((p) => {
    const numMatch = p.id.match(/(\d+)$/);
    return {
      id: p.id,
      numericId: numMatch ? Number(numMatch[1]) : 0,
      title: p.title,
      handle: p.handle,
      mediaCount: p.mediaCount?.count ?? 0,
      featuredImageUrl: p.media?.nodes?.[0]?.image?.url,
    };
  });
}

export async function listAdminCollections(
  shopDomain: string,
  accessToken: string
): Promise<AdminCollectionSummary[]> {
  const all: AdminCollectionSummary[] = [];
  let cursor: string | null = null;
  let pages = 0;

  while (pages < 20) {
    pages += 1;
    const gql = `
      query listCollections($after: String) {
        collections(first: 250, after: $after, sortKey: TITLE) {
          pageInfo {
            hasNextPage
            endCursor
          }
          nodes {
            id
            title
            handle
            productsCount {
              count
            }
          }
        }
      }
    `;

    const data: {
      collections: {
        pageInfo: { hasNextPage: boolean; endCursor?: string | null };
        nodes: Array<{
          id: string;
          title: string;
          handle: string;
          productsCount?: { count?: number };
        }>;
      };
    } = await shopifyGraphql(shopDomain, accessToken, gql, { after: cursor });

    for (const c of data.collections.nodes) {
      all.push({
        id: c.id,
        title: c.title,
        handle: c.handle,
        productsCount: c.productsCount?.count ?? 0,
      });
    }

    if (!data.collections.pageInfo.hasNextPage || !data.collections.pageInfo.endCursor) {
      break;
    }
    cursor = data.collections.pageInfo.endCursor;
  }

  return all.sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));
}

interface GraphqlProductNode {
  id: string;
  title: string;
  handle: string;
  media: {
    nodes: Array<{
      id: string;
      alt?: string | null;
      mimeType?: string | null;
      originalSource?: { fileSize?: number | null } | null;
      image?: { url?: string; width?: number; height?: number } | null;
    }>;
  };
}

function normalizeMimeFormat(mimeType?: string | null, filename?: string): string | undefined {
  const m = (mimeType || '').toLowerCase();
  if (m.includes('webp')) return 'webp';
  if (m.includes('avif')) return 'avif';
  if (m.includes('jpeg') || m.includes('jpg')) return 'jpeg';
  if (m.includes('png')) return 'png';
  if (m.includes('gif')) return 'gif';
  const ext = (filename || '').toLowerCase().match(/\.(jpe?g|png|webp|avif|gif)$/)?.[1];
  return ext === 'jpg' ? 'jpeg' : ext;
}

function extractNumericGid(gid: string): number | undefined {
  const match = gid.match(/(\d+)$/);
  return match ? Number(match[1]) : undefined;
}

export async function fetchStoreImagesViaGraphql(params: {
  shopDomain: string;
  accessToken: string;
  scope?: DiscoverScope;
  collectionGid?: string;
  searchQuery?: string;
  limit?: number;
  maxKBThreshold?: number;
}): Promise<DiscoverResponse> {
  const {
    shopDomain,
    accessToken,
    scope = 'all',
    collectionGid,
    searchQuery = '',
    limit = 100,
    maxKBThreshold = 200,
  } = params;

  const clampedLimit = Math.max(1, Math.min(500, limit));
  const maxTotalScan = Math.max(clampedLimit * 5, 300);
  const cleanSearch = searchQuery.trim();
  const deduped = new Map<string, DiscoveredAsset>();
  const warnings: string[] = [];
  let detectedLabel = shopDomain;
  let unoptimizedCount = 0;

  const addGraphqlAsset = (asset: Omit<DiscoveredAsset, 'alreadyOptimal' | 'optimalReason'>) => {
    if (deduped.size >= maxTotalScan) return;
    const key = asset.canonicalUrl.split('?')[0].toLowerCase();
    if (deduped.has(key)) return;
    const readiness = evaluateWebReadiness(asset.originalBytes, asset.originalFormat, maxKBThreshold);
    if (!readiness.alreadyOptimal) {
      if (unoptimizedCount >= clampedLimit) return;
      unoptimizedCount += 1;
    }
    deduped.set(key, {
      ...asset,
      alreadyOptimal: readiness.alreadyOptimal,
      optimalReason: readiness.optimalReason,
    });
  };

  const ingestProductNode = (product: GraphqlProductNode, targetUnoptimizedCap: number) => {
    const productNumId = extractNumericGid(product.id);
    const nodes = product.media?.nodes || [];
    for (let idx = 0; idx < nodes.length; idx++) {
      if (unoptimizedCount >= targetUnoptimizedCap || deduped.size >= maxTotalScan) break;
      const m = nodes[idx];
      if (!m.image?.url) continue;

      try {
        const { sourceUrl, canonicalUrl, filename } = canonicalizeShopifyImageUrl(m.image.url);
        const fmt = normalizeMimeFormat(m.mimeType, filename);
        const bytes = m.originalSource?.fileSize ?? undefined;
        const label = nodes.length > 1 ? `${product.title} (${idx + 1})` : product.title;

        addGraphqlAsset({
          id: crypto.createHash('sha1').update(`${product.id}:${m.id}:${canonicalUrl}`).digest('hex').slice(0, 12),
          sourceUrl,
          canonicalUrl,
          filename,
          title: label,
          alt: m.alt || product.title,
          category: 'product',
          groupKey: `product:${product.id}`,
          groupTitle: product.title,
          sourceWidth: m.image.width,
          sourceHeight: m.image.height,
          originalBytes: bytes && bytes > 0 ? bytes : undefined,
          originalFormat: fmt,
          status: 'pending',
          shopifyBinding: {
            targetType: 'product_media',
            productId: productNumId,
            productGid: product.id,
            mediaImageId: m.id,
            productHandle: product.handle,
            productTitle: product.title,
            position: idx + 1,
          },
        });
      } catch {
        // Skip malformed CDN entries
      }
    }
  };

  // 1. Specific Collection via GraphQL (Collection cover + all products inside that collection)
  if (collectionGid && collectionGid.startsWith('gid://shopify/Collection/')) {
    let cursor: string | null = null;
    let firstPass = true;

    while (unoptimizedCount < clampedLimit && deduped.size < maxTotalScan) {
      const gql = `
        query collectionMedia($id: ID!, $after: String) {
          collection(id: $id) {
            id
            title
            handle
            image {
              url
              width
              height
              altText
            }
            products(first: 40, after: $after) {
              pageInfo {
                hasNextPage
                endCursor
              }
              nodes {
                id
                title
                handle
                media(first: 25) {
                  nodes {
                    id
                    alt
                    ... on MediaImage {
                      mimeType
                      originalSource {
                        fileSize
                      }
                      image {
                        url
                        width
                        height
                      }
                    }
                  }
                }
              }
            }
          }
        }
      `;

      const data: {
        collection?: {
          id: string;
          title: string;
          handle: string;
          image?: { url?: string; width?: number; height?: number; altText?: string | null } | null;
          products: {
            pageInfo: { hasNextPage: boolean; endCursor?: string | null };
            nodes: GraphqlProductNode[];
          };
        } | null;
      } = await shopifyGraphql(shopDomain, accessToken, gql, { id: collectionGid, after: cursor });

      const col = data.collection;
      if (!col) {
        throw new Error(`Collection ${collectionGid} was not found in ${shopDomain}.`);
      }

      detectedLabel = `Collection: ${col.title}`;

      if (firstPass && col.image?.url) {
        firstPass = false;
        try {
          const { sourceUrl, canonicalUrl, filename } = canonicalizeShopifyImageUrl(col.image.url);
          addGraphqlAsset({
            id: crypto.createHash('sha1').update(`${col.id}:${canonicalUrl}`).digest('hex').slice(0, 12),
            sourceUrl,
            canonicalUrl,
            filename,
            title: `Collection Cover: ${col.title}`,
            alt: col.image.altText || col.title,
            category: 'collection',
            groupKey: `collection:${col.id}`,
            groupTitle: `Collection: ${col.title}`,
            sourceWidth: col.image.width,
            sourceHeight: col.image.height,
            originalFormat: normalizeMimeFormat(undefined, filename),
            status: 'pending',
            shopifyBinding: {
              targetType: 'collection_image',
              collectionId: extractNumericGid(col.id),
              collectionGid: col.id,
              collectionHandle: col.handle,
              collectionTitle: col.title,
            },
          });
        } catch {
          // Ignore malformed collection cover URL
        }
      }

      for (const product of col.products.nodes) {
        if (unoptimizedCount >= clampedLimit || deduped.size >= maxTotalScan) break;
        if (
          cleanSearch &&
          !product.title.toLowerCase().includes(cleanSearch.toLowerCase()) &&
          !product.handle.toLowerCase().includes(cleanSearch.toLowerCase())
        ) {
          continue;
        }
        ingestProductNode(product, clampedLimit);
      }

      if (!col.products.pageInfo.hasNextPage || !col.products.pageInfo.endCursor) break;
      cursor = col.products.pageInfo.endCursor;
    }
  } else {
    // 2. Storewide Products via GraphQL
    if (scope === 'all' || scope === 'products') {
      const productUnoptCap = scope === 'all' ? Math.max(10, Math.ceil(clampedLimit * 0.65)) : clampedLimit;
      const productScanCap = scope === 'all' ? Math.max(80, Math.ceil(maxTotalScan * 0.55)) : maxTotalScan;
      let cursor: string | null = null;
      while (unoptimizedCount < productUnoptCap && deduped.size < productScanCap) {
        const gql = `
          query storeProducts($after: String, $query: String) {
            products(first: 40, after: $after, query: $query, sortKey: UPDATED_AT, reverse: true) {
              pageInfo {
                hasNextPage
                endCursor
              }
              nodes {
                id
                title
                handle
                media(first: 25) {
                  nodes {
                    id
                    alt
                    ... on MediaImage {
                      mimeType
                      originalSource {
                        fileSize
                      }
                      image {
                        url
                        width
                        height
                      }
                    }
                  }
                }
              }
            }
          }
        `;

        const data: {
          products: {
            pageInfo: { hasNextPage: boolean; endCursor?: string | null };
            nodes: GraphqlProductNode[];
          };
        } = await shopifyGraphql(shopDomain, accessToken, gql, {
          after: cursor,
          query: cleanSearch || null,
        });

        for (const product of data.products.nodes) {
          if (unoptimizedCount >= productUnoptCap || deduped.size >= productScanCap) break;
          ingestProductNode(product, productUnoptCap);
        }

        if (!data.products.pageInfo.hasNextPage || !data.products.pageInfo.endCursor) break;
        cursor = data.products.pageInfo.endCursor;
      }
    }

    // 3. Collection Covers via GraphQL
    if ((scope === 'all' || scope === 'collections') && unoptimizedCount < clampedLimit && deduped.size < maxTotalScan) {
      const collectionScanCap = scope === 'all' ? Math.min(maxTotalScan, deduped.size + Math.max(60, clampedLimit)) : maxTotalScan;
      let cursor: string | null = null;
      while (unoptimizedCount < clampedLimit && deduped.size < collectionScanCap) {
        const gql = `
          query storeCollections($after: String, $query: String) {
            collections(first: 50, after: $after, query: $query) {
              pageInfo {
                hasNextPage
                endCursor
              }
              nodes {
                id
                title
                handle
                image {
                  url
                  width
                  height
                  altText
                }
              }
            }
          }
        `;

        const data: {
          collections: {
            pageInfo: { hasNextPage: boolean; endCursor?: string | null };
            nodes: Array<{
              id: string;
              title: string;
              handle: string;
              image?: { url?: string; width?: number; height?: number; altText?: string | null } | null;
            }>;
          };
        } = await shopifyGraphql(shopDomain, accessToken, gql, {
          after: cursor,
          query: cleanSearch || null,
        });

        for (const col of data.collections.nodes) {
          if (unoptimizedCount >= clampedLimit || deduped.size >= collectionScanCap) break;
          if (!col.image?.url) continue;
          try {
            const { sourceUrl, canonicalUrl, filename } = canonicalizeShopifyImageUrl(col.image.url);
            addGraphqlAsset({
              id: crypto.createHash('sha1').update(`${col.id}:${canonicalUrl}`).digest('hex').slice(0, 12),
              sourceUrl,
              canonicalUrl,
              filename,
              title: `Collection: ${col.title}`,
              alt: col.image.altText || col.title,
              category: 'collection',
              groupKey: 'collections:covers',
              groupTitle: 'Collection Covers',
              sourceWidth: col.image.width,
              sourceHeight: col.image.height,
              originalFormat: normalizeMimeFormat(undefined, filename),
              status: 'pending',
              shopifyBinding: {
                targetType: 'collection_image',
                collectionId: extractNumericGid(col.id),
                collectionGid: col.id,
                collectionHandle: col.handle,
                collectionTitle: col.title,
              },
            });
          } catch {
            // Skip malformed collection image
          }
        }

        if (!data.collections.pageInfo.hasNextPage || !data.collections.pageInfo.endCursor) break;
        cursor = data.collections.pageInfo.endCursor;
      }
    }

    // 4. Shopify Content > Files (Theme/Storefront Images) via GraphQL
    if ((scope === 'all' || scope === 'storefront') && unoptimizedCount < clampedLimit && deduped.size < maxTotalScan) {
      try {
        let cursor: string | null = null;
        const fileQuery = cleanSearch
          ? `media_type:IMAGE AND ${cleanSearch}`
          : 'media_type:IMAGE';

        while (unoptimizedCount < clampedLimit && deduped.size < maxTotalScan) {
          const gql = `
            query storeFiles($after: String, $query: String) {
              files(first: 50, after: $after, query: $query, sortKey: CREATED_AT, reverse: true) {
                pageInfo {
                  hasNextPage
                  endCursor
                }
                nodes {
                  id
                  alt
                  ... on MediaImage {
                    mimeType
                    originalSource {
                      fileSize
                    }
                    image {
                      url
                      width
                      height
                    }
                  }
                }
              }
            }
          `;

          const data: {
            files: {
              pageInfo: { hasNextPage: boolean; endCursor?: string | null };
              nodes: Array<{
                id: string;
                alt?: string | null;
                mimeType?: string | null;
                originalSource?: { fileSize?: number | null } | null;
                image?: { url?: string; width?: number; height?: number } | null;
              }>;
            };
          } = await shopifyGraphql(shopDomain, accessToken, gql, {
            after: cursor,
            query: fileQuery,
          });

          for (const f of data.files.nodes) {
            if (unoptimizedCount >= clampedLimit || deduped.size >= maxTotalScan) break;
            if (!f.image?.url) continue;
            try {
              const { sourceUrl, canonicalUrl, filename } = canonicalizeShopifyImageUrl(f.image.url);
              const bytes = f.originalSource?.fileSize ?? undefined;
              addGraphqlAsset({
                id: crypto.createHash('sha1').update(`${f.id}:${canonicalUrl}`).digest('hex').slice(0, 12),
                sourceUrl,
                canonicalUrl,
                filename,
                title: f.alt || filename,
                alt: f.alt || filename,
                category: 'storefront',
                groupKey: 'shopify:files',
                groupTitle: 'Shopify Content > Files',
                sourceWidth: f.image.width,
                sourceHeight: f.image.height,
                originalBytes: bytes && bytes > 0 ? bytes : undefined,
                originalFormat: normalizeMimeFormat(f.mimeType, filename),
                status: 'pending',
                shopifyBinding: {
                  targetType: 'shopify_file',
                  fileId: f.id,
                },
              });
            } catch {
              // Skip malformed file entry
            }
          }

          if (!data.files.pageInfo.hasNextPage || !data.files.pageInfo.endCursor) break;
          cursor = data.files.pageInfo.endCursor;
        }
      } catch (err) {
        warnings.push(
          `Shopify Content > Files query skipped (${err instanceof Error ? err.message : 'missing read_files scope'}).`
        );
      }
    }
  }

  // Probe byte size via HEAD only for any assets where GraphQL omitted originalSource.fileSize (e.g. Collection.image)
  const assets = Array.from(deduped.values());
  const missingSize = assets.filter((a) => a.originalBytes === undefined);
  if (missingSize.length > 0) {
    let idx = 0;
    const worker = async () => {
      while (idx < missingSize.length) {
        const item = missingSize[idx++];
        try {
          const head = await safeHead(item.canonicalUrl, 4500);
          if (head.contentLength) {
            item.originalBytes = head.contentLength;
            item.originalFormat = normalizeMimeFormat(head.contentType, item.filename);
            const readiness = evaluateWebReadiness(
              item.originalBytes,
              item.originalFormat,
              maxKBThreshold
            );
            item.alreadyOptimal = readiness.alreadyOptimal;
            item.optimalReason = readiness.optimalReason;
          }
        } catch {
          // Keep eligible
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(10, missingSize.length) }, () => worker()));
  }

  const counts = {
    product: assets.filter((a) => a.category === 'product').length,
    collection: assets.filter((a) => a.category === 'collection').length,
    storefront: assets.filter((a) => a.category === 'storefront').length,
    direct: 0,
  };

  return {
    storeDomain: shopDomain,
    detectedKind: collectionGid ? 'collection' : 'store',
    detectedLabel,
    totalFound: assets.length,
    optimalSkippedCount: assets.filter((a) => a.alreadyOptimal).length,
    counts,
    assets,
    warnings,
  };
}

async function uploadToShopifyStagedTarget(
  shopDomain: string,
  accessToken: string,
  buffer: Buffer,
  filename: string,
  mimeType: string
): Promise<string> {
  const mutation = `
    mutation stagedUploadsCreate($input: [StagedUploadInput!]!) {
      stagedUploadsCreate(input: $input) {
        stagedTargets {
          url
          resourceUrl
          parameters {
            name
            value
          }
        }
        userErrors {
          field
          message
        }
      }
    }
  `;

  const data = await shopifyGraphql<{
    stagedUploadsCreate: {
      stagedTargets: Array<{
        url: string;
        resourceUrl: string;
        parameters: Array<{ name: string; value: string }>;
      }>;
      userErrors: Array<{ field?: string[]; message: string }>;
    };
  }>(shopDomain, accessToken, mutation, {
    input: [
      {
        resource: 'IMAGE',
        filename,
        mimeType,
        fileSize: String(buffer.byteLength),
        httpMethod: 'POST',
      },
    ],
  });

  const userErrors = data.stagedUploadsCreate.userErrors;
  if (userErrors.length > 0) {
    throw new Error(userErrors.map((e) => e.message).join('; '));
  }

  const target = data.stagedUploadsCreate.stagedTargets[0];
  if (!target?.url || !target?.resourceUrl) {
    throw new Error('Shopify did not return a staged upload target.');
  }

  await validateSafePublicUrl(target.url);

  const formData = new FormData();
  for (const param of target.parameters) {
    formData.append(param.name, param.value);
  }
  const blob = new Blob([new Uint8Array(buffer)], { type: mimeType });
  formData.append('file', blob, filename);

  const uploadRes = await fetch(target.url, {
    method: 'POST',
    signal: AbortSignal.timeout(30000),
    body: formData,
  });

  if (!uploadRes.ok) {
    const body = await uploadRes.text();
    throw new Error(`Staged upload failed (${uploadRes.status}): ${body.slice(0, 200)}`);
  }

  return target.resourceUrl;
}

async function waitForMediaReady(
  shopDomain: string,
  accessToken: string,
  mediaId: string
): Promise<{ status: string; url?: string }> {
  const query = `
    query mediaStatus($id: ID!) {
      node(id: $id) {
        ... on MediaImage {
          id
          status
          image {
            url
          }
          mediaErrors {
            message
          }
        }
      }
    }
  `;

  for (let attempt = 0; attempt < 6; attempt++) {
    const data = await shopifyGraphql<{
      node?: {
        id: string;
        status: string;
        image?: { url?: string };
        mediaErrors?: Array<{ message: string }>;
      };
    }>(shopDomain, accessToken, query, { id: mediaId });

    const node = data.node;
    if (!node) break;
    if (node.status === 'FAILED') {
      throw new Error(
        node.mediaErrors?.map((e) => e.message).join('; ') || 'Shopify rejected media processing.'
      );
    }
    if (node.status === 'READY' && node.image?.url) {
      return { status: node.status, url: node.image.url };
    }
    await new Promise((r) => setTimeout(r, 700));
  }

  return { status: 'PROCESSING' };
}

export async function pushOptimizedAssetToShopify(params: {
  shopDomain: string;
  accessToken: string;
  cacheId: string;
  alt: string;
  sourceUrl: string;
  binding?: ShopifyBinding;
  options: ShopifyPushOptions;
}): Promise<ShopifyPushResult> {
  const { shopDomain, accessToken, cacheId, alt, sourceUrl, binding, options } = params;

  const cached = getCachedImageEntry(cacheId);
  if (!cached) {
    throw new Error('Optimized image buffer expired from server cache. Re-compress this asset first.');
  }

  const targetType = options.targetOverride?.targetType ?? binding?.targetType ?? 'shopify_file';
  const stagedResourceUrl = await uploadToShopifyStagedTarget(
    shopDomain,
    accessToken,
    cached.optimizedBuffer,
    cached.filename,
    cached.mimeType
  );

  const pushedAt = new Date().toISOString();

  // 1. Product Media Pipeline (Upload -> Verify -> Reorder -> Rebind Variants -> Safely Delete Old)
  if (targetType === 'product_media') {
    let productGid = options.targetOverride?.productGid || binding?.productGid;
    if (!productGid && binding?.productId) {
      productGid = `gid://shopify/Product/${binding.productId}`;
    } else if (!productGid && binding?.productHandle) {
      const lookup = await shopifyGraphql<{ productByHandle?: { id: string } }>(
        shopDomain,
        accessToken,
        `query ($handle: String!) { productByHandle(handle: $handle) { id } }`,
        { handle: binding.productHandle }
      );
      productGid = lookup.productByHandle?.id;
    }

    if (!productGid) {
      throw new Error('Could not resolve target Shopify product ID. Select a product target manually.');
    }

    // Query existing product media & variants before attaching so we can match old media safely
    const inspectQuery = `
      query productMedia($id: ID!) {
        product(id: $id) {
          id
          title
          media(first: 100) {
            nodes {
              id
              ... on MediaImage {
                image {
                  url
                }
              }
            }
          }
          variants(first: 100) {
            nodes {
              id
              media(first: 10) {
                nodes {
                  id
                }
              }
            }
          }
        }
      }
    `;

    const existingData = await shopifyGraphql<{
      product?: {
        id: string;
        title: string;
        media: { nodes: Array<{ id: string; image?: { url?: string } }> };
        variants: { nodes: Array<{ id: string; media: { nodes: Array<{ id: string }> } }> };
      };
    }>(shopDomain, accessToken, inspectQuery, { id: productGid });

    if (!existingData.product) {
      throw new Error(`Shopify product ${productGid} was not found in ${shopDomain}.`);
    }

    const oldFileBase = sourceUrl.split('?')[0].split('/').pop()?.replace(/\.[^.]+$/, '').toLowerCase() || '';
    const existingMediaNodes = existingData.product.media.nodes;
    const matchedOldMedia =
      (binding?.mediaImageId
        ? existingMediaNodes.find((m) => m.id === binding.mediaImageId)
        : undefined) ??
      existingMediaNodes.find((m) => {
        const mUrl = m.image?.url || '';
        if (!mUrl) return false;
        const mBase = mUrl.split('?')[0].split('/').pop()?.replace(/\.[^.]+$/, '').toLowerCase() || '';
        return oldFileBase && mBase === oldFileBase;
      });

    // Attach new optimized media to product
    const createMediaMutation = `
      mutation productCreateMedia($media: [CreateMediaInput!]!, $productId: ID!) {
        productCreateMedia(media: $media, productId: $productId) {
          media {
            id
            status
            ... on MediaImage {
              image {
                url
              }
            }
          }
          mediaUserErrors {
            field
            message
          }
        }
      }
    `;

    const createData = await shopifyGraphql<{
      productCreateMedia: {
        media: Array<{ id: string; status: string; image?: { url?: string } }>;
        mediaUserErrors: Array<{ field?: string[]; message: string }>;
      };
    }>(shopDomain, accessToken, createMediaMutation, {
      productId: productGid,
      media: [
        {
          originalSource: stagedResourceUrl,
          alt: alt || existingData.product.title,
          mediaContentType: 'IMAGE',
        },
      ],
    });

    if (createData.productCreateMedia.mediaUserErrors.length > 0) {
      throw new Error(createData.productCreateMedia.mediaUserErrors.map((e) => e.message).join('; '));
    }

    const createdMedia = createData.productCreateMedia.media[0];
    if (!createdMedia?.id) {
      throw new Error('Shopify did not return a created media ID.');
    }

    const readyCheck = await waitForMediaReady(shopDomain, accessToken, createdMedia.id);

    // Reorder to match original position if requested
    if (options.preservePosition && binding?.position && binding.position >= 1) {
      const reorderMutation = `
        mutation productReorderMedia($id: ID!, $moves: [MoveInput!]!) {
          productReorderMedia(id: $id, moves: $moves) {
            userErrors {
              field
              message
            }
          }
        }
      `;
      await shopifyGraphql(shopDomain, accessToken, reorderMutation, {
        id: productGid,
        moves: [{ id: createdMedia.id, newPosition: String(Math.max(0, binding.position - 1)) }],
      }).catch(() => undefined);
    }

    // Rebind variants that pointed to the old oversized image
    if (matchedOldMedia) {
      const affectedVariantIds = existingData.product.variants.nodes
        .filter((v) => v.media.nodes.some((vm) => vm.id === matchedOldMedia.id))
        .map((v) => v.id);

      if (affectedVariantIds.length > 0) {
        const appendVariantMedia = `
          mutation productVariantAppendMedia($productId: ID!, $variantMedia: [ProductVariantAppendMediaInput!]!) {
            productVariantAppendMedia(productId: $productId, variantMedia: $variantMedia) {
              userErrors {
                message
              }
            }
          }
        `;
        await shopifyGraphql(shopDomain, accessToken, appendVariantMedia, {
          productId: productGid,
          variantMedia: affectedVariantIds.map((variantId) => ({
            variantId,
            mediaIds: [createdMedia.id],
          })),
        }).catch(() => undefined);
      }
    }

    // Safely delete old oversized media only after new media is attached and verified
    let replacedOldMedia = false;
    if (options.replaceOriginal && matchedOldMedia) {
      const deleteMutation = `
        mutation productDeleteMedia($mediaIds: [ID!]!, $productId: ID!) {
          productDeleteMedia(mediaIds: $mediaIds, productId: $productId) {
            deletedMediaIds
            mediaUserErrors {
              message
            }
          }
        }
      `;
      const delRes = await shopifyGraphql<{
        productDeleteMedia: { deletedMediaIds: string[] };
      }>(shopDomain, accessToken, deleteMutation, {
        productId: productGid,
        mediaIds: [matchedOldMedia.id],
      });
      replacedOldMedia = delRes.productDeleteMedia.deletedMediaIds.includes(matchedOldMedia.id);
    }

    return {
      targetType: 'product_media',
      shopifyResourceId: createdMedia.id,
      newCdnUrl: readyCheck.url || createdMedia.image?.url,
      replacedOldMedia,
      pushedAt,
      detail: replacedOldMedia
        ? `Replaced original media on "${existingData.product.title}"`
        : `Attached optimized media to "${existingData.product.title}"`,
    };
  }

  // 2. Collection Cover Image Update
  if (targetType === 'collection_image') {
    let collectionGid =
      binding?.collectionGid ||
      (binding?.collectionId ? `gid://shopify/Collection/${binding.collectionId}` : undefined);

    if (!collectionGid && binding?.collectionHandle) {
      const lookup = await shopifyGraphql<{ collectionByHandle?: { id: string } }>(
        shopDomain,
        accessToken,
        `query ($handle: String!) { collectionByHandle(handle: $handle) { id } }`,
        { handle: binding.collectionHandle }
      );
      collectionGid = lookup.collectionByHandle?.id;
    }

    if (!collectionGid) {
      throw new Error('Could not resolve target Shopify collection ID.');
    }

    const updateCollectionMutation = `
      mutation collectionUpdate($input: CollectionInput!) {
        collectionUpdate(input: $input) {
          collection {
            id
            title
            image {
              url
            }
          }
          userErrors {
            field
            message
          }
        }
      }
    `;

    const colRes = await shopifyGraphql<{
      collectionUpdate: {
        collection?: { id: string; title: string; image?: { url?: string } };
        userErrors: Array<{ message: string }>;
      };
    }>(shopDomain, accessToken, updateCollectionMutation, {
      input: {
        id: collectionGid,
        image: {
          src: stagedResourceUrl,
          altText: alt || binding?.collectionTitle || '',
        },
      },
    });

    if (colRes.collectionUpdate.userErrors.length > 0) {
      throw new Error(colRes.collectionUpdate.userErrors.map((e) => e.message).join('; '));
    }

    return {
      targetType: 'collection_image',
      shopifyResourceId: collectionGid,
      newCdnUrl: colRes.collectionUpdate.collection?.image?.url,
      replacedOldMedia: true,
      pushedAt,
      detail: `Updated collection cover for "${colRes.collectionUpdate.collection?.title || 'Collection'}"`,
    };
  }

  // 3. Shopify Content > Files Pipeline (Storefront / Theme Assets / Standalone)
  const fileCreateMutation = `
    mutation fileCreate($files: [FileCreateInput!]!) {
      fileCreate(files: $files) {
        files {
          id
          fileStatus
          ... on MediaImage {
            image {
              url
            }
          }
        }
        userErrors {
          field
          message
        }
      }
    }
  `;

  const fileRes = await shopifyGraphql<{
    fileCreate: {
      files: Array<{ id: string; fileStatus: string; image?: { url?: string } }>;
      userErrors: Array<{ message: string }>;
    };
  }>(shopDomain, accessToken, fileCreateMutation, {
    files: [
      {
        originalSource: stagedResourceUrl,
        alt: alt || cached.filename,
        filename: cached.filename,
        contentType: 'IMAGE',
        duplicateResolutionMode: options.replaceOriginal ? 'REPLACE' : 'APPEND_UUID',
      },
    ],
  });

  if (fileRes.fileCreate.userErrors.length > 0) {
    throw new Error(fileRes.fileCreate.userErrors.map((e) => e.message).join('; '));
  }

  const createdFile = fileRes.fileCreate.files[0];
  if (!createdFile?.id) {
    throw new Error('Shopify did not return a created File ID.');
  }

  const readyFile = await waitForMediaReady(shopDomain, accessToken, createdFile.id);

  return {
    targetType: 'shopify_file',
    shopifyResourceId: createdFile.id,
    newCdnUrl: readyFile.url || createdFile.image?.url,
    replacedOldMedia: options.replaceOriginal,
    pushedAt,
    detail: `Published "${cached.filename}" to Shopify Content > Files`,
  };
}
