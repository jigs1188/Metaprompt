import {
  OPERATIONS,
  type AuthStyle,
  type ConnectionTestResult,
  type MaxTokensParam,
  type Operation,
  type PresetId,
  type Protocol,
} from '@metaprompt/core';
import { PRESETS, PRESET_ORDER } from '@metaprompt/providers';
import { h, icon, relativeTime } from '../shared/dom.ts';
import type { IconName } from '../shared/icons.generated.ts';
import type { ModelsResponse, ProviderDraft, SaveProviderResult, UiMessage, UiState } from '../shared/messages.ts';
import { DATA_COLLECTION_CATEGORIES, type ModelRow, type ModelStatus, type ProviderView } from '../shared/state.ts';
import type { App } from './popup.ts';

interface EditorState {
  mode: 'new' | 'edit';
  id?: string;
  presetId: PresetId;
  name: string;
  baseUrl: string;
  protocol: Protocol;
  authStyle: AuthStyle;
  allowLocalNetwork: boolean;
  apiKey: string;
  showKey: boolean;
  clearKey: boolean;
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
  editor: EditorState | null;
  models: Record<string, ModelsResponse>;
  loadingModels: Set<string>;
  filter: string;
  freeOnly: boolean;
  showNonChat: boolean;
  connection: Record<string, { ok: boolean; text: string }>;
  busy: Set<string>;
  manualDraft: string;
  confirmDelete: string | null;
}

export function createSettingsState(): SettingsState {
  return {
    editor: null,
    models: {},
    loadingModels: new Set(),
    filter: '',
    freeOnly: false,
    showNonChat: false,
    connection: {},
    busy: new Set(),
    manualDraft: '',
    confirmDelete: null,
  };
}

const PRESET_ICONS: Record<PresetId, IconName> = {
  gemini: 'gemini',
  openrouter: 'plug',
  nvidia: 'cpu',
  anthropic: 'claude',
  custom: 'server',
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

function activeProvider(ui: UiState): ProviderView | undefined {
  return ui.providers.find((p) => p.config.id === ui.engine.activeProviderId) ?? ui.providers[0];
}

function newEditor(presetId: PresetId): EditorState {
  const preset = PRESETS[presetId];
  return {
    mode: 'new',
    presetId,
    name: presetId === 'custom' ? 'My Custom Provider' : preset.name,
    baseUrl: preset.baseUrl,
    protocol: preset.protocol,
    authStyle: preset.authStyle,
    allowLocalNetwork: false,
    apiKey: '',
    showKey: false,
    clearKey: false,
    discovery: 'auto',
    manualModels: '',
    maxOutputTokens: '',
    maxTokensParam: preset.maxTokensParam,
    headers: [{ name: '', value: '' }],
    headersTouched: false,
    error: '',
    saving: false,
  };
}

function editEditor(view: ProviderView): EditorState {
  const c = view.config;
  return {
    mode: 'edit',
    id: c.id,
    presetId: c.presetId,
    name: c.name,
    baseUrl: c.baseUrl,
    protocol: c.protocol,
    authStyle: c.authStyle,
    allowLocalNetwork: c.allowLocalNetwork,
    apiKey: '',
    showKey: false,
    clearKey: false,
    discovery: c.discovery,
    manualModels: c.manualModels.join('\n'),
    maxOutputTokens: c.maxOutputTokens ? String(c.maxOutputTokens) : '',
    maxTokensParam: c.maxTokensParam,
    headers: view.headerNames.length ? view.headerNames.map((name) => ({ name, value: '' })) : [{ name: '', value: '' }],
    headersTouched: false,
    error: '',
    saving: false,
  };
}

/* ── Actions ─────────────────────────────────────────────────────────── */

async function loadModels(app: App, providerId: string, refresh: boolean): Promise<void> {
  const s = app.state.settings;
  if (s.loadingModels.has(providerId)) return;
  s.loadingModels.add(providerId);
  app.render();
  const response = (await app.send({ type: 'ui/models', providerId, refresh })) as unknown as ModelsResponse;
  s.loadingModels.delete(providerId);
  if (Array.isArray(response.rows)) s.models[providerId] = response;
  else s.models[providerId] = { ok: false, rows: [], fetchedAt: null, truncated: false, authVerified: null, discovery: 'auto', ...(response.error ? { error: response.error } : {}) };
  if (refresh && response.ok) app.toast(`${response.rows.length} models found`);
  app.render();
}

async function setEngine(app: App, mode: 'local' | 'provider', providerId?: string): Promise<void> {
  const message: UiMessage = providerId ? { type: 'ui/setEngine', mode, activeProviderId: providerId } : { type: 'ui/setEngine', mode };
  const response = await app.send(message);
  if (!response.ok) app.toast(app.errorText(response.error), 'error');
  await app.refresh();
}

async function saveEditor(app: App): Promise<void> {
  const ed = app.state.settings.editor;
  if (!ed || ed.saving) return;
  const custom = ed.presetId === 'custom';
  const maxTokens = ed.maxOutputTokens.trim() ? Number(ed.maxOutputTokens.trim()) : null;
  if (maxTokens !== null && (!Number.isInteger(maxTokens) || maxTokens < 1)) {
    ed.error = 'Max output tokens must be a whole number.';
    app.render();
    return;
  }
  const draft: ProviderDraft = {
    presetId: ed.presetId,
    discovery: ed.discovery,
    manualModels: ed.manualModels
      .split(/[\n,]/)
      .map((m) => m.trim())
      .filter(Boolean),
    maxOutputTokens: maxTokens,
  };
  if (ed.id) draft.id = ed.id;
  if (custom) {
    draft.name = ed.name;
    draft.baseUrl = ed.baseUrl;
    draft.protocol = ed.protocol;
    draft.authStyle = ed.authStyle;
    draft.allowLocalNetwork = ed.allowLocalNetwork;
    draft.maxTokensParam = ed.maxTokensParam;
  }
  const message: Extract<UiMessage, { type: 'ui/saveProvider' }> = { type: 'ui/saveProvider', draft, activate: true };
  if (ed.apiKey.trim()) message.apiKey = ed.apiKey.trim();
  else if (ed.clearKey) message.apiKey = '';
  if (custom && ed.headersTouched) message.headers = ed.headers;

  ed.saving = true;
  ed.error = '';
  app.render();
  const response = await app.send<SaveProviderResult>(message);
  ed.saving = false;
  if (!response.ok) {
    ed.error = app.errorText(response.error);
    app.render();
    return;
  }
  app.state.settings.editor = null;
  const providerId = response.provider.config.id;
  delete app.state.settings.models[providerId];
  app.toast(response.warnings[0] ?? `${response.provider.config.name} saved`, response.warnings.length ? 'error' : 'info');
  await app.refresh();
  if (response.provider.hasKey || !response.provider.preset.keyRequired || response.provider.preset.publicModelList) {
    void loadModels(app, providerId, true);
  }
}

async function testConnection(app: App, provider: ProviderView): Promise<void> {
  const s = app.state.settings;
  const key = `conn:${provider.config.id}`;
  s.busy.add(key);
  app.render();
  const response = await app.send<{ result: ConnectionTestResult }>({ type: 'ui/testConnection', providerId: provider.config.id });
  s.busy.delete(key);
  s.connection[provider.config.id] = response.ok
    ? {
        ok: true,
        text:
          response.result.detail +
          (response.result.info?.is_free_tier === true ? ' Free tier key.' : '') +
          (typeof response.result.info?.limit_remaining === 'number' ? ` Credit left: ${response.result.info.limit_remaining}.` : ''),
      }
    : { ok: false, text: app.errorText(response.error) };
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
    app.toast(response.status.state === 'verified' ? `${modelId} answered. Verified.` : `${modelId} failed: ${response.status.message ?? response.status.code}`, response.status.state === 'verified' ? 'info' : 'error');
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

/* ── Engine ──────────────────────────────────────────────────────────── */

function engineSection(app: App, ui: UiState): HTMLElement {
  const local = ui.engine.mode === 'local';
  const segment = (selected: boolean, iconName: IconName, title: string, sub: string, onclick: () => void) =>
    h(
      'button',
      { class: `segment ${selected ? 'selected' : ''}`, 'aria-pressed': selected ? 'true' : 'false', onclick },
      icon(iconName, 19),
      h('div', null, h('strong', null, title), h('span', null, sub)),
    );
  return h(
    'section',
    null,
    sectionLabel('Engine', local ? 'Nothing leaves your browser' : 'Uses your own key'),
    h(
      'div',
      { class: 'segmented' },
      segment(local, 'computer', 'Local templates', 'Offline · free · no key', () => void setEngine(app, 'local')),
      segment(!local, 'cloud', 'AI provider', 'Gemini, OpenRouter, more', () => {
        const provider = activeProvider(ui);
        if (provider) void setEngine(app, 'provider', provider.config.id);
        else {
          app.state.settings.editor = newEditor('gemini');
          app.render();
        }
      }),
    ),
  );
}

/* ── Providers ───────────────────────────────────────────────────────── */

function editorView(app: App, ed: EditorState, ui: UiState): HTMLElement {
  const preset = PRESETS[ed.presetId];
  const custom = ed.presetId === 'custom';
  const existing = ed.id ? ui.providers.find((p) => p.config.id === ed.id) : undefined;
  const bind = (key: keyof EditorState) => (event: Event) => {
    const target = event.target as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
    (ed as unknown as Record<string, unknown>)[key] = target instanceof HTMLInputElement && target.type === 'checkbox' ? target.checked : target.value;
  };

  const presetChips =
    ed.mode === 'new'
      ? h(
          'div',
          { class: 'preset-chips', role: 'radiogroup', 'aria-label': 'Provider type' },
          PRESET_ORDER.map((id) =>
            h(
              'button',
              {
                class: `preset-chip ${ed.presetId === id ? 'selected' : ''}`,
                role: 'radio',
                'aria-checked': ed.presetId === id ? 'true' : 'false',
                onclick: () => {
                  app.state.settings.editor = { ...newEditor(id), apiKey: ed.apiKey };
                  app.render();
                },
              },
              icon(PRESET_ICONS[id], 15),
              id === 'custom' ? 'Custom' : PRESETS[id].name.replace('Google ', '').replace('Anthropic ', ''),
            ),
          ),
        )
      : h('div', { class: 'provider-meta' }, h('strong', null, `Edit ${existing?.config.name ?? preset.name}`));

  const keyPlaceholder = existing?.hasKey ? `Saved ${existing.keyHint ?? ''} — type to replace` : preset.keyPlaceholder;
  const keyField = h(
    'div',
    { class: 'field' },
    h('label', { for: 'mp-key' }, preset.keyRequired ? 'API key' : 'API key (optional)'),
    h(
      'div',
      { class: 'key-input' },
      icon('lock', 15),
      h('input', {
        id: 'mp-key',
        type: ed.showKey ? 'text' : 'password',
        placeholder: keyPlaceholder,
        value: ed.apiKey,
        autocomplete: 'off',
        spellcheck: 'false',
        oninput: bind('apiKey'),
      }),
      h(
        'button',
        {
          class: 'icon-button',
          type: 'button',
          'aria-label': ed.showKey ? 'Hide API key' : 'Show API key',
          onclick: () => {
            ed.showKey = !ed.showKey;
            app.render();
          },
        },
        icon(ed.showKey ? 'eyeOff' : 'eye', 16),
      ),
    ),
    preset.keyUrl ? h('a', { class: 'text-link', href: preset.keyUrl, target: '_blank', rel: 'noreferrer' }, 'Get a key', icon('external', 12)) : null,
    existing?.hasKey
      ? h(
          'label',
          { class: 'check-row' },
          h('input', { type: 'checkbox', checked: ed.clearKey, onchange: bind('clearKey') }),
          'Remove the saved key',
        )
      : null,
  );

  const customFields = custom
    ? [
        h(
          'div',
          { class: 'field' },
          h('label', { for: 'mp-name' }, 'Display name'),
          h('input', { id: 'mp-name', value: ed.name, maxlength: '60', oninput: bind('name') }),
        ),
        h(
          'div',
          { class: 'field' },
          h('label', { for: 'mp-base' }, 'Base URL'),
          h('input', {
            id: 'mp-base',
            value: ed.baseUrl,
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
                // Sensible default auth header for each API format; still editable below.
                ed.authStyle = DEFAULT_AUTH[ed.protocol];
                app.render();
              },
            },
            (['openai', 'anthropic', 'gemini'] as Protocol[]).map((p) => h('option', { value: p, selected: ed.protocol === p }, PROTOCOL_LABELS[p])),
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
              h('option', { value: a, selected: ed.authStyle === a }, AUTH_LABELS[a]),
            ),
          ),
        ),
        h(
          'label',
          { class: 'check-row' },
          h('input', { type: 'checkbox', checked: ed.allowLocalNetwork, onchange: bind('allowLocalNetwork') }),
          h(
            'span',
            null,
            'Local or private network (for example Ollama at localhost:11434, LM Studio, self-hosted NIM). ',
            h('span', { class: 'hint' }, 'Local servers must allow extension origins (Ollama: OLLAMA_ORIGINS; LM Studio: Enable CORS).'),
          ),
        ),
      ]
    : [];

  const advanced = h(
    'details',
    { class: 'advanced' },
    h('summary', null, 'Advanced'),
    h(
      'div',
      { class: 'field' },
      h('label', { for: 'mp-discovery' }, 'Model discovery'),
      h(
        'select',
        { id: 'mp-discovery', onchange: bind('discovery') },
        h('option', { value: 'auto', selected: ed.discovery === 'auto' }, 'Fetch models from the provider'),
        h('option', { value: 'manual', selected: ed.discovery === 'manual' }, 'Only use model IDs I enter'),
      ),
    ),
    h(
      'div',
      { class: 'field' },
      h('label', { for: 'mp-manual' }, 'Model IDs (one per line)'),
      h('textarea', { id: 'mp-manual', rows: '3', placeholder: 'e.g. my-org/my-model', oninput: bind('manualModels') }, ed.manualModels),
      h('span', { class: 'hint' }, 'Use this when the endpoint cannot list its models.'),
    ),
    h(
      'div',
      { class: 'field' },
      h('label', { for: 'mp-max' }, 'Max output tokens'),
      h('input', { id: 'mp-max', inputmode: 'numeric', placeholder: 'Provider default', value: ed.maxOutputTokens, oninput: bind('maxOutputTokens') }),
      custom && ed.protocol === 'openai'
        ? h(
            'select',
            { 'aria-label': 'Token limit parameter', onchange: bind('maxTokensParam') },
            (['none', 'max_tokens', 'max_completion_tokens'] as MaxTokensParam[]).map((p) =>
              h('option', { value: p, selected: ed.maxTokensParam === p }, p === 'none' ? 'Do not send a token limit' : `Send as ${p}`),
            ),
          )
        : null,
      h('span', { class: 'hint' }, 'Leave empty unless the provider needs it. Reasoning models count thinking toward this limit.'),
    ),
    custom
      ? h(
          'div',
          { class: 'field' },
          h('span', { class: 'field-label' }, 'Custom headers'),
          ed.headers.map((header, index) =>
            h(
              'div',
              { class: 'header-row' },
              h('input', {
                placeholder: 'Header name',
                value: header.name,
                'aria-label': `Header ${index + 1} name`,
                oninput: (e: Event) => {
                  header.name = (e.target as HTMLInputElement).value;
                  ed.headersTouched = true;
                },
              }),
              h('input', {
                placeholder: existing?.headerNames.includes(header.name) ? 'Saved — type to replace' : 'Value',
                value: header.value,
                'aria-label': `Header ${index + 1} value`,
                oninput: (e: Event) => {
                  header.value = (e.target as HTMLInputElement).value;
                  ed.headersTouched = true;
                },
              }),
              h(
                'button',
                {
                  class: 'icon-button',
                  type: 'button',
                  'aria-label': 'Remove header',
                  onclick: () => {
                    ed.headers.splice(index, 1);
                    if (!ed.headers.length) ed.headers.push({ name: '', value: '' });
                    ed.headersTouched = true;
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
                ed.headers.push({ name: '', value: '' });
                app.render();
              },
            },
            icon('plus', 12),
            'Add header',
          ),
          h('span', { class: 'hint' }, 'Stored like API keys. Authorization, cookies and other sensitive headers cannot be overridden.'),
        )
      : null,
  );

  return h(
    'div',
    { class: 'editor' },
    presetChips,
    h('p', { class: 'note' }, preset.summary),
    customFields,
    keyField,
    advanced,
    h('p', { class: 'note' }, icon('shield', 13), ' ', preset.privacyNote),
    ed.error ? h('p', { class: 'field-error', role: 'alert' }, ed.error) : null,
    h(
      'div',
      { class: 'editor-actions' },
      h(
        'button',
        { class: 'primary-button', disabled: ed.saving, onclick: () => void saveEditor(app) },
        icon(ed.saving ? 'loader' : 'check', 15, ed.saving ? 'spinning' : ''),
        ed.mode === 'new' ? 'Save & use' : 'Save changes',
      ),
      h(
        'button',
        {
          class: 'ghost-button',
          onclick: () => {
            app.state.settings.editor = null;
            app.render();
          },
        },
        'Cancel',
      ),
    ),
  );
}

function providerSection(app: App, ui: UiState): HTMLElement | null {
  const s = app.state.settings;
  const current = activeProvider(ui);
  if (!s.editor && ui.engine.mode === 'local' && !ui.providers.length) return null;

  const picker = ui.providers.length
    ? h(
        'div',
        { class: 'row' },
        h(
          'div',
          { class: 'select-wrap' },
          icon('server', 15),
          h(
            'select',
            {
              'aria-label': 'AI provider',
              onchange: (e: Event) => void setEngine(app, 'provider', (e.target as HTMLSelectElement).value),
            },
            ui.providers.map((p) => h('option', { value: p.config.id, selected: p.config.id === current?.config.id }, p.config.name)),
          ),
          icon('chevron', 14),
        ),
        h(
          'button',
          {
            class: 'square-button',
            'aria-label': 'Add a provider',
            title: 'Add a provider',
            onclick: () => {
              s.editor = newEditor('gemini');
              app.render();
            },
          },
          icon('plus', 16),
        ),
      )
    : null;

  let card: HTMLElement | null = null;
  if (current && !s.editor) {
    const busy = s.busy.has(`conn:${current.config.id}`);
    const confirming = s.confirmDelete === current.config.id;
    card = h(
      'div',
      null,
      h(
        'div',
        { class: 'provider-card' },
        h('span', { class: 'provider-logo' }, icon(PRESET_ICONS[current.config.presetId], 17)),
        h('div', { class: 'provider-meta' }, h('strong', null, current.config.name), h('span', { title: current.config.baseUrl }, current.host)),
        current.hasKey
          ? h('span', { class: 'badge ok', title: 'Saved on this device' }, icon('key', 12), current.keyHint ?? 'Key saved')
          : current.preset.keyRequired
            ? h('span', { class: 'badge warn' }, 'No key')
            : null,
      ),
      h(
        'div',
        { class: 'row' },
        h('button', { class: 'ghost-button', disabled: busy, onclick: () => void testConnection(app, current) }, icon(busy ? 'loader' : 'plug', 14, busy ? 'spinning' : ''), 'Test'),
        h(
          'button',
          {
            class: 'ghost-button',
            onclick: () => {
              s.editor = editEditor(current);
              app.render();
            },
          },
          icon('edit', 14),
          'Edit',
        ),
        h(
          'button',
          {
            class: `quiet-button ${confirming ? 'danger-link' : ''}`,
            onclick: async () => {
              if (!confirming) {
                s.confirmDelete = current.config.id;
                app.render();
                return;
              }
              s.confirmDelete = null;
              const response = await app.send({ type: 'ui/deleteProvider', providerId: current.config.id });
              if (!response.ok) app.toast(app.errorText(response.error), 'error');
              else app.toast(`${current.config.name} removed with its key`);
              await app.refresh();
            },
          },
          icon('trash', 14),
          confirming ? 'Confirm remove' : 'Remove',
        ),
      ),
      s.connection[current.config.id]
        ? h(
            'p',
            { class: `status-line ${s.connection[current.config.id]!.ok ? '' : 'error'}` },
            icon(s.connection[current.config.id]!.ok ? 'verified' : 'failed', 14),
            s.connection[current.config.id]!.text,
          )
        : null,
    );
  }

  return h(
    'section',
    null,
    sectionLabel('AI provider', current && !s.editor ? current.preset.name : 'Bring your own key'),
    picker,
    s.editor ? editorView(app, s.editor, ui) : card,
  );
}

/* ── Models ──────────────────────────────────────────────────────────── */

function rowLabel(row: ModelRow): string {
  const mark = row.status === 'verified' ? '✓ ' : row.status === 'failed' ? '✗ ' : row.source === 'manual' ? '✎ ' : '';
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
      return h('span', { class: 'badge' }, icon('edit', 12), 'Manual · not tested');
    default:
      return h('span', { class: 'badge rose' }, 'Discovered · not tested');
  }
}

function modelSection(app: App, ui: UiState, provider: ProviderView): HTMLElement {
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

  let statusLine: HTMLElement;
  if (data?.error) {
    statusLine = h('p', { class: 'status-line error', role: 'alert' }, icon('warning', 14), app.errorText(data.error));
  } else if (data?.discovery === 'manual') {
    statusLine = h('p', { class: 'status-line' }, 'Discovery is off. Add model IDs below or in Advanced.');
  } else if (data?.fetchedAt) {
    statusLine = h(
      'p',
      { class: 'status-line' },
      `${rows.filter((r) => r.source === 'discovered').length} models · updated ${relativeTime(data.fetchedAt)}`,
      data.authVerified === true ? h('span', { class: 'badge ok' }, icon('key', 12), 'Key accepted') : null,
      data.authVerified === null ? h('span', { class: 'badge', title: 'This provider lists models without checking the key.' }, 'Key not checked yet') : null,
      data.truncated ? h('span', { class: 'badge warn' }, 'List truncated') : null,
    );
  } else {
    statusLine = h('p', { class: 'status-line' }, loading ? 'Fetching models from the provider…' : '');
  }

  return h(
    'section',
    null,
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
                s.filter = (e.target as HTMLInputElement).value;
                const input = e.target as HTMLInputElement;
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
          h('button', { class: `preset-chip ${s.showNonChat ? 'selected' : ''}`, 'aria-pressed': s.showNonChat ? 'true' : 'false', title: 'Show embedding, image and other non-chat models', onclick: () => { s.showNonChat = !s.showNonChat; app.render(); } }, 'All'),
        )
      : null,
    h(
      'div',
      { class: 'row' },
      h('div', { class: 'select-wrap' }, icon('sparkles', 15), select, icon('chevron', 14)),
      h(
        'button',
        { class: 'square-button', 'aria-label': 'Refresh models from the provider', title: 'Refresh models', disabled: loading, onclick: () => void loadModels(app, id, true) },
        icon('refresh', 16, loading ? 'spinning' : ''),
      ),
    ),
    statusLine,
    selectedId
      ? h(
          'div',
          { class: 'row' },
          statusBadge(selectedRow),
          h('button', { class: 'ghost-button', style: 'margin-left:auto; height:30px', disabled: testing, onclick: () => void testSelectedModel(app, provider), title: 'Sends a tiny "Reply OK" request to confirm this model works with your key' }, icon(testing ? 'loader' : 'plug', 14, testing ? 'spinning' : ''), 'Test model'),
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
        placeholder: 'Or enter a model ID manually',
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

/* ── Privacy & behaviour ─────────────────────────────────────────────── */

function toggle(title: string, sub: string, on: boolean, onclick: () => void): HTMLElement {
  return h(
    'button',
    { class: 'toggle-row', role: 'switch', 'aria-checked': on ? 'true' : 'false', onclick },
    h('span', { class: 'toggle-copy' }, h('strong', null, title), h('span', null, sub)),
    h('span', { class: `switch ${on ? 'on' : ''}`, 'aria-hidden': 'true' }),
  );
}

function privacySection(app: App, ui: UiState): HTMLElement {
  const provider = ui.engine.mode === 'provider' ? activeProvider(ui) : undefined;
  const actionSelect = (label: string, value: Operation, key: 'aiSitesAction' | 'otherSitesAction') =>
    h(
      'label',
      null,
      label,
      h(
        'select',
        { onchange: (e: Event) => void app.savePrefs({ [key]: (e.target as HTMLSelectElement).value as Operation }) },
        OPERATIONS.map((op) => h('option', { value: op.id, selected: value === op.id }, op.label)),
      ),
    );

  const callouts: HTMLElement[] = [];
  if (provider && ui.browserConsent.supported && !ui.browserConsent.granted) {
    callouts.push(
      h(
        'div',
        { class: 'callout rose' },
        icon('shield', 18),
        h(
          'div',
          null,
          h('p', null, 'Firefox asks for your permission before an add-on sends text from web pages to an online service.'),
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
    callouts.push(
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
                if (app.pageMode) {
                  void app.api.permissions.request({ origins: ['<all_urls>'] }).then(() => app.refresh());
                } else {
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

  return h(
    'section',
    null,
    sectionLabel('Review & privacy'),
    h(
      'div',
      { class: 'toggle-list' },
      toggle('Review before replacing', 'See the result first. Nothing changes until you click Replace.', ui.prefs.reviewBeforeApply, () =>
        void app.savePrefs({ reviewBeforeApply: !ui.prefs.reviewBeforeApply }),
      ),
      toggle('Offer recent chat as context', 'Adds a checkbox to send up to 4 recent messages to your provider.', ui.prefs.includeHistory, () =>
        void app.savePrefs({ includeHistory: !ui.prefs.includeHistory }),
      ),
      toggle(
        'Remember API keys on this device',
        ui.keyStorage === 'persistent' ? 'Stored locally, never synced.' : 'Forgotten when the browser closes.',
        ui.keyStorage === 'persistent',
        async () => {
          const response = await app.send({ type: 'ui/setKeyStorage', mode: ui.keyStorage === 'persistent' ? 'session' : 'persistent' });
          if (!response.ok) app.toast(app.errorText(response.error), 'error');
          await app.refresh();
        },
      ),
    ),
    h('div', { class: 'action-defaults' }, actionSelect('On AI chat sites', ui.prefs.aiSitesAction, 'aiSitesAction'), actionSelect('On other sites', ui.prefs.otherSitesAction, 'otherSitesAction')),
    h(
      'div',
      { class: 'callout' },
      icon('shield', 18),
      h(
        'div',
        null,
        provider
          ? h('p', null, `Your text goes only to ${provider.host}, and only when you run MetaPrompt. Keys stay on this device.`)
          : h('p', null, 'Local mode runs entirely in your browser. Nothing is sent anywhere.'),
      ),
    ),
    callouts,
    ui.providers.some((p) => p.hasKey)
      ? h(
          'button',
          {
            class: 'text-link danger-link',
            style: 'margin-top:10px',
            onclick: async () => {
              const response = await app.send({ type: 'ui/clearKeys' });
              if (response.ok) app.toast('All saved keys deleted');
              await app.refresh();
            },
          },
          icon('trash', 13),
          'Delete all saved keys',
        )
      : null,
  );
}

function trustSection(): HTMLElement {
  return h(
    'section',
    { class: 'trust-section' },
    sectionLabel('Not negotiable.'),
    h(
      'div',
      { class: 'trust-grid' },
      ['Free & open source', 'No sign-up. Ever.', 'Works offline', 'No tracking or analytics'].map((text) => h('span', null, icon('check', 13), text)),
    ),
  );
}

export function renderSettings(app: App, ui: UiState): HTMLElement {
  const provider = ui.engine.mode === 'provider' ? activeProvider(ui) : undefined;
  return h(
    'div',
    { class: 'tab-content settings-content' },
    engineSection(app, ui),
    providerSection(app, ui),
    provider && !app.state.settings.editor ? modelSection(app, ui, provider) : null,
    privacySection(app, ui),
    trustSection(),
  );
}
