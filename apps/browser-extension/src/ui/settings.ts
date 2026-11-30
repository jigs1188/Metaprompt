import {
  type AuthStyle,
  type MaxTokensParam,
  type PresetId,
  type Protocol,
} from '@metaprompt/core';
import { PRESETS, PRESET_ORDER } from '@metaprompt/providers';
import { PLATFORMS } from '../shared/platforms.ts';
import { h, icon, relativeTime } from '../shared/dom.ts';
import type { IconName } from '../shared/icons.generated.ts';
import type { ModelsResponse, ProviderDraft, SaveProviderResult, UiMessage, UiState } from '../shared/messages.ts';
import { DATA_COLLECTION_CATEGORIES, type ModelRow, type ModelStatus, type ProviderView } from '../shared/state.ts';
import type { App } from './popup.ts';

/**
 * Settings tab, following the Figma "control room": an optional AI provider
 * key, the model, and a short trust list. With no key, MetaPrompt simply uses
 * its local templates, exactly like 2.x.
 */

interface FormState {
  presetId: PresetId;
  providerId?: string;
  name: string;
  baseUrl: string;
  protocol: Protocol;
  authStyle: AuthStyle;
  allowLocalNetwork: boolean;
  apiKey: string;
  showKey: boolean;
  discovery: 'auto' | 'manual';
  manualModels: string;
  maxOutputTokens: string;
  maxTokensParam: MaxTokensParam;
  headers: Array<{ name: string; value: string }>;
  headersTouched: boolean;
  error: string;
  saving: boolean;
}

export interface SettingsState {
  form: FormState | null;
  models: Record<string, ModelsResponse>;
  loadingModels: Set<string>;
  filter: string;
  freeOnly: boolean;
  showNonChat: boolean;
  busy: Set<string>;
  manualDraft: string;
  note: Record<string, { ok: boolean; text: string }>;
}

export function createSettingsState(): SettingsState {
  return {
    form: null,
    models: {},
    loadingModels: new Set(),
    filter: '',
    freeOnly: false,
    showNonChat: false,
    busy: new Set(),
    manualDraft: '',
    note: {},
  };
}

const PRESET_ICONS: Record<PresetId, IconName> = {
  gemini: 'gemini',
  openrouter: 'openrouter',
  nvidia: 'nvidia',
  anthropic: 'claude',
  custom: 'server',
};

const PRESET_LABELS: Record<PresetId, string> = {
  gemini: 'Gemini',
  openrouter: 'OpenRouter',
  nvidia: 'NVIDIA',
  anthropic: 'Claude',
  custom: 'Custom',
};

const PROTOCOL_LABELS: Record<Protocol, string> = {
  openai: 'OpenAI-compatible (/chat/completions)',
  anthropic: 'Anthropic-compatible (/messages)',
  gemini: 'Gemini-compatible (generateContent)',
};

const DEFAULT_AUTH: Record<Protocol, AuthStyle> = {
  openai: 'bearer',
  anthropic: 'x-api-key',
  gemini: 'x-goog-api-key',
};

const AUTH_LABELS: Record<AuthStyle, string> = {
  bearer: 'Authorization: Bearer <key>',
  'x-api-key': 'x-api-key: <key>',
  'api-key': 'api-key: <key>',
  'x-goog-api-key': 'x-goog-api-key: <key>',
  none: 'No authentication',
};

function sectionLabel(text: string, extra?: Node | string | null): HTMLElement {
  return h('div', { class: 'section-label' }, h('span', null, text), extra ? h('span', { class: 'label-detail' }, extra) : null);
}

function providerFor(ui: UiState, presetId: PresetId): ProviderView | undefined {
  const matches = ui.providers.filter((p) => p.config.presetId === presetId);
  return matches.find((p) => p.config.id === ui.engine.activeProviderId) ?? matches[0];
}

/** The provider runs actually use: selected, with its key (if needed) and a model. */
export function activeProvider(ui: UiState): ProviderView | undefined {
  if (ui.engine.mode !== 'provider') return undefined;
  const provider = ui.providers.find((p) => p.config.id === ui.engine.activeProviderId);
  if (!provider || (provider.preset.keyRequired && !provider.hasKey)) return undefined;
  return provider;
}

function formFor(ui: UiState, presetId: PresetId): FormState {
  const preset = PRESETS[presetId];
  const existing = providerFor(ui, presetId);
  const c = existing?.config;
  const form: FormState = {
    presetId,
    name: c?.name ?? (presetId === 'custom' ? 'My Custom Provider' : preset.name),
    baseUrl: c?.baseUrl ?? preset.baseUrl,
    protocol: c?.protocol ?? preset.protocol,
    authStyle: c?.authStyle ?? preset.authStyle,
    allowLocalNetwork: c?.allowLocalNetwork ?? false,
    apiKey: '',
    showKey: false,
    discovery: c?.discovery ?? 'auto',
    manualModels: (c?.manualModels ?? []).join('\n'),
    maxOutputTokens: c?.maxOutputTokens ? String(c.maxOutputTokens) : '',
    maxTokensParam: c?.maxTokensParam ?? preset.maxTokensParam,
    headers: existing?.headerNames.length ? existing.headerNames.map((name) => ({ name, value: '' })) : [{ name: '', value: '' }],
    headersTouched: false,
    error: '',
    saving: false,
  };
  if (c) form.providerId = c.id;
  return form;
}

function currentForm(app: App, ui: UiState): FormState {
  const s = app.state.settings;
  if (!s.form) {
    const active = ui.providers.find((p) => p.config.id === ui.engine.activeProviderId);
    s.form = formFor(ui, active?.config.presetId ?? 'gemini');
  }
  return s.form;
}

/* ── Actions ─────────────────────────────────────────────────────────── */

async function loadModels(app: App, providerId: string, refresh: boolean): Promise<void> {
  const s = app.state.settings;
  if (s.loadingModels.has(providerId)) return;
  s.loadingModels.add(providerId);
  app.render();
  const response = (await app.send({ type: 'ui/models', providerId, refresh })) as unknown as ModelsResponse;
  s.loadingModels.delete(providerId);
  s.models[providerId] = Array.isArray(response.rows)
    ? response
    : { ok: false, rows: [], fetchedAt: null, truncated: false, authVerified: null, discovery: 'auto', ...(response.error ? { error: response.error } : {}) };
  app.render();
}

async function choosePreset(app: App, ui: UiState, presetId: PresetId): Promise<void> {
  const s = app.state.settings;
  s.form = formFor(ui, presetId);
  s.filter = '';
  s.freeOnly = false;
  const existing = providerFor(ui, presetId);
  // Picking a provider that already has its key makes it the one MetaPrompt uses.
  if (existing && (existing.hasKey || !existing.preset.keyRequired) && ui.engine.activeProviderId !== existing.config.id) {
    await app.send({ type: 'ui/setEngine', mode: 'provider', activeProviderId: existing.config.id });
    await app.refresh();
    return;
  }
  app.render();
}

async function saveForm(app: App): Promise<void> {
  const form = app.state.settings.form;
  if (!form || form.saving) return;
  const custom = form.presetId === 'custom';
  const maxTokens = form.maxOutputTokens.trim() ? Number(form.maxOutputTokens.trim()) : null;
  if (maxTokens !== null && (!Number.isInteger(maxTokens) || maxTokens < 1)) {
    form.error = 'Max output tokens must be a whole number.';
    app.render();
    return;
  }
  const preset = PRESETS[form.presetId];
  if (!form.providerId && preset.keyRequired && !form.apiKey.trim()) {
    form.error = 'Paste your API key first.';
    app.render();
    return;
  }
  const draft: ProviderDraft = {
    presetId: form.presetId,
    discovery: form.discovery,
    manualModels: form.manualModels
      .split(/[\n,]/)
      .map((m) => m.trim())
      .filter(Boolean),
    maxOutputTokens: maxTokens,
  };
  if (form.providerId) draft.id = form.providerId;
  if (custom) {
    draft.name = form.name;
    draft.baseUrl = form.baseUrl;
    draft.protocol = form.protocol;
    draft.authStyle = form.authStyle;
    draft.allowLocalNetwork = form.allowLocalNetwork;
    draft.maxTokensParam = form.maxTokensParam;
  }
  const message: Extract<UiMessage, { type: 'ui/saveProvider' }> = { type: 'ui/saveProvider', draft, activate: true };
  if (form.apiKey.trim()) message.apiKey = form.apiKey.trim();
  if (custom && form.headersTouched) message.headers = form.headers;

  form.saving = true;
  form.error = '';
  app.render();
  const response = await app.send<SaveProviderResult>(message);
  form.saving = false;
  if (!response.ok) {
    form.error = app.errorText(response.error);
    app.render();
    return;
  }
  const providerId = response.provider.config.id;
  delete app.state.settings.models[providerId];
  app.toast(response.warnings[0] ?? `${response.provider.config.name} saved. Now choose a model.`, response.warnings.length ? 'error' : 'info');
  await app.refresh();
  if (app.state.ui) app.state.settings.form = formFor(app.state.ui, form.presetId);
  app.render();
  void loadModels(app, providerId, true);
}

async function clearKey(app: App, provider: ProviderView): Promise<void> {
  await app.send({ type: 'ui/saveProvider', draft: { id: provider.config.id, presetId: provider.config.presetId }, apiKey: '' });
  if (app.state.ui?.engine.activeProviderId === provider.config.id) {
    await app.send({ type: 'ui/setEngine', mode: 'local', activeProviderId: provider.config.id });
  }
  delete app.state.settings.models[provider.config.id];
  app.toast(`${provider.config.name} key removed. Local templates are in use.`);
  await app.refresh();
  if (app.state.ui) app.state.settings.form = formFor(app.state.ui, provider.config.presetId);
  app.render();
}

async function testSelectedModel(app: App, provider: ProviderView): Promise<void> {
  const modelId = provider.config.selectedModelId;
  if (!modelId) return;
  const s = app.state.settings;
  const key = `model:${provider.config.id}`;
  s.busy.add(key);
  app.render();
  const response = await app.send<{ status: ModelStatus }>({ type: 'ui/testModel', providerId: provider.config.id, modelId });
  s.busy.delete(key);
  if (response.ok) {
    app.toast(
      response.status.state === 'verified' ? `${modelId} answered. It works.` : `${modelId} failed: ${response.status.message ?? response.status.code}`,
      response.status.state === 'verified' ? 'info' : 'error',
    );
  } else {
    app.toast(app.errorText(response.error), 'error');
  }
  await loadModels(app, provider.config.id, false);
}

async function selectModel(app: App, provider: ProviderView, modelId: string): Promise<void> {
  const response = await app.send({ type: 'ui/selectModel', providerId: provider.config.id, modelId });
  if (!response.ok) app.toast(app.errorText(response.error), 'error');
  await app.refresh();
}

async function addManualModel(app: App, provider: ProviderView): Promise<void> {
  const modelId = app.state.settings.manualDraft.trim();
  if (!modelId) return;
  const response = await app.send({ type: 'ui/addManualModel', providerId: provider.config.id, modelId });
  if (!response.ok) {
    app.toast(app.errorText(response.error), 'error');
    return;
  }
  app.state.settings.manualDraft = '';
  await app.refresh();
  await loadModels(app, provider.config.id, false);
}

/* ── Provider key ────────────────────────────────────────────────────── */

function customFields(app: App, form: FormState, bind: (key: keyof FormState) => (event: Event) => void): HTMLElement[] {
  return [
    h('div', { class: 'field' }, h('label', { for: 'mp-name' }, 'Display name'), h('input', { id: 'mp-name', value: form.name, maxlength: '60', oninput: bind('name') })),
    h(
      'div',
      { class: 'field' },
      h('label', { for: 'mp-base' }, 'Base URL'),
      h('input', {
        id: 'mp-base',
        value: form.baseUrl,
        placeholder: 'https://example.com/v1',
        spellcheck: 'false',
        style: 'font-family: var(--font-mono); font-size: 12px',
        oninput: bind('baseUrl'),
      }),
      h('span', { class: 'hint' }, 'The address before /models and /chat/completions.'),
    ),
    h(
      'div',
      { class: 'field' },
      h('label', { for: 'mp-protocol' }, 'API format'),
      h(
        'select',
        {
          id: 'mp-protocol',
          onchange: (e: Event) => {
            bind('protocol')(e);
            form.authStyle = DEFAULT_AUTH[form.protocol];
            app.render();
          },
        },
        (['openai', 'anthropic', 'gemini'] as Protocol[]).map((p) => h('option', { value: p, selected: form.protocol === p }, PROTOCOL_LABELS[p])),
      ),
    ),
    h(
      'div',
      { class: 'field' },
      h('label', { for: 'mp-auth' }, 'Send key as'),
      h(
        'select',
        { id: 'mp-auth', onchange: bind('authStyle') },
        (['bearer', 'x-api-key', 'api-key', 'x-goog-api-key', 'none'] as AuthStyle[]).map((a) =>
          h('option', { value: a, selected: form.authStyle === a }, AUTH_LABELS[a]),
        ),
      ),
    ),
    h(
      'label',
      { class: 'check-row' },
      h('input', { type: 'checkbox', checked: form.allowLocalNetwork, onchange: bind('allowLocalNetwork') }),
      h(
        'span',
        null,
        'Local or private network (Ollama, LM Studio, self-hosted). ',
        h('span', { class: 'hint' }, 'The server must allow extension origins (Ollama: OLLAMA_ORIGINS; LM Studio: Enable CORS).'),
      ),
    ),
  ];
}

function advanced(app: App, form: FormState, existing: ProviderView | undefined, bind: (key: keyof FormState) => (event: Event) => void): HTMLElement {
  const custom = form.presetId === 'custom';
  return h(
    'details',
    { class: 'advanced' },
    h('summary', null, 'Advanced'),
    h(
      'div',
      { class: 'field' },
      h('label', { for: 'mp-discovery' }, 'Model list'),
      h(
        'select',
        { id: 'mp-discovery', onchange: bind('discovery') },
        h('option', { value: 'auto', selected: form.discovery === 'auto' }, 'Fetch models from the provider'),
        h('option', { value: 'manual', selected: form.discovery === 'manual' }, 'Only use model IDs I enter'),
      ),
    ),
    h(
      'div',
      { class: 'field' },
      h('label', { for: 'mp-manual' }, 'Model IDs (one per line)'),
      h('textarea', { id: 'mp-manual', rows: '3', placeholder: 'e.g. my-org/my-model', oninput: bind('manualModels') }, form.manualModels),
    ),
    h(
      'div',
      { class: 'field' },
      h('label', { for: 'mp-max' }, 'Max output tokens'),
      h('input', { id: 'mp-max', inputmode: 'numeric', placeholder: 'Provider default', value: form.maxOutputTokens, oninput: bind('maxOutputTokens') }),
      custom && form.protocol === 'openai'
        ? h(
            'select',
            { 'aria-label': 'Token limit parameter', onchange: bind('maxTokensParam') },
            (['none', 'max_tokens', 'max_completion_tokens'] as MaxTokensParam[]).map((p) =>
              h('option', { value: p, selected: form.maxTokensParam === p }, p === 'none' ? 'Do not send a token limit' : `Send as ${p}`),
            ),
          )
        : null,
    ),
    custom
      ? h(
          'div',
          { class: 'field' },
          h('span', { class: 'field-label' }, 'Custom headers'),
          form.headers.map((header, index) =>
            h(
              'div',
              { class: 'header-row' },
              h('input', {
                placeholder: 'Header name',
                value: header.name,
                'aria-label': `Header ${index + 1} name`,
                oninput: (e: Event) => {
                  header.name = (e.target as HTMLInputElement).value;
                  form.headersTouched = true;
                },
              }),
              h('input', {
                placeholder: existing?.headerNames.includes(header.name) ? 'Saved' : 'Value',
                value: header.value,
                'aria-label': `Header ${index + 1} value`,
                oninput: (e: Event) => {
                  header.value = (e.target as HTMLInputElement).value;
                  form.headersTouched = true;
                },
              }),
              h(
                'button',
                {
                  class: 'icon-button',
                  type: 'button',
                  'aria-label': 'Remove header',
                  onclick: () => {
                    form.headers.splice(index, 1);
                    if (!form.headers.length) form.headers.push({ name: '', value: '' });
                    form.headersTouched = true;
                    app.render();
                  },
                },
                icon('close', 14),
              ),
            ),
          ),
          h(
            'button',
            {
              class: 'text-link',
              type: 'button',
              onclick: () => {
                form.headers.push({ name: '', value: '' });
                app.render();
              },
            },
            icon('plus', 12),
            'Add header',
          ),
        )
      : null,
  );
}

function providerSection(app: App, ui: UiState): HTMLElement {
  const form = currentForm(app, ui);
  const preset = PRESETS[form.presetId];
  const existing = form.providerId ? ui.providers.find((p) => p.config.id === form.providerId) : undefined;
  const inUse = activeProvider(ui);
  const isActive = Boolean(existing && inUse && inUse.config.id === existing.config.id);
  const bind = (key: keyof FormState) => (event: Event) => {
    const target = event.target as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
    (form as unknown as Record<string, unknown>)[key] =
      target instanceof HTMLInputElement && target.type === 'checkbox' ? target.checked : target.value;
  };

  const chips = h(
    'div',
    { class: 'preset-chips', role: 'radiogroup', 'aria-label': 'AI provider' },
    PRESET_ORDER.map((id) => {
      const saved = providerFor(ui, id);
      return h(
        'button',
        {
          class: `preset-chip ${form.presetId === id ? 'selected' : ''}`,
          role: 'radio',
          'aria-checked': form.presetId === id ? 'true' : 'false',
          title: PRESETS[id].summary,
          onclick: () => void choosePreset(app, ui, id),
        },
        icon(PRESET_ICONS[id], 15),
        PRESET_LABELS[id],
        saved?.hasKey ? h('i', { class: 'status-dot', 'aria-label': 'Key saved' }) : null,
      );
    }),
  );

  const keyPlaceholder = existing?.hasKey ? `Saved ${existing.keyHint ?? ''} — paste to replace` : preset.keyRequired ? 'Enter your API key' : 'API key (optional)';

  return h(
    'section',
    null,
    sectionLabel('AI provider', 'Optional'),
    h('p', { class: 'hint' }, 'Add your own key for AI rewrites. Without one, local templates work offline.'),
    h('div', { style: 'margin-top: 10px' }, chips),
    h('p', { class: 'note' }, preset.summary),
    preset.keyUrl ? h('a', { class: 'text-link', href: preset.keyUrl, target: '_blank', rel: 'noreferrer', style: 'margin-top: 4px' }, 'Get a key', icon('external', 12)) : null,
    form.presetId === 'custom' ? customFields(app, form, bind) : null,
    h(
      'div',
      { class: 'key-input', style: 'margin-top: 10px' },
      icon('lock', 15),
      h('input', {
        id: 'mp-key',
        'aria-label': `${preset.name} API key`,
        type: form.showKey ? 'text' : 'password',
        placeholder: keyPlaceholder,
        value: form.apiKey,
        autocomplete: 'off',
        spellcheck: 'false',
        oninput: bind('apiKey'),
        onkeydown: (e: Event) => {
          if ((e as KeyboardEvent).key === 'Enter') void saveForm(app);
        },
      }),
      h(
        'button',
        {
          class: 'icon-button',
          type: 'button',
          'aria-label': form.showKey ? 'Hide API key' : 'Show API key',
          onclick: () => {
            form.showKey = !form.showKey;
            app.render();
          },
        },
        icon(form.showKey ? 'eyeOff' : 'eye', 16),
      ),
    ),
    h(
      'div',
      { class: 'key-actions' },
      h(
        'button',
        { class: 'primary-button', disabled: form.saving, onclick: () => void saveForm(app) },
        icon(form.saving ? 'loader' : existing?.hasKey ? 'check' : 'lock', 14, form.saving ? 'spinning' : ''),
        existing ? 'Save' : 'Save key',
      ),
      existing?.hasKey ? h('button', { class: 'quiet-button', onclick: () => void clearKey(app, existing) }, 'Clear') : null,
      h(
        'span',
        { class: 'local-indicator' },
        h('i', { class: `status-dot ${isActive ? '' : 'idle'}` }),
        isActive ? `${preset.name} in use` : inUse ? `${inUse.config.name} in use` : 'Local templates',
      ),
    ),
    form.error ? h('p', { class: 'field-error', role: 'alert' }, form.error) : null,
    advanced(app, form, existing, bind),
  );
}

/* ── Model ───────────────────────────────────────────────────────────── */

function rowLabel(row: ModelRow): string {
  const mark = row.status === 'verified' ? '✓ ' : row.status === 'failed' ? '✗ ' : '';
  const extras = [row.isFree ? 'free' : '', row.kind === 'non-chat' ? 'not chat' : '', row.deprecated ? 'deprecated' : '']
    .filter(Boolean)
    .join(', ');
  const name = row.displayName && row.displayName !== row.id ? `${row.displayName} — ${row.id}` : row.id;
  return `${mark}${name}${extras ? ` (${extras})` : ''}`;
}

function statusBadge(row: ModelRow | undefined): HTMLElement {
  if (!row) return h('span', { class: 'badge warn' }, 'Not in the current list');
  switch (row.status) {
    case 'verified':
      return h('span', { class: 'badge ok' }, icon('verified', 12), 'Tested · working');
    case 'failed':
      return h('span', { class: 'badge bad', title: row.statusMessage ?? '' }, icon('failed', 12), `Failed${row.statusCode ? ` · ${row.statusCode.toLowerCase().replace(/_/g, ' ')}` : ''}`);
    case 'manual':
      return h('span', { class: 'badge' }, icon('edit', 12), 'Added manually');
    default:
      return h('span', { class: 'badge rose' }, 'Not tested yet');
  }
}

function modelSection(app: App, provider: ProviderView): HTMLElement {
  const s = app.state.settings;
  const id = provider.config.id;
  const data = s.models[id];
  const loading = s.loadingModels.has(id);
  if (!data && !loading) queueMicrotask(() => void loadModels(app, id, false));

  const rows = data?.rows ?? [];
  const filter = s.filter.trim().toLowerCase();
  const selectedId = provider.config.selectedModelId;
  const visible = rows.filter(
    (row) =>
      row.id === selectedId ||
      ((!filter || row.id.toLowerCase().includes(filter) || (row.displayName ?? '').toLowerCase().includes(filter)) &&
        (!s.freeOnly || row.isFree) &&
        (s.showNonChat || row.kind !== 'non-chat')),
  );
  const selectedRow = rows.find((r) => r.id === selectedId);
  const testing = s.busy.has(`model:${id}`);

  const select = h(
    'select',
    {
      'aria-label': 'AI model',
      disabled: loading && !rows.length,
      onchange: (e: Event) => void selectModel(app, provider, (e.target as HTMLSelectElement).value),
    },
    !selectedId ? h('option', { value: '', selected: true, disabled: true }, rows.length ? 'Choose a model…' : loading ? 'Loading models…' : 'No models yet') : null,
    selectedId && !selectedRow ? h('option', { value: selectedId, selected: true }, `${selectedId} (not in current list)`) : null,
    visible.map((row) => h('option', { value: row.id, selected: row.id === selectedId }, rowLabel(row))),
  );

  let status: HTMLElement;
  if (data?.error) status = h('p', { class: 'status-line error', role: 'alert' }, icon('warning', 14), app.errorText(data.error));
  else if (data?.discovery === 'manual') status = h('p', { class: 'model-description' }, 'Enter a model ID below.');
  else if (data?.fetchedAt) {
    status = h(
      'p',
      { class: 'model-description' },
      `${rows.filter((r) => r.source === 'discovered').length} models from ${provider.config.name} · updated ${relativeTime(data.fetchedAt)}${data.truncated ? ' · list truncated' : ''}`,
    );
  } else status = h('p', { class: 'model-description' }, loading ? `Fetching models from ${provider.config.name}…` : '');

  return h(
    'section',
    { class: 'model-section' },
    sectionLabel('AI model', provider.config.name),
    rows.length > 8
      ? h(
          'div',
          { class: 'row' },
          h(
            'div',
            { class: 'select-wrap' },
            icon('search', 15),
            h('input', {
              placeholder: 'Filter models',
              value: s.filter,
              'aria-label': 'Filter models',
              oninput: (e: Event) => {
                const input = e.target as HTMLInputElement;
                s.filter = input.value;
                const position = input.selectionStart;
                app.render();
                const next = document.querySelector<HTMLInputElement>('input[aria-label="Filter models"]');
                next?.focus();
                if (position !== null) next?.setSelectionRange(position, position);
              },
            }),
          ),
          provider.preset.reportsPricing
            ? h('button', { class: `preset-chip ${s.freeOnly ? 'selected' : ''}`, 'aria-pressed': s.freeOnly ? 'true' : 'false', onclick: () => { s.freeOnly = !s.freeOnly; app.render(); } }, 'Free')
            : null,
        )
      : null,
    h(
      'div',
      { class: 'row' },
      h('div', { class: 'select-wrap' }, icon('sparkles', 15), select, icon('chevron', 14)),
      h(
        'button',
        { class: 'square-button', 'aria-label': 'Refresh models', title: 'Refresh models', disabled: loading, onclick: () => void loadModels(app, id, true) },
        icon('refresh', 16, loading ? 'spinning' : ''),
      ),
    ),
    status,
    selectedId
      ? h(
          'div',
          { class: 'row' },
          statusBadge(selectedRow),
          h(
            'button',
            {
              class: 'ghost-button',
              style: 'margin-left:auto; height:30px',
              disabled: testing,
              title: 'Sends a tiny "Reply OK" request to confirm this model works with your key',
              onclick: () => void testSelectedModel(app, provider),
            },
            icon(testing ? 'loader' : 'plug', 14, testing ? 'spinning' : ''),
            'Test',
          ),
        )
      : null,
    h(
      'form',
      {
        class: 'inline-form',
        onsubmit: (e: Event) => {
          e.preventDefault();
          void addManualModel(app, provider);
        },
      },
      h('input', {
        placeholder: 'Or enter a model ID',
        value: s.manualDraft,
        spellcheck: 'false',
        'aria-label': 'Model ID',
        style: 'font-family: var(--font-mono); font-size: 12px',
        oninput: (e: Event) => {
          s.manualDraft = (e.target as HTMLInputElement).value;
        },
      }),
      h('button', { class: 'ghost-button', type: 'submit' }, icon('plus', 14), 'Use'),
    ),
  );
}

/* ── Callouts, options, trust ────────────────────────────────────────── */

function callouts(app: App, ui: UiState): HTMLElement[] {
  const out: HTMLElement[] = [];
  if (activeProvider(ui) && ui.browserConsent.supported && !ui.browserConsent.granted) {
    out.push(
      h(
        'div',
        { class: 'callout rose' },
        icon('shield', 18),
        h(
          'div',
          null,
          h('p', null, 'Firefox asks for your permission before an add-on sends text from web pages to an AI service.'),
          h(
            'button',
            {
              class: 'primary-button',
              onclick: () => {
                if (app.pageMode) {
                  // Must be the first call in the click handler (user gesture).
                  void app.api.permissions
                    .request({ data_collection: [...DATA_COLLECTION_CATEGORIES] })
                    .then(() => app.refresh())
                    .catch(() => app.toast('Firefox did not grant the permission.', 'error'));
                } else {
                  void app.api.runtime.openOptionsPage();
                  window.close();
                }
              },
            },
            icon('check', 14),
            app.pageMode ? 'Allow in Firefox' : 'Open settings to allow',
          ),
        ),
      ),
    );
  }
  if (!ui.hostAccess) {
    out.push(
      h(
        'div',
        { class: 'callout warn' },
        icon('warning', 18),
        h(
          'div',
          null,
          h('p', null, 'Site access is turned off, so MetaPrompt cannot work on pages or reach AI providers.'),
          h(
            'button',
            {
              class: 'ghost-button',
              onclick: () => {
                if (app.pageMode) void app.api.permissions.request({ origins: ['<all_urls>'] }).then(() => app.refresh());
                else {
                  void app.api.runtime.openOptionsPage();
                  window.close();
                }
              },
            },
            'Allow site access',
          ),
        ),
      ),
    );
  }
  return out;
}

function toggle(title: string, sub: string, on: boolean, onclick: () => void): HTMLElement {
  return h(
    'button',
    { class: 'toggle-row', role: 'switch', 'aria-checked': on ? 'true' : 'false', onclick },
    h('span', { class: 'toggle-copy' }, h('strong', null, title), h('span', null, sub)),
    h('span', { class: `switch ${on ? 'on' : ''}`, 'aria-hidden': 'true' }),
  );
}

function moreOptions(app: App, ui: UiState): HTMLElement {
  return h(
    'details',
    { class: 'advanced more-options' },
    h('summary', null, 'More options'),
    h(
      'div',
      { class: 'toggle-list' },
      toggle('Review before replacing', 'Show the result first instead of replacing right away.', ui.prefs.reviewFirst, () =>
        void app.savePrefs({ reviewFirst: !ui.prefs.reviewFirst }),
      ),
      toggle('Send recent chat as context', 'Adds up to 4 recent chat messages to what your AI provider receives.', ui.prefs.includeHistory, () =>
        void app.savePrefs({ includeHistory: !ui.prefs.includeHistory }),
      ),
      toggle(
        'Remember API keys',
        ui.keyStorage === 'persistent' ? 'Kept on this device, never synced.' : 'Forgotten when the browser closes.',
        ui.keyStorage === 'persistent',
        async () => {
          const response = await app.send({ type: 'ui/setKeyStorage', mode: ui.keyStorage === 'persistent' ? 'session' : 'persistent' });
          if (!response.ok) app.toast(app.errorText(response.error), 'error');
          await app.refresh();
        },
      ),
    ),
    ui.providers.some((p) => p.hasKey)
      ? h(
          'button',
          {
            class: 'text-link danger-link',
            style: 'margin-top:10px',
            onclick: async () => {
              const response = await app.send({ type: 'ui/clearKeys' });
              if (response.ok) {
                await app.send({ type: 'ui/setEngine', mode: 'local' });
                app.toast('All saved keys deleted');
              }
              app.state.settings.form = null;
              await app.refresh();
            },
          },
          icon('trash', 13),
          'Delete all saved keys',
        )
      : null,
  );
}


/* ── Your sites ──────────────────────────────────────────────────────── */

async function addSite(app: App): Promise<void> {
  const domain = app.state.siteDraft.trim();
  if (!domain) {
    app.state.siteError = 'Enter a domain, like mail.google.com';
    app.render();
    return;
  }
  const response = await app.send<{ sites: string[] }>({ type: 'ui/addSite', domain });
  if (response.ok && app.state.ui) {
    app.state.ui.sites = response.sites;
    app.state.siteDraft = '';
    app.state.siteError = '';
    app.toast('Site enabled. MetaPrompt works there now.');
  } else {
    app.state.siteError = response.error?.message ?? 'Could not add that site.';
  }
  app.render();
}

function sitesSection(app: App, ui: UiState): HTMLElement {
  const builtIn = [...PLATFORMS.map((p) => p.name)].join(', ');
  return h(
    'section',
    { class: 'sites-section' },
    sectionLabel('Your sites'),
    h('p', { class: 'hint', style: 'margin: 0 0 10px' }, `Works on ${builtIn} out of the box. Add any other site here.`),
    h(
      'form',
      {
        class: 'inline-form',
        onsubmit: (event: Event) => {
          event.preventDefault();
          void addSite(app);
        },
      },
      h('input', {
        'aria-label': 'Website domain',
        placeholder: 'e.g. mail.google.com',
        value: app.state.siteDraft,
        autocomplete: 'off',
        spellcheck: 'false',
        oninput: (event: Event) => {
          app.state.siteDraft = (event.target as HTMLInputElement).value;
          app.state.siteError = '';
        },
      }),
      h('button', { class: 'add-button', type: 'submit' }, 'Add'),
    ),
    app.state.siteError ? h('p', { class: 'field-error', role: 'alert' }, app.state.siteError) : null,
    ui.sites.length
      ? h(
          'div',
          { class: 'chips' },
          ui.sites.map((site) =>
            h(
              'span',
              { class: 'chip' },
              site,
              h(
                'button',
                {
                  'aria-label': `Remove ${site}`,
                  onclick: async () => {
                    const response = await app.send<{ sites: string[] }>({ type: 'ui/removeSite', domain: site });
                    if (response.ok && app.state.ui) app.state.ui.sites = response.sites;
                    app.render();
                  },
                },
                icon('close', 12),
              ),
            ),
          ),
        )
      : null,
  );
}

export function renderSettings(app: App, ui: UiState): HTMLElement {
  const form = currentForm(app, ui);
  const provider = form.providerId ? ui.providers.find((p) => p.config.id === form.providerId) : undefined;
  const inUse = activeProvider(ui);
  const showModel = provider && (provider.hasKey || !provider.preset.keyRequired || provider.preset.publicModelList);
  return h(
    'div',
    { class: 'tab-content settings-content' },
    providerSection(app, ui),
    h(
      'p',
      { class: 'hint privacy-hint' },
      icon('shield', 13),
      inUse ? `Your key stays on this device. Text goes only to ${inUse.host}, only when you use MetaPrompt.` : 'Without a key, everything stays in your browser.',
    ),
    showModel ? modelSection(app, provider) : null,
    callouts(app, ui),
    sitesSection(app, ui),
    moreOptions(app, ui),
  );
}
