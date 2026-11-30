import {
  MetaPromptError,
  isReservedHeader,
  redactSecrets,
  type ErrorCode,
  type ProviderTarget,
  type RequestContext,
} from '@metaprompt/core';
import { presetFor } from './presets.ts';

export const DEFAULT_TIMEOUT_MS = 60_000;
export const DISCOVERY_TIMEOUT_MS = 20_000;
const MAX_RESPONSE_CHARS = 8_000_000;

export type RequestPurpose = 'models' | 'completion' | 'key';

export interface JsonRequest {
  url: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: unknown;
  purpose: RequestPurpose;
  timeoutMs?: number;
}

export interface JsonResponse {
  status: number;
  headers: Headers;
  body: unknown;
}

type ErrorClassifier = (status: number, body: unknown, message: string) => ErrorCode | undefined;

export function secretsOf(target: ProviderTarget): string[] {
  return [target.secrets.apiKey ?? '', ...Object.values(target.secrets.headers ?? {})].filter(Boolean);
}

/**
 * Builds request headers. Order matters: user custom headers first, then the
 * fixed preset headers, then auth, then protocol headers, so nothing the user
 * typed can override authentication or protocol headers.
 */
export function buildHeaders(
  target: ProviderTarget,
  protocolHeaders: Record<string, string> = {},
): Record<string, string> {
  const headers: Record<string, string> = { accept: 'application/json' };
  for (const [name, value] of Object.entries(target.secrets.headers ?? {})) {
    if (!isReservedHeader(name) && typeof value === 'string') headers[name] = value;
  }
  Object.assign(headers, presetFor(target.config.presetId).fixedHeaders ?? {});
  const key = target.secrets.apiKey?.trim();
  if (key) {
    switch (target.config.authStyle) {
      case 'bearer':
        headers.authorization = `Bearer ${key}`;
        break;
      case 'x-api-key':
        headers['x-api-key'] = key;
        break;
      case 'api-key':
        headers['api-key'] = key;
        break;
      case 'x-goog-api-key':
        headers['x-goog-api-key'] = key;
        break;
      case 'none':
        break;
    }
  }
  Object.assign(headers, protocolHeaders);
  return headers;
}

export function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const date = Date.parse(value);
  if (!Number.isNaN(date)) return Math.max(0, date - Date.now());
  return undefined;
}

/** Pulls a human-readable message out of the many error shapes providers use. */
export function extractErrorMessage(body: unknown): string {
  if (typeof body === 'string') return body;
  if (!body || typeof body !== 'object') return '';
  const b = body as Record<string, unknown>;
  const error = b.error;
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object') {
    const message = (error as Record<string, unknown>).message;
    if (typeof message === 'string') return message;
  }
  if (typeof b.message === 'string') return b.message;
  if (typeof b.detail === 'string') return b.detail;
  if (Array.isArray(b.detail)) {
    return b.detail
      .map((d) => (d && typeof d === 'object' && typeof (d as { msg?: unknown }).msg === 'string' ? (d as { msg: string }).msg : ''))
      .filter(Boolean)
      .join('; ');
  }
  if (typeof b.title === 'string') return b.title;
  return '';
}

/** Maps an HTTP failure to a typed error. `classify` lets adapters add protocol-specific rules. */
export function mapHttpError(
  status: number,
  body: unknown,
  headers: Headers | null,
  options: { purpose: RequestPurpose; providerName: string; secrets: readonly string[]; classify?: ErrorClassifier },
): MetaPromptError {
  const raw = extractErrorMessage(body) || `HTTP ${status}`;
  const message = redactSecrets(raw, options.secrets).slice(0, 300);
  const retryAfterMs = parseRetryAfter(headers?.get('retry-after') ?? null);
  const detailText = typeof body === 'object' && body !== null ? JSON.stringify(body) : String(body ?? '');

  let code = options.classify?.(status, body, message);
  if (!code) {
    if (status === 400) {
      if (/API_KEY_INVALID|api key not valid|invalid api key|incorrect api key/i.test(detailText)) code = 'AUTH_FAILED';
      else if (/FAILED_PRECONDITION|location is not supported|not available in your (?:country|region)/i.test(detailText)) code = 'FORBIDDEN';
      else if (/context|too long|too many tokens|maximum context|token limit|prompt is too long/i.test(message)) code = 'CONTEXT_TOO_LONG';
      else if (/credit balance|billing|spend limit|insufficient (?:funds|credits|balance)/i.test(message)) code = 'INSUFFICIENT_CREDITS';
      else if (/model\b.*\b(?:not found|does not exist|not supported|unknown|invalid)/i.test(message)) code = 'MODEL_NOT_FOUND';
      else code = 'BAD_REQUEST';
    } else if (status === 401) {
      code = /CORS requests are not allowed/i.test(message) ? 'FORBIDDEN' : 'AUTH_FAILED';
    } else if (status === 402) {
      code = 'INSUFFICIENT_CREDITS';
    } else if (status === 403) {
      code = /moderat|flagged|guardrail|safety/i.test(message) ? 'CONTENT_BLOCKED' : 'FORBIDDEN';
    } else if (status === 404) {
      if (options.purpose === 'models') code = 'DISCOVERY_UNSUPPORTED';
      else if (/model|endpoints? found/i.test(message)) code = 'MODEL_NOT_FOUND';
      else code = 'INVALID_CONFIG'; // usually a base URL without the right path (for example a missing /v1)
    } else if ((status === 405 || status === 501) && options.purpose === 'models') {
      code = 'DISCOVERY_UNSUPPORTED';
    } else if (status === 408 || status === 504 || status === 524) {
      code = 'TIMEOUT';
    } else if (status === 413) {
      code = 'CONTEXT_TOO_LONG';
    } else if (status === 422) {
      code = 'BAD_REQUEST';
    } else if (status === 429) {
      // "limit: 0" means the key has no quota at all for this model (e.g. not on the free tier).
      code = /enforced_spend_limit_reached|credit balance|limit:\s*0\b/i.test(detailText) ? 'INSUFFICIENT_CREDITS' : 'RATE_LIMITED';
    } else if (status === 503 || status === 529) {
      code = 'OVERLOADED';
    } else if (status >= 500) {
      code = 'SERVER_ERROR';
    } else {
      code = 'UNKNOWN';
    }
  }
  const errorOptions: { status: number; retryAfterMs?: number; providerName: string } = {
    status,
    providerName: options.providerName,
  };
  if (retryAfterMs !== undefined) errorOptions.retryAfterMs = retryAfterMs;
  return new MetaPromptError(code, message, errorOptions);
}

/**
 * Sends one JSON request with a timeout, cancellation, no cookies, no referrer
 * and no redirects (a redirect could carry the API key to another host).
 */
export async function requestJson(
  target: ProviderTarget,
  ctx: RequestContext,
  request: JsonRequest,
  classify?: ErrorClassifier,
): Promise<JsonResponse> {
  const providerName = target.config.name;
  const secrets = secretsOf(target);
  if (ctx.signal?.aborted) throw new MetaPromptError('CANCELLED', 'The request was cancelled.', { providerName });

  const controller = new AbortController();
  let timedOut = false;
  const timeoutMs = request.timeoutMs ?? ctx.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onAbort = () => controller.abort();
  ctx.signal?.addEventListener('abort', onAbort, { once: true });

  try {
    let response: Response;
    try {
      const init: RequestInit = {
        method: request.method,
        headers:
          request.body === undefined
            ? request.headers
            : { ...request.headers, 'content-type': 'application/json' },
        signal: controller.signal,
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'manual',
        referrerPolicy: 'no-referrer',
      };
      if (request.body !== undefined) init.body = JSON.stringify(request.body);
      response = await ctx.fetch(request.url, init);
    } catch (error) {
      if (timedOut) {
        throw new MetaPromptError('TIMEOUT', `No response within ${Math.round(timeoutMs / 1000)}s.`, { providerName });
      }
      if (ctx.signal?.aborted) throw new MetaPromptError('CANCELLED', 'The request was cancelled.', { providerName });
      let host = request.url;
      try {
        host = new URL(request.url).host;
      } catch {
        /* keep raw */
      }
      throw new MetaPromptError('NETWORK', `Could not connect to ${host}.`, { providerName, cause: error });
    }

    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
      throw new MetaPromptError(
        'INVALID_CONFIG',
        'The endpoint redirected to another address. Use the final address as the base URL.',
        { providerName, status: response.status },
      );
    }

    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      if (timedOut) {
        throw new MetaPromptError('TIMEOUT', `No response within ${Math.round(timeoutMs / 1000)}s.`, { providerName });
      }
      if (ctx.signal?.aborted) throw new MetaPromptError('CANCELLED', 'The request was cancelled.', { providerName });
      throw new MetaPromptError('NETWORK', 'The connection closed before the response finished.', { providerName, cause: error });
    }
    if (text.length > MAX_RESPONSE_CHARS) {
      throw new MetaPromptError('MALFORMED_RESPONSE', 'The response was unexpectedly large.', { providerName });
    }

    let body: unknown = text;
    if (text.trim()) {
      try {
        body = JSON.parse(text);
      } catch {
        if (response.ok) {
          throw new MetaPromptError('MALFORMED_RESPONSE', 'The provider did not return JSON.', {
            providerName,
            status: response.status,
          });
        }
      }
    } else {
      body = null;
    }

    if (!response.ok) {
      throw mapHttpError(response.status, body, response.headers, {
        purpose: request.purpose,
        providerName,
        secrets,
        ...(classify ? { classify } : {}),
      });
    }
    return { status: response.status, headers: response.headers, body };
  } finally {
    clearTimeout(timer);
    ctx.signal?.removeEventListener('abort', onAbort);
  }
}

export function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

export function malformed(target: ProviderTarget, what: string): MetaPromptError {
  return new MetaPromptError('MALFORMED_RESPONSE', `Unexpected ${what} format from ${target.config.name}.`, {
    providerName: target.config.name,
  });
}

export function finiteNumber(value: unknown): number | undefined {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : undefined;
}
