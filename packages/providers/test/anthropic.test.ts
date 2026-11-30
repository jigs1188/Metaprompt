import { describe, expect, it } from 'vitest';
import { anthropicAdapter, createCompletionClient, requiredMaxTokens } from '../src/index.ts';
import { MESSAGES, ctx, jsonResponse, makeTarget, mockFetch } from './helpers.ts';

const target = makeTarget('anthropic', {}, { apiKey: 'sk-ant-api03-testkey123456' });

describe('Anthropic model discovery', () => {
  it('paginates with after_id and sends the required headers', async () => {
    const { fetch, calls } = mockFetch((call) =>
      call.url.includes('after_id=')
        ? jsonResponse({ data: [{ type: 'model', id: 'claude-haiku-4-5', display_name: 'Claude Haiku 4.5', lifecycle: 'deprecated' }], has_more: false })
        : jsonResponse({
            data: [
              {
                type: 'model',
                id: 'claude-opus-5-5',
                display_name: 'Claude Opus 5.5',
                max_input_tokens: 1000000,
                max_tokens: 128000,
              },
            ],
            has_more: true,
            first_id: 'claude-opus-5-5',
            last_id: 'claude-opus-5-5',
          }),
    );
    const result = await anthropicAdapter.listModels(target, ctx(fetch));
    expect(calls[0]!.url).toBe('https://api.anthropic.com/v1/models?limit=1000');
    expect(calls[1]!.url).toBe('https://api.anthropic.com/v1/models?limit=1000&after_id=claude-opus-5-5');
    for (const call of calls) {
      expect(call.headers['x-api-key']).toBe('sk-ant-api03-testkey123456');
      expect(call.headers['anthropic-version']).toBe('2023-06-01');
      expect(call.headers['anthropic-dangerous-direct-browser-access']).toBe('true');
    }
    expect(result).toMatchObject({ pages: 2, truncated: false, authVerified: true });
    expect(result.models).toEqual([
      { id: 'claude-opus-5-5', displayName: 'Claude Opus 5.5', contextLength: 1000000, maxOutputTokens: 128000, kind: 'chat' },
      { id: 'claude-haiku-4-5', displayName: 'Claude Haiku 4.5', kind: 'chat', deprecated: true },
    ]);
  });
});

describe('Anthropic messages', () => {
  it('sends system at top level, max_tokens and no sampling parameters; reads only text blocks', async () => {
    const { fetch, calls } = mockFetch(() =>
      jsonResponse({
        content: [
          { type: 'thinking', thinking: '', signature: 'x' },
          { type: 'text', text: 'A sharper prompt.' },
        ],
        stop_reason: 'end_turn',
      }),
    );
    const client = createCompletionClient(target, 'claude-opus-5-5', ctx(fetch), { modelMaxOutputTokens: 128000 });
    expect(await client.complete(MESSAGES)).toEqual({ text: 'A sharper prompt.', truncated: false });
    expect(calls[0]!.url).toBe('https://api.anthropic.com/v1/messages');
    expect(calls[0]!.body).toEqual({
      model: 'claude-opus-5-5',
      max_tokens: 16000,
      system: 'SYSTEM',
      messages: [{ role: 'user', content: 'USER' }],
    });
  });

  it('caps max_tokens to the discovered model limit', () => {
    expect(requiredMaxTokens(undefined)).toBe(8192);
    expect(requiredMaxTokens(4096)).toBe(4096);
    expect(requiredMaxTokens(128000)).toBe(16000);
  });

  it('handles refusals and thinking that consumed the budget', async () => {
    const refusal = mockFetch(() => jsonResponse({ content: [], stop_reason: 'refusal', stop_details: { type: 'refusal' } }));
    await expect(anthropicAdapter.complete(target, 'm', { messages: MESSAGES }, ctx(refusal.fetch))).rejects.toMatchObject({
      code: 'CONTENT_BLOCKED',
    });
    const exhausted = mockFetch(() => jsonResponse({ content: [{ type: 'thinking', thinking: '' }], stop_reason: 'max_tokens' }));
    await expect(anthropicAdapter.complete(target, 'm', { messages: MESSAGES }, ctx(exhausted.fetch))).rejects.toMatchObject({
      code: 'EMPTY_RESPONSE',
    });
    const partial = mockFetch(() => jsonResponse({ content: [{ type: 'text', text: 'part' }], stop_reason: 'max_tokens' }));
    expect(await anthropicAdapter.complete(target, 'm', { messages: MESSAGES }, ctx(partial.fetch))).toMatchObject({ truncated: true });
  });

  it.each([
    [401, 'authentication_error', 'invalid x-api-key', undefined, 'AUTH_FAILED'],
    [401, 'authentication_error', 'CORS requests are not allowed for this Organization', undefined, 'FORBIDDEN'],
    [402, 'billing_error', 'Billing problem', undefined, 'INSUFFICIENT_CREDITS'],
    [403, 'permission_error', 'No access', undefined, 'FORBIDDEN'],
    [404, 'not_found_error', 'model: claude-x', undefined, 'MODEL_NOT_FOUND'],
    [413, 'request_too_large', 'Too large', undefined, 'CONTEXT_TOO_LONG'],
    [429, 'rate_limit_error', 'Slow down', undefined, 'RATE_LIMITED'],
    [429, 'rate_limit_error', 'Spend cap', 'enforced_spend_limit_reached', 'INSUFFICIENT_CREDITS'],
    [400, 'invalid_request_error', 'Your credit balance is too low to access the Anthropic API.', undefined, 'INSUFFICIENT_CREDITS'],
    [529, 'overloaded_error', 'Overloaded', undefined, 'OVERLOADED'],
    [504, 'timeout_error', 'Timed out', undefined, 'TIMEOUT'],
    [500, 'api_error', 'Internal', undefined, 'SERVER_ERROR'],
  ] as const)('HTTP %i %s → %s', async (status, type, message, errorCode, code) => {
    const error: Record<string, unknown> = { type, message };
    if (errorCode) error.details = { error_code: errorCode };
    const { fetch } = mockFetch(() => jsonResponse({ type: 'error', error, request_id: 'req_1' }, status));
    await expect(anthropicAdapter.complete(target, 'm', { messages: MESSAGES }, ctx(fetch))).rejects.toMatchObject({ code, status });
  });

  it('maps not_found during discovery to DISCOVERY_UNSUPPORTED', async () => {
    const { fetch } = mockFetch(() => jsonResponse({ type: 'error', error: { type: 'not_found_error', message: 'no' } }, 404));
    await expect(anthropicAdapter.listModels(target, ctx(fetch))).rejects.toMatchObject({ code: 'DISCOVERY_UNSUPPORTED' });
  });
});
