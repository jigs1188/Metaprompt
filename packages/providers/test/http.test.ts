import { describe, expect, it, vi } from 'vitest';
import { PRESETS, PRESET_ORDER, buildHeaders, createProviderConfig, parseRetryAfter, requestJson, testModel } from '../src/index.ts';
import { ctx, jsonResponse, makeTarget, mockFetch } from './helpers.ts';

const target = makeTarget('custom', { baseUrl: 'https://llm.example.com/v1', name: 'Example' }, { apiKey: 'secret-key-abcdef' });
const get = { url: 'https://llm.example.com/v1/models', method: 'GET' as const, headers: {}, purpose: 'models' as const };

describe('requestJson', () => {
  it('times out with TIMEOUT', async () => {
    const fetch = (_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    await expect(requestJson(target, ctx(fetch), { ...get, timeoutMs: 20 })).rejects.toMatchObject({ code: 'TIMEOUT', retryable: true });
  });

  it('honours caller cancellation with CANCELLED', async () => {
    const controller = new AbortController();
    const fetch = (_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        setTimeout(() => controller.abort(), 5);
      });
    await expect(requestJson(target, ctx(fetch, { signal: controller.signal }), get)).rejects.toMatchObject({ code: 'CANCELLED' });
    await expect(requestJson(target, ctx(fetch, { signal: controller.signal }), get)).rejects.toMatchObject({ code: 'CANCELLED' });
  });

  it('maps connection failures to NETWORK', async () => {
    const fetch = () => Promise.reject(new TypeError('NetworkError when attempting to fetch resource.'));
    await expect(requestJson(target, ctx(fetch), get)).rejects.toMatchObject({
      code: 'NETWORK',
      message: 'Could not connect to llm.example.com.',
    });
  });

  it('refuses redirects so keys cannot follow them', async () => {
    const { fetch } = mockFetch(() => new Response(null, { status: 302, headers: { location: 'https://other.example/' } }));
    await expect(requestJson(target, ctx(fetch), get)).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
  });

  it('redacts the key from provider error messages', async () => {
    const { fetch } = mockFetch(() => jsonResponse({ error: { message: 'bad key secret-key-abcdef' } }, 401));
    const error = await requestJson(target, ctx(fetch), get).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'AUTH_FAILED', message: 'bad key [redacted]' });
  });

  it('treats an empty success body as null and non-JSON errors as text', async () => {
    const empty = mockFetch(() => new Response('', { status: 200 }));
    expect((await requestJson(target, ctx(empty.fetch), get)).body).toBeNull();
    const html = mockFetch(() => new Response('<h1>Bad gateway</h1>', { status: 502 }));
    await expect(requestJson(target, ctx(html.fetch), get)).rejects.toMatchObject({ code: 'SERVER_ERROR', message: '<h1>Bad gateway</h1>' });
  });
});

describe('error mapping details', () => {
  const post = { ...get, method: 'POST' as const, purpose: 'completion' as const };
  it.each([
    [404, { detail: 'Not Found' }, 'INVALID_CONFIG'],
    [404, { error: { message: 'The model gpt-x does not exist' } }, 'MODEL_NOT_FOUND'],
    [400, { error: { code: 400, message: 'User location is not supported for the API use.', status: 'FAILED_PRECONDITION' } }, 'FORBIDDEN'],
    [429, { error: { code: 429, message: 'Quota exceeded for metric: generate_content_free_tier_requests, limit: 0, model: x' } }, 'INSUFFICIENT_CREDITS'],
    [429, { error: { code: 429, message: 'Quota exceeded for metric: requests, limit: 15' } }, 'RATE_LIMITED'],
  ] as const)('HTTP %i %j → %s', async (status, body, code) => {
    const { fetch } = mockFetch(() => jsonResponse(body, status));
    await expect(requestJson(target, ctx(fetch), post)).rejects.toMatchObject({ code });
  });
});

describe('headers and retry-after', () => {
  it('never lets custom headers override auth or protocol headers', () => {
    const t = makeTarget(
      'custom',
      { authStyle: 'bearer' },
      { apiKey: 'real', headers: { authorization: 'Bearer fake', 'X-Team': 't1', 'anthropic-version': 'x' } },
    );
    expect(buildHeaders(t, { 'anthropic-version': '2023-06-01' })).toEqual({
      accept: 'application/json',
      'X-Team': 't1',
      authorization: 'Bearer real',
      'anthropic-version': '2023-06-01',
    });
  });

  it('omits auth when there is no key or the style is none', () => {
    expect(buildHeaders(makeTarget('custom', {}, {}))).toEqual({ accept: 'application/json' });
    expect(buildHeaders(makeTarget('custom', { authStyle: 'none' }, { apiKey: 'k' }))).toEqual({ accept: 'application/json' });
  });

  it('parses seconds and HTTP dates', () => {
    expect(parseRetryAfter('7')).toBe(7000);
    expect(parseRetryAfter(null)).toBeUndefined();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T00:00:00Z'));
    expect(parseRetryAfter('Mon, 30 Nov 2026 00:00:05 GMT')).toBe(5000);
    vi.useRealTimers();
  });
});

describe('presets and configs', () => {
  it('contains no model ids, only capabilities', () => {
    expect(PRESET_ORDER).toEqual(['gemini', 'openrouter', 'nvidia', 'anthropic', 'custom']);
    const json = JSON.stringify(PRESETS);
    expect(json).not.toMatch(/gemini-\d|gpt-|claude-|llama|nemotron/i);
  });

  it('creates configs without a pre-selected model', () => {
    for (const id of PRESET_ORDER) {
      const config = createProviderConfig(id);
      expect(config.selectedModelId).toBeNull();
      expect(config.manualModels).toEqual([]);
      expect(config.baseUrl).toBe(PRESETS[id].baseUrl);
    }
  });

  it('never uses a key in a URL query string', () => {
    expect(JSON.stringify(PRESETS)).not.toContain('key=');
  });
});

describe('testModel', () => {
  it('runs a tiny real request and treats an empty but valid answer as reachable', async () => {
    const { fetch, calls } = mockFetch(() => jsonResponse({ choices: [{ message: { content: '' }, finish_reason: 'length' }] }));
    await expect(testModel(target, 'm', ctx(fetch))).resolves.toMatchObject({ truncated: true });
    expect(calls).toHaveLength(1);
  });

  it('surfaces real failures', async () => {
    const { fetch } = mockFetch(() => jsonResponse({ error: { message: 'model not found' } }, 404));
    await expect(testModel(target, 'm', ctx(fetch))).rejects.toMatchObject({ code: 'MODEL_NOT_FOUND' });
    await expect(testModel(target, ' ', ctx(fetch))).rejects.toMatchObject({ code: 'NO_MODEL' });
  });
});
