import {
  MetaPromptError,
  isOperation,
  isRefineToneId,
  isTechniqueId,
  normalizeSiteDomain,
  runLocal,
  runWithClient,
  toErrorPayload,
  validateBaseUrl,
  validateCustomHeaders,
  validateModelId,
  type AuthStyle,
  type FetchLike,
  type MaxTokensParam,
  type OperationRequest,
  type Protocol,
  type ProviderConfig,
  type ProviderSecrets,
  type ProviderTarget,
  type RequestContext,
} from '@metaprompt/core';
import {
  DISCOVERY_TIMEOUT_MS,
  createCompletionClient,
  createProviderConfig,
  getAdapter,
  presetFor,
  testModel,
  type PresetDefinition,
} from '@metaprompt/providers';
import { isFirefoxApi, type ExtensionApi } from '../shared/browser.ts';
import type {
  ConsentInfo,
  ContentContext,
  ContentRunRequest,
  FontPayload,
  ModelsResponse,
  ProviderDraft,
  RunResponse,
  SaveProviderResult,
  UiState,
} from '../shared/messages.ts';
import { PLATFORMS } from '../shared/platforms.ts';
import {
  DATA_COLLECTION_CATEGORIES,
  type EngineMode,
  type EngineSummary,
  type KeyStorageMode,
  type ModelRow,
  type ModelStatus,
  type Prefs,
  type ProviderView,
} from '../shared/state.ts';
import { cleanupLegacySync, migrate } from './migrate.ts';
import { allContentPatterns, injectIntoOpenTabs, syncCustomSiteScripts } from './sites.ts';
import type { ModelCacheEntry, Store } from './store.ts';

export const COMPLETION_TIMEOUT_MS = 90_000;
export const MODEL_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const HEARTBEAT_MS = 10_000;
const MAX_MANUAL_MODELS = 50;
const MAX_KEY_LENGTH = 4096;

const PROTOCOLS: readonly Protocol[] = ['openai', 'anthropic', 'gemini'];
const AUTH_STYLES: readonly AuthStyle[] = ['bearer', 'x-api-key', 'api-key', 'x-goog-api-key', 'none'];
const MAX_TOKEN_PARAMS: readonly MaxTokensParam[] = ['none', 'max_tokens', 'max_completion_tokens'];

const FONT_FILES: ReadonlyArray<Omit<FontPayload, 'base64'> & { file: string }> = [
  { family: 'MetaPrompt Manrope', weight: '200 800', style: 'normal', file: 'fonts/manrope-latin-wght-normal.woff2' },
  { family: 'MetaPrompt Serif', weight: '400', style: 'normal', file: 'fonts/instrument-serif-latin-400-normal.woff2' },
  { family: 'MetaPrompt Serif', weight: '400', style: 'italic', file: 'fonts/instrument-serif-latin-400-italic.woff2' },
  { family: 'MetaPrompt Mono', weight: '400', style: 'normal', file: 'fonts/jetbrains-mono-latin-400-normal.woff2' },
];

export interface ServiceDeps {
  api: ExtensionApi;
  store: Store;
  fetch: FetchLike;
  now?: () => number;
}

interface ActiveProvider {
  config: ProviderConfig;
  secrets: ProviderSecrets;
  preset: PresetDefinition;
  modelId: string;
  host: string;
}

function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

/** Firefox match patterns cannot contain ports, so host permissions are checked per hostname. */
function originPattern(baseUrl: string): string | null {
  try {
    const url = new URL(baseUrl);
    return `${url.protocol}//${url.hostname}/*`;
  } catch {
    return null;
  }
}

function keyHint(key: string | undefined): string | null {
  if (!key) return null;
  return key.length > 8 ? `••••${key.slice(-4)}` : '••••';
}

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export class BackgroundService {
  private readonly api: ExtensionApi;
  private readonly store: Store;
  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;
  private ready: Promise<void> | null = null;
  private readonly inflight = new Map<string, { requestId: string; controller: AbortController }>();
  private fontCache: FontPayload[] | null = null;

  constructor(deps: ServiceDeps) {
    this.api = deps.api;
    this.store = deps.store;
    this.fetchImpl = deps.fetch;
    this.now = deps.now ?? Date.now;
  }

  ensureReady(): Promise<void> {
    this.ready ??= migrate(this.api, this.store).then(
      () => cleanupLegacySync(this.api, this.now()).then(() => undefined, () => undefined),
      (error: unknown) => {
        this.ready = null;
        throw error;
      },
    );
    return this.ready;
  }

  /* ── Lifecycle ───────────────────────────────────────────────────────── */

  async onInstalled(reason: string): Promise<void> {
    await this.ensureReady();
    const sites = await this.store.getSites();
    await syncCustomSiteScripts(this.api, sites).catch(() => undefined);
    if (reason === 'install' || reason === 'update') {
      await injectIntoOpenTabs(this.api, allContentPatterns(sites));
    }
  }

  async onStartup(): Promise<void> {
    await this.ensureReady();
    await syncCustomSiteScripts(this.api, await this.store.getSites()).catch(() => undefined);
  }

  /* ── Permissions and consent ─────────────────────────────────────────── */

  async browserConsent(): Promise<{ supported: boolean; granted: boolean }> {
    if (!isFirefoxApi(this.api)) return { supported: false, granted: true };
    try {
      const granted = await this.api.permissions.contains({ data_collection: [...DATA_COLLECTION_CATEGORIES] });
      return { supported: true, granted };
    } catch {
      // Firefox before 140 has no built-in data consent; MetaPrompt's own consent applies.
      return { supported: false, granted: true };
    }
  }

  async hostAccess(): Promise<boolean> {
    try {
      return await this.api.permissions.contains({ origins: ['<all_urls>'] });
    } catch {
      return true;
    }
  }

  private async assertHostPermission(config: ProviderConfig): Promise<void> {
    const pattern = originPattern(config.baseUrl);
    if (!pattern) throw new MetaPromptError('INVALID_CONFIG', 'The provider base URL is invalid.', { providerName: config.name });
    let allowed = true;
    try {
      allowed = await this.api.permissions.contains({ origins: [pattern] });
    } catch {
      allowed = true;
    }
    if (!allowed) {
      throw new MetaPromptError('PERMISSION_REQUIRED', `MetaPrompt is not allowed to contact ${hostOf(config.baseUrl)}.`, {
        providerName: config.name,
      });
    }
  }

  private assertSafeUrl(config: ProviderConfig): void {
    const check = validateBaseUrl(config.baseUrl, { allowLocalNetwork: config.allowLocalNetwork });
    if (!check.ok) throw new MetaPromptError('UNSAFE_URL', check.reason, { providerName: config.name });
  }

  private async target(providerId: string): Promise<{ config: ProviderConfig; secrets: ProviderSecrets; preset: PresetDefinition }> {
    const config = await this.store.getProvider(providerId);
    if (!config) throw new MetaPromptError('NO_PROVIDER', 'That provider no longer exists.');
    return { config, secrets: await this.store.getSecrets(providerId), preset: presetFor(config.presetId) };
  }

  private async resolveActive(): Promise<ActiveProvider> {
    const engine = await this.store.getEngine();
    if (!engine.activeProviderId) throw new MetaPromptError('NO_PROVIDER', 'No AI provider is selected.');
    const { config, secrets, preset } = await this.target(engine.activeProviderId).catch(() => {
      throw new MetaPromptError('NO_PROVIDER', 'The selected provider no longer exists.');
    });
    if (!config.selectedModelId) {
      throw new MetaPromptError('NO_MODEL', `No model is selected for ${config.name}.`, { providerName: config.name });
    }
    if (preset.keyRequired && !secrets.apiKey) {
      throw new MetaPromptError('MISSING_API_KEY', `${config.name} needs an API key.`, { providerName: config.name });
    }
    this.assertSafeUrl(config);
    await this.assertHostPermission(config);
    return { config, secrets, preset, modelId: config.selectedModelId, host: hostOf(config.baseUrl) };
  }

  private startHeartbeat(): () => void {
    // Extension API calls keep Firefox event pages and Chrome service workers alive during long requests.
    const timer = setInterval(() => {
      void this.store.heartbeat().catch(() => undefined);
    }, HEARTBEAT_MS);
    return () => clearInterval(timer);
  }

  private async fingerprint(config: ProviderConfig, secrets: ProviderSecrets): Promise<string> {
    const material = JSON.stringify([
      config.protocol,
      config.baseUrl,
      config.authStyle,
      secrets.apiKey ?? '',
      Object.entries(secrets.headers ?? {}).sort(),
    ]);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(material));
    return Array.from(new Uint8Array(digest).slice(0, 12), (b) => b.toString(16).padStart(2, '0')).join('');
  }

  private ctx(signal?: AbortSignal, timeoutMs = COMPLETION_TIMEOUT_MS): RequestContext {
    const fetchImpl = this.fetchImpl;
    const ctx: RequestContext = { fetch: (input, init) => fetchImpl(input, init), timeoutMs };
    if (signal) ctx.signal = signal;
    return ctx;
  }

  /* ── Content-script API ─────────────────────────────────────────────── */

  async contentContext(): Promise<ContentContext> {
    await this.ensureReady();
    const [prefs, engine] = await Promise.all([this.store.getPrefs(), this.store.getEngine()]);
    return { prefs, engine: await this.engineSummary(engine.mode, engine.activeProviderId) };
  }

  private async engineSummary(mode: EngineMode, activeProviderId: string | null): Promise<EngineSummary> {
    if (mode === 'local' || !activeProviderId) return { mode: 'local' };
    const config = await this.store.getProvider(activeProviderId);
    if (!config) return { mode: 'local' };
    const host = hostOf(config.baseUrl);
    const secrets = await this.store.getSecrets(config.id);
    const preset = presetFor(config.presetId);
    const browserConsent = await this.browserConsent();
    return {
      mode: 'provider',
      providerId: config.id,
      providerName: config.name,
      modelId: config.selectedModelId,
      host,
      ready: Boolean(config.selectedModelId) && (!preset.keyRequired || Boolean(secrets.apiKey)),
      browserConsentNeeded: browserConsent.supported && !browserConsent.granted,
      privacyNote: presetFor(config.presetId).privacyNote,
    };
  }

  async run(message: ContentRunRequest, tabKey: string): Promise<RunResponse> {
    // Register first so a Cancel that arrives while settings load still stops the request.
    this.inflight.get(tabKey)?.controller.abort();
    const controller = new AbortController();
    this.inflight.set(tabKey, { requestId: message.requestId, controller });
    await this.ensureReady();
    let secretsForRedaction: string[] = [];
    try {
      if (!isOperation(message.operation)) throw new MetaPromptError('INVALID_CONFIG', 'Unknown operation.');
      const request: OperationRequest = { operation: message.operation, text: String(message.text ?? '') };
      if (isTechniqueId(message.technique)) request.technique = message.technique;
      if (isRefineToneId(message.tone)) request.tone = message.tone;

      const engine = await this.store.getEngine();
      if (message.engine === 'local' || engine.mode === 'local' || !(await this.providerHasKey(engine.activeProviderId))) {
        // No provider, or a provider without its key: local templates, exactly like 2.x without a key.
        return { ok: true, result: runLocal(request) };
      }

      const active = await this.resolveActive();
      secretsForRedaction = [active.secrets.apiKey ?? '', ...Object.values(active.secrets.headers ?? {})];

      const browserConsent = await this.browserConsent();
      if (browserConsent.supported && !browserConsent.granted) {
        return this.consentRequired({ kind: 'browser', providerName: active.config.name }, active.config.name);
      }

      // History is accepted only when the user enabled it in settings (defence in depth).
      const prefs = await this.store.getPrefs();
      if (prefs.includeHistory && Array.isArray(message.history)) {
        request.history = message.history.filter((h): h is string => typeof h === 'string').slice(-8);
      }

      if (controller.signal.aborted) throw new MetaPromptError('CANCELLED', 'The request was cancelled.');
      const stopHeartbeat = this.startHeartbeat();
      try {
        const cached = await this.store.getModelCache(active.config.id);
        const modelMax = cached?.models.find((m) => m.id === active.modelId)?.maxOutputTokens;
        const client = createCompletionClient(
          { config: active.config, secrets: active.secrets },
          active.modelId,
          this.ctx(controller.signal),
          modelMax ? { modelMaxOutputTokens: modelMax } : {},
        );
        return { ok: true, result: await runWithClient(request, client) };
      } finally {
        stopHeartbeat();
      }
    } catch (error) {
      return { ok: false, error: toErrorPayload(error, secretsForRedaction) };
    } finally {
      if (this.inflight.get(tabKey)?.controller === controller) this.inflight.delete(tabKey);
    }
  }

  private consentRequired(consent: ConsentInfo, providerName: string): RunResponse {
    return {
      ok: false,
      error: {
        code: 'CONSENT_REQUIRED',
        message: `Firefox needs your permission before MetaPrompt sends text to ${providerName}.`,
        retryable: false,
        providerName,
      },
      consent,
    };
  }

  cancel(requestId: string, tabKey: string): boolean {
    const entry = this.inflight.get(tabKey);
    if (!entry || entry.requestId !== requestId) return false;
    entry.controller.abort();
    this.inflight.delete(tabKey);
    return true;
  }

  /** True when the provider exists and has a key (or does not need one). */
  private async providerHasKey(providerId: string | null): Promise<boolean> {
    if (!providerId) return false;
    const config = await this.store.getProvider(providerId);
    if (!config) return false;
    if (!presetFor(config.presetId).keyRequired) return true;
    return Boolean((await this.store.getSecrets(providerId)).apiKey);
  }

  async fonts(): Promise<FontPayload[]> {
    if (this.fontCache) return this.fontCache;
    const fonts: FontPayload[] = [];
    for (const font of FONT_FILES) {
      try {
        const response = await this.fetchImpl(this.api.runtime.getURL(font.file));
        if (!response.ok) continue;
        fonts.push({ family: font.family, weight: font.weight, style: font.style, base64: toBase64(await response.arrayBuffer()) });
      } catch {
        /* fonts are optional; the panel falls back to system fonts */
      }
    }
    this.fontCache = fonts;
    return fonts;
  }

  async openSettings(): Promise<void> {
    await this.api.runtime.openOptionsPage();
  }

  /* ── Extension-page API ─────────────────────────────────────────────── */

  async uiState(): Promise<UiState> {
    await this.ensureReady();
    const [prefs, engine, providers, sites, keyStorage, allSecrets, browserConsent, hostAccess] = await Promise.all([
      this.store.getPrefs(),
      this.store.getEngine(),
      this.store.getProviders(),
      this.store.getSites(),
      this.store.getKeyStorage(),
      this.store.getAllSecrets(),
      this.browserConsent(),
      this.hostAccess(),
    ]);
    return {
      version: this.api.runtime.getManifest().version,
      browser: isFirefoxApi(this.api) ? 'firefox' : 'chrome',
      prefs,
      engine,
      providers: providers.map((config) => this.view(config, allSecrets[config.id] ?? {})),
      sites,
      keyStorage,
      browserConsent,
      hostAccess,
    };
  }

  private view(config: ProviderConfig, secrets: ProviderSecrets): ProviderView {
    const preset = presetFor(config.presetId);
    const host = hostOf(config.baseUrl);
    const presetView: ProviderView['preset'] = {
      name: preset.name,
      summary: preset.summary,
      keyPlaceholder: preset.keyPlaceholder,
      keyRequired: preset.keyRequired,
      privacyNote: preset.privacyNote,
      publicModelList: preset.publicModelList,
      reportsPricing: preset.reportsPricing,
      baseUrlEditable: preset.baseUrlEditable,
    };
    if (preset.keyUrl) presetView.keyUrl = preset.keyUrl;
    return {
      config,
      hasKey: Boolean(secrets.apiKey),
      keyHint: keyHint(secrets.apiKey),
      headerNames: Object.keys(secrets.headers ?? {}),
      host,
      preset: presetView,
    };
  }

  async savePrefs(update: Partial<Prefs>): Promise<Prefs> {
    return this.store.setPrefs(update);
  }

  async setEngine(mode: EngineMode, activeProviderId?: string | null): Promise<void> {
    const current = await this.store.getEngine();
    const providerId = activeProviderId === undefined ? current.activeProviderId : activeProviderId;
    if (mode === 'provider') {
      if (!providerId || !(await this.store.getProvider(providerId))) {
        throw new MetaPromptError('NO_PROVIDER', 'Add or choose an AI provider first.');
      }
    }
    await this.store.setEngine({ mode, activeProviderId: providerId ?? null });
  }

  async saveProvider(input: {
    draft: ProviderDraft;
    apiKey?: string;
    headers?: Array<{ name: string; value: string }>;
    activate?: boolean;
  }): Promise<SaveProviderResult> {
    const { draft } = input;
    if (!draft || !(draft.presetId in { gemini: 1, openrouter: 1, nvidia: 1, anthropic: 1, custom: 1 })) {
      throw new MetaPromptError('INVALID_CONFIG', 'Unknown provider type.');
    }
    const preset = presetFor(draft.presetId);
    const existing = draft.id ? await this.store.getProvider(draft.id) : undefined;
    if (draft.id && !existing) throw new MetaPromptError('NO_PROVIDER', 'That provider no longer exists.');
    if (existing && existing.presetId !== draft.presetId) {
      throw new MetaPromptError('INVALID_CONFIG', 'The provider type cannot change. Add a new provider instead.');
    }
    const warnings: string[] = [];
    const base = existing ?? createProviderConfig(draft.presetId);
    const next: ProviderConfig = { ...base, updatedAt: this.now() };

    if (preset.baseUrlEditable) {
      const name = (draft.name ?? base.name).trim().slice(0, 60);
      if (!name) throw new MetaPromptError('INVALID_CONFIG', 'Give the provider a name.');
      next.name = name;
      if (draft.protocol !== undefined) {
        if (!PROTOCOLS.includes(draft.protocol)) throw new MetaPromptError('INVALID_CONFIG', 'Unknown API format.');
        next.protocol = draft.protocol;
      }
      if (draft.authStyle !== undefined) {
        if (!AUTH_STYLES.includes(draft.authStyle)) throw new MetaPromptError('INVALID_CONFIG', 'Unknown authentication style.');
        next.authStyle = draft.authStyle;
      }
      if (draft.allowLocalNetwork !== undefined) next.allowLocalNetwork = draft.allowLocalNetwork === true;
      const url = validateBaseUrl(draft.baseUrl ?? base.baseUrl, { allowLocalNetwork: next.allowLocalNetwork });
      if (!url.ok) throw new MetaPromptError('UNSAFE_URL', url.reason);
      next.baseUrl = url.url;
      warnings.push(...url.warnings);
      if (draft.maxTokensParam !== undefined) {
        if (!MAX_TOKEN_PARAMS.includes(draft.maxTokensParam)) throw new MetaPromptError('INVALID_CONFIG', 'Unknown token parameter.');
        next.maxTokensParam = draft.maxTokensParam;
      }
    } else {
      // Built-in presets: endpoint, protocol and auth are fixed by the registry.
      next.name = preset.name;
      next.protocol = preset.protocol;
      next.baseUrl = preset.baseUrl;
      next.authStyle = preset.authStyle;
      next.allowLocalNetwork = false;
      next.maxTokensParam = preset.maxTokensParam;
    }

    if (draft.maxOutputTokens !== undefined) {
      const value = draft.maxOutputTokens;
      if (value !== null && (!Number.isInteger(value) || value < 1 || value > 1_000_000)) {
        throw new MetaPromptError('INVALID_CONFIG', 'Max output tokens must be a whole number between 1 and 1,000,000.');
      }
      next.maxOutputTokens = value;
    }
    if (draft.discovery !== undefined) next.discovery = draft.discovery === 'manual' ? 'manual' : 'auto';
    if (draft.manualModels !== undefined) {
      const ids: string[] = [];
      for (const raw of draft.manualModels) {
        const check = validateModelId(raw);
        if (!check.ok) throw new MetaPromptError('INVALID_CONFIG', `${check.reason} (${raw.slice(0, 40)})`);
        if (!ids.includes(check.id)) ids.push(check.id);
      }
      if (ids.length > MAX_MANUAL_MODELS) throw new MetaPromptError('INVALID_CONFIG', `Add at most ${MAX_MANUAL_MODELS} model IDs.`);
      next.manualModels = ids;
    }

    // Secrets.
    const secrets: ProviderSecrets = { ...(await this.store.getSecrets(next.id)) };
    if (input.apiKey !== undefined) {
      const key = input.apiKey.trim();
      if (key.length > MAX_KEY_LENGTH || /[\s\0-\x1f\x7f]/.test(key)) {
        throw new MetaPromptError('INVALID_CONFIG', 'That API key contains characters that are not allowed.');
      }
      if (key) secrets.apiKey = key;
      else delete secrets.apiKey;
    }
    if (input.headers !== undefined) {
      if (!preset.baseUrlEditable && input.headers.some((h) => h.name.trim() || h.value.trim())) {
        throw new MetaPromptError('INVALID_CONFIG', 'Custom headers are only available for custom endpoints.');
      }
      // The editor never shows saved header values; a blank value means "keep the saved one".
      const previous = secrets.headers ?? {};
      const merged = input.headers.map((entry) => {
        const name = entry.name.trim();
        return !entry.value.trim() && previous[name] !== undefined ? { name, value: previous[name] } : entry;
      });
      const headers = validateCustomHeaders(merged);
      if (!headers.ok) throw new MetaPromptError('INVALID_CONFIG', headers.reason);
      secrets.headers = headers.headers;
      next.customHeaderNames = Object.keys(headers.headers);
    }
    if (existing && hostOf(existing.baseUrl) !== hostOf(next.baseUrl)) {
      // Credentials saved for one host are never sent to another.
      if (input.apiKey === undefined && secrets.apiKey) {
        delete secrets.apiKey;
        warnings.push('The address changed, so the saved key was removed. Enter the key for the new address.');
      }
      if (input.headers === undefined && secrets.headers) {
        delete secrets.headers;
        next.customHeaderNames = [];
      }
    }
    if (preset.keyRequired && !secrets.apiKey) warnings.push(`${next.name} needs an API key before it can be used.`);

    // Invalidate cached models, statuses and consent when the endpoint or credentials changed.
    const previousSecrets = existing ? await this.store.getSecrets(existing.id) : {};
    if (existing) {
      const before = await this.fingerprint(existing, previousSecrets);
      const after = await this.fingerprint(next, secrets);
      if (before !== after) await this.store.clearModelData(next.id);
    }

    await this.store.upsertProvider(next);
    await this.store.setSecrets(next.id, secrets);
    if (input.activate) await this.store.setEngine({ mode: 'provider', activeProviderId: next.id });
    return { provider: this.view(next, secrets), warnings };
  }

  async deleteProvider(providerId: string): Promise<void> {
    await this.store.deleteProvider(providerId);
  }

  async selectModel(providerId: string, modelId: string): Promise<void> {
    const check = validateModelId(modelId);
    if (!check.ok) throw new MetaPromptError('INVALID_CONFIG', check.reason);
    const config = await this.store.getProvider(providerId);
    if (!config) throw new MetaPromptError('NO_PROVIDER', 'That provider no longer exists.');
    await this.store.upsertProvider({ ...config, selectedModelId: check.id, updatedAt: this.now() });
  }

  async addManualModel(providerId: string, modelId: string): Promise<void> {
    const check = validateModelId(modelId);
    if (!check.ok) throw new MetaPromptError('INVALID_CONFIG', check.reason);
    const config = await this.store.getProvider(providerId);
    if (!config) throw new MetaPromptError('NO_PROVIDER', 'That provider no longer exists.');
    if (config.manualModels.length >= MAX_MANUAL_MODELS) {
      throw new MetaPromptError('INVALID_CONFIG', `Add at most ${MAX_MANUAL_MODELS} model IDs.`);
    }
    const manualModels = config.manualModels.includes(check.id) ? config.manualModels : [...config.manualModels, check.id];
    await this.store.upsertProvider({ ...config, manualModels, selectedModelId: check.id, updatedAt: this.now() });
  }

  async models(providerId: string, refresh: boolean): Promise<ModelsResponse> {
    const { config, secrets, preset } = await this.target(providerId);
    const statuses = await this.store.getModelStatuses(providerId);
    const discovery = config.discovery;
    if (discovery === 'manual') {
      return { ok: true, rows: this.rows([], config.manualModels, statuses), fetchedAt: null, truncated: false, authVerified: null, discovery };
    }

    const fingerprint = await this.fingerprint(config, secrets);
    let cache: ModelCacheEntry | null = await this.store.getModelCache(providerId);
    if (cache && cache.fingerprint !== fingerprint) cache = null;
    let error: ModelsResponse['error'];
    const stale = !cache || this.now() - cache.fetchedAt > MODEL_CACHE_TTL_MS;

    if (refresh || stale) {
      try {
        if (preset.keyRequired && !secrets.apiKey && !preset.publicModelList) {
          throw new MetaPromptError('MISSING_API_KEY', `${config.name} needs an API key to list models.`, { providerName: config.name });
        }
        this.assertSafeUrl(config);
        await this.assertHostPermission(config);
        const list = await getAdapter(config.protocol).listModels({ config, secrets }, this.ctx(undefined, DISCOVERY_TIMEOUT_MS));
        cache = {
          fetchedAt: this.now(),
          fingerprint,
          models: list.models,
          truncated: list.truncated,
          authVerified: list.authVerified,
        };
        await this.store.setModelCache(providerId, cache);
      } catch (e) {
        error = toErrorPayload(e, [secrets.apiKey ?? '']);
      }
    }
    const response: ModelsResponse = {
      ok: !error,
      rows: this.rows(cache?.models ?? [], config.manualModels, statuses),
      fetchedAt: cache?.fetchedAt ?? null,
      truncated: cache?.truncated ?? false,
      authVerified: cache?.authVerified ?? null,
      discovery,
    };
    if (error) response.error = error;
    return response;
  }

  private rows(discovered: ModelCacheEntry['models'], manual: readonly string[], statuses: Record<string, ModelStatus>): ModelRow[] {
    const rows: ModelRow[] = [];
    const seen = new Set<string>();
    const withStatus = (row: ModelRow): ModelRow => {
      const status = statuses[row.id];
      if (!status) return row;
      const next: ModelRow = { ...row, status: status.state };
      if (status.code) next.statusCode = status.code;
      if (status.message) next.statusMessage = status.message;
      return next;
    };
    for (const id of manual) {
      if (discovered.some((m) => m.id === id)) continue;
      seen.add(id);
      rows.push(withStatus({ id, kind: 'unknown', source: 'manual', status: 'manual' }));
    }
    const ordered = [...discovered].sort((a, b) => Number(a.kind === 'non-chat') - Number(b.kind === 'non-chat'));
    for (const model of ordered) {
      if (seen.has(model.id)) continue;
      seen.add(model.id);
      const row: ModelRow = { id: model.id, kind: model.kind, source: 'discovered', status: 'discovered' };
      if (model.displayName) row.displayName = model.displayName;
      if (model.contextLength) row.contextLength = model.contextLength;
      if (model.isFree !== undefined) row.isFree = model.isFree;
      if (model.deprecated) row.deprecated = true;
      rows.push(withStatus(row));
    }
    return rows;
  }

  async testConnection(providerId: string) {
    const { config, secrets, preset } = await this.target(providerId);
    if (preset.keyRequired && !secrets.apiKey) {
      throw new MetaPromptError('MISSING_API_KEY', `${config.name} needs an API key.`, { providerName: config.name });
    }
    this.assertSafeUrl(config);
    await this.assertHostPermission(config);
    const target: ProviderTarget = { config, secrets };
    return getAdapter(config.protocol).testConnection(target, this.ctx(undefined, DISCOVERY_TIMEOUT_MS));
  }

  async testModel(providerId: string, modelId: string): Promise<ModelStatus> {
    const check = validateModelId(modelId);
    if (!check.ok) throw new MetaPromptError('INVALID_CONFIG', check.reason);
    const { config, secrets, preset } = await this.target(providerId);
    if (preset.keyRequired && !secrets.apiKey) {
      throw new MetaPromptError('MISSING_API_KEY', `${config.name} needs an API key.`, { providerName: config.name });
    }
    this.assertSafeUrl(config);
    await this.assertHostPermission(config);
    let status: ModelStatus;
    const stop = this.startHeartbeat();
    try {
      await testModel({ config, secrets }, check.id, this.ctx(undefined, COMPLETION_TIMEOUT_MS));
      status = { state: 'verified', at: this.now() };
    } catch (error) {
      const payload = toErrorPayload(error, [secrets.apiKey ?? '']);
      status = { state: 'failed', at: this.now(), code: payload.code, message: payload.message.slice(0, 200) };
    } finally {
      stop();
    }
    await this.store.setModelStatus(providerId, check.id, status);
    return status;
  }

  async addSite(input: string): Promise<string[]> {
    const check = normalizeSiteDomain(input);
    if (!check.ok) throw new MetaPromptError('INVALID_CONFIG', check.reason);
    const builtIn = PLATFORMS.find((p) => p.hosts.some((h) => check.domain === h || check.domain.endsWith(`.${h}`)));
    if (builtIn) throw new MetaPromptError('INVALID_CONFIG', `${builtIn.name} is already supported.`);
    const sites = await this.store.getSites();
    if (sites.includes(check.domain)) throw new MetaPromptError('INVALID_CONFIG', 'This site is already enabled.');
    const next = [...sites, check.domain];
    await this.store.setSites(next);
    await syncCustomSiteScripts(this.api, next);
    await injectIntoOpenTabs(this.api, allContentPatterns([check.domain]).slice(-2));
    return this.store.getSites();
  }

  async removeSite(domain: string): Promise<string[]> {
    const next = (await this.store.getSites()).filter((s) => s !== domain);
    await this.store.setSites(next);
    await syncCustomSiteScripts(this.api, next);
    return next;
  }

  async setKeyStorage(mode: KeyStorageMode): Promise<void> {
    await this.store.setKeyStorage(mode === 'session' ? 'session' : 'persistent');
  }

  async clearKeys(): Promise<void> {
    await this.store.clearAllSecrets();
    for (const provider of await this.store.getProviders()) await this.store.clearModelData(provider.id);
  }
}
