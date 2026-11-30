import { describe, expect, it } from 'vitest';
import { migrate } from '../src/background/migrate.ts';
import { KEYS, SCHEMA_VERSION, Store } from '../src/background/store.ts';
import { createFakeBrowser } from './fakeBrowser.ts';

describe('migration from MetaPrompt 2.x', () => {
  it('moves the Gemini key out of synced storage and keeps settings', async () => {
    const fake = createFakeBrowser({ firefox: true });
    await fake.sync.set({
      geminiApiKey: 'AIzaSyLEGACYKEY1234567890abcd',
      selectedModel: 'gemini-3-flash-preview',
      selectedTechnique: 'cot',
      selectedMode: 'prompt',
    });
    await fake.local.set({
      customSites: ['https://www.instagram.com/', 'mail.google.com', 'not a site'],
      cachedModels: [{ id: 'x' }],
      modelsTimestamp: 1,
    });
    const store = new Store(fake.api);

    const report = await migrate(fake.api, store);

    expect(report).toMatchObject({ migrated: true, fromVersion: 0, geminiKeyMoved: true, modelNeedsChoice: false, sites: 2 });
    expect(fake.sync.data.has('geminiApiKey')).toBe(false); // no longer synced to the browser vendor's cloud
    expect(await store.getSecrets('gemini')).toEqual({ apiKey: 'AIzaSyLEGACYKEY1234567890abcd' });
    expect(fake.local.data.get(KEYS.secrets)).toEqual({ gemini: { apiKey: 'AIzaSyLEGACYKEY1234567890abcd' } });
    const [provider] = await store.getProviders();
    expect(provider).toMatchObject({ id: 'gemini', presetId: 'gemini', selectedModelId: 'gemini-3-flash-preview', manualModels: ['gemini-3-flash-preview'] });
    expect(await store.getEngine()).toEqual({ mode: 'provider', activeProviderId: 'gemini' });
    expect((await store.getPrefs()).defaultTechnique).toBe('cot');
    expect(await store.getSites()).toEqual(['instagram.com', 'mail.google.com']);
    expect(fake.local.data.has('cachedModels')).toBe(false);
    expect(await store.getSchema()).toBe(SCHEMA_VERSION);
  });

  it('turns the old "auto" model into an explicit choice instead of a hidden fallback chain', async () => {
    const fake = createFakeBrowser();
    await fake.sync.set({ geminiApiKey: 'AIzaSyLEGACYKEY1234567890abcd', selectedModel: 'auto' });
    const store = new Store(fake.api);
    const report = await migrate(fake.api, store);
    expect(report.modelNeedsChoice).toBe(true);
    expect((await store.getProviders())[0]?.selectedModelId).toBeNull();
  });

  it('maps a refine chip to the refine default and leaves the prompt default alone', async () => {
    const fake = createFakeBrowser();
    await fake.sync.set({ selectedTechnique: 'professional', selectedMode: 'refine' });
    const store = new Store(fake.api);
    await migrate(fake.api, store);
    const prefs = await store.getPrefs();
    expect(prefs.defaultTone).toBe('professional');
    expect(prefs.defaultTechnique).toBe('auto');
    expect(await store.getEngine()).toEqual({ mode: 'local', activeProviderId: null });
  });

  it('is idempotent and does nothing on fresh installs', async () => {
    const fake = createFakeBrowser();
    const store = new Store(fake.api);
    expect((await migrate(fake.api, store)).migrated).toBe(true);
    expect((await migrate(fake.api, store)).migrated).toBe(false);
    expect(await store.getProviders()).toEqual([]);
  });
});

describe('key storage', () => {
  it('moves keys between persistent and session storage', async () => {
    const fake = createFakeBrowser();
    const store = new Store(fake.api);
    await store.setSecrets('p1', { apiKey: 'k1' });
    expect(fake.local.data.get(KEYS.secrets)).toEqual({ p1: { apiKey: 'k1' } });

    await store.setKeyStorage('session');
    expect(fake.local.data.has(KEYS.secrets)).toBe(false);
    expect(fake.session.data.get(KEYS.secrets)).toEqual({ p1: { apiKey: 'k1' } });
    expect(await store.getSecrets('p1')).toEqual({ apiKey: 'k1' });

    await store.setKeyStorage('persistent');
    expect(fake.session.data.has(KEYS.secrets)).toBe(false);
    expect(await store.getSecrets('p1')).toEqual({ apiKey: 'k1' });
  });

  it('never writes keys to synced storage', async () => {
    const fake = createFakeBrowser();
    const store = new Store(fake.api);
    await store.setSecrets('p1', { apiKey: 'k1', headers: { 'X-Org': 'o' } });
    await store.setPrefs({ includeHistory: true });
    expect(JSON.stringify([...fake.sync.data])).not.toContain('k1');
    expect(fake.sync.data.get(KEYS.prefs)).toMatchObject({ includeHistory: true });
  });

  it('deleting a provider removes its key, consent, cache and active selection', async () => {
    const fake = createFakeBrowser();
    const store = new Store(fake.api);
    await store.upsertProvider({
      id: 'p1', presetId: 'openrouter', name: 'OpenRouter', protocol: 'openai', baseUrl: 'https://openrouter.ai/api/v1',
      authStyle: 'bearer', discovery: 'auto', manualModels: [], selectedModelId: null, allowLocalNetwork: false,
      maxTokensParam: 'max_tokens', maxOutputTokens: null, customHeaderNames: [], createdAt: 1, updatedAt: 1,
    });
    await store.setSecrets('p1', { apiKey: 'k1' });
    await store.setConsent('p1', 'openrouter.ai');
    await store.setModelCache('p1', { fetchedAt: 1, fingerprint: 'f', models: [], truncated: false, authVerified: null });
    await store.setEngine({ mode: 'provider', activeProviderId: 'p1' });

    await store.deleteProvider('p1');

    expect(await store.getProviders()).toEqual([]);
    expect(await store.getSecrets('p1')).toEqual({});
    expect(await store.getConsent()).toEqual({});
    expect(await store.getModelCache('p1')).toBeNull();
    expect(await store.getEngine()).toEqual({ mode: 'local', activeProviderId: null });
  });
});
