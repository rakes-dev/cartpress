import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import type { DiscoverScope, OptimizationPolicy, ShopifyBinding, ShopifyPushOptions } from './src/types.ts';
import { fetchShopifySourceImage, getCachedImageEntry, optimizeImageBuffer } from './server/optimizer.ts';
import { safeFetch } from './server/ssrf.ts';
import {
  completeShopifyOAuthCallback,
  createShopifyOAuthUrl,
  fetchStoreImagesViaGraphql,
  getShopifyAdminStatus,
  getRedirectUri,
  listAdminCollections,
  listAdminProducts,
  pushOptimizedAssetToShopify,
  resolveAdminAuth,
  revokeBearerSession,
} from './server/shopifyAdmin.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_POLICY: OptimizationPolicy = {
  targetMinKB: 150,
  targetMaxKB: 200,
  format: 'webp',
  maxDimension: 1600,
  minQuality: 74,
  neverBloat: true,
  stripMetadata: true,
  generateResponsiveWidths: true,
};

function sanitizePolicy(raw: Partial<OptimizationPolicy> | undefined): OptimizationPolicy {
  const allowedFormats = new Set(['auto', 'webp', 'avif', 'jpeg', 'png']);
  const targetMinKB = Number.isFinite(raw?.targetMinKB)
    ? Math.max(20, Math.min(2000, Number(raw?.targetMinKB)))
    : DEFAULT_POLICY.targetMinKB;
  const targetMaxKB = Number.isFinite(raw?.targetMaxKB)
    ? Math.max(targetMinKB + 10, Math.min(3000, Number(raw?.targetMaxKB)))
    : Math.max(targetMinKB + 50, DEFAULT_POLICY.targetMaxKB);
  const format = raw?.format && allowedFormats.has(raw.format) ? raw.format : DEFAULT_POLICY.format;
  const maxDimension = Number.isFinite(raw?.maxDimension)
    ? Math.max(0, Math.min(4096, Math.round(Number(raw?.maxDimension))))
    : DEFAULT_POLICY.maxDimension;
  const minQuality = Number.isFinite(raw?.minQuality)
    ? Math.max(45, Math.min(92, Math.round(Number(raw?.minQuality))))
    : DEFAULT_POLICY.minQuality;

  return {
    targetMinKB,
    targetMaxKB,
    format,
    maxDimension,
    minQuality,
    neverBloat: raw?.neverBloat !== undefined ? Boolean(raw.neverBloat) : DEFAULT_POLICY.neverBloat,
    stripMetadata: raw?.stripMetadata !== undefined ? Boolean(raw.stripMetadata) : DEFAULT_POLICY.stripMetadata,
    generateResponsiveWidths:
      raw?.generateResponsiveWidths !== undefined
        ? Boolean(raw.generateResponsiveWidths)
        : DEFAULT_POLICY.generateResponsiveWidths,
  };
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function sanitizeFilename(name: string): string {
  const base = path.basename(name || 'asset').replace(/[^a-zA-Z0-9._-]/g, '_');
  return base || 'asset';
}

async function startServer() {
  const app = express();
  const port = Number(process.env.PORT) || 3000;

  app.disable('x-powered-by');
  app.use((req, res, next) => {
    const limit = req.method === 'POST' && req.path.replace(/\/+$/, '').toLowerCase() === '/api/optimize-upload' ? '34mb' : '1mb';
    express.json({ limit })(req, res, next);
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // Safe image proxy for thumbnails & original preview inspection
  app.get('/api/image/proxy', async (req, res) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
    const widthParam = typeof req.query.w === 'string' ? Number(req.query.w) : 0;

    if (!rawUrl) {
      res.status(400).json({ error: 'Missing url query parameter' });
      return;
    }

    try {
      let fetchUrl = rawUrl;
      if (widthParam > 0 && (rawUrl.includes('cdn.shopify.com') || rawUrl.includes('/cdn/shop/'))) {
        const u = new URL(rawUrl);
        if (!u.searchParams.has('width')) {
          u.searchParams.set('width', String(Math.min(1600, Math.max(120, Math.round(widthParam)))));
        }
        fetchUrl = u.toString();
      }

      const result = await safeFetch(fetchUrl, {
        maxBytes: 20 * 1024 * 1024,
        timeoutMs: 12000,
        accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8',
      });

      const ct = result.contentType.toLowerCase();
      if (!ct.startsWith('image/') || ct.includes('svg')) {
        res.status(415).json({ error: 'Remote resource is not a supported raster image' });
        return;
      }

      res.setHeader('Content-Type', ct.split(';')[0]);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.send(result.buffer);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to fetch image',
      });
    }
  });

  // Optimize a remote Shopify CDN image
  app.post('/api/optimize', async (req, res) => {
    try {
      const { canonicalUrl, sourceUrl, filename, policy } = req.body as {
        canonicalUrl?: string;
        sourceUrl?: string;
        filename?: string;
        policy?: Partial<OptimizationPolicy>;
      };

      if (!canonicalUrl || typeof canonicalUrl !== 'string') {
        res.status(400).json({ error: 'canonicalUrl is required' });
        return;
      }

      const safePolicy = sanitizePolicy(policy);
      const { buffer } = await fetchShopifySourceImage(
        canonicalUrl,
        typeof sourceUrl === 'string' ? sourceUrl : undefined
      );
      const result = await optimizeImageBuffer(buffer, sanitizeFilename(filename || 'shopify-asset.jpg'), safePolicy);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Image optimization failed',
      });
    }
  });

  // Optimize a user-uploaded image buffer (base64)
  app.post('/api/optimize-upload', async (req, res) => {
    try {
      const { dataBase64, filename, policy } = req.body as {
        dataBase64?: string;
        filename?: string;
        policy?: Partial<OptimizationPolicy>;
      };

      if (!dataBase64 || typeof dataBase64 !== 'string') {
        res.status(400).json({ error: 'Image data is required' });
        return;
      }

      const cleanBase64 = dataBase64.replace(/^data:[^;]+;base64,/, '');
      const buffer = Buffer.from(cleanBase64, 'base64');
      if (buffer.byteLength === 0 || buffer.byteLength > 25 * 1024 * 1024) {
        res.status(400).json({ error: 'Uploaded image must be between 1 byte and 25 MB' });
        return;
      }

      const safePolicy = sanitizePolicy(policy);
      const result = await optimizeImageBuffer(buffer, sanitizeFilename(filename || 'upload.png'), safePolicy);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Upload optimization failed',
      });
    }
  });

  // Serve cached original or optimized image for inspection & download
  app.get('/api/cache/:cacheId/:variant', (req, res) => {
    const { cacheId, variant } = req.params;
    const entry = getCachedImageEntry(cacheId);
    if (!entry) {
      res.status(404).json({ error: 'Cached image expired or not found. Re-optimize asset.' });
      return;
    }

    const download = req.query.download === '1';
    if (variant === 'original') {
      res.setHeader('Content-Type', entry.originalMimeType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, max-age=1800');
      res.send(entry.originalBuffer);
      return;
    }

    if (variant === 'optimized') {
      res.setHeader('Content-Type', entry.mimeType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (download) {
        res.setHeader('Content-Disposition', `attachment; filename="${sanitizeFilename(entry.filename)}"`);
      }
      res.setHeader('Cache-Control', 'private, max-age=1800');
      res.send(entry.optimizedBuffer);
      return;
    }

    res.status(400).json({ error: 'Invalid variant' });
  });

  // Bulk ZIP export containing optimized assets, responsive widths, manifest, and HTML/Liquid snippets
  app.post('/api/export-zip', async (req, res) => {
    try {
      const { items } = req.body as {
        items?: Array<{
          cacheId: string;
          title?: string;
          sourceUrl?: string;
        }>;
      };

      if (!Array.isArray(items) || items.length === 0) {
        res.status(400).json({ error: 'No optimized assets selected for export.' });
        return;
      }

      const zip = new JSZip();
      const assetsFolder = zip.folder('optimized-images');
      const responsiveFolder = zip.folder('responsive-variants');
      const manifest: Array<Record<string, unknown>> = [];
      const snippetBlocks: string[] = [];
      const missing = items.filter((item) => !item || !getCachedImageEntry(item.cacheId));
      if (missing.length) {
        res.status(409).json({ error: 'Some selected images have expired. Re-optimize them or export a smaller selection.' });
        return;
      }
      const usedFilenames = new Set<string>();

      let exportedCount = 0;

      for (const item of items) {
        const entry = getCachedImageEntry(item.cacheId);
        if (!entry) continue;

        let uniqueName = sanitizeFilename(entry.filename);
        let suffix = 1;
        while (usedFilenames.has(uniqueName)) {
          const ext = path.extname(entry.filename);
          const stem = entry.filename.slice(0, entry.filename.length - ext.length);
          uniqueName = `${stem}-${suffix}${ext}`;
          suffix++;
        }
        usedFilenames.add(uniqueName);

        assetsFolder?.file(uniqueName, entry.optimizedBuffer);

        const srcsetParts: string[] = [];
        if (entry.responsiveBuffers && responsiveFolder) {
          const ext = path.extname(uniqueName);
          const stem = uniqueName.slice(0, uniqueName.length - ext.length);
          for (const [w, buf] of entry.responsiveBuffers.entries()) {
            const varName = `${stem}-${w}w${ext}`;
            responsiveFolder.file(varName, buf);
            srcsetParts.push(`responsive-variants/${varName} ${w}w`);
          }
        }
        if (entry.width) {
          srcsetParts.push(`optimized-images/${uniqueName} ${entry.width}w`);
        }

        manifest.push({
          filename: uniqueName,
          title: item.title || uniqueName,
          sourceUrl: item.sourceUrl || '',
          originalBytes: entry.originalBuffer.byteLength,
          optimizedBytes: entry.optimizedBuffer.byteLength,
          savingsPercent: entry.savingsPercent,
          dimensions: `${entry.width}x${entry.height}`,
          psnrDb: entry.psnrDb,
          format: entry.extension,
        });

        snippetBlocks.push(
          `<picture>\n` +
            `  <source type="${entry.mimeType}" srcset="${srcsetParts.join(', ')}" sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 800px" />\n` +
            `  <img src="optimized-images/${uniqueName}" alt="${escapeHtml(typeof item.title === 'string' ? item.title : uniqueName)}" width="${entry.width || ''}" height="${entry.height || ''}" loading="lazy" decoding="async" />\n` +
            `</picture>`
        );

        exportedCount++;
      }

      if (exportedCount === 0) {
        res.status(404).json({ error: 'Selected assets expired from server cache. Re-optimize and export again.' });
        return;
      }

      zip.file('manifest.json', JSON.stringify({ exportedAt: new Date().toISOString(), count: exportedCount, assets: manifest }, null, 2));
      zip.file(
        'responsive-snippets.html',
        `<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8"><title>CartPress Responsive Snippets</title></head>\n<body>\n${snippetBlocks.join('\n\n')}\n</body>\n</html>\n`
      );

      const zipBuffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });

      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="cartpress-optimized-assets.zip"');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(zipBuffer);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'ZIP export failed',
      });
    }
  });

  // Shopify Admin connection status
  app.get('/api/shopify/admin/status', (req, res) => {
    res.json(getShopifyAdminStatus(req.headers.authorization));
  });

  // Generate Shopify OAuth URL (popup opens Shopify directly)
  app.get('/api/shopify/oauth/url', (req, res) => {
    try {
      const shop = typeof req.query.shop === 'string' ? req.query.shop : '';
      const url = createShopifyOAuthUrl(shop);
      res.json({ url });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Could not build Shopify OAuth URL',
      });
    }
  });

  // Shopify OAuth callback (handles trailing slash variations)
  app.get(['/api/shopify/oauth/callback', '/api/shopify/oauth/callback/'], async (req, res) => {
    let targetOrigin: string;
    try {
      targetOrigin = JSON.stringify(new URL(getRedirectUri()).origin);
    } catch {
      res.status(500).send('Configure APP_URL before connecting Shopify.');
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    try {
      const session = await completeShopifyOAuthCallback(req.query as Record<string, unknown>);
      const payload = JSON.stringify({
        type: 'SHOPIFY_OAUTH_SUCCESS',
        bearerToken: session.bearerToken,
        shopDomain: session.shopDomain,
        scopes: session.scopes,
      }).replace(/</g, '\\u003c');

      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(`<!doctype html>
<html>
  <body style="font-family: system-ui, sans-serif; padding: 24px; color: #0f172a;">
    <p>Shopify store connected. Returning to CartPress...</p>
    <script>
      if (window.opener) {
        window.opener.postMessage(${payload}, ${targetOrigin});
        window.close();
      } else {
        window.location.href = '/';
      }
    </script>
  </body>
</html>`);
    } catch (err) {
      const errMsg = JSON.stringify({
        type: 'SHOPIFY_OAUTH_ERROR',
        error: err instanceof Error ? err.message : 'Shopify OAuth callback failed',
      }).replace(/</g, '\\u003c');
      res.status(400).setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(`<!doctype html>
<html>
  <body style="font-family: system-ui, sans-serif; padding: 24px; color: #991b1b;">
    <p>Could not connect Shopify Admin.</p>
    <script>
      if (window.opener) {
        window.opener.postMessage(${errMsg}, ${targetOrigin});
        window.close();
      }
    </script>
  </body>
</html>`);
    }
  });

  app.post('/api/shopify/oauth/disconnect', (req, res) => {
    revokeBearerSession(req.headers.authorization);
    res.json({ ok: true });
  });

  // List products from connected Shopify Admin for manual target assignment
  app.get('/api/shopify/admin/products', async (req, res) => {
    const auth = resolveAdminAuth(req.headers.authorization);
    if (!auth) {
      res.status(401).json({ error: 'Connect your Shopify Admin store first.' });
      return;
    }

    try {
      const q = typeof req.query.q === 'string' ? req.query.q : '';
      const products = await listAdminProducts(auth.shopDomain, auth.accessToken, q);
      res.json({ products });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to list Shopify products',
      });
    }
  });

  // List collections from connected Shopify Admin via GraphQL
  app.get('/api/shopify/admin/collections', async (req, res) => {
    const auth = resolveAdminAuth(req.headers.authorization);
    if (!auth) {
      res.status(401).json({ error: 'Connect your Shopify Admin store first.' });
      return;
    }

    try {
      const collections = await listAdminCollections(auth.shopDomain, auth.accessToken);
      res.json({ collections });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to list Shopify collections',
      });
    }
  });

  // Fetch images directly from the connected Shopify store via Admin GraphQL API
  app.post('/api/shopify/admin/fetch', async (req, res) => {
    const auth = resolveAdminAuth(req.headers.authorization);
    if (!auth) {
      res.status(401).json({ error: 'Connect your Shopify Admin store first.' });
      return;
    }

    try {
      const { scope, collectionGid, searchQuery, limit, maxKBThreshold } = req.body as {
        scope?: DiscoverScope;
        collectionGid?: string;
        searchQuery?: string;
        limit?: number;
        maxKBThreshold?: number;
      };

      const allowedScopes = new Set<DiscoverScope>(['all', 'products', 'collections', 'storefront']);
      const safeScope: DiscoverScope = scope && allowedScopes.has(scope) ? scope : 'all';
      const safeThreshold =
        typeof maxKBThreshold === 'number' && Number.isFinite(maxKBThreshold)
          ? Math.max(20, Math.min(3000, maxKBThreshold))
          : 200;
      const safeLimit =
        typeof limit === 'number' && Number.isFinite(limit)
          ? Math.max(1, Math.min(500, limit))
          : 100;

      const result = await fetchStoreImagesViaGraphql({
        shopDomain: auth.shopDomain,
        accessToken: auth.accessToken,
        scope: safeScope,
        collectionGid: typeof collectionGid === 'string' && collectionGid.trim() ? collectionGid.trim() : undefined,
        searchQuery: typeof searchQuery === 'string' ? searchQuery : '',
        limit: safeLimit,
        maxKBThreshold: safeThreshold,
      });

      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'GraphQL store fetch failed',
      });
    }
  });

  // Push an optimized asset directly to Shopify Product Media, Collection Cover, or Content > Files
  app.post('/api/shopify/admin/push', async (req, res) => {
    const auth = resolveAdminAuth(req.headers.authorization);
    if (!auth) {
      res.status(401).json({ error: 'Connect your Shopify Admin store first.' });
      return;
    }

    try {
      const { cacheId, alt, sourceUrl, binding, options } = req.body as {
        cacheId?: string;
        alt?: string;
        sourceUrl?: string;
        binding?: ShopifyBinding;
        options?: Partial<ShopifyPushOptions>;
      };

      if (!cacheId || typeof cacheId !== 'string') {
        res.status(400).json({ error: 'cacheId is required' });
        return;
      }

      const result = await pushOptimizedAssetToShopify({
        shopDomain: auth.shopDomain,
        accessToken: auth.accessToken,
        cacheId,
        alt: typeof alt === 'string' ? alt : '',
        sourceUrl: typeof sourceUrl === 'string' ? sourceUrl : '',
        binding,
        options: {
          replaceOriginal: options?.replaceOriginal !== undefined ? Boolean(options.replaceOriginal) : true,
          preservePosition: options?.preservePosition !== undefined ? Boolean(options.preservePosition) : true,
          targetOverride: options?.targetOverride,
        },
      });

      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to upload optimized image to Shopify',
      });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`CartPress server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
