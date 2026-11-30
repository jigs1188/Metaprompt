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
import { activeProvider, createSettingsState, renderSettings, type SettingsState } from './settings.ts';

export type Tab = 'optimize' | 'refiner' | 'settings';

export interface AppState {
  ui: UiState | null;
  tab: Tab;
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
    ui: null,
    tab: pageMode ? 'settings' : 'optimize',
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
      h('span', { class: 'brand-subtitle' }, 'Prompt engineer & writing refiner'),
    ),
  );
}

function header(): HTMLElement {
  const dark = resolvedTheme() === 'dark';
  return h(
    'header',
    { class: 'popup-header' },
    brand(),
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
  );
}

function tabs(): HTMLElement {
  const items: Array<[Tab, string]> = [
    ['optimize', 'Optimize'],
    ['refiner', 'Refine'],
    ['settings', 'Settings'],
  ];
  return h(
    'nav',
    { class: 'popup-tabs', 'aria-label': 'MetaPrompt sections' },
    items.map(([id, label]) =>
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

function sectionLabel(text: string): HTMLElement {
  return h('div', { class: 'section-label' }, h('span', null, text));
}

/** One quiet line: which engine MetaPrompt will use, and the shortcut. */
function statusLine(ui: UiState): HTMLElement {
  const provider = activeProvider(ui);
  const configured = ui.providers.find((p) => p.config.id === ui.engine.activeProviderId);
  let label: HTMLElement;
  if (provider && provider.config.selectedModelId) {
    label = h(
      'span',
      { class: 'engine', title: `${provider.config.name} · ${provider.config.selectedModelId}` },
      h('i', { class: 'status-dot' }),
      h('span', { class: 'truncate' }, `${provider.config.name} · ${provider.config.selectedModelId}`),
    );
  } else if (provider) {
    label = h('span', { class: 'engine warn' }, h('i', { class: 'status-dot warn' }), `Choose a ${provider.config.name} model in Settings`);
  } else {
    label = h(
      'span',
      { class: 'engine', title: configured ? `${configured.config.name} has no key, so local templates are used` : undefined },
      h('i', { class: 'status-dot' }),
      'Local templates',
    );
  }
  return h(
    'div',
    { class: 'status-line-top' },
    label,
    h('kbd', { class: 'shortcut' }, 'Alt', h('span', null, '+'), 'Shift', h('span', null, '+'), 'P'),
  );
}

/* ── Optimize ────────────────────────────────────────────────────────── */

function optimizeTab(ui: UiState): HTMLElement {
  const selected = ui.prefs.defaultTechnique;
  return h(
    'div',
    { class: 'tab-content' },
    statusLine(ui),
    h(
      'section',
      null,
      sectionLabel('Technique'),
      h(
        'div',
        { class: 'technique-grid', role: 'radiogroup', 'aria-label': 'Prompt technique' },
        TECHNIQUES.map((t) =>
          h(
            'button',
            {
              class: `technique-card ${selected === t.id ? 'selected' : ''}`,
              role: 'radio',
              'aria-checked': selected === t.id ? 'true' : 'false',
              title: t.description,
              onclick: () => void app.savePrefs({ defaultTechnique: t.id }),
            },
            h('span', { class: 'technique-icon' }, icon(TECHNIQUE_ICONS[t.id], 17)),
            h('strong', null, t.label),
            h('span', { class: 'technique-description' }, t.summary),
          ),
        ),
      ),
    ),
    h(
      'p',
      { class: 'hint' },
      `Works on ${AI_PLATFORMS.map((p) => p.name).join(', ')} and your own sites. Type an idea, then click the sparkle.`,
    ),
  );
}

/* ── Refine ──────────────────────────────────────────────────────────── */

async function addSite(): Promise<void> {
  const domain = app.state.siteDraft.trim();
  if (!domain) {
    app.state.siteError = 'Enter a domain, like mail.google.com';
    render();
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
  render();
}

function refinerTab(ui: UiState): HTMLElement {
  const selected = ui.prefs.defaultTone;
  const builtIn = PLATFORMS.filter((p) => p.kind === 'other').map((p) => p.name);
  return h(
    'div',
    { class: 'tab-content' },
    statusLine(ui),
    h(
      'section',
      null,
      sectionLabel('Tone'),
      h(
        'div',
        { class: 'tone-list', role: 'radiogroup', 'aria-label': 'Refine tone' },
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
            h('span', { class: 'tone-icon' }, icon(TONE_ICONS[t.id], 17)),
            h('span', { class: 'tone-copy' }, h('strong', null, t.label), h('span', null, t.summary)),
            h('span', { class: `radio ${selected === t.id ? 'checked' : ''}` }, selected === t.id ? h('span') : null),
          ),
        ),
      ),
    ),
    h(
      'section',
      null,
      sectionLabel('Your sites'),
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
                      render();
                    },
                  },
                  icon('close', 12),
                ),
              ),
            ),
          )
        : null,
      h('p', { class: 'hint' }, `${builtIn.join(', ')} works out of the box. Select text or click into a message box, then press Alt + Shift + P.`),
    ),
  );
}

/* ── Render ──────────────────────────────────────────────────────────── */

function render(): void {
  const ui = app.state.ui;
  let content: HTMLElement;
  if (!ui) {
    content = h('div', { class: 'tab-content' }, h('p', { class: app.state.loadError ? 'field-error' : 'hint' }, app.state.loadError ?? 'Loading…'));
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
        h('p', null, 'MetaPrompt settings'),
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
