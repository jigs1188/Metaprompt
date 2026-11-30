import { describe, expect, it } from 'vitest';
import { geminiAdapter } from '../src/index.ts';
import { MESSAGES, ctx, jsonResponse, makeTarget, mockFetch } from './helpers.ts';

const target = makeTarget('gemini', {}, { apiKey: 'AIzaSyTESTKEY1234567890abcdef' });

describe('Gemini model discovery', () => {
  it('follows nextPageToken, filters chat models and keeps the key out of the URL', async () => {
    const { fetch, calls } = mockFetch((call) => {
      const url = new URL(call.url);
      if (!url.searchParams.get('pageToken')) {
        return jsonResponse({
          models: [
            {
              name: 'models/gemini-3.8-flash',
              displayName: 'Gemini 3.8 Flash',
              inputTokenLimit: 1048576,
              outputTokenLimit: 65536,
              supportedGenerationMethods: ['generateContent', 'countTokens'],
            },
            { name: 'models/gemini-embedding-2', supportedGenerationMethods: ['embedContent'] },
          ],
          nextPageToken: 'page-2',
        });
      }
      return jsonResponse({ models: [{ name: 'models/gemini-3.5-flash-lite', supportedGenerationMethods: ['generateContent'] }] });
    });

    const result = await geminiAdapter.listModels(target, ctx(fetch));

    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.url).not.toContain('key=');
      expect(call.url).not.toContain('AIza');
      expect(call.headers['x-goog-api-key']).toBe('AIzaSyTESTKEY1234567890abcdef');
      expect(call.init.credentials).toBe('omit');
      expect(call.init.redirect).toBe('manual');
    }
    expect(calls[1]!.url).toContain('pageToken=page-2');
    expect(result).toMatchObject({ pages: 2, truncated: false, authVerified: true });
    expect(result.models).toEqual([
      { id: 'gemini-3.8-flash', displayName: 'Gemini 3.8 Flash', contextLength: 1048576, maxOutputTokens: 65536, kind: 'chat' },
      { id: 'gemini-embedding-2', kind: 'non-chat' },
      { id: 'gemini-3.5-flash-lite', kind: 'chat' },
    ]);
  });

  it('maps an invalid key (400 API_KEY_INVALID) to AUTH_FAILED without echoing the key', async () => {
    const { fetch } = mockFetch(() =>
      jsonResponse(
        {
          error: {
            code: 400,
            message: 'API key not valid. Please pass a valid API key. AIzaSyTESTKEY1234567890abcdef',
            status: 'INVALID_ARGUMENT',
            details: [{ reason: 'API_KEY_INVALID' }],
          },
        },
        400,
      ),
    );
    const error = await geminiAdapter.listModels(target, ctx(fetch)).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'AUTH_FAILED', status: 400, providerName: 'Google Gemini' });
    expect((error as Error).message).not.toContain('AIza');
  });

  it('rejects malformed model lists', async () => {
    const { fetch } = mockFetch(() => jsonResponse({ models: 'nope' }));
    await expect(geminiAdapter.listModels(target, ctx(fetch))).rejects.toMatchObject({ code: 'MALFORMED_RESPONSE' });
  });
});

describe('Gemini generateContent', () => {
  it('sends a system instruction and minimal parameters, and skips thought parts', async () => {
    const { fetch, calls } = mockFetch(() =>
      jsonResponse({
        candidates: [
          {
            content: { parts: [{ text: 'thinking…', thought: true }, { text: 'Optimized ' }, { text: 'prompt' }] },
            finishReason: 'STOP',
          },
        ],
      }),
    );
    const result = await geminiAdapter.complete(target, 'gemini-3.8-flash', { messages: MESSAGES, maxOutputTokens: 9999 }, ctx(fetch));
    expect(result).toEqual({ text: 'Optimized prompt', truncated: false, finishReason: 'STOP' });
    const [call] = calls;
    expect(call!.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent');
    expect(call!.method).toBe('POST');
    expect(call!.body).toEqual({
      systemInstruction: { parts: [{ text: 'SYSTEM' }] },
      contents: [{ role: 'user', parts: [{ text: 'USER' }] }],
    });
  });

  it('accepts ids that already carry a prefix and encodes them', async () => {
    const { fetch, calls } = mockFetch(() => jsonResponse({ candidates: [{ content: { parts: [{ text: 'x' }] } }] }));
    await geminiAdapter.complete(target, 'tunedModels/my model', { messages: MESSAGES }, ctx(fetch));
    expect(calls[0]!.url).toContain('/tunedModels/my%20model:generateContent');
  });

  it('reports blocked prompts and blocked candidates', async () => {
    const blockedPrompt = mockFetch(() => jsonResponse({ promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } }));
    await expect(geminiAdapter.complete(target, 'm', { messages: MESSAGES }, ctx(blockedPrompt.fetch))).rejects.toMatchObject({
      code: 'CONTENT_BLOCKED',
    });
    const blockedCandidate = mockFetch(() => jsonResponse({ candidates: [{ finishReason: 'SAFETY' }] }));
    await expect(geminiAdapter.complete(target, 'm', { messages: MESSAGES }, ctx(blockedCandidate.fetch))).rejects.toMatchObject({
      code: 'CONTENT_BLOCKED',
    });
  });

  it('flags MAX_TOKENS as truncated and empty output as EMPTY_RESPONSE', async () => {
    const truncated = mockFetch(() => jsonResponse({ candidates: [{ content: { parts: [{ text: 'partial' }] }, finishReason: 'MAX_TOKENS' }] }));
    expect(await geminiAdapter.complete(target, 'm', { messages: MESSAGES }, ctx(truncated.fetch))).toMatchObject({ truncated: true });
    const empty = mockFetch(() => jsonResponse({ candidates: [{ content: { parts: [] }, finishReason: 'MAX_TOKENS' }] }));
    await expect(geminiAdapter.complete(target, 'm', { messages: MESSAGES }, ctx(empty.fetch))).rejects.toMatchObject({
      code: 'EMPTY_RESPONSE',
    });
  });

  it.each([
    [429, { error: { code: 429, message: 'Resource exhausted', status: 'RESOURCE_EXHAUSTED' } }, { 'retry-after': '12' }, 'RATE_LIMITED'],
    [402, { error: { code: 402, message: 'Prepay balance depleted', status: 'RESOURCE_EXHAUSTED' } }, {}, 'INSUFFICIENT_CREDITS'],
    [403, { error: { code: 403, message: 'Permission denied', status: 'PERMISSION_DENIED' } }, {}, 'FORBIDDEN'],
    [404, { error: { code: 404, message: 'models/x is not found', status: 'NOT_FOUND' } }, {}, 'MODEL_NOT_FOUND'],
    [503, { error: { code: 503, message: 'Unavailable', status: 'UNAVAILABLE' } }, {}, 'OVERLOADED'],
    [500, { error: { code: 500, message: 'Internal', status: 'INTERNAL' } }, {}, 'SERVER_ERROR'],
  ] as const)('HTTP %i → %s', async (status, body, headers, code) => {
    const { fetch } = mockFetch(() => jsonResponse(body, status, headers));
    const error = await geminiAdapter.complete(target, 'm', { messages: MESSAGES }, ctx(fetch)).catch((e: unknown) => e);
    expect(error).toMatchObject({ code, status });
    if (code === 'RATE_LIMITED') expect(error).toMatchObject({ retryAfterMs: 12_000, retryable: true });
  });

  it('tests the connection with a single page', async () => {
    const { fetch, calls } = mockFetch(() => jsonResponse({ models: [{ name: 'models/a' }], nextPageToken: 'more' }));
    expect(await geminiAdapter.testConnection(target, ctx(fetch))).toMatchObject({ authVerified: true });
    expect(calls).toHaveLength(1);
  });
});
