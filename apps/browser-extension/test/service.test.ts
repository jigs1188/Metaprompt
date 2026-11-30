import { describe, expect, it, vi } from 'vitest';
import type { FetchLike } from '@metaprompt/core';
import { createRouter } from '../src/background/router.ts';
import { BackgroundService } from '../src/background/service.ts';
import { Store } from '../src/background/store.ts';
import type { ContentRunRequest, ModelsResponse, RunResponse, SaveProviderResult, UiState } from '../src/shared/messages.ts';
import { CUSTOM_SITES_SCRIPT_ID } from '../src/shared/platforms.ts';
import { createFakeBrowser, dispatch, type FakeBrowserOptions } from './fakeBrowser.ts';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** Mock of the OpenRouter API as documented. */
function openRouterFetch() {
  const calls: Array<{ url: string; body: unknown; headers: Record<string, string> }> = [];
  const fetch: FetchLike = async (url, init = {}) => {
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((v, k) => (headers[k] = v));
    calls.push({ url, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined, headers });
    if (url.endsWith('/models')) {
      return json({
        data: [
          { id: 'meta/llama-free:free', name: 'Llama (free)', pricing: { prompt: '0', completion: '0' }, architecture: { output_modalities: ['text'] }, context_length: 8192 },
          { id: 'openai/gpt-5.5', name: 'GPT-5.5', pricing: { prompt: '0.000002', completion: '0.00001' }, architecture: { output_modalities: ['text'] } },
        ],
      });
    }
    if (url.endsWith('/key')) return json({ data: { label: 'k', is_free_tier: true, limit_remaining: null } });
    if (url.endsWith('/chat/completions')) {
      const body = JSON.parse(String(init.body)) as { model: string; messages: Array<{ content: string }> };
      if (body.messages[1]?.content.includes('Reply with the single word')) return json({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] });
      return json({ choices: [{ message: { content: `Improved prompt from ${body.model}` }, finish_reason: 'stop' }] });
    }
    return json({ error: { message: 'not found' } }, 404);
  };
  return { fetch, calls };
}

async function setup(options: FakeBrowserOptions = {}, fetchImpl?: FetchLike) {
  const fake = createFakeBrowser(options);
  const mock = openRouterFetch();
  const fetch = vi.fn(fetchImpl ?? mock.fetch);
  const store = new Store(fake.api);
  const service = new BackgroundService({ api: fake.api, store, fetch });
  const router = createRouter(service, fake.api);
  const ui = <T>(message: unknown) => dispatch(router, message, fake.extensionPage) as Promise<T>;
  const content = <T>(message: unknown) => dispatch(router, message, fake.contentScript) as Promise<T>;
  return { fake, fetch, calls: mock.calls, store, service, router, ui, content };
}

function runMessage(extra: Partial<ContentRunRequest> = {}): ContentRunRequest {
  return { type: 'content/run', requestId: 'r1', operation: 'optimize', text: 'build me a website', technique: 'cot', engine: 'default', ...extra };
}

async function addOpenRouter(t: Awaited<ReturnType<typeof setup>>) {
  const saved = await t.ui<{ ok: true } & SaveProviderResult>({
    type: 'ui/saveProvider',
    draft: { presetId: 'openrouter' },
    apiKey: 'sk-or-v1-secretkey123456',
    activate: true,
  });
  expect(saved.ok).toBe(true);
  return saved.provider.config.id;
}

describe('local mode', () => {
  it('works with no provider, no key and no network', async () => {
    const t = await setup();
    const response = await t.content<RunResponse>(runMessage());
    expect(response.ok).toBe(true);
    if (response.ok) {
      expect(response.result.source).toEqual({ kind: 'local' });
      expect(response.result.text).toContain('build me a website');
    }
    expect(t.fetch).not.toHaveBeenCalled();
  });

  it('can be forced per request even when a provider is active', async () => {
    const t = await setup();
    await addOpenRouter(t);
    const response = await t.content<RunResponse>(runMessage({ engine: 'local', operation: 'refine', tone: 'grammar', text: 'can u help' }));
    expect(response).toMatchObject({ ok: true, result: { source: { kind: 'local' }, text: 'Can you help?' } });
    expect(t.fetch).not.toHaveBeenCalled();
  });
});

describe('provider mode', () => {
  it('uses local templates without a key, then the provider once a key and model are set', async () => {
    const t = await setup();
    const saved = await t.ui<{ ok: true } & SaveProviderResult>({ type: 'ui/saveProvider', draft: { presetId: 'openrouter' }, activate: true });
    const id = saved.provider.config.id;

    // A provider without its key behaves like 2.x without a key: local templates, no error.
    expect(await t.content<RunResponse>(runMessage())).toMatchObject({ ok: true, result: { source: { kind: 'local' } } });
    expect(t.fetch).not.toHaveBeenCalled();

    await t.ui({ type: 'ui/saveProvider', draft: { id, presetId: 'openrouter' }, apiKey: 'sk-or-v1-secretkey123456' });
    expect(await t.content<RunResponse>(runMessage())).toMatchObject({ ok: false, error: { code: 'NO_MODEL' } });

    await t.ui({ type: 'ui/selectModel', providerId: id, modelId: 'meta/llama-free:free' });
    const done = await t.content<RunResponse>(runMessage());
    expect(done).toMatchObject({
      ok: true,
      result: { text: 'Improved prompt from meta/llama-free:free', source: { kind: 'provider', providerName: 'OpenRouter', modelId: 'meta/llama-free:free' } },
    });
    const call = t.calls.find((c) => c.url.endsWith('/chat/completions'))!;
    expect(call.headers.authorization).toBe('Bearer sk-or-v1-secretkey123456');
    expect(JSON.stringify(call.body)).toContain('Technique: Chain of Thought');
  });

  it('reports provider errors so the page can fall back and say why', async () => {
    const t = await setup({}, async () => json({ error: { code: 429, message: 'Rate limit exceeded' } }, 429));
    const id = await addOpenRouter(t);
    await t.ui({ type: 'ui/selectModel', providerId: id, modelId: 'openai/gpt-5.5' });
    const response = await t.content<RunResponse>(runMessage());
    expect(response).toMatchObject({ ok: false, error: { code: 'RATE_LIMITED', providerName: 'OpenRouter' } });
  });

  it('sends chat history only when the user enabled it', async () => {
    const t = await setup();
    const id = await addOpenRouter(t);
    await t.ui({ type: 'ui/selectModel', providerId: id, modelId: 'openai/gpt-5.5' });

    await t.content(runMessage({ history: ['secret earlier message'] }));
    expect(JSON.stringify(t.calls.at(-1)!.body)).not.toContain('secret earlier message');

    await t.ui({ type: 'ui/savePrefs', prefs: { includeHistory: true } });
    await t.content(runMessage({ history: ['secret earlier message'] }));
    expect(JSON.stringify(t.calls.at(-1)!.body)).toContain('secret earlier message');
  });

  it('requires Firefox data-collection consent on Firefox 140+', async () => {
    const t = await setup({ firefox: true, dataCollection: false });
    const id = await addOpenRouter(t);
    await t.ui({ type: 'ui/selectModel', providerId: id, modelId: 'openai/gpt-5.5' });
    const blocked = await t.content<RunResponse>(runMessage());
    expect(blocked).toMatchObject({ ok: false, error: { code: 'CONSENT_REQUIRED' }, consent: { kind: 'browser' } });
    t.fake.state.dataCollection = true;
    expect(await t.content<RunResponse>(runMessage())).toMatchObject({ ok: true });
  });

  it('reports revoked host access instead of a vague network error', async () => {
    const t = await setup({ hostAccess: false });
    const id = await addOpenRouter(t);
    await t.ui({ type: 'ui/selectModel', providerId: id, modelId: 'openai/gpt-5.5' });
    expect(await t.content<RunResponse>(runMessage())).toMatchObject({ ok: false, error: { code: 'PERMISSION_REQUIRED' } });
    expect(t.fetch).not.toHaveBeenCalled();
  });

  it('cancels an in-flight request', async () => {
    let release: (() => void) | undefined;
    const t = await setup({}, (url, init) =>
      url.endsWith('/chat/completions')
        ? new Promise<Response>((resolve, reject) => {
            release = () => resolve(json({ choices: [{ message: { content: 'late' } }] }));
            init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
          })
        : openRouterFetch().fetch(url, init),
    );
    const id = await addOpenRouter(t);
    await t.ui({ type: 'ui/selectModel', providerId: id, modelId: 'openai/gpt-5.5' });
    const pending = t.content<RunResponse>(runMessage({ requestId: 'slow' }));
    await new Promise((r) => setTimeout(r, 10));
    expect(await t.content({ type: 'content/cancel', requestId: 'slow' })).toEqual({ ok: true, cancelled: true });
    expect(await pending).toMatchObject({ ok: false, error: { code: 'CANCELLED' } });
    release?.();
  });
});

describe('model discovery and verification', () => {
  it('lists discovered models, keeps discovery separate from verification, and caches', async () => {
    const t = await setup();
    const id = await addOpenRouter(t);

    const first = await t.ui<ModelsResponse>({ type: 'ui/models', providerId: id, refresh: true });
    expect(first.ok).toBe(true);
    expect(first.rows.map((r) => [r.id, r.status, r.isFree])).toEqual([
      ['meta/llama-free:free', 'discovered', true],
      ['openai/gpt-5.5', 'discovered', false],
    ]);
    expect(first.authVerified).toBeNull(); // OpenRouter lists models without checking the key

    const cachedCalls = t.fetch.mock.calls.length;
    await t.ui({ type: 'ui/models', providerId: id, refresh: false });
    expect(t.fetch.mock.calls.length).toBe(cachedCalls);

    const tested = await t.ui<{ ok: true; status: { state: string } }>({ type: 'ui/testModel', providerId: id, modelId: 'openai/gpt-5.5' });
    expect(tested.status.state).toBe('verified');
    const after = await t.ui<ModelsResponse>({ type: 'ui/models', providerId: id, refresh: false });
    expect(after.rows.find((r) => r.id === 'openai/gpt-5.5')?.status).toBe('verified');
    expect(after.rows.find((r) => r.id === 'meta/llama-free:free')?.status).toBe('discovered');
  });

  it('records failed model tests with the error code', async () => {
    const t = await setup({}, async (url) =>
      url.endsWith('/chat/completions') ? json({ error: { message: 'No endpoints found for model' } }, 404) : openRouterFetch().fetch(url),
    );
    const id = await addOpenRouter(t);
    const tested = await t.ui<{ ok: true; status: { state: string; code: string } }>({ type: 'ui/testModel', providerId: id, modelId: 'gone/model' });
    expect(tested.status).toMatchObject({ state: 'failed', code: 'MODEL_NOT_FOUND' });
  });

  it('falls back to manual model IDs when discovery is unsupported', async () => {
    const t = await setup({}, async (url) => (url.endsWith('/models') ? json({ detail: 'Not Found' }, 404) : json({ choices: [{ message: { content: 'x' } }] })));
    const saved = await t.ui<{ ok: true } & SaveProviderResult>({
      type: 'ui/saveProvider',
      draft: { presetId: 'custom', name: 'My Custom Provider', baseUrl: 'https://llm.example.com/v1', protocol: 'openai' },
      apiKey: 'custom-key',
      activate: true,
    });
    const id = saved.provider.config.id;
    const listed = await t.ui<ModelsResponse>({ type: 'ui/models', providerId: id, refresh: true });
    expect(listed).toMatchObject({ ok: false, error: { code: 'DISCOVERY_UNSUPPORTED' }, rows: [] });
    await t.ui({ type: 'ui/addManualModel', providerId: id, modelId: 'my-model' });
    const after = await t.ui<ModelsResponse>({ type: 'ui/models', providerId: id, refresh: false });
    expect(after.rows).toEqual([{ id: 'my-model', kind: 'unknown', source: 'manual', status: 'manual' }]);
    const state = await t.ui<{ ok: true; state: UiState }>({ type: 'ui/state' });
    expect(state.state.providers[0]?.config.selectedModelId).toBe('my-model');
  });

  it('invalidates cached models and statuses when the key changes', async () => {
    const t = await setup();
    const id = await addOpenRouter(t);
    await t.ui({ type: 'ui/models', providerId: id, refresh: true });
    await t.ui({ type: 'ui/testModel', providerId: id, modelId: 'openai/gpt-5.5' });
    await t.ui({ type: 'ui/saveProvider', draft: { id, presetId: 'openrouter' }, apiKey: 'sk-or-v1-differentkey999' });
    expect(await t.store.getModelCache(id)).toBeNull();
    expect(await t.store.getModelStatuses(id)).toEqual({});
  });
});

describe('provider configuration', () => {
  it('validates custom endpoints and headers', async () => {
    const t = await setup();
    const unsafe = await t.ui<{ ok: false; error: { code: string } }>({
      type: 'ui/saveProvider',
      draft: { presetId: 'custom', name: 'x', baseUrl: 'http://169.254.169.254/latest', protocol: 'openai' },
    });
    expect(unsafe).toMatchObject({ ok: false, error: { code: 'UNSAFE_URL' } });

    const local = await t.ui<{ ok: false }>({ type: 'ui/saveProvider', draft: { presetId: 'custom', name: 'Ollama', baseUrl: 'http://localhost:11434/v1' } });
    expect(local.ok).toBe(false);
    const allowed = await t.ui<{ ok: true } & SaveProviderResult>({
      type: 'ui/saveProvider',
      draft: { presetId: 'custom', name: 'Ollama', baseUrl: 'http://localhost:11434/v1', allowLocalNetwork: true },
    });
    expect(allowed.ok).toBe(true);

    const badHeader = await t.ui<{ ok: false; error: { message: string } }>({
      type: 'ui/saveProvider',
      draft: { presetId: 'custom', name: 'x', baseUrl: 'https://llm.example.com/v1' },
      headers: [{ name: 'Authorization', value: 'Bearer stolen' }],
    });
    expect(badHeader.ok).toBe(false);
    expect(badHeader.error.message).toContain('cannot be overridden');
  });

  it('keeps saved header values when the editor sends them back blank', async () => {
    const t = await setup();
    const saved = await t.ui<{ ok: true } & SaveProviderResult>({
      type: 'ui/saveProvider',
      draft: { presetId: 'custom', name: 'Gateway', baseUrl: 'https://llm.example.com/v1', protocol: 'anthropic', authStyle: 'x-api-key' },
      apiKey: 'gw-key',
      headers: [
        { name: 'X-Org', value: 'acme' },
        { name: 'X-Team', value: 'blue' },
      ],
    });
    const id = saved.provider.config.id;
    // The editor shows saved headers with blank values; only X-Team was retyped.
    await t.ui({
      type: 'ui/saveProvider',
      draft: { id, presetId: 'custom', name: 'Gateway', baseUrl: 'https://llm.example.com/v1' },
      headers: [
        { name: 'X-Org', value: '' },
        { name: 'X-Team', value: 'green' },
      ],
    });
    expect((await t.store.getSecrets(id)).headers).toEqual({ 'X-Org': 'acme', 'X-Team': 'green' });
    expect((await t.store.getProvider(id))?.authStyle).toBe('x-api-key');
  });

  it('does not send saved credentials to a new host', async () => {
    const t = await setup();
    const saved = await t.ui<{ ok: true } & SaveProviderResult>({
      type: 'ui/saveProvider',
      draft: { presetId: 'custom', name: 'Gateway', baseUrl: 'https://a.example.com/v1' },
      apiKey: 'key-for-a',
      headers: [{ name: 'X-Org', value: 'acme' }],
    });
    const id = saved.provider.config.id;
    const moved = await t.ui<{ ok: true } & SaveProviderResult>({
      type: 'ui/saveProvider',
      draft: { id, presetId: 'custom', name: 'Gateway', baseUrl: 'https://b.example.com/v1' },
    });
    expect(moved.warnings[0]).toContain('saved key was removed');
    expect(await t.store.getSecrets(id)).toEqual({});
  });

  it('fixes preset endpoints so they cannot be redirected', async () => {
    const t = await setup();
    const saved = await t.ui<{ ok: true } & SaveProviderResult>({
      type: 'ui/saveProvider',
      draft: { presetId: 'anthropic', baseUrl: 'https://evil.example/v1', name: 'Evil' },
      apiKey: 'sk-ant-key',
    });
    expect(saved.provider.config).toMatchObject({ baseUrl: 'https://api.anthropic.com/v1', name: 'Anthropic Claude', protocol: 'anthropic' });
  });

  it('never returns key values to extension pages, only a hint', async () => {
    const t = await setup();
    await addOpenRouter(t);
    const state = await t.ui<{ ok: true; state: UiState }>({ type: 'ui/state' });
    expect(JSON.stringify(state)).not.toContain('sk-or-v1-secretkey123456');
    expect(state.state.providers[0]).toMatchObject({ hasKey: true, keyHint: '••••3456' });
  });
});

describe('router security', () => {
  it('refuses settings and key operations from content scripts', async () => {
    const t = await setup();
    await addOpenRouter(t);
    for (const message of [{ type: 'ui/state' }, { type: 'ui/clearKeys' }, { type: 'ui/saveProvider', draft: { presetId: 'gemini' } }]) {
      expect(await t.content(message)).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    }
    expect(await t.store.getSecrets((await t.store.getProviders())[0]!.id)).toHaveProperty('apiKey');
  });

  it('ignores messages from other extensions', async () => {
    const t = await setup();
    const reply = await dispatch(t.router, { type: 'ui/state' }, { id: 'other-extension', url: 'chrome-extension://zzz/popup.html' });
    expect(reply).toBeUndefined();
  });

  it('gives content scripts context without secrets', async () => {
    const t = await setup();
    await addOpenRouter(t);
    const reply = await t.content<{ ok: true; context: unknown }>({ type: 'content/context' });
    expect(JSON.stringify(reply)).not.toContain('sk-or-v1');
    expect(reply.context).toMatchObject({ engine: { mode: 'provider', providerName: 'OpenRouter', ready: false } });
  });
});

describe('custom sites', () => {
  it('registers content scripts only for enabled sites', async () => {
    const t = await setup({ tabs: [{ id: 3, url: 'https://mail.google.com/mail/u/0' }] });
    const added = await t.ui<{ ok: true; sites: string[] }>({ type: 'ui/addSite', domain: 'https://mail.google.com/mail' });
    expect(added.sites).toEqual(['mail.google.com']);
    expect(t.fake.registered).toEqual([
      expect.objectContaining({ id: CUSTOM_SITES_SCRIPT_ID, matches: ['https://*.mail.google.com/*', 'http://*.mail.google.com/*'], js: ['content.js'] }),
    ]);
    expect(t.fake.executed).toEqual([{ tabId: 3, files: ['content.js'] }]);

    expect(await t.ui({ type: 'ui/addSite', domain: 'linkedin.com' })).toMatchObject({ ok: false });
    await t.ui({ type: 'ui/removeSite', domain: 'mail.google.com' });
    expect(t.fake.registered).toEqual([]);
  });
});
