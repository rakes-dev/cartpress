import dns from 'node:dns/promises';
import net from 'node:net';

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata',
]);

function isPrivateOrReservedIPv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && parts[2] === 2) return true; // TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function isPrivateOrReservedIPv6(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (normalized === '::' || normalized === '::1') return true;
  if (normalized.startsWith('::ffff:')) {
    const mapped = normalized.slice(7);
    if (net.isIPv4(mapped)) {
      return isPrivateOrReservedIPv4(mapped);
    }
  }
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // fc00::/7 unique local
  if (normalized.startsWith('fe8') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')) {
    return true; // fe80::/10 link-local
  }
  if (normalized.startsWith('ff')) return true; // multicast
  return false;
}

export function isBlockedIp(ip: string): boolean {
  const version = net.isIP(ip);
  if (version === 4) return isPrivateOrReservedIPv4(ip);
  if (version === 6) return isPrivateOrReservedIPv6(ip);
  return true;
}

export async function validateSafePublicUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid URL format');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only http and https URLs are permitted');
  }

  if (parsed.username || parsed.password) {
    throw new Error('URLs with embedded credentials are not permitted');
  }

  if (parsed.port && parsed.port !== '80' && parsed.port !== '443') {
    throw new Error('Non-standard ports are not permitted');
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname || BLOCKED_HOSTNAMES.has(hostname) || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    throw new Error('Local or internal hostnames are not permitted');
  }

  if (net.isIP(hostname)) {
    if (isBlockedIp(hostname)) {
      throw new Error('Private or reserved IP addresses are not permitted');
    }
    return parsed;
  }

  const resolved = await dns.lookup(hostname, { all: true });
  if (!resolved || resolved.length === 0) {
    throw new Error(`Could not resolve hostname: ${hostname}`);
  }

  for (const record of resolved) {
    if (isBlockedIp(record.address)) {
      throw new Error('Target host resolves to a private or reserved network address');
    }
  }

  return parsed;
}

export interface SafeFetchOptions {
  maxBytes?: number;
  timeoutMs?: number;
  accept?: string;
  maxRedirects?: number;
}

export async function safeFetch(rawUrl: string, options: SafeFetchOptions = {}): Promise<{
  buffer: Buffer;
  contentType: string;
  finalUrl: string;
  status: number;
}> {
  const maxBytes = options.maxBytes ?? 25 * 1024 * 1024;
  const timeoutMs = options.timeoutMs ?? 15000;
  const maxRedirects = options.maxRedirects ?? 4;

  let currentUrl = rawUrl;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const validated = await validateSafePublicUrl(currentUrl);
    const response = await fetch(validated.toString(), {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        'User-Agent': 'CartPress-ImageOptimizer/1.0 (+https://shopify.dev)',
        Accept: options.accept ?? '*/*',
      },
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) {
        throw new Error(`Redirect response (${response.status}) missing Location header`);
      }
      currentUrl = new URL(location, validated).toString();
      continue;
    }

    if (!response.ok) {
      throw new Error(`Upstream returned HTTP ${response.status}`);
    }

    const contentLengthHeader = response.headers.get('content-length');
    if (contentLengthHeader) {
      const declared = Number(contentLengthHeader);
      if (!Number.isNaN(declared) && declared > maxBytes) {
        throw new Error(`Remote payload exceeds maximum size (${Math.round(maxBytes / (1024 * 1024))} MB)`);
      }
    }

    const reader = response.body?.getReader();
    if (!reader) {
      const arr = await response.arrayBuffer();
      if (arr.byteLength > maxBytes) {
        throw new Error(`Remote payload exceeds maximum size`);
      }
      return {
        buffer: Buffer.from(arr),
        contentType: response.headers.get('content-type') || '',
        finalUrl: validated.toString(),
        status: response.status,
      };
    }

    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel();
          throw new Error(`Remote payload exceeded ${Math.round(maxBytes / (1024 * 1024))} MB limit`);
        }
        chunks.push(value);
      }
    }

    return {
      buffer: Buffer.concat(chunks),
      contentType: response.headers.get('content-type') || '',
      finalUrl: validated.toString(),
      status: response.status,
    };
  }

  throw new Error('Too many redirects');
}

export async function safeHead(rawUrl: string, timeoutMs = 5000): Promise<{
  contentLength?: number;
  contentType: string;
  finalUrl: string;
  status: number;
}> {
  let currentUrl = rawUrl;

  for (let hop = 0; hop <= 3; hop++) {
    const validated = await validateSafePublicUrl(currentUrl);
    const response = await fetch(validated.toString(), {
      method: 'HEAD',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        'User-Agent': 'CartPress-ImageOptimizer/1.0 (+https://shopify.dev)',
        Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8',
      },
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) {
        throw new Error(`Redirect response (${response.status}) missing Location header`);
      }
      currentUrl = new URL(location, validated).toString();
      continue;
    }

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const lenHeader = response.headers.get('content-length');
    const parsedLen = lenHeader ? Number(lenHeader) : NaN;

    return {
      contentLength: Number.isFinite(parsedLen) && parsedLen > 0 ? parsedLen : undefined,
      contentType: response.headers.get('content-type') || '',
      finalUrl: validated.toString(),
      status: response.status,
    };
  }

  throw new Error('Too many redirects');
}

