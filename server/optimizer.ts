import crypto from 'node:crypto';
import sharp, { type Sharp } from 'sharp';
import type { OptimizationPolicy, OptimizedResult, OutputFormat, ResponsiveVariantInfo } from '../src/types.ts';
import { safeFetch } from './ssrf.ts';

interface CachedImageEntry {
  cacheId: string;
  optimizedBuffer: Buffer;
  originalBuffer: Buffer;
  originalMimeType: string;
  mimeType: string;
  extension: string;
  filename: string;
  responsiveBuffers?: Map<number, Buffer>;
  width: number;
  height: number;
  psnrDb: number;
  savingsPercent: number;
}

const MAX_CACHE_ENTRIES = 120;
const imageCache = new Map<string, CachedImageEntry>();

function setCacheEntry(entry: CachedImageEntry) {
  if (imageCache.has(entry.cacheId)) {
    imageCache.delete(entry.cacheId);
  }
  while (imageCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = imageCache.keys().next().value;
    if (!oldestKey) break;
    imageCache.delete(oldestKey);
  }
  imageCache.set(entry.cacheId, entry);
}

export function getCachedImageEntry(cacheId: string): CachedImageEntry | undefined {
  return imageCache.get(cacheId);
}

const FORMAT_MIME: Record<Exclude<OutputFormat, 'auto'>, { mimeType: string; ext: string }> = {
  webp: { mimeType: 'image/webp', ext: 'webp' },
  avif: { mimeType: 'image/avif', ext: 'avif' },
  jpeg: { mimeType: 'image/jpeg', ext: 'jpg' },
  png: { mimeType: 'image/png', ext: 'png' },
};

async function encodeAtQuality(
  basePipeline: Sharp,
  format: Exclude<OutputFormat, 'auto'>,
  quality: number,
  stripMetadata: boolean
): Promise<Buffer> {
  let instance = basePipeline.clone();
  if (!stripMetadata) {
    instance = instance.keepMetadata();
  }

  switch (format) {
    case 'webp':
      return instance
        .webp({
          quality,
          effort: 4,
          smartSubsample: true,
        })
        .toBuffer();
    case 'avif':
      return instance
        .avif({
          quality,
          effort: 4,
          chromaSubsampling: quality >= 80 ? '4:4:4' : '4:2:0',
        })
        .toBuffer();
    case 'jpeg':
      return instance
        .jpeg({
          quality,
          mozjpeg: true,
          progressive: true,
          chromaSubsampling: quality >= 82 ? '4:4:4' : '4:2:0',
        })
        .toBuffer();
    case 'png':
      return instance
        .png({
          compressionLevel: 9,
          palette: true,
          quality,
          effort: 8,
        })
        .toBuffer();
  }
}

async function computePsnrDb(
  referenceBuffer: Buffer,
  compressedBuffer: Buffer,
  width: number,
  height: number
): Promise<number> {
  // Compare downsampled/exact RGB buffers (capped at 640px for sub-10ms computation)
  const scale = Math.min(1, 640 / Math.max(width, height));
  const sampleW = Math.max(1, Math.round(width * scale));
  const sampleH = Math.max(1, Math.round(height * scale));

  const [refRaw, cmpRaw] = await Promise.all([
    sharp(referenceBuffer)
      .resize(sampleW, sampleH, { fit: 'fill' })
      .removeAlpha()
      .toColourspace('srgb')
      .raw()
      .toBuffer(),
    sharp(compressedBuffer)
      .resize(sampleW, sampleH, { fit: 'fill' })
      .removeAlpha()
      .toColourspace('srgb')
      .raw()
      .toBuffer(),
  ]);

  const len = Math.min(refRaw.length, cmpRaw.length);
  if (len === 0) return 45;

  let sumSq = 0;
  for (let i = 0; i < len; i++) {
    const diff = refRaw[i] - cmpRaw[i];
    sumSq += diff * diff;
  }

  const mse = sumSq / len;
  if (mse <= 0.01) return 52.0;
  const psnr = 10 * Math.log10((255 * 255) / mse);
  return Math.round(Math.min(52, Math.max(20, psnr)) * 10) / 10;
}

function classifyFidelity(psnrDb: number): OptimizedResult['fidelityLabel'] {
  if (psnrDb >= 42) return 'Visually Lossless';
  if (psnrDb >= 37.5) return 'High Fidelity';
  if (psnrDb >= 33.5) return 'Balanced Web';
  return 'Compact';
}

export async function fetchShopifySourceImage(
  canonicalUrl: string,
  fallbackUrl?: string
): Promise<{ buffer: Buffer; finalUrl: string }> {
  const tryUrl = async (url: string) => {
    const res = await safeFetch(url, {
      maxBytes: 25 * 1024 * 1024,
      timeoutMs: 16000,
      accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8',
    });
    if (res.contentType && !res.contentType.toLowerCase().startsWith('image/') && !res.contentType.includes('octet-stream')) {
      throw new Error(`Unexpected content-type: ${res.contentType}`);
    }
    return { buffer: res.buffer, finalUrl: res.finalUrl };
  };

  try {
    return await tryUrl(canonicalUrl);
  } catch (primaryErr) {
    if (fallbackUrl && fallbackUrl !== canonicalUrl) {
      return await tryUrl(fallbackUrl);
    }
    throw primaryErr;
  }
}

export async function optimizeImageBuffer(
  originalBuffer: Buffer,
  filename: string,
  policy: OptimizationPolicy
): Promise<OptimizedResult> {
  const startedAt = performance.now();

  const meta = await sharp(originalBuffer, { limitInputPixels: 100_000_000 }).metadata();
  const origWidth = meta.width || 1;
  const origHeight = meta.height || 1;
  const origFormat = (meta.format || 'unknown').toLowerCase();
  const hasAlpha = Boolean(meta.hasAlpha);

  if ((meta.pages ?? 1) > 1) {
    throw new Error('Animated and multi-page images are unsupported because optimization would discard frames.');
  }

  const formats: Exclude<OutputFormat, 'auto'>[] =
    policy.format === 'auto' ? ['webp', 'avif'] :
    policy.format === 'jpeg' && hasAlpha ? ['webp'] : [policy.format];
  const targetMinBytes = policy.targetMinKB * 1024;
  const targetMaxBytes = policy.targetMaxKB * 1024;
  const qualityFloor = policy.minQuality;
  const qualityCeiling = 94;
  const originalMax = Math.max(origWidth, origHeight);
  const initialMax = policy.maxDimension > 0 ? Math.min(originalMax, policy.maxDimension) : originalMax;
  const dimensions = [initialMax, ...[1600, 1400, 1200, 960].filter((size) => size < initialMax)];

  async function findCandidate(pipeline: Sharp, format: Exclude<OutputFormat, 'auto'>) {
    const encode = (quality: number) => encodeAtQuality(pipeline, format, quality, policy.stripMetadata);
    const high = await encode(qualityCeiling);
    if (high.length <= targetMaxBytes) return { buffer: high, quality: qualityCeiling, format };

    let quality = qualityFloor;
    let buffer = await encode(quality);
    if (buffer.length <= targetMaxBytes) {
      let low = quality + 1;
      let high = qualityCeiling - 1;
      while (low <= high) {
        const mid = Math.floor((low + high) / 2);
        const candidate = await encode(mid);
        if (candidate.length <= targetMaxBytes) {
          buffer = candidate;
          quality = mid;
          low = mid + 1;
        } else {
          high = mid - 1;
        }
      }
    }
    return { buffer, quality, format };
  }

  async function chooseOutput() {
    for (const maxDimension of dimensions) {
      const pipeline = sharp(originalBuffer, { limitInputPixels: 100_000_000 })
        .autoOrient()
        .toColourspace('srgb')
        .resize({ width: maxDimension, height: maxDimension, fit: 'inside', withoutEnlargement: true });
      const candidates = [];
      for (const format of formats) candidates.push(await findCandidate(pipeline, format));
      const fits = candidates.filter(({ buffer }) => buffer.length <= targetMaxBytes);
      if (!fits.length && maxDimension !== dimensions.at(-1)) continue;

      const reference = await pipeline.clone().png({ compressionLevel: 1 }).toBuffer({ resolveWithObject: true });
      const { width, height } = reference.info;
      const scored = await Promise.all((fits.length ? fits : candidates).map(async (candidate) => ({
        ...candidate,
        width,
        height,
        psnrDb: await computePsnrDb(reference.data, candidate.buffer, width, height),
      })));
      scored.sort((a, b) => {
        const sizeDifference = a.buffer.length - b.buffer.length;
        if (!fits.length || (policy.neverBloat && Math.abs(a.psnrDb - b.psnrDb) < 0.5)) return sizeDifference;
        return b.psnrDb - a.psnrDb || sizeDifference;
      });
      return scored[0];
    }
    throw new Error('Could not encode image');
  }

  const output = await chooseOutput();
  const sourceFormat = origFormat === 'heif' && meta.compression === 'av1' ? 'avif' : origFormat;
  const canKeepSource = formats.some((format) => format === sourceFormat) &&
    !policy.stripMetadata && (meta.orientation ?? 1) === 1 && originalMax <= initialMax;
  if (policy.neverBloat && output.buffer.length > originalBuffer.length && canKeepSource) {
    output.buffer = originalBuffer;
    output.format = sourceFormat as Exclude<OutputFormat, 'auto'>;
    output.width = origWidth;
    output.height = origHeight;
    output.psnrDb = 52;
  }

  const { buffer: bestBuffer, quality: bestQuality, width: bestWidth, height: bestHeight, psnrDb, format: targetFormat } = output;
  const budgetOutcome: OptimizedResult['budgetOutcome'] = bestBuffer.length > targetMaxBytes
    ? 'best-effort-floor'
    : bestBuffer.length < targetMinBytes ? 'under-budget-optimal' : 'in-target';
  const { mimeType, ext } = FORMAT_MIME[targetFormat];
  const baseName = filename.replace(/\.[^.]+$/, '');
  const outFilename = `${baseName}.${ext}`;

  // Optional multi-device responsive variants (480w, 960w, 1600w)
  const responsiveVariants: ResponsiveVariantInfo[] = [];
  const responsiveBuffers = new Map<number, Buffer>();

  if (policy.generateResponsiveWidths) {
    const widths = [480, 960, 1600].filter((w) => w < bestWidth);
    for (const w of widths) {
      const varPipe = sharp(originalBuffer)
        .rotate()
        .toColourspace('srgb')
        .resize({ width: w, fit: 'inside', withoutEnlargement: true, kernel: sharp.kernel.lanczos3 });
      const varMeta = await varPipe.clone().png({ compressionLevel: 1 }).toBuffer({ resolveWithObject: true });
      const varQuality = Math.max(qualityFloor, Math.min(86, bestQuality));
      const varBuf = await encodeAtQuality(varPipe, targetFormat, varQuality, policy.stripMetadata);
      responsiveVariants.push({
        width: varMeta.info.width,
        height: varMeta.info.height,
        bytes: varBuf.byteLength,
        quality: varQuality,
      });
      responsiveBuffers.set(varMeta.info.width, varBuf);
    }
  }

  const origMimeMap: Record<string, string> = {
    jpeg: 'image/jpeg',
    jpg: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp',
    avif: 'image/avif',
    gif: 'image/gif',
    tiff: 'image/tiff',
  };
  const originalMimeType = origMimeMap[sourceFormat] || 'image/jpeg';

  const savingsPercent =
    originalBuffer.byteLength > 0
      ? Math.round(((originalBuffer.byteLength - bestBuffer.byteLength) / originalBuffer.byteLength) * 1000) / 10
      : 0;

  const cacheId = crypto.randomBytes(10).toString('hex');
  setCacheEntry({
    cacheId,
    optimizedBuffer: bestBuffer,
    originalBuffer,
    originalMimeType,
    mimeType,
    extension: ext,
    filename: outFilename,
    responsiveBuffers: responsiveBuffers.size > 0 ? responsiveBuffers : undefined,
    width: bestWidth,
    height: bestHeight,
    psnrDb,
    savingsPercent,
  });

  return {
    cacheId,
    format: targetFormat,
    mimeType,
    extension: ext,
    originalBytes: originalBuffer.byteLength,
    originalWidth: origWidth,
    originalHeight: origHeight,
    originalFormat: sourceFormat,
    optimizedBytes: bestBuffer.byteLength,
    optimizedWidth: bestWidth,
    optimizedHeight: bestHeight,
    qualityUsed: bestQuality,
    psnrDb,
    fidelityLabel: classifyFidelity(psnrDb),
    savingsPercent,
    budgetOutcome,
    processingMs: Math.round(performance.now() - startedAt),
    responsiveVariants: responsiveVariants.length > 0 ? responsiveVariants : undefined,
  };
}
