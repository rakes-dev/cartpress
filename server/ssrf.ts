import http from 'node:http';
import https from 'node:https';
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
  if (a === 198 && b === 51 && parts[2] === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && parts[2] === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function isPrivateOrReservedIPv6(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (normalized === '::' || normalized === '::1') return true;
  if (normalized.startsWith('::ffff:')) {
    const mapped = normalized.slice(7);
    return !net.isIPv4(mapped) || isPrivateOrReservedIPv4(mapped);
  }
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // fc00::/7 unique local
  if (normalized.startsWith('fe8') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')) {
    return true; // fe80::/10 link-local
  }
  if (normalized.startsWith('ff')) return true; // multicast
  // Permit only global unicast space, excluding transition and documentation ranges.
  return !/^[23][0-9a-f]{3}:/.test(normalized) || /^(2001:0:|2001:db8:|2002:)/.test(normalized);
}

export function isBlockedIp(ip: string): boolean {
  const version = net.isIP(ip);
  if (version === 4) return isPrivateOrReservedIPv4(ip);
  if (version === 6) return isPrivateOrReservedIPv6(ip);
  return true;
}

async function resolvePublicTarget(rawUrl: string): Promise<{ url: URL; address: string }> {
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
    return { url: parsed, address: hostname };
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

  return { url: parsed, address: resolved[0].address };
}

export async function validateSafePublicUrl(rawUrl: string): Promise<URL> {
  return (await resolvePublicTarget(rawUrl)).url;
}

export interface SafeFetchOptions {
  maxBytes?: number;
  timeoutMs?: number;
  accept?: string;
  maxRedirects?: number;
}

async function requestPublicUrl(rawUrl: string, method: 'GET' | 'HEAD', options: SafeFetchOptions) {
  const maxBytes = options.maxBytes ?? 25 * 1024 * 1024;
  const signal = AbortSignal.timeout(options.timeoutMs ?? 15000);
  const maxRedirects = options.maxRedirects ?? 4;
  let currentUrl = rawUrl;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const { url, address } = await resolvePublicTarget(currentUrl);
    const transport = url.protocol === 'https:' ? https : http;
    const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const request = transport.request(url, {
        method,
        signal,
        agent: false,
        family: net.isIP(address),
        lookup: (_hostname, _options, callback) => callback(null, address, net.isIP(address)),
        headers: {
          'User-Agent': 'CartPress-ImageOptimizer/1.0',
          Accept: options.accept ?? '*/*',
          'Accept-Encoding': 'identity',
        },
      }, resolve);
      request.once('error', reject);
      request.end();
    });
    const status = response.statusCode ?? 0;
    const { location } = response.headers;
    if ([301, 302, 303, 307, 308].includes(status) && location) {
      response.destroy();
      currentUrl = new URL(location, url).toString();
      continue;
    }
    if (status < 200 || status >= 300) {
      response.destroy();
      throw new Error(`Upstream returned HTTP ${status}`);
    }

    const declared = Number(response.headers['content-length']);
    const contentLength = Number.isFinite(declared) && declared >= 0 ? declared : undefined;
    const contentType = response.headers['content-type'] ?? '';
    const metadata = { contentLength, contentType, finalUrl: url.toString(), status };
    if (method === 'HEAD') {
      response.destroy();
      return { ...metadata, buffer: Buffer.alloc(0) };
    }
    if (contentLength !== undefined && contentLength > maxBytes) {
      response.destroy();
      throw new Error('Remote payload exceeds maximum size');
    }

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    for await (const chunk of response) {
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) throw new Error('Remote payload exceeds maximum size');
      chunks.push(chunk);
    }
    return { ...metadata, buffer: Buffer.concat(chunks, totalBytes) };
  }

  throw new Error('Too many redirects');
}

export async function safeFetch(rawUrl: string, options: SafeFetchOptions = {}) {
  return requestPublicUrl(rawUrl, 'GET', options);
}

export async function safeHead(rawUrl: string, timeoutMs = 5000) {
  const { contentLength, contentType, finalUrl, status } = await requestPublicUrl(rawUrl, 'HEAD', {
    timeoutMs,
    maxRedirects: 3,
    accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8',
  });
  return { contentLength, contentType, finalUrl, status };
}
