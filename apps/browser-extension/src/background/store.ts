import type { DiscoveredModel, ProviderConfig, ProviderSecrets } from '@metaprompt/core';
import { PRESETS } from '@metaprompt/providers';
import type { ExtensionApi, StorageArea } from '../shared/browser.ts';
import {
  DEFAULT_ENGINE,
  sanitizePrefs,
  type EngineState,
  type KeyStorageMode,
  type ModelStatus,
  type Prefs,
} from '../shared/state.ts';

export const SCHEMA_VERSION = 3;

export const KEYS = {
  schema: 'mp.schema',
  prefs: 'mp.prefs',
  engine: 'mp.engine',
  providers: 'mp.providers',
  secrets: 'mp.secrets',
  keyStorage: 'mp.keyStorage',
  consent: 'mp.consent',
  sites: 'mp.sites',
  heartbeat: 'mp.heartbeat',
  models: (id: string) => `mp.models.${id}`,
  modelStatus: (id: string) => `mp.modelStatus.${id}`,
} as const;

export interface ModelCacheEntry {
  fetchedAt: number;
  fingerprint: string;
  models: DiscoveredModel[];
  truncated: boolean;
  authVerified: boolean | null;
}

export interface ConsentRecord {
  host: string;
  at: number;
}

/** Fallback when storage.session is unavailable: lives only as long as the background. */
const memorySession = new Map<string, unknown>();
const memoryArea: StorageArea = {
  async get(keys) {
    const list = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : [...memorySession.keys()];
    return Object.fromEntries(list.filter((k) => memorySession.has(k)).map((k) => [k, memorySession.get(k)]));
  },
  async set(items) {
    for (const [k, v] of Object.entries(items)) memorySession.set(k, v);
  },
  async remove(keys) {
    for (const k of typeof keys === 'string' ? [keys] : keys) memorySession.delete(k);
  },
};

function isProviderConfig(value: unknown): value is ProviderConfig {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === 'string' &&
    typeof v.presetId === 'string' &&
    v.presetId in PRESETS &&
    typeof v.name === 'string' &&
    (v.protocol === 'gemini' || v.protocol === 'openai' || v.protocol === 'anthropic') &&
    typeof v.baseUrl === 'string'
  );
}

function normalizeProvider(raw: ProviderConfig): ProviderConfig {
  return {
    ...raw,
    authStyle: raw.authStyle ?? PRESETS[raw.presetId].authStyle,
    discovery: raw.discovery === 'manual' ? 'manual' : 'auto',
    manualModels: Array.isArray(raw.manualModels) ? raw.manualModels.filter((m) => typeof m === 'string') : [],
    selectedModelId: typeof raw.selectedModelId === 'string' ? raw.selectedModelId : null,
    allowLocalNetwork: raw.allowLocalNetwork === true,
    maxTokensParam: raw.maxTokensParam ?? 'none',
    maxOutputTokens: typeof raw.maxOutputTokens === 'number' ? raw.maxOutputTokens : null,
    customHeaderNames: Array.isArray(raw.customHeaderNames) ? raw.customHeaderNames : [],
  };
}

/** Typed access to extension storage. Secrets never leave the background through this class. */
export class Store {
  constructor(private readonly api: ExtensionApi) {}

  private get local(): StorageArea {
    return this.api.storage.local;
  }

  private get syncArea(): StorageArea {
    return this.api.storage.sync ?? this.api.storage.local;
  }

  private get sessionArea(): StorageArea {
    return this.api.storage.session ?? memoryArea;
  }

  private async read<T>(area: StorageArea, key: string): Promise<T | undefined> {
    const result = await area.get(key);
    return result[key] as T | undefined;
  }

  async getSchema(): Promise<number> {
    return (await this.read<number>(this.local, KEYS.schema)) ?? 0;
  }

  async setSchema(version: number): Promise<void> {
    await this.local.set({ [KEYS.schema]: version });
  }

  /* ── Preferences (sync, with local fallback) ─────────────────────────── */

  async getPrefs(): Promise<Prefs> {
    try {
      const synced = await this.read<unknown>(this.syncArea, KEYS.prefs);
      if (synced !== undefined) return sanitizePrefs(synced);
    } catch {
      /* sync unavailable */
    }
    return sanitizePrefs(await this.read<unknown>(this.local, KEYS.prefs));
  }

  async setPrefs(update: Partial<Prefs>): Promise<Prefs> {
    const next = sanitizePrefs({ ...(await this.getPrefs()), ...update });
    try {
      await this.syncArea.set({ [KEYS.prefs]: next });
    } catch {
      await this.local.set({ [KEYS.prefs]: next });
    }
    return next;
  }

  /* ── Engine and providers (local only) ───────────────────────────────── */

  async getEngine(): Promise<EngineState> {
    const raw = await this.read<Partial<EngineState>>(this.local, KEYS.engine);
    return {
      mode: raw?.mode === 'provider' ? 'provider' : 'local',
      activeProviderId: typeof raw?.activeProviderId === 'string' ? raw.activeProviderId : DEFAULT_ENGINE.activeProviderId,
    };
  }

  async setEngine(engine: EngineState): Promise<void> {
    await this.local.set({ [KEYS.engine]: engine });
  }

  async getProviders(): Promise<ProviderConfig[]> {
    const raw = await this.read<unknown[]>(this.local, KEYS.providers);
    return Array.isArray(raw) ? raw.filter(isProviderConfig).map(normalizeProvider) : [];
  }

  async getProvider(id: string): Promise<ProviderConfig | undefined> {
    return (await this.getProviders()).find((p) => p.id === id);
  }

  async saveProviders(providers: ProviderConfig[]): Promise<void> {
    await this.local.set({ [KEYS.providers]: providers });
  }

  async upsertProvider(provider: ProviderConfig): Promise<void> {
    const list = await this.getProviders();
    const index = list.findIndex((p) => p.id === provider.id);
    if (index >= 0) list[index] = provider;
    else list.push(provider);
    await this.saveProviders(list);
  }

  /* ── Secrets: storage.local (persistent) or storage.session ──────────── */

  async getKeyStorage(): Promise<KeyStorageMode> {
    return (await this.read<string>(this.local, KEYS.keyStorage)) === 'session' ? 'session' : 'persistent';
  }

  private async secretsArea(): Promise<StorageArea> {
    return (await this.getKeyStorage()) === 'session' ? this.sessionArea : this.local;
  }

  async getAllSecrets(): Promise<Record<string, ProviderSecrets>> {
    const raw = await this.read<Record<string, ProviderSecrets>>(await this.secretsArea(), KEYS.secrets);
    return raw && typeof raw === 'object' ? raw : {};
  }

  async getSecrets(providerId: string): Promise<ProviderSecrets> {
    return (await this.getAllSecrets())[providerId] ?? {};
  }

  async setSecrets(providerId: string, secrets: ProviderSecrets | null): Promise<void> {
    const area = await this.secretsArea();
    const all = await this.getAllSecrets();
    if (secrets && (secrets.apiKey || Object.keys(secrets.headers ?? {}).length)) all[providerId] = secrets;
    else delete all[providerId];
    await area.set({ [KEYS.secrets]: all });
  }

  /** Moves stored secrets between persistent and session storage. */
  async setKeyStorage(mode: KeyStorageMode): Promise<void> {
    const current = await this.getKeyStorage();
    if (current === mode) return;
    const secrets = await this.getAllSecrets();
    const from = await this.secretsArea();
    await this.local.set({ [KEYS.keyStorage]: mode });
    const to = await this.secretsArea();
    await to.set({ [KEYS.secrets]: secrets });
    await from.remove(KEYS.secrets);
  }

  async clearAllSecrets(): Promise<void> {
    await this.local.remove(KEYS.secrets);
    await this.sessionArea.remove(KEYS.secrets);
  }

  /* ── Consent, sites, model cache ─────────────────────────────────────── */

  async getConsent(): Promise<Record<string, ConsentRecord>> {
    return (await this.read<Record<string, ConsentRecord>>(this.local, KEYS.consent)) ?? {};
  }

  async setConsent(providerId: string, host: string | null): Promise<void> {
    const all = await this.getConsent();
    if (host) all[providerId] = { host, at: Date.now() };
    else delete all[providerId];
    await this.local.set({ [KEYS.consent]: all });
  }

  async getSites(): Promise<string[]> {
    const raw = await this.read<unknown[]>(this.local, KEYS.sites);
    return Array.isArray(raw) ? raw.filter((s): s is string => typeof s === 'string') : [];
  }

  async setSites(sites: string[]): Promise<void> {
    await this.local.set({ [KEYS.sites]: [...new Set(sites)].sort() });
  }

  async getModelCache(providerId: string): Promise<ModelCacheEntry | null> {
    const entry = await this.read<ModelCacheEntry>(this.local, KEYS.models(providerId));
    return entry && Array.isArray(entry.models) ? entry : null;
  }

  async setModelCache(providerId: string, entry: ModelCacheEntry | null): Promise<void> {
    if (entry) await this.local.set({ [KEYS.models(providerId)]: entry });
    else await this.local.remove(KEYS.models(providerId));
  }

  async getModelStatuses(providerId: string): Promise<Record<string, ModelStatus>> {
    return (await this.read<Record<string, ModelStatus>>(this.local, KEYS.modelStatus(providerId))) ?? {};
  }

  async setModelStatus(providerId: string, modelId: string, status: ModelStatus | null): Promise<void> {
    const all = await this.getModelStatuses(providerId);
    if (status) all[modelId] = status;
    else delete all[modelId];
    await this.local.set({ [KEYS.modelStatus(providerId)]: all });
  }

  async clearModelData(providerId: string): Promise<void> {
    await this.local.remove([KEYS.models(providerId), KEYS.modelStatus(providerId)]);
  }

  async deleteProvider(providerId: string): Promise<void> {
    await this.saveProviders((await this.getProviders()).filter((p) => p.id !== providerId));
    await this.setSecrets(providerId, null);
    await this.setConsent(providerId, null);
    await this.clearModelData(providerId);
    const engine = await this.getEngine();
    if (engine.activeProviderId === providerId) await this.setEngine({ mode: 'local', activeProviderId: null });
  }

  async heartbeat(): Promise<void> {
    await this.sessionArea.set({ [KEYS.heartbeat]: Date.now() });
  }
}
