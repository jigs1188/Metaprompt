import type { FetchLike, PresetId, ProviderConfig, ProviderSecrets, ProviderTarget, RequestContext } from '@metaprompt/core';
import { createProviderConfig } from '../src/index.ts';

export interface RecordedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
  init: RequestInit;
}

export function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

/** A fetch mock that records every call and answers through `handler`. */
export function mockFetch(handler: (call: RecordedCall, index: number) => Response | Promise<Response>) {
  const calls: RecordedCall[] = [];
  const fetch: FetchLike = async (input, init = {}) => {
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((value, key) => {
      headers[key] = value;
    });
    const call: RecordedCall = {
      url: input,
      method: init.method ?? 'GET',
      headers,
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
      init,
    };
    calls.push(call);
    return handler(call, calls.length - 1);
  };
  return { fetch, calls };
}

export function makeTarget(
  presetId: PresetId,
  overrides: Partial<ProviderConfig> = {},
  secrets: ProviderSecrets = { apiKey: 'test-key-123456' },
): ProviderTarget {
  return { config: createProviderConfig(presetId, { id: `${presetId}-id`, ...overrides }), secrets };
}

export function ctx(fetch: FetchLike, extra: Partial<RequestContext> = {}): RequestContext {
  return { fetch, timeoutMs: 5_000, ...extra };
}

export const MESSAGES = { system: 'SYSTEM', user: 'USER' };
