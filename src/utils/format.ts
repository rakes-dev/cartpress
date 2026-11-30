export function formatBytes(bytes?: number): string {
  if (bytes === undefined || bytes === null || Number.isNaN(bytes)) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(2)} MB`;
}

export function formatDimensions(w?: number, h?: number): string {
  if (!w || !h) return '—';
  return `${w}×${h}`;
}

export function estimateLoadTimeMs(bytes: number, mbps: number): string {
  if (!bytes || bytes <= 0) return '—';
  const bits = bytes * 8;
  const bitsPerSec = mbps * 1_000_000;
  const ms = Math.round((bits / bitsPerSec) * 1000);
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

export function buildShopifyCdnResizedUrl(canonicalUrl: string, width: number): string {
  try {
    const url = new URL(canonicalUrl);
    url.searchParams.set('width', String(width));
    return url.toString();
  } catch {
    return canonicalUrl;
  }
}
