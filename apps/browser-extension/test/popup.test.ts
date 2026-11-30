// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FetchLike } from '@metaprompt/core';
import { createRouter } from '../src/background/router.ts';
import { BackgroundService } from '../src/background/service.ts';
import { KEYS, Store } from '../src/background/store.ts';
import { createFakeBrowser, dispatch } from './fakeBrowser.ts';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const fetchMock: FetchLike = async (url) => {
  if (url.endsWith('/models')) {
    return json({
      data: [
        { id: 'meta/llama-free:free', name: 'Llama (free)', pricing: { prompt: '0', completion: '0' }, architecture: { output_modalities: ['text'] } },
        { id: 'openai/gpt-5.5', name: 'GPT-5.5', pricing: { prompt: '1', completion: '1' }, architecture: { output_modalities: ['text'] } },
      ],
    });
  }
  return json({ error: { message: 'unexpected' } }, 404);
};

const flush = async (times = 6) => {
  for (let i = 0; i < times; i += 1) await new Promise((r) => setTimeout(r, 0));
};

async function boot(mode: 'popup' | 'page' = 'popup') {
  const fake = createFakeBrowser();
  const store = new Store(fake.api);
  const service = new BackgroundService({ api: fake.api, store, fetch: fetchMock });
  const router = createRouter(service, fake.api);
  fake.api.runtime.sendMessage = (message) => dispatch(router, message, fake.extensionPage);
  (globalThis as { browser?: unknown }).browser = fake.api;
  document.body.innerHTML = '<div id="root"></div>';
  document.body.className = 'mp-theme';
  document.body.dataset.mode = mode;
  vi.resetModules();
  await import('../src/ui/popup.ts');
  await flush();
  return { fake, store };
}

const root = () => document.getElementById('root')!;
const buttons = () => [...root().querySelectorAll('button')];
const byText = (text: string | RegExp) =>
  buttons().find((b) => (typeof text === 'string' ? b.textContent?.includes(text) : text.test(b.textContent ?? '')));

function type(input: HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

beforeEach(() => {
  Object.defineProperty(window, 'close', { configurable: true, value: vi.fn() });
});
afterEach(() => {
  delete (globalThis as { browser?: unknown }).browser;
  document.querySelector('.toast')?.remove();
});

describe('popup', () => {
  it('shows prompt techniques and the response refiner on one screen', async () => {
    await boot();
    const text = root().textContent ?? '';
    expect(text).toContain('MetaPrompt');
    expect(text).toContain('Prompt engineer & writing refiner');
    expect(text).toContain('Local templates');
    expect([...root().querySelectorAll('.popup-tabs button')].map((b) => b.textContent)).toEqual(['Prompts & Refine', 'Settings']);
    expect(root().querySelectorAll('.choice')).toHaveLength(9);
    for (const label of ['Auto', 'Expert Persona', 'Chain of Thought', 'Few-Shot', 'Zero-Shot', 'ReAct', 'Grammar Fix', 'Professional', 'Casual']) {
      expect(text).toContain(label);
    }
    expect(root().querySelectorAll('.choice.selected')).toHaveLength(1);
    expect(root().querySelector('svg.ui-icon')).not.toBeNull();
  });

  it('keeps one selection for every site, like 2.x', async () => {
    const { fake } = await boot();
    byText('Chain of Thought')!.click();
    await flush();
    expect(fake.sync.data.get(KEYS.prefs)).toMatchObject({ mode: 'optimize', defaultTechnique: 'cot' });
    byText('Professional')!.click();
    await flush();
    expect(fake.sync.data.get(KEYS.prefs)).toMatchObject({ mode: 'refine', defaultTone: 'professional', defaultTechnique: 'cot' });
    const selected = root().querySelectorAll('.choice.selected');
    expect(selected).toHaveLength(1);
    expect(selected[0]?.textContent).toContain('Professional');
  });

  it('switches theme and shows Settings inside the popup, not in a new tab', async () => {
    const { fake } = await boot();
    (root().querySelector('[aria-label="Use dark theme"]') as HTMLButtonElement).click();
    await flush();
    expect(document.body.dataset.theme).toBe('dark');

    byText('Settings')!.click();
    await flush();
    expect(root().querySelector('.popup-tabs .active')?.textContent).toBe('Settings');
    expect(root().querySelectorAll('.preset-chip').length).toBeGreaterThan(0);
    expect(root().querySelector('#mp-key')).not.toBeNull();
    expect(root().querySelector('.choice')).toBeNull();

    byText('Prompts & Refine')!.click();
    await flush();
    expect(root().querySelectorAll('.choice')).toHaveLength(9);

    (root().querySelector('.status-line-top button.engine') as HTMLButtonElement).click();
    await flush();
    expect(root().querySelector('.popup-tabs .active')?.textContent).toBe('Settings');
    expect(fake.state.optionsOpened).toBe(0);
  });
});

describe('settings page', () => {
  it('adds a provider, discovers models and selects one without exposing the key', async () => {
    const { store } = await boot('page');
    expect(root().querySelector('.page-intro')?.textContent).toContain('Your words. Reframed.');
    expect(root().querySelector('.popup-tabs')).toBeNull();
    expect(root().textContent).toContain('Local templates');

    const chip = [...root().querySelectorAll<HTMLButtonElement>('.preset-chip')].find((b) => b.textContent === 'OpenRouter');
    chip!.click();
    await flush();
    expect(root().querySelector('.preset-chip.selected')?.textContent).toBe('OpenRouter');
    type(root().querySelector('#mp-key') as HTMLInputElement, 'sk-or-v1-popupkey123456');
    byText('Save key')!.click();
    await flush(12);

    const [provider] = await store.getProviders();
    expect(provider).toMatchObject({ presetId: 'openrouter', name: 'OpenRouter', selectedModelId: null });
    expect(await store.getSecrets(provider!.id)).toEqual({ apiKey: 'sk-or-v1-popupkey123456' });
    expect(await store.getEngine()).toEqual({ mode: 'provider', activeProviderId: provider!.id });
    expect(root().textContent).not.toContain('sk-or-v1-popupkey123456');
    expect((root().querySelector('#mp-key') as HTMLInputElement).placeholder).toContain('••••3456');

    const select = root().querySelector('select[aria-label="AI model"]') as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual([
      'Choose a model…',
      'Llama (free) — meta/llama-free:free (free)',
      'GPT-5.5 — openai/gpt-5.5',
    ]);
    select.value = 'openai/gpt-5.5';
    select.dispatchEvent(new Event('change'));
    await flush(10);
    expect((await store.getProviders())[0]?.selectedModelId).toBe('openai/gpt-5.5');
    expect(root().textContent).toContain('Not tested yet');
    expect(root().textContent).toContain('OpenRouter in use');
  });

  it('enables and removes custom sites', async () => {
    const { fake } = await boot('page');
    type(root().querySelector('input[aria-label="Website domain"]') as HTMLInputElement, 'mail.google.com');
    (root().querySelector('.sites-section form') as HTMLFormElement).dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    expect(fake.local.data.get(KEYS.sites)).toEqual(['mail.google.com']);
    expect(fake.registered).toHaveLength(1);
    (root().querySelector('[aria-label="Remove mail.google.com"]') as HTMLButtonElement).click();
    await flush();
    expect(fake.local.data.get(KEYS.sites)).toEqual([]);
  });
});
