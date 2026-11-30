import {
  REFINE_TONES,
  TECHNIQUES,
  describeError,
  type ErrorPayload,
  type RefineToneId,
  type TechniqueId,
} from '@metaprompt/core';
import { getApi } from '../shared/browser.ts';
import { h, icon, replaceChildren } from '../shared/dom.ts';
import type { IconName } from '../shared/icons.generated.ts';
import type { UiMessage, UiState } from '../shared/messages.ts';
import type { Prefs } from '../shared/state.ts';
import { activeProvider, createSettingsState, renderSettings, type SettingsState } from './settings.ts';

/** The popup has two tabs: prompts and refine together, and Settings. */
export type View = 'main' | 'settings';

export interface AppState {
  view: View;
  ui: UiState | null;
  siteDraft: string;
  siteError: string;
  settings: SettingsState;
  loadError: string | null;
}

export interface App {
  readonly api: ReturnType<typeof getApi>;
  readonly pageMode: boolean;
  readonly state: AppState;
  send<T = Record<string, unknown>>(message: UiMessage): Promise<T & { ok: boolean; error?: ErrorPayload }>;
  render(): void;
  refresh(): Promise<void>;
  toast(message: string, kind?: 'info' | 'error'): void;
  errorText(error: ErrorPayload | undefined): string;
  savePrefs(update: Partial<Prefs>): Promise<void>;
}

const TECHNIQUE_ICONS: Record<TechniqueId, IconName> = {
  auto: 'sparkles',
  persona: 'user',
  cot: 'steps',
  few_shot: 'layers',
  zero_shot: 'target',
  react: 'cycle',
};
const TONE_ICONS: Record<RefineToneId, IconName> = { grammar: 'text', professional: 'briefcase', casual: 'smile' };
const REPO_URL = 'https://github.com/jigs1188/Metaprompt';

const api = getApi();
const root = document.getElementById('root') as HTMLElement;
const pageMode = document.body.dataset.mode === 'page';
let toastTimer: ReturnType<typeof setTimeout> | undefined;

const app: App = {
  api,
  pageMode,
  state: {
    view: pageMode ? 'settings' : 'main',
    ui: null,
    siteDraft: '',
    siteError: '',
    settings: createSettingsState(),
    loadError: null,
  },
  async send(message) {
    const response = (await api.runtime.sendMessage(message)) as { ok: boolean; error?: ErrorPayload } | undefined;
    if (!response || typeof response !== 'object') {
      return { ok: false, error: { code: 'UNKNOWN', message: 'No response from MetaPrompt.', retryable: true } } as never;
    }
    return response as never;
  },
  render,
  async refresh() {
    const response = await app.send<{ state: UiState }>({ type: 'ui/state' });
    if (response.ok) {
      app.state.ui = response.state;
      app.state.loadError = null;
    } else {
      app.state.loadError = app.errorText(response.error);
    }
    applyTheme();
    render();
  },
  toast(message, kind = 'info') {
    document.querySelector('.toast')?.remove();
    const el = h('div', { class: `toast ${kind === 'error' ? 'error' : ''}`, role: 'status' }, icon(kind === 'error' ? 'warning' : 'check', 15), message);
    document.body.appendChild(el);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.remove(), kind === 'error' ? 6000 : 3200);
  },
  errorText(error) {
    if (!error) return 'Something went wrong.';
    const { title, hint } = describeError(error);
    return error.message && error.code !== 'UNKNOWN' ? `${title}. ${hint}` : `${title}. ${error.message || hint}`;
  },
  async savePrefs(update) {
    const response = await app.send<{ prefs: Prefs }>({ type: 'ui/savePrefs', prefs: update });
    if (response.ok && app.state.ui) app.state.ui.prefs = response.prefs;
    else if (!response.ok) app.toast(app.errorText(response.error), 'error');
    applyTheme();
    render();
  },
};

function resolvedTheme(): 'light' | 'dark' {
  const pref = app.state.ui?.prefs.theme ?? 'light';
  if (pref === 'system') return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  return pref;
}

function applyTheme(): void {
  document.body.dataset.theme = resolvedTheme();
}

/* ── Header and frame ────────────────────────────────────────────────── */

export function brand(): HTMLElement {
  return h(
    'div',
    { class: 'brand' },
    h('span', { class: 'brand-mark', 'aria-hidden': 'true' }, h('span', { class: 'monogram' }, 'm')),
    h(
      'div',
      null,
      h('span', { class: 'brand-name' }, 'MetaPrompt', h('span', { class: 'brand-period' }, '.')),
      h('span', { class: 'brand-subtitle' }, pageMode ? 'Settings' : 'Prompt engineer & writing refiner'),
    ),
  );
}

function showView(view: View): void {
  app.state.view = view;
  render();
  root.scrollTop = 0;
  document.scrollingElement?.scrollTo(0, 0);
}

/** Settings open inside the popup, like the prompts tab. */
function showSettings(): void {
  showView('settings');
}

function header(): HTMLElement {
  const dark = resolvedTheme() === 'dark';
  return h(
    'header',
    { class: 'popup-header' },
    brand(),
    h(
      'div',
      { class: 'header-actions' },
      h(
        'button',
        {
          class: 'icon-button',
          'aria-label': dark ? 'Use light theme' : 'Use dark theme',
          title: dark ? 'Light theme' : 'Dark theme',
          onclick: () => void app.savePrefs({ theme: dark ? 'light' : 'dark' }),
        },
        icon(dark ? 'sun' : 'moon', 17),
      ),
    ),
  );
}

function tabs(): HTMLElement {
  const items: Array<[View, string]> = [
    ['main', 'Prompts & Refine'],
    ['settings', 'Settings'],
  ];
  return h(
    'nav',
    { class: 'popup-tabs', 'aria-label': 'MetaPrompt sections' },
    items.map(([id, label]) =>
      h(
        'button',
        {
          class: app.state.view === id ? 'active' : '',
          'aria-current': app.state.view === id ? 'page' : undefined,
          onclick: () => showView(id),
        },
        label,
      ),
    ),
  );
}

function footer(): HTMLElement {
  const version = app.state.ui?.version;
  return h(
    'footer',
    { class: 'popup-footer' },
    h('span', null, icon('lock', 12), version ? `v${version} · Private by design` : 'Private by design'),
    h('a', { href: REPO_URL, target: '_blank', rel: 'noreferrer' }, icon('github', 13), 'GitHub'),
  );
}

function sectionLabel(text: string, detail?: string): HTMLElement {
  return h('div', { class: 'section-label' }, h('span', null, text), detail ? h('span', { class: 'label-detail' }, detail) : null);
}

/** One quiet line: which engine MetaPrompt will use, and the shortcut. */
function statusLine(ui: UiState): HTMLElement {
  const provider = activeProvider(ui);
  let label: HTMLElement;
  if (provider && provider.config.selectedModelId) {
    label = h(
      'span',
      { class: 'engine', title: `${provider.config.name} · ${provider.config.selectedModelId}` },
      h('i', { class: 'status-dot' }),
      h('span', { class: 'truncate' }, `${provider.config.name} · ${provider.config.selectedModelId}`),
    );
  } else if (provider) {
    label = h(
      'button',
      { class: 'engine warn', onclick: showSettings },
      h('i', { class: 'status-dot warn' }),
      `Choose a ${provider.config.name} model`,
    );
  } else {
    label = h(
      'button',
      { class: 'engine', title: 'Add an AI provider key in Settings', onclick: showSettings },
      h('i', { class: 'status-dot' }),
      'Local templates',
      h('span', { class: 'engine-hint' }, '· Add AI key'),
    );
  }
  return h(
    'div',
    { class: 'status-line-top' },
    label,
    h('kbd', { class: 'shortcut' }, 'Alt', h('span', null, '+'), 'Shift', h('span', null, '+'), 'P'),
  );
}

/* ── Main view: one selection for every site, like 2.x ───────────────── */

function choiceCard(params: {
  selected: boolean;
  iconName: IconName;
  label: string;
  summary: string;
  title: string;
  onclick: () => void;
}): HTMLElement {
  return h(
    'button',
    {
      class: `choice ${params.selected ? 'selected' : ''}`,
      role: 'radio',
      'aria-checked': params.selected ? 'true' : 'false',
      title: params.title,
      onclick: params.onclick,
    },
    h('span', { class: 'choice-icon' }, icon(params.iconName, 18)),
    h('strong', null, params.label),
    h('span', { class: 'choice-summary' }, params.summary),
  );
}

function mainView(ui: UiState): HTMLElement {
  const { mode, defaultTechnique, defaultTone } = ui.prefs;
  return h(
    'div',
    { class: 'tab-content' },
    statusLine(ui),
    h(
      'section',
      null,
      sectionLabel('Prompt technique', 'For AI chats'),
      h(
        'div',
        { class: 'choice-grid', role: 'radiogroup', 'aria-label': 'Prompt technique' },
        TECHNIQUES.map((t) =>
          choiceCard({
            selected: mode === 'optimize' && defaultTechnique === t.id,
            iconName: TECHNIQUE_ICONS[t.id],
            label: t.label,
            summary: t.summary,
            title: t.description,
            onclick: () => void app.savePrefs({ mode: 'optimize', defaultTechnique: t.id }),
          }),
        ),
      ),
    ),
    h(
      'section',
      null,
      sectionLabel('Response refiner', 'For messages'),
      h(
        'div',
        { class: 'choice-grid', role: 'radiogroup', 'aria-label': 'Response refiner tone' },
        REFINE_TONES.map((t) =>
          choiceCard({
            selected: mode === 'refine' && defaultTone === t.id,
            iconName: TONE_ICONS[t.id],
            label: t.label,
            summary: t.summary,
            title: t.description,
            onclick: () => void app.savePrefs({ mode: 'refine', defaultTone: t.id }),
          }),
        ),
      ),
    ),
    h('p', { class: 'hint' }, 'Your choice applies on every site, AI chats or not.'),
  );
}

/* ── Render ──────────────────────────────────────────────────────────── */

function render(): void {
  const ui = app.state.ui;
  let content: HTMLElement;
  if (!ui) {
    content = h('div', { class: 'tab-content' }, h('p', { class: app.state.loadError ? 'field-error' : 'hint' }, app.state.loadError ?? 'Loading…'));
  } else if (pageMode || app.state.view === 'settings') {
    content = renderSettings(app, ui);
  } else {
    content = mainView(ui);
  }
  const frame = h('div', { class: 'app' }, header(), pageMode ? null : tabs(), content, footer());
  const intro = pageMode
    ? h('div', { class: 'page-intro' }, h('h1', null, 'Your words. ', h('em', null, 'Reframed.')))
    : null;
  replaceChildren(root, intro, frame);
}

matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  applyTheme();
  render();
});

render();
void app.refresh();
