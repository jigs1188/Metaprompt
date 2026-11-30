import { describe, expect, it } from 'vitest';
import { openAiAdapter } from '../src/index.ts';
import { MESSAGES, ctx, jsonResponse, makeTarget, mockFetch } from './helpers.ts';

const openrouter = makeTarget('openrouter', {}, { apiKey: 'sk-or-v1-testkey123456' });
const nvidia = makeTarget('nvidia', {}, { apiKey: 'nvapi-testkey123456' });

describe('OpenRouter', () => {
  it('discovers models with pricing-based free detection and text-output filtering', async () => {
    const { fetch, calls } = mockFetch(() =>
      jsonResponse({
        data: [
          {
            id: 'meta-llama/llama-4-scout:free',
            name: 'Llama 4 Scout (free)',
            context_length: 131072,
            pricing: { prompt: '0', completion: '0' },
            architecture: { input_modalities: ['text'], output_modalities: ['text'] },
            top_provider: { max_completion_tokens: 8192 },
          },
          {
            id: 'openai/gpt-5.5',
            name: 'GPT-5.5',
            pricing: { prompt: '0.000002', completion: '0.00001' },
            architecture: { output_modalities: ['text'] },
          },
          { id: 'openrouter/auto', pricing: { prompt: '-1', completion: '-1' }, architecture: { output_modalities: ['text'] } },
          { id: 'black-forest/flux', pricing: { prompt: '0', completion: '0' }, architecture: { output_modalities: ['image'] } },
        ],
        total_count: 4,
      }),
    );
    const result = await openAiAdapter.listModels(openrouter, ctx(fetch));
    expect(calls[0]!.url).toBe('https://openrouter.ai/api/v1/models');
    expect(calls[0]!.headers.authorization).toBe('Bearer sk-or-v1-testkey123456');
    expect(calls[0]!.headers['x-openrouter-title']).toBe('MetaPrompt');
    expect(calls[0]!.headers['http-referer']).toBe('https://github.com/jigs1188/Metaprompt');
    expect(result.authVerified).toBeNull(); // listing is public, so the key is not proven
    expect(result.models).toEqual([
      {
        id: 'meta-llama/llama-4-scout:free',
        displayName: 'Llama 4 Scout (free)',
        contextLength: 131072,
        maxOutputTokens: 8192,
        isFree: true,
        kind: 'chat',
      },
      { id: 'openai/gpt-5.5', displayName: 'GPT-5.5', isFree: false, kind: 'chat' },
      { id: 'openrouter/auto', isFree: false, kind: 'chat' },
      { id: 'black-forest/flux', isFree: true, kind: 'non-chat' },
    ]);
  });

  it('checks the key with /key without running a model', async () => {
    const { fetch, calls } = mockFetch(() =>
      jsonResponse({ data: { label: 'my key', is_free_tier: true, limit: null, limit_remaining: null, usage: 0, budgets: [] } }),
    );
    const result = await openAiAdapter.testConnection(openrouter, ctx(fetch));
    expect(calls[0]!.url).toBe('https://openrouter.ai/api/v1/key');
    expect(result).toEqual({
      authVerified: true,
      detail: 'Key accepted. No model was run.',
      info: { label: 'my key', is_free_tier: true, limit: null, limit_remaining: null, usage: 0 },
    });
  });

  it('parses chat completions and reasoning-only empty answers', async () => {
    const ok = mockFetch(() =>
      jsonResponse({
        choices: [{ message: { role: 'assistant', content: 'Better prompt', reasoning: 'hidden' }, finish_reason: 'stop' }],
      }),
    );
    expect(await openAiAdapter.complete(openrouter, 'openai/gpt-5.5', { messages: MESSAGES }, ctx(ok.fetch))).toEqual({
      text: 'Better prompt',
      truncated: false,
      finishReason: 'stop',
    });
    expect(ok.calls[0]!.body).toEqual({
      model: 'openai/gpt-5.5',
      messages: [
        { role: 'system', content: 'SYSTEM' },
        { role: 'user', content: 'USER' },
      ],
    });

    const empty = mockFetch(() =>
      jsonResponse({ choices: [{ message: { content: null, reasoning: 'long thoughts' }, finish_reason: 'length' }] }),
    );
    const error = await openAiAdapter.complete(openrouter, 'm', { messages: MESSAGES }, ctx(empty.fetch)).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'EMPTY_RESPONSE' });
    expect((error as Error).message).toContain('reasoning');
  });

  it.each([
    [401, { error: { code: 401, message: 'No auth credentials found' } }, 'AUTH_FAILED'],
    [402, { error: { code: 402, message: 'Insufficient credits' } }, 'INSUFFICIENT_CREDITS'],
    [403, { error: { code: 403, message: 'Input was flagged by moderation', metadata: { reasons: ['x'] } } }, 'CONTENT_BLOCKED'],
    [408, { error: { code: 408, message: 'Timeout' } }, 'TIMEOUT'],
    [429, { error: { code: 429, message: 'Rate limit exceeded: free-models-per-day' } }, 'RATE_LIMITED'],
    [502, { error: { code: 502, message: 'Provider returned error' } }, 'SERVER_ERROR'],
    [503, { error: { code: 503, message: 'No endpoints found matching your data policy' } }, 'OVERLOADED'],
  ] as const)('HTTP %i → %s', async (status, body, code) => {
    const { fetch } = mockFetch(() => jsonResponse(body, status));
    await expect(openAiAdapter.complete(openrouter, 'm', { messages: MESSAGES }, ctx(fetch))).rejects.toMatchObject({ code, status });
  });

  it('maps an error embedded in a 200 response', async () => {
    const { fetch } = mockFetch(() => jsonResponse({ error: { code: 429, message: 'Rate limited upstream' } }));
    await expect(openAiAdapter.complete(openrouter, 'm', { messages: MESSAGES }, ctx(fetch))).rejects.toMatchObject({
      code: 'RATE_LIMITED',
    });
  });

  it('sends max_tokens only when the user set a limit', async () => {
    const limited = makeTarget('openrouter', { maxOutputTokens: 2048 });
    const { fetch, calls } = mockFetch(() => jsonResponse({ choices: [{ message: { content: 'x' } }] }));
    await openAiAdapter.complete(limited, 'm', { messages: MESSAGES, maxOutputTokens: 99 }, ctx(fetch));
    expect(calls[0]!.body).toMatchObject({ max_tokens: 2048 });
  });
});

describe('NVIDIA NIM', () => {
  it('always asks for a non-streaming response', async () => {
    const { fetch, calls } = mockFetch(() => jsonResponse({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }));
    await openAiAdapter.complete(nvidia, 'nvidia/nemotron-3-super-120b-a12b', { messages: MESSAGES }, ctx(fetch));
    expect(calls[0]!.url).toBe('https://integrate.api.nvidia.com/v1/chat/completions');
    expect(calls[0]!.headers.authorization).toBe('Bearer nvapi-testkey123456');
    expect(calls[0]!.body).toMatchObject({ stream: false, model: 'nvidia/nemotron-3-super-120b-a12b' });
  });

  it('polls 202 pending responses via NVCF-REQID', async () => {
    const { fetch, calls } = mockFetch((_call, index) => {
      if (index === 0) return new Response(null, { status: 202, headers: { 'nvcf-reqid': 'req-1' } });
      return jsonResponse({ choices: [{ message: { content: 'done' }, finish_reason: 'stop' }] });
    });
    const result = await openAiAdapter.complete(nvidia, 'm', { messages: MESSAGES }, ctx(fetch));
    expect(result.text).toBe('done');
    expect(calls[1]!.url).toBe('https://integrate.api.nvidia.com/v1/status/req-1');
  });

  it('flags likely non-chat models from the catalog without hiding them', async () => {
    const { fetch } = mockFetch(() =>
      jsonResponse({
        object: 'list',
        data: [
          { id: 'meta/llama-3.3-70b-instruct', object: 'model', owned_by: 'meta' },
          { id: 'nvidia/nv-embedqa-e5-v5', object: 'model', owned_by: 'nvidia' },
          { id: 'nvidia/llama-3.2-nv-rerankqa-1b-v2', object: 'model' },
        ],
      }),
    );
    const { models } = await openAiAdapter.listModels(nvidia, ctx(fetch));
    expect(models.map((m) => [m.id, m.kind])).toEqual([
      ['meta/llama-3.3-70b-instruct', 'unknown'],
      ['nvidia/nv-embedqa-e5-v5', 'non-chat'],
      ['nvidia/llama-3.2-nv-rerankqa-1b-v2', 'non-chat'],
    ]);
  });

  it('reads problem+json style errors', async () => {
    const { fetch } = mockFetch(() =>
      jsonResponse({ type: 'about:blank', title: 'Unprocessable Entity', status: 422, detail: 'max_tokens must be <= 4096' }, 422),
    );
    const error = await openAiAdapter.complete(nvidia, 'm', { messages: MESSAGES }, ctx(fetch)).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'BAD_REQUEST', status: 422 });
    expect((error as Error).message).toBe('max_tokens must be <= 4096');
  });
});

describe('custom OpenAI-compatible endpoints', () => {
  const custom = makeTarget(
    'custom',
    {
      name: 'My Custom Provider',
      baseUrl: 'https://llm.example.com/v1',
      authStyle: 'api-key',
      customHeaderNames: ['X-Org'],
      maxTokensParam: 'max_completion_tokens',
      maxOutputTokens: 1000,
    },
    { apiKey: 'custom-secret-key', headers: { 'X-Org': 'acme', Authorization: 'Bearer hijack' } },
  );

  it('uses the configured base URL, auth style and safe custom headers', async () => {
    const { fetch, calls } = mockFetch(() => jsonResponse({ choices: [{ message: { content: [{ type: 'text', text: 'hello' }] } }] }));
    const result = await openAiAdapter.complete(custom, 'my-model', { messages: MESSAGES }, ctx(fetch));
    expect(result.text).toBe('hello');
    const call = calls[0]!;
    expect(call.url).toBe('https://llm.example.com/v1/chat/completions');
    expect(call.headers['api-key']).toBe('custom-secret-key');
    expect(call.headers.authorization).toBeUndefined(); // the reserved header from custom headers is dropped
    expect(call.headers['x-org']).toBe('acme');
    expect(call.body).toMatchObject({ stream: false, max_completion_tokens: 1000 });
    expect(call.url).not.toContain('openrouter');
  });

  it('reports unsupported discovery so the user can enter a model manually', async () => {
    const { fetch } = mockFetch(() => jsonResponse({ detail: 'Not Found' }, 404));
    await expect(openAiAdapter.listModels(custom, ctx(fetch))).rejects.toMatchObject({ code: 'DISCOVERY_UNSUPPORTED' });
    expect(await openAiAdapter.testConnection(custom, ctx(fetch))).toMatchObject({ authVerified: null });
  });

  it('accepts bare-array model lists and follows has_more / last_id pagination', async () => {
    const { fetch, calls } = mockFetch((call) =>
      call.url.includes('after=')
        ? jsonResponse({ data: [{ id: 'b' }], has_more: false })
        : jsonResponse({ data: [{ id: 'a' }], has_more: true, last_id: 'a' }),
    );
    const result = await openAiAdapter.listModels(custom, ctx(fetch));
    expect(result.models.map((m) => m.id)).toEqual(['a', 'b']);
    expect(calls[1]!.url).toBe('https://llm.example.com/v1/models?after=a');
    const bare = mockFetch(() => jsonResponse([{ id: 'x' }, { name: 'y' }, { nope: true }]));
    expect((await openAiAdapter.listModels(custom, ctx(bare.fetch))).models.map((m) => m.id)).toEqual(['x', 'y']);
  });

  it('refuses links.next pointing at another origin', async () => {
    const { fetch, calls } = mockFetch(() => jsonResponse({ data: [{ id: 'a' }], links: { next: 'https://evil.example/steal' } }));
    await openAiAdapter.listModels(custom, ctx(fetch));
    expect(calls).toHaveLength(1);
  });

  it('rejects HTML or other non-JSON success bodies', async () => {
    const { fetch } = mockFetch(() => new Response('<html>login</html>', { status: 200 }));
    await expect(openAiAdapter.listModels(custom, ctx(fetch))).rejects.toMatchObject({ code: 'MALFORMED_RESPONSE' });
  });
});
