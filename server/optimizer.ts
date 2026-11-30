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
  createdAt: number;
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
          quality: Math.max(38, quality - 10),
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
  const sampleW = Math.min(width, 640);
  const sampleH = Math.max(1, Math.round((height / width) * sampleW));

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

  // Resolve target format safely
  let targetFormat: Exclude<OutputFormat, 'auto'>;
  if (policy.format === 'auto') {
    targetFormat = 'webp';
  } else if (policy.format === 'jpeg' && hasAlpha) {
    // Preserve transparency safely by using WebP instead of flattening alpha to black/white
    targetFormat = 'webp';
  } else {
    targetFormat = policy.format;
  }

  const targetMinBytes = Math.max(10, policy.targetMinKB) * 1024;
  const targetMaxBytes = Math.max(targetMinBytes + 5 * 1024, policy.targetMaxKB * 1024);
  const qualityFloor = Math.max(45, Math.min(92, policy.minQuality));
  const qualityCeiling = 90;

  // Candidate max dimensions: start at policy.maxDimension (or original max), then step down only if
  // even qualityFloor cannot satisfy targetMaxBytes without introducing artifacts.
  const origMaxDim = Math.max(origWidth, origHeight);
  const initialMaxDim = policy.maxDimension > 0 ? Math.min(origMaxDim, policy.maxDimension) : origMaxDim;
  const dimCandidates = [initialMaxDim];
  for (const fallbackDim of [1600, 1400, 1200, 960]) {
    if (fallbackDim < initialMaxDim) {
      dimCandidates.push(fallbackDim);
    }
  }

  let bestBuffer: Buffer = originalBuffer;
  let bestQuality = qualityCeiling;
  let bestWidth = origWidth;
  let bestHeight = origHeight;
  let referenceResizedBuffer: Buffer = originalBuffer;
  let budgetOutcome: OptimizedResult['budgetOutcome'] = 'in-target';

  for (let dIdx = 0; dIdx < dimCandidates.length; dIdx++) {
    const maxDim = dimCandidates[dIdx];
    const resizedPipeline = sharp(originalBuffer)
      .rotate()
      .toColourspace('srgb')
      .resize({
        width: maxDim,
        height: maxDim,
        fit: 'inside',
        withoutEnlargement: true,
        kernel: sharp.kernel.lanczos3,
      });

    const resizedInfo = await resizedPipeline.clone().png({ compressionLevel: 1 }).toBuffer({ resolveWithObject: true });
    const curWidth = resizedInfo.info.width;
    const curHeight = resizedInfo.info.height;
    referenceResizedBuffer = resizedInfo.data;

    // Step 1: Test high-quality ceiling (Q=88) first
    const highBuf = await encodeAtQuality(resizedPipeline, targetFormat, 88, policy.stripMetadata);
    if (highBuf.byteLength <= targetMaxBytes) {
      if (policy.neverBloat || highBuf.byteLength >= targetMinBytes) {
        bestBuffer = highBuf;
        bestQuality = 88;
        bestWidth = curWidth;
        bestHeight = curHeight;
        budgetOutcome = highBuf.byteLength < targetMinBytes ? 'under-budget-optimal' : 'in-target';
        break;
      }
      // If user explicitly wants higher byte utilization inside [min, max], test Q=94
      const ultraBuf = await encodeAtQuality(resizedPipeline, targetFormat, 94, policy.stripMetadata);
      bestBuffer = ultraBuf.byteLength <= targetMaxBytes ? ultraBuf : highBuf;
      bestQuality = ultraBuf.byteLength <= targetMaxBytes ? 94 : 88;
      bestWidth = curWidth;
      bestHeight = curHeight;
      budgetOutcome = bestBuffer.byteLength < targetMinBytes ? 'under-budget-optimal' : 'in-target';
      break;
    }

    // Step 2: Test quality floor; if still over targetMaxBytes and we have smaller dimension steps, step down dimensions
    const floorBuf = await encodeAtQuality(resizedPipeline, targetFormat, qualityFloor, policy.stripMetadata);
    if (floorBuf.byteLength > targetMaxBytes) {
      if (dIdx < dimCandidates.length - 1) {
        continue; // Step down dimension instead of crushing visual quality below floor
      }
      bestBuffer = floorBuf;
      bestQuality = qualityFloor;
      bestWidth = curWidth;
      bestHeight = curHeight;
      budgetOutcome = 'best-effort-floor';
      break;
    }

    // Step 3: Binary search between qualityFloor and 88 to hit target midpoint (~175 KB)
    const targetIdealBytes = (targetMinBytes + targetMaxBytes) / 2;
    let low = qualityFloor;
    let high = 88;
    bestBuffer = floorBuf;
    bestQuality = qualityFloor;
    bestWidth = curWidth;
    bestHeight = curHeight;

    for (let iter = 0; iter < 6 && low <= high; iter++) {
      const mid = Math.round((low + high) / 2);
      const candidateBuf = await encodeAtQuality(resizedPipeline, targetFormat, mid, policy.stripMetadata);

      if (candidateBuf.byteLength <= targetMaxBytes) {
        // Prefer the highest quality that stays <= targetMaxBytes
        if (candidateBuf.byteLength >= targetMinBytes) {
          bestBuffer = candidateBuf;
          bestQuality = mid;
          low = mid + 1;
        } else {
          bestBuffer = candidateBuf;
          bestQuality = mid;
          low = mid + 1;
        }
      } else {
        high = mid - 1;
      }

      if (
        bestBuffer.byteLength >= targetMinBytes &&
        bestBuffer.byteLength <= targetMaxBytes &&
        Math.abs(bestBuffer.byteLength - targetIdealBytes) < 8 * 1024
      ) {
        // Close enough to target sweet spot; try nudging higher only if low <= high
      }
    }
    budgetOutcome = bestBuffer.byteLength <= targetMaxBytes ? 'in-target' : 'best-effort-floor';
    break;
  }

  // Never output a file larger than the original if original was already smaller and format matches
  if (bestBuffer.byteLength >= originalBuffer.byteLength && origFormat === targetFormat && !policy.stripMetadata) {
    bestBuffer = originalBuffer;
    bestWidth = origWidth;
    bestHeight = origHeight;
    budgetOutcome = 'under-budget-optimal';
  }

  const psnrDb = await computePsnrDb(referenceResizedBuffer, bestBuffer, bestWidth, bestHeight);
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
      const varQuality = Math.min(86, Math.max(qualityFloor, bestQuality));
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
  const originalMimeType = origMimeMap[origFormat] || 'image/jpeg';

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
    createdAt: Date.now(),
  });

  const savingsPercent =
    originalBuffer.byteLength > 0
      ? Math.round(((originalBuffer.byteLength - bestBuffer.byteLength) / originalBuffer.byteLength) * 1000) / 10
      : 0;

  return {
    cacheId,
    format: targetFormat,
    mimeType,
    extension: ext,
    originalBytes: originalBuffer.byteLength,
    originalWidth: origWidth,
    originalHeight: origHeight,
    originalFormat: origFormat,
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
