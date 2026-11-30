import { describe, expect, it } from 'vitest';
import {
  MetaPromptError,
  classifyHost,
  describeError,
  normalizeSiteDomain,
  redactSecrets,
  toErrorPayload,
  validateBaseUrl,
  validateCustomHeaders,
  validateModelId,
  type ErrorCode,
} from '../src/index.ts';

const STRICT = { allowLocalNetwork: false };
const LOCAL = { allowLocalNetwork: true };

describe('classifyHost', () => {
  it.each([
    ['api.openai.com', 'public'],
    ['localhost', 'loopback'],
    ['foo.localhost', 'loopback'],
    ['127.0.0.1', 'loopback'],
    ['127.10.0.5', 'loopback'],
    ['10.0.0.8', 'private'],
    ['172.16.4.1', 'private'],
    ['172.32.0.1', 'public'],
    ['192.168.1.20', 'private'],
    ['100.64.0.1', 'private'],
    ['169.254.169.254', 'link-local'],
    ['0.0.0.0', 'reserved'],
    ['224.0.0.1', 'reserved'],
    ['[::1]', 'loopback'],
    ['[::]', 'reserved'],
    ['[fe80::1]', 'link-local'],
    ['[fd12:3456::1]', 'private'],
    ['[::ffff:7f00:1]', 'loopback'],
    ['[::ffff:a9fe:a9fe]', 'link-local'],
    ['[2001:4860:4860::8888]', 'public'],
    ['nas.local', 'private'],
    ['intranet', 'private'],
    ['metadata.google.internal', 'link-local'],
    ['[::7f00:1]', 'loopback'],
    ['[fec0::1]', 'private'],
    ['[64:ff9b::a00:1]', 'private'],
    ['[64:ff9b::808:808]', 'public'],
  ])('%s → %s', (host, expected) => {
    expect(classifyHost(host)).toBe(expected);
  });
});

describe('validateBaseUrl', () => {
  it('accepts https public endpoints and strips trailing slashes', () => {
    expect(validateBaseUrl('https://example.com/v1/', STRICT)).toMatchObject({
      ok: true,
      url: 'https://example.com/v1',
      origin: 'https://example.com',
      hostClass: 'public',
    });
  });

  it.each([
    ['', 'Enter a base URL'],
    ['example.com/v1', 'full URL'],
    ['ftp://example.com', 'http and https'],
    ['http://example.com/v1', 'must use https'],
    ['https://user:pass@example.com', 'credentials'],
    ['https://example.com/v1?key=1', 'query string'],
    ['https://example.com/v1#x', 'query string or fragment'],
    ['http://169.254.169.254/latest', 'not allowed'],
    ['http://[fe80::1]/', 'not allowed'],
    ['http://0.0.0.0:8080', 'not allowed'],
    ['http://localhost:11434/v1', 'Local or private network'],
    ['http://192.168.1.4:8000/v1', 'Local or private network'],
    ['http://2130706433/v1', 'Local or private network'],
  ])('rejects %j', (input, reason) => {
    const result = validateBaseUrl(input, STRICT);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain(reason);
  });

  it('allows self-hosted endpoints only with the explicit opt-in', () => {
    expect(validateBaseUrl('http://localhost:11434/v1', LOCAL)).toMatchObject({ ok: true, hostClass: 'loopback', warnings: [] });
    const lan = validateBaseUrl('http://192.168.1.4:8000/v1', LOCAL);
    expect(lan).toMatchObject({ ok: true, hostClass: 'private' });
    if (lan.ok) expect(lan.warnings[0]).toContain('Firefox upgrades');
    expect(validateBaseUrl('http://169.254.169.254/', LOCAL).ok).toBe(false);
  });
});

describe('validateCustomHeaders', () => {
  it('accepts safe headers and ignores blank rows', () => {
    expect(
      validateCustomHeaders([
        { name: 'X-Org-Id', value: 'abc' },
        { name: '', value: '' },
      ]),
    ).toEqual({ ok: true, headers: { 'X-Org-Id': 'abc' } });
  });

  it.each([
    'Authorization',
    'authorization',
    'X-Api-Key',
    'x-goog-api-key',
    'api-key',
    'Cookie',
    'Host',
    'Origin',
    'Content-Type',
    'anthropic-version',
    'Sec-Fetch-Mode',
    'Proxy-Foo',
    'X-Forwarded-For',
  ])('refuses to override %s', (name) => {
    const result = validateCustomHeaders([{ name, value: 'x' }]);
    expect(result.ok).toBe(false);
  });

  it.each([
    [{ name: 'Bad Name', value: 'x' }, 'not a valid header name'],
    [{ name: 'X-A', value: 'line\r\nInjected: 1' }, 'not allowed'],
    [{ name: 'X-A', value: 'é' }, 'not allowed'],
  ])('rejects invalid entries %#', (entry, reason) => {
    const result = validateCustomHeaders([entry]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain(reason);
  });

  it('rejects duplicates and too many headers', () => {
    expect(validateCustomHeaders([{ name: 'X-A', value: '1' }, { name: 'x-a', value: '2' }]).ok).toBe(false);
    expect(validateCustomHeaders(Array.from({ length: 11 }, (_, i) => ({ name: `X-${i}`, value: '1' }))).ok).toBe(false);
  });
});

describe('validateModelId and normalizeSiteDomain', () => {
  it('validates model ids', () => {
    expect(validateModelId(' meta/llama-3.1-8b-instruct ')).toEqual({ ok: true, id: 'meta/llama-3.1-8b-instruct' });
    expect(validateModelId('two words').ok).toBe(false);
    expect(validateModelId('').ok).toBe(false);
  });

  it.each([
    ['https://www.linkedin.com/feed/', 'linkedin.com'],
    ['mail.google.com', 'mail.google.com'],
    ['X.com:443', 'x.com'],
  ])('%s → %s', (input, domain) => {
    expect(normalizeSiteDomain(input)).toEqual({ ok: true, domain });
  });

  it.each(['localhost', 'not a site', '192.168.1.1', ''])('rejects %j', (input) => {
    expect(normalizeSiteDomain(input).ok).toBe(false);
  });
});

describe('errors', () => {
  it('redacts known key shapes and exact secrets', () => {
    const text =
      'bad key AIzaSyA1234567890abcdefghijklmnop sk-or-v1-abcdef123456 sk-ant-api03-abcdefghij nvapi-abcdefghijkl Bearer abc.def-123456 mysecretvalue';
    const out = redactSecrets(text, ['mysecretvalue']);
    expect(out).not.toMatch(/AIza|sk-or|sk-ant|nvapi-a|abc\.def|mysecretvalue/);
    expect(out.match(/\[redacted\]/g)?.length).toBeGreaterThanOrEqual(6);
  });

  it('converts unknown errors to UNKNOWN payloads without secrets', () => {
    expect(toErrorPayload(new Error('boom sk-ant-api03-abcdefghij'))).toEqual({
      code: 'UNKNOWN',
      message: 'boom [redacted]',
      retryable: false,
    });
  });

  it('keeps structured fields for MetaPromptError', () => {
    const payload = toErrorPayload(
      new MetaPromptError('RATE_LIMITED', 'Too many', { status: 429, retryAfterMs: 2000, providerName: 'OpenRouter' }),
    );
    expect(payload).toEqual({
      code: 'RATE_LIMITED',
      message: 'Too many',
      status: 429,
      retryable: true,
      retryAfterMs: 2000,
      providerName: 'OpenRouter',
    });
  });

  it('describes every error code', () => {
    const codes: ErrorCode[] = [
      'EMPTY_INPUT', 'INPUT_TOO_LARGE', 'NO_PROVIDER', 'NO_MODEL', 'MISSING_API_KEY', 'INVALID_CONFIG', 'UNSAFE_URL',
      'PERMISSION_REQUIRED', 'CONSENT_REQUIRED', 'AUTH_FAILED', 'FORBIDDEN', 'MODEL_NOT_FOUND', 'RATE_LIMITED',
      'INSUFFICIENT_CREDITS', 'CONTENT_BLOCKED', 'BAD_REQUEST', 'CONTEXT_TOO_LONG', 'SERVER_ERROR', 'OVERLOADED',
      'TIMEOUT', 'NETWORK', 'CANCELLED', 'MALFORMED_RESPONSE', 'EMPTY_RESPONSE', 'DISCOVERY_UNSUPPORTED', 'UNKNOWN',
    ];
    for (const code of codes) {
      const { title, hint } = describeError({ code, providerName: 'Gemini' });
      expect(title.length).toBeGreaterThan(3);
      expect(hint.length).toBeGreaterThan(3);
    }
    expect(describeError({ code: 'RATE_LIMITED', retryAfterMs: 4500 }).hint).toContain('5s');
  });
});
