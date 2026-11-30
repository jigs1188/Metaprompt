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
import { AI_PLATFORMS, PLATFORMS } from '../shared/platforms.ts';
import type { Prefs } from '../shared/state.ts';
import { createSettingsState, renderSettings, type SettingsState } from './settings.ts';

export type Tab = 'optimize' | 'refiner' | 'settings';

export interface AppState {
  ui: UiState | null;
  tab: Tab;
  selecting: TechniqueId | null;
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
const PLATFORM_ICONS: Partial<Record<string, IconName>> = { chatgpt: 'openai', gemini: 'gemini', claude: 'claude' };
const REPO_URL = 'https://github.com/jigs1188/Metaprompt';

const api = getApi();
const root = document.getElementById('root') as HTMLElement;
const pageMode = document.body.dataset.mode === 'page';
let toastTimer: ReturnType<typeof setTimeout> | undefined;

const app: App = {
  api,
  pageMode,
  state: {
    ui: null,
    tab: pageMode ? 'settings' : 'optimize',
    selecting: null,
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
      h('span', { class: 'brand-subtitle' }, 'AI Prompt Engineer'),
    ),
  );
}

function header(): HTMLElement {
  const dark = resolvedTheme() === 'dark';
  const version = app.state.ui?.version ?? '';
  return h(
    'header',
    { class: 'popup-header' },
    h(
      'div',
      { class: 'popup-brand-row' },
      brand(),
      h(
        'div',
        { class: 'header-actions' },
        h(
          'button',
          {
            class: 'icon-button',
            'aria-label': 'Open settings',
            title: 'Settings',
            onclick: () => {
              app.state.tab = 'settings';
              render();
            },
          },
          icon('settings', 17),
        ),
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
    ),
    h('div', { class: 'version-badge' }, h('span', null, version ? `v${version}` : ''), h('i'), 'Free forever. Open source.'),
  );
}

function tabs(): HTMLElement {
  const items: Array<[Tab, string, IconName]> = [
    ['optimize', 'Optimize', 'sparkles'],
    ['refiner', 'Refiner', 'text'],
    ['settings', 'Settings', 'settings'],
  ];
  return h(
    'nav',
    { class: 'popup-tabs', 'aria-label': 'MetaPrompt sections' },
    items.map(([id, label, iconName]) =>
      h(
        'button',
        {
          class: app.state.tab === id ? 'active' : '',
          'aria-current': app.state.tab === id ? 'page' : undefined,
          onclick: () => {
            app.state.tab = id;
            render();
          },
        },
        icon(iconName, 14),
        label,
      ),
    ),
  );
}

function footer(): HTMLElement {
  return h(
    'footer',
    { class: 'popup-footer' },
    h('span', null, icon('lock', 12), 'Privacy first. Local by default.'),
    h('a', { href: REPO_URL, target: '_blank', rel: 'noreferrer' }, icon('github', 13), 'GitHub · MIT'),
  );
}

function shortcut(): HTMLElement {
  return h('kbd', { class: 'shortcut' }, 'Alt', h('span', null, '+'), 'Shift', h('span', null, '+'), 'P');
}

function sectionLabel(text: string, extra?: Node | string): HTMLElement {
  return h('div', { class: 'section-label' }, h('span', null, text), extra ? h('span', { class: 'label-detail' }, extra) : null);
}

/* ── Optimize ────────────────────────────────────────────────────────── */

function engineStatus(ui: UiState): HTMLElement {
  if (ui.engine.mode === 'local') {
    return h('span', null, h('i', { class: 'status-dot' }), 'Offline templates active');
  }
  const provider = ui.providers.find((p) => p.config.id === ui.engine.activeProviderId);
  if (!provider) return h('span', { class: 'warn' }, h('i', { class: 'status-dot warn' }), 'Choose a provider in Settings');
  if (provider.preset.keyRequired && !provider.hasKey) {
    return h('span', { class: 'warn' }, h('i', { class: 'status-dot warn' }), `Add your ${provider.config.name} key`);
  }
  if (!provider.config.selectedModelId) {
    return h('span', { class: 'warn' }, h('i', { class: 'status-dot warn' }), 'Choose a model in Settings');
  }
  return h(
    'span',
    { class: 'provider', title: `${provider.config.name} · ${provider.config.selectedModelId}` },
    h('i', { class: 'status-dot rose' }),
    h('span', { class: 'truncate' }, `${provider.config.name} · ${provider.config.selectedModelId}`),
  );
}

function optimizeTab(ui: UiState): HTMLElement {
  const selected = ui.prefs.defaultTechnique;
  return h(
    'div',
    { class: 'tab-content optimize-content' },
    h('div', { class: 'engine-status' }, engineStatus(ui), shortcut()),
    h(
      'section',
      null,
      sectionLabel('Prompt technique', '6 frameworks'),
      h(
        'div',
        { class: 'technique-grid' },
        TECHNIQUES.map((t) =>
          h(
            'button',
            {
              class: `technique-card ${selected === t.id ? 'selected' : ''} ${app.state.selecting === t.id ? 'is-selecting' : ''}`,
              'aria-pressed': selected === t.id ? 'true' : 'false',
              title: t.description,
              onclick: () => {
                app.state.selecting = t.id;
                void app.savePrefs({ defaultTechnique: t.id });
                setTimeout(() => {
                  app.state.selecting = null;
                }, 700);
              },
            },
            h('span', { class: 'technique-icon' }, icon(TECHNIQUE_ICONS[t.id], 20)),
            selected === t.id ? h('span', { class: 'selection-check' }, icon('check', 11)) : null,
            h('strong', null, t.label),
            h('span', { class: 'technique-description' }, t.summary),
          ),
        ),
      ),
    ),
    h(
      'section',
      null,
      sectionLabel('Works where you do', 'Ready when you are'),
      h(
        'div',
        { class: 'platforms' },
        AI_PLATFORMS.map((p) =>
          h(
            'a',
            { class: 'platform-pill', href: p.url, target: '_blank', rel: 'noreferrer', title: `Open ${p.name}` },
            PLATFORM_ICONS[p.id] ? icon(PLATFORM_ICONS[p.id]!, 15) : null,
            p.name,
          ),
        ),
      ),
    ),
    h('div', { class: 'quiet-note' }, icon('bolt', 14), 'Big ideas in. Better prompts out.'),
  );
}

/* ── Refiner ─────────────────────────────────────────────────────────── */

async function addSite(): Promise<void> {
  const domain = app.state.siteDraft.trim();
  if (!domain) {
    app.state.siteError = 'Enter a domain, like linkedin.com';
    render();
    return;
  }
  const response = await app.send<{ sites: string[] }>({ type: 'ui/addSite', domain });
  if (response.ok && app.state.ui) {
    app.state.ui.sites = response.sites;
    app.state.siteDraft = '';
    app.state.siteError = '';
    app.toast(`MetaPrompt is now enabled on ${response.sites.find((s) => domain.includes(s)) ?? domain}`);
  } else {
    app.state.siteError = response.error?.message ?? 'Could not add that site.';
  }
  render();
}

function refinerTab(ui: UiState): HTMLElement {
  const selected = ui.prefs.defaultTone;
  const builtIn = PLATFORMS.filter((p) => p.kind === 'other');
  return h(
    'div',
    { class: 'tab-content refiner-content' },
    h(
      'section',
      null,
      sectionLabel('Response refiner', h('span', { class: 'small-tag' }, 'YOUR VOICE, REFINED')),
      h('p', { class: 'section-description' }, 'Sound like you. Just a little sharper.'),
      h(
        'div',
        { class: 'tone-list', role: 'radiogroup', 'aria-label': 'Default refine tone' },
        REFINE_TONES.map((t) =>
          h(
            'button',
            {
              class: `tone-card ${selected === t.id ? 'selected' : ''}`,
              role: 'radio',
              'aria-checked': selected === t.id ? 'true' : 'false',
              title: t.description,
              onclick: () => void app.savePrefs({ defaultTone: t.id }),
            },
            h('span', { class: 'tone-icon' }, icon(TONE_ICONS[t.id], 19)),
            h('span', { class: 'tone-copy' }, h('strong', null, t.label), h('span', null, t.summary)),
            h('span', { class: `radio ${selected === t.id ? 'checked' : ''}` }, selected === t.id ? h('span') : null),
          ),
        ),
      ),
    ),
    h(
      'section',
      null,
      sectionLabel('Custom external sites', icon('globe', 14)),
      h(
        'form',
        {
          class: 'inline-form',
          onsubmit: (event: Event) => {
            event.preventDefault();
            void addSite();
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
        h('button', { class: 'add-button', type: 'submit' }, icon('plus', 14), 'Add'),
      ),
      app.state.siteError ? h('p', { class: 'field-error', role: 'alert' }, app.state.siteError) : null,
      h(
        'div',
        { class: 'chips' },
        builtIn.map((p) => h('span', { class: 'chip builtin', title: 'Built in' }, `${p.hosts[0]} · built in`)),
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
                  render();
                },
              },
              icon('close', 12),
            ),
          ),
        ),
      ),
    ),
    h(
      'div',
      { class: 'tip-banner' },
      icon('info', 16),
      h(
        'p',
        null,
        'Select text or focus a message box on an enabled site. Press ',
        h('strong', null, 'Alt + Shift + P'),
        ' or tap the sparkle to make it shine.',
      ),
    ),
  );
}

/* ── Render ──────────────────────────────────────────────────────────── */

function render(): void {
  const ui = app.state.ui;
  let content: HTMLElement;
  if (!ui) {
    content = h(
      'div',
      { class: 'tab-content' },
      h('p', { class: app.state.loadError ? 'field-error' : 'note' }, app.state.loadError ?? 'Loading…'),
    );
  } else if (app.state.tab === 'optimize') {
    content = optimizeTab(ui);
  } else if (app.state.tab === 'refiner') {
    content = refinerTab(ui);
  } else {
    content = renderSettings(app, ui);
  }
  const frame = h('div', { class: 'app' }, header(), tabs(), content, footer());
  const intro = pageMode
    ? h(
        'div',
        { class: 'page-intro' },
        h('h1', null, 'Your words. ', h('em', null, 'Reframed.')),
        h('p', null, 'A prompt engineer. A second pair of eyes. A little more you.'),
      )
    : null;
  replaceChildren(root, intro, frame);
}

matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  applyTheme();
  render();
});

render();
void app.refresh();
