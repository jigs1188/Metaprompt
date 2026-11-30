/**
 * Validation for user-supplied provider settings. Pure and environment-free.
 */

export type HostClass = 'public' | 'loopback' | 'private' | 'link-local' | 'reserved';

export type UrlValidation =
  | {
      ok: true;
      /** Normalized base URL without a trailing slash. */
      url: string;
      origin: string;
      hostClass: HostClass;
      warnings: string[];
    }
  | { ok: false; reason: string };

function parseIPv4(host: string): number[] | null {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  return nums.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? nums : null;
}

function classifyIPv4([a, b]: number[]): HostClass {
  if (a === undefined || b === undefined) return 'reserved';
  if (a === 0) return 'reserved';
  if (a === 127) return 'loopback';
  if (a === 10) return 'private';
  if (a === 172 && b >= 16 && b <= 31) return 'private';
  if (a === 192 && b === 168) return 'private';
  if (a === 100 && b >= 64 && b <= 127) return 'private';
  if (a === 169 && b === 254) return 'link-local';
  if (a >= 224) return 'reserved';
  return 'public';
}

function expandIPv6(host: string): number[] | null {
  let text = host.toLowerCase();
  // IPv4-mapped tail, e.g. ::ffff:127.0.0.1 (normally normalized to hex by URL()).
  const v4Tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (v4Tail) {
    const v4 = parseIPv4(v4Tail[1]!);
    if (!v4) return null;
    text = text.replace(v4Tail[1]!, `${((v4[0]! << 8) | v4[1]!).toString(16)}:${((v4[2]! << 8) | v4[3]!).toString(16)}`);
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (missing < 0 || (halves.length === 1 && missing !== 0)) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...tail];
  const nums = groups.map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
  return nums.length === 8 && nums.every((n) => !Number.isNaN(n)) ? nums : null;
}

function classifyIPv6(groups: number[]): HostClass {
  const [g0 = 0, , , , , g5 = 0, g6 = 0, g7 = 0] = groups;
  const allZeroBefore = (n: number) => groups.slice(0, n).every((g) => g === 0);
  if (allZeroBefore(7) && g7 === 1) return 'loopback';
  if (allZeroBefore(8)) return 'reserved';
  const embedded = () => classifyIPv4([g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff]);
  if (allZeroBefore(5) && g5 === 0xffff) return embedded(); // ::ffff:a.b.c.d (IPv4-mapped)
  if (allZeroBefore(6)) return embedded(); // ::a.b.c.d (IPv4-compatible)
  if (g0 === 0x64 && groups[1] === 0xff9b && groups.slice(2, 6).every((g) => g === 0)) return embedded(); // NAT64
  if ((g0 & 0xffc0) === 0xfe80) return 'link-local';
  if ((g0 & 0xffc0) === 0xfec0) return 'private'; // deprecated site-local
  if ((g0 & 0xfe00) === 0xfc00) return 'private';
  if ((g0 & 0xff00) === 0xff00) return 'reserved';
  return 'public';
}

const PRIVATE_SUFFIXES = ['.local', '.lan', '.internal', '.intranet', '.home.arpa', '.localdomain', '.corp'];

export function classifyHost(hostname: string): HostClass {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (host.startsWith('[') && host.endsWith(']')) {
    const groups = expandIPv6(host.slice(1, -1));
    return groups ? classifyIPv6(groups) : 'reserved';
  }
  const v4 = parseIPv4(host);
  if (v4) return classifyIPv4(v4);
  if (host === 'localhost' || host.endsWith('.localhost')) return 'loopback';
  if (host === 'metadata.google.internal' || host === 'metadata') return 'link-local';
  if (!host.includes('.')) return 'private';
  if (PRIVATE_SUFFIXES.some((suffix) => host.endsWith(suffix))) return 'private';
  return 'public';
}

export interface UrlPolicy {
  /** Allow loopback and private-network hosts (self-hosted endpoints). */
  allowLocalNetwork: boolean;
}

/**
 * Validates a provider base URL.
 * - Public hosts must use https.
 * - Loopback and private-network hosts need an explicit opt-in.
 * - Link-local (cloud metadata) and reserved addresses are always rejected.
 * - Credentials, query strings and fragments are rejected.
 */
export function validateBaseUrl(input: string, policy: UrlPolicy): UrlValidation {
  const raw = input.trim();
  if (!raw) return { ok: false, reason: 'Enter a base URL.' };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: 'Enter a full URL, for example https://api.example.com/v1.' };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { ok: false, reason: 'Only http and https URLs are supported.' };
  }
  if (url.username || url.password) {
    return { ok: false, reason: 'Do not put credentials in the URL. Use the API key field instead.' };
  }
  if (url.search || url.hash) {
    return { ok: false, reason: 'The base URL cannot contain a query string or fragment.' };
  }
  const hostClass = classifyHost(url.hostname);
  if (hostClass === 'link-local' || hostClass === 'reserved') {
    return { ok: false, reason: 'This address is not allowed for security reasons.' };
  }
  const warnings: string[] = [];
  if (hostClass === 'loopback' || hostClass === 'private') {
    if (!policy.allowLocalNetwork) {
      return {
        ok: false,
        reason: 'This is a local or private-network address. Turn on "Local or private network" to use it.',
      };
    }
    if (url.protocol === 'http:' && hostClass === 'private') {
      warnings.push(
        'Firefox upgrades http:// requests to https:// for non-loopback addresses, so this endpoint may need https.',
      );
    }
  } else if (url.protocol !== 'https:') {
    return { ok: false, reason: 'Public endpoints must use https://.' };
  }
  const path = url.pathname.replace(/\/+$/, '');
  return { ok: true, url: `${url.origin}${path}`, origin: url.origin, hostClass, warnings };
}

/** Headers MetaPrompt sets itself or that browsers forbid. */
const RESERVED_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'x-goog-api-key',
  'api-key',
  'cookie',
  'set-cookie',
  'host',
  'origin',
  'referer',
  'content-length',
  'content-type',
  'connection',
  'keep-alive',
  'transfer-encoding',
  'te',
  'trailer',
  'upgrade',
  'expect',
  'accept-encoding',
  'accept-charset',
  'user-agent',
  'date',
  'via',
  'forwarded',
  'anthropic-version',
  'anthropic-dangerous-direct-browser-access',
]);

const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
export const MAX_CUSTOM_HEADERS = 10;

export type HeaderValidation =
  | { ok: true; headers: Record<string, string> }
  | { ok: false; reason: string };

export function validateCustomHeaders(entries: ReadonlyArray<{ name: string; value: string }>): HeaderValidation {
  const headers: Record<string, string> = {};
  const filled = entries.filter((e) => e.name.trim() || e.value.trim());
  if (filled.length > MAX_CUSTOM_HEADERS) {
    return { ok: false, reason: `Use at most ${MAX_CUSTOM_HEADERS} custom headers.` };
  }
  for (const { name: rawName, value: rawValue } of filled) {
    const name = rawName.trim();
    const value = rawValue.trim();
    const lower = name.toLowerCase();
    if (!name || !TOKEN.test(name) || name.length > 64) {
      return { ok: false, reason: `"${name || '(empty)'}" is not a valid header name.` };
    }
    if (RESERVED_HEADERS.has(lower) || lower.startsWith('sec-') || lower.startsWith('proxy-') || lower.startsWith('x-forwarded-')) {
      return {
        ok: false,
        reason: `"${name}" is set by MetaPrompt or the browser and cannot be overridden. Put your key in the API key field.`,
      };
    }
    if (/[\r\n\0]/.test(value) || value.length > 1024 || !/^[\x20-\x7e\t]*$/.test(value)) {
      return { ok: false, reason: `The value for "${name}" contains characters that are not allowed.` };
    }
    if (Object.keys(headers).some((existing) => existing.toLowerCase() === lower)) {
      return { ok: false, reason: `"${name}" is listed twice.` };
    }
    headers[name] = value;
  }
  return { ok: true, headers };
}

/** Defensive check applied again at request time. */
export function isReservedHeader(name: string): boolean {
  const lower = name.toLowerCase();
  return RESERVED_HEADERS.has(lower) || lower.startsWith('sec-') || lower.startsWith('proxy-');
}

export function validateModelId(input: string): { ok: true; id: string } | { ok: false; reason: string } {
  const id = input.trim();
  if (!id) return { ok: false, reason: 'Enter a model ID.' };
  if (id.length > 200) return { ok: false, reason: 'That model ID is too long.' };
  if (/[\s\0-\x1f\x7f]/.test(id)) return { ok: false, reason: 'Model IDs cannot contain spaces or control characters.' };
  return { ok: true, id };
}

/** Normalizes a website the user enables, such as "https://www.linkedin.com/feed" → "linkedin.com". */
export function normalizeSiteDomain(input: string): { ok: true; domain: string } | { ok: false; reason: string } {
  const host = input
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, '')
    .split(/[/?#]/)[0]!
    .replace(/:\d+$/, '')
    .replace(/^www\./, '')
    .replace(/\.$/, '');
  if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)) {
    return { ok: false, reason: 'Enter a valid domain, like linkedin.com' };
  }
  return { ok: true, domain: host };
}
