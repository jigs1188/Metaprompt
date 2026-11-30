import {
  OPERATIONS,
  REFINE_TONES,
  TECHNIQUES,
  describeError,
  techniqueInfo,
  toneInfo,
  type ErrorCode,
  type ErrorPayload,
  type Operation,
  type OperationResult,
  type RefineToneId,
  type TechniqueId,
} from '@metaprompt/core';
import { h, icon, replaceChildren } from '../shared/dom.ts';
import type { IconName } from '../shared/icons.generated.ts';
import type {
  ConsentInfo,
  ContentContext,
  ContentMessage,
  ContentRunRequest,
  FontPayload,
  RunResponse,
} from '../shared/messages.ts';
import type { PlatformDef } from '../shared/platforms.ts';
import { copyText, type Snapshot, type TargetTracker } from './target.ts';

export interface Messenger {
  send<T>(message: ContentMessage): Promise<T>;
}

type Phase = 'idle' | 'loading' | 'result' | 'error' | 'consent';

const SETTINGS_ERRORS: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  'NO_PROVIDER',
  'NO_MODEL',
  'MISSING_API_KEY',
  'AUTH_FAILED',
  'FORBIDDEN',
  'MODEL_NOT_FOUND',
  'INSUFFICIENT_CREDITS',
  'PERMISSION_REQUIRED',
  'INVALID_CONFIG',
  'UNSAFE_URL',
]);
const NO_LOCAL_FALLBACK: ReadonlySet<ErrorCode> = new Set<ErrorCode>(['EMPTY_INPUT', 'INPUT_TOO_LARGE']);

function randomId(): string {
  return `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function trusted(handler: (event: Event) => void): (event: Event) => void {
  return (event) => {
    // Browsers mark page-synthesized events with isTrusted === false.
    if (event.isTrusted === false) return;
    handler(event);
  };
}

export interface PanelOptions {
  platform: PlatformDef;
  tracker: TargetTracker;
  messenger: Messenger;
  css: string;
  /** Where the host element lives. Defaults to <html> so SPA body swaps do not remove it. */
  mountPoint?: () => Element;
}

/** The paste shortcut named in the rare "copied instead" notice. */
const PASTE_KEYS = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? '⌘V' : 'Ctrl+V';

/**
 * The floating sparkle and the review panel. Lives in a closed shadow root so
 * pages cannot read or click into it, and never changes the page's text until
 * the user clicks Replace.
 */
export class MetaPromptPanel {
  readonly host: HTMLElement;
  private readonly container: HTMLElement;
  private readonly fab: HTMLButtonElement;
  private panelEl: HTMLElement | null = null;
  private toastEl: HTMLElement | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | undefined;

  private context: ContentContext | null = null;
  private snapshot: Snapshot | null = null;
  private phase: Phase = 'idle';
  private operation: Operation = 'optimize';
  private technique: TechniqueId = 'auto';
  private tone: RefineToneId = 'grammar';
  private forceLocal = false;
  private includeHistory = false;
  private result: OperationResult | null = null;
  private resultDraft = '';
  private error: ErrorPayload | null = null;
  private consent: ConsentInfo | null = null;
  private requestId = '';
  private expandedOriginal = false;
  private instant = false;
  private fontsRequested = false;
  private lastApplied: Snapshot | null = null;

  constructor(private readonly options: PanelOptions) {
    this.host = document.createElement('div');
    this.host.id = 'metaprompt-v3-host';
    this.host.setAttribute('style', 'all: initial; position: fixed; top: 0; left: 0; width: 0; height: 0; z-index: 2147483647;');
    const root = this.host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = options.css;
    this.container = h('div', { class: 'mp-theme', 'data-theme': 'light' });
    root.append(style, this.container);

    this.fab = h(
      'button',
      {
        class: 'fab',
        type: 'button',
        'aria-label': 'Enhance with MetaPrompt',
        // Keep focus and selection in the page's text field.
        onmousedown: (event: Event) => {
          if (event.isTrusted !== false) event.preventDefault();
        },
        onclick: trusted(() => void this.trigger()),
      },
      icon('sparklesFill', 22),
    );
    this.container.appendChild(this.fab);
  }

  mount(): void {
    const target = this.options.mountPoint?.() ?? document.documentElement;
    if (!this.host.isConnected) target.appendChild(this.host);
  }

  /** Re-attaches the host if a single-page app removed it. */
  ensureMounted(): void {
    if (!this.host.isConnected) this.mount();
  }

  owns(node: Node | null): boolean {
    return !!node && (node === this.host || this.host.contains(node));
  }

  get isOpen(): boolean {
    return this.panelEl !== null;
  }

  get currentPhase(): Phase {
    return this.phase;
  }

  /* ── Flow ──────────────────────────────────────────────────────────── */

  private async loadContext(): Promise<ContentContext | null> {
    try {
      const response = await this.options.messenger.send<{ ok: boolean; context?: ContentContext; error?: ErrorPayload }>({
        type: 'content/context',
      });
      if (response.ok && response.context) this.context = response.context;
      else if (response.error) this.error = response.error;
    } catch (error) {
      this.error = this.messagingError(error);
    }
    this.applyTheme();
    return this.context;
  }

  private applyTheme(): void {
    const pref = this.context?.prefs.theme ?? 'light';
    const dark = pref === 'dark' || (pref === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
    this.container.dataset.theme = dark ? 'dark' : 'light';
  }

  private messagingError(error: unknown): ErrorPayload {
    const message = error instanceof Error ? error.message : String(error);
    if (/context invalidated|Extension context|receiving end does not exist/i.test(message)) {
      return { code: 'UNKNOWN', message: 'MetaPrompt was updated or reloaded. Refresh this page to keep using it.', retryable: false };
    }
    return { code: 'UNKNOWN', message: message.slice(0, 200), retryable: true };
  }

  /** Entry point for the sparkle button and the keyboard shortcut. */
  async trigger(): Promise<void> {
    // Read the field before anything else can move focus.
    const snapshot = this.options.tracker.snapshot();
    // A new trigger supersedes any run still in flight (its result must not land in a different field).
    const running = this.requestId;
    if (running) {
      this.requestId = '';
      this.fab.classList.remove('working');
      void this.options.messenger.send({ type: 'content/cancel', requestId: running }).catch(() => undefined);
    }
    this.instant = false;
    const keepChoices = this.isOpen;
    this.error = null;
    await this.loadContext();
    const contextError = this.error as ErrorPayload | null;
    this.loadFonts();
    if (!keepChoices && this.context) {
      const prefs = this.context.prefs;
      this.operation = prefs.mode;
      this.technique = prefs.defaultTechnique;
      this.tone = prefs.defaultTone;
      this.forceLocal = false;
      // Opt-in setting; the review panel shows it as a per-run checkbox.
      this.includeHistory = prefs.includeHistory;
    }
    this.result = null;
    this.error = null;
    this.consent = null;
    this.expandedOriginal = false;

    if (!this.context) {
      this.toast(contextError?.message ?? 'MetaPrompt is not ready on this page. Refresh and try again.', { kind: 'error' });
      return;
    }
    // Like 2.x: replace directly unless the user turned on "Review before replacing".
    this.instant = !this.context.prefs.reviewFirst;
    if (!snapshot || !snapshot.text.trim()) {
      const message = snapshot ? 'Type something in the text box first.' : 'Click into a text box first, then try again.';
      if (this.instant) {
        this.toast(message, { kind: 'error' });
        return;
      }
      this.snapshot = snapshot;
      this.phase = 'error';
      this.error = { code: 'EMPTY_INPUT', message, retryable: false };
      this.open();
      return;
    }
    this.snapshot = snapshot;
    if (!this.instant) this.open();
    await this.run();
  }

  private runMessage(requestId: string, forceLocal: boolean): ContentRunRequest {
    const usingProvider = this.context?.engine.mode === 'provider' && !forceLocal;
    const message: ContentRunRequest = {
      type: 'content/run',
      requestId,
      operation: this.operation,
      text: this.snapshot?.text ?? '',
      engine: forceLocal ? 'local' : 'default',
      ...(this.operation === 'optimize' ? { technique: this.technique } : { tone: this.tone }),
    };
    if (usingProvider && this.includeHistory && this.context?.prefs.includeHistory) {
      message.history = this.options.tracker.history();
    }
    return message;
  }

  private async send(message: ContentRunRequest): Promise<RunResponse> {
    try {
      return await this.options.messenger.send<RunResponse>(message);
    } catch (error) {
      return { ok: false, error: this.messagingError(error) };
    }
  }

  private async run(): Promise<void> {
    const snapshot = this.snapshot;
    if (!snapshot) return;
    const requestId = randomId();
    this.requestId = requestId;
    this.phase = 'loading';
    this.error = null;
    this.consent = null;
    this.fab.classList.add('working');
    this.render();
    if (this.instant) this.toast(this.progressMessage(), { kind: 'info', icon: 'loader', persist: true });

    const response = await this.send(this.runMessage(requestId, this.forceLocal));
    if (requestId !== this.requestId || snapshot !== this.snapshot) return; // cancelled or superseded

    if (response.ok) {
      this.fab.classList.remove('working');
      this.result = response.result;
      this.resultDraft = response.result.text;
      this.phase = 'result';
      if (this.instant) {
        this.instant = false;
        await this.apply();
        return;
      }
    } else if (this.instant) {
      this.instant = false;
      await this.fallbackToLocal(requestId, response.error);
      return;
    } else if (response.error.code === 'CONSENT_REQUIRED' && response.consent) {
      this.fab.classList.remove('working');
      this.consent = response.consent;
      this.phase = 'consent';
    } else {
      this.fab.classList.remove('working');
      this.error = response.error;
      this.phase = 'error';
    }
    this.open();
    this.render();
    if (this.phase === 'result') this.focusPrimary();
  }

  /** "Optimizing with Google Gemini…" while a run is in progress. */
  private progressMessage(): string {
    const verb = this.operation === 'optimize' ? 'Optimizing' : 'Refining';
    const engine = this.context?.engine;
    return engine?.mode === 'provider' && engine.ready && !this.forceLocal ? `${verb} with ${engine.providerName}…` : `${verb}…`;
  }

  /**
   * Direct-replace mode, like 2.x: when the AI provider fails, use the local
   * template and say why in the toast. Nothing switches silently.
   */
  private async fallbackToLocal(requestId: string, error: ErrorPayload): Promise<void> {
    if (NO_LOCAL_FALLBACK.has(error.code) || error.code === 'CANCELLED' || !this.snapshot) {
      this.fab.classList.remove('working');
      this.toast(describeError(error).title, { kind: 'error' });
      return;
    }
    this.toast(`${this.operation === 'optimize' ? 'Optimizing' : 'Refining'} with the local template…`, { kind: 'info', icon: 'loader', persist: true });
    const snapshot = this.snapshot;
    const local = await this.send(this.runMessage(requestId, true));
    if (requestId !== this.requestId || snapshot !== this.snapshot) return;
    this.fab.classList.remove('working');
    const engine = this.context?.engine;
    const provider = error.providerName ?? (engine?.mode === 'provider' ? engine.providerName : 'The AI provider');
    const reason =
      error.code === 'CONSENT_REQUIRED' ? 'needs your permission in Firefox' : describeError(error).title.toLowerCase();
    if (!local.ok) {
      this.toast(`${provider}: ${reason}.`, { kind: 'error', settings: true });
      return;
    }
    this.result = local.result;
    this.resultDraft = local.result.text;
    this.phase = 'result';
    await this.apply({
      message: `${provider}: ${reason}. Used the local template instead.`,
      settings: SETTINGS_ERRORS.has(error.code) || error.code === 'CONSENT_REQUIRED',
    });
  }

  private cancel(): void {
    const requestId = this.requestId;
    this.requestId = '';
    this.fab.classList.remove('working');
    void this.options.messenger.send({ type: 'content/cancel', requestId }).catch(() => undefined);
    this.phase = 'error';
    this.error = { code: 'CANCELLED', message: 'Cancelled. Nothing was changed.', retryable: true };
    this.render();
  }

  /** Writes the result into the page. The only place MetaPrompt modifies a page. */
  private async apply(warning?: { message: string; settings: boolean }): Promise<void> {
    if (!this.snapshot || !this.result) return;
    const text = this.resultDraft.trim() ? this.resultDraft : this.result.text;
    const snapshot = this.snapshot;
    const result = this.result;
    const outcome = await this.options.tracker.write(snapshot, text);
    if (outcome === 'replaced') {
      this.lastApplied = snapshot;
      this.close(false);
      const source = result.source.kind === 'provider' ? result.source.providerName : 'local template';
      this.toast(warning?.message ?? `Enhanced with ${source}.`, {
        kind: warning ? 'warn' : 'info',
        undo: true,
        settings: warning?.settings ?? false,
        icon: warning ? 'warning' : 'sparkles',
      });
      return;
    }
    // Only when the page's editor refused every way of inserting text.
    const copied = await copyText(text);
    const reason =
      outcome === 'conflict'
        ? 'The text box changed while MetaPrompt was working, so it was left as is.'
        : 'This text box would not accept the text.';
    this.toast(copied ? `${reason} The result is copied: press ${PASTE_KEYS} to paste it.` : reason, { kind: 'error' });
    if (this.context?.prefs.reviewFirst) {
      this.open();
      this.render();
    }
  }

  private async undo(): Promise<void> {
    const snapshot = this.lastApplied;
    if (!snapshot) return;
    this.lastApplied = null;
    const ok = await this.options.tracker.restore(snapshot);
    this.toast(ok ? 'Original text restored.' : 'Could not restore the original text.', { kind: ok ? 'info' : 'error' });
  }

  private loadFonts(): void {
    if (this.fontsRequested || typeof FontFace === 'undefined') return;
    this.fontsRequested = true;
    void this.options.messenger
      .send<{ ok: boolean; fonts?: FontPayload[] }>({ type: 'content/fonts' })
      .then(async (response) => {
        for (const font of response.fonts ?? []) {
          try {
            const bytes = Uint8Array.from(atob(font.base64), (c) => c.charCodeAt(0));
            const face = new FontFace(font.family, bytes.buffer, { weight: font.weight, style: font.style });
            await face.load();
            document.fonts.add(face);
          } catch {
            /* system fonts are a fine fallback */
          }
        }
      })
      .catch(() => undefined);
  }

  /* ── Panel lifecycle ───────────────────────────────────────────────── */

  private open(): void {
    if (this.panelEl) return;
    this.panelEl = h('div', {
      class: 'panel',
      role: 'dialog',
      'aria-label': 'MetaPrompt',
      onkeydown: (event: Event) => {
        const e = event as KeyboardEvent;
        if (e.isTrusted === false) return;
        if (e.key === 'Escape') {
          e.stopPropagation();
          this.close(true);
        } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && this.phase === 'result') {
          e.preventDefault();
          void this.apply();
        }
      },
    });
    this.container.appendChild(this.panelEl);
    this.render();
  }

  close(restoreFocus: boolean): void {
    if (this.phase === 'loading') this.cancel();
    this.panelEl?.remove();
    this.panelEl = null;
    this.phase = 'idle';
    this.fab.classList.remove('working');
    if (restoreFocus) this.snapshot?.element.focus();
  }

  private focusPrimary(): void {
    this.panelEl?.querySelector<HTMLButtonElement>('.panel-actions .primary-button')?.focus({ preventScroll: true });
  }

  toast(
    message: string,
    options: { kind?: 'info' | 'warn' | 'error'; undo?: boolean; settings?: boolean; icon?: IconName; persist?: boolean } = {},
  ): void {
    const kind = options.kind ?? 'info';
    this.toastEl?.remove();
    clearTimeout(this.toastTimer);
    const actions: HTMLElement[] = [];
    if (options.undo) {
      actions.push(
        h(
          'button',
          {
            type: 'button',
            onclick: trusted(() => {
              this.toastEl?.remove();
              void this.undo();
            }),
          },
          'Undo',
        ),
      );
    }
    if (options.settings) {
      actions.push(
        h(
          'button',
          {
            type: 'button',
            onclick: trusted(() => {
              this.toastEl?.remove();
              void this.openSettings();
            }),
          },
          'Settings',
        ),
      );
    }
    this.toastEl = h(
      'div',
      { class: `toast ${kind}`, role: kind === 'info' ? 'status' : 'alert' },
      icon(options.icon ?? (kind === 'info' ? 'check' : 'warning'), 16, options.icon === 'loader' ? 'spinning' : ''),
      h('span', null, message),
      actions,
    );
    this.container.appendChild(this.toastEl);
    if (!options.persist) this.toastTimer = setTimeout(() => this.toastEl?.remove(), actions.length ? 8000 : 5000);
  }

  /* ── Rendering ─────────────────────────────────────────────────────── */

  private render(): void {
    if (!this.panelEl) return;
    replaceChildren(this.panelEl, this.header(), this.modeRow(), this.body(), this.actions(), this.foot());
  }

  private header(): HTMLElement {
    return h(
      'div',
      { class: 'panel-header' },
      h('span', { class: 'panel-brand' }, icon('sparklesFill', 16), h('span', null, 'MetaPrompt', h('span', { class: 'dot' }, '.'))),
      h(
        'button',
        { class: 'icon-button', type: 'button', 'aria-label': 'Close MetaPrompt', onclick: trusted(() => this.close(true)) },
        icon('close', 16),
      ),
    );
  }

  private modeRow(): HTMLElement {
    const opSelect = h(
      'div',
      { class: 'mode-picker', title: 'What to do' },
      icon(this.operation === 'optimize' ? 'wand' : 'text', 14),
      h(
        'select',
        {
          'aria-label': 'Action',
          onchange: trusted((event) => {
            this.operation = (event.target as HTMLSelectElement).value as Operation;
            void this.rerun();
          }),
        },
        OPERATIONS.map((op) => h('option', { value: op.id, selected: op.id === this.operation }, op.label)),
      ),
      icon('chevron', 13),
    );
    const styleSelect = h(
      'div',
      { class: 'mode-picker', title: this.operation === 'optimize' ? 'Prompt technique' : 'Tone' },
      icon(this.operation === 'optimize' ? 'steps' : 'smile', 14),
      h(
        'select',
        {
          'aria-label': this.operation === 'optimize' ? 'Prompt technique' : 'Tone',
          onchange: trusted((event) => {
            const value = (event.target as HTMLSelectElement).value;
            if (this.operation === 'optimize') this.technique = value as TechniqueId;
            else this.tone = value as RefineToneId;
            void this.rerun();
          }),
        },
        this.operation === 'optimize'
          ? TECHNIQUES.map((t) => h('option', { value: t.id, selected: t.id === this.technique }, t.label))
          : REFINE_TONES.map((t) => h('option', { value: t.id, selected: t.id === this.tone }, t.label)),
      ),
      icon('chevron', 13),
    );

    const engine = this.context?.engine;
    let chip: HTMLElement;
    if (engine?.mode === 'provider') {
      const label = this.forceLocal ? 'Local engine' : `${engine.providerName}${engine.modelId ? ` · ${engine.modelId}` : ''}`;
      chip = h(
        'button',
        {
          class: 'engine-chip',
          type: 'button',
          title: this.forceLocal ? `Switch back to ${engine.providerName}` : 'Use the offline local engine for this text',
          onclick: trusted(() => {
            this.forceLocal = !this.forceLocal;
            void this.rerun();
          }),
        },
        h('i', { class: `status-dot ${this.forceLocal ? '' : 'rose'}` }),
        h('span', { class: 'label' }, label),
      );
    } else {
      chip = h('span', { class: 'engine-chip' }, h('i', { class: 'status-dot' }), 'Local engine');
    }
    return h('div', { class: 'panel-mode' }, opSelect, styleSelect, chip);
  }

  /** Regenerate, Retry and option changes reload settings first, so the run matches what the panel shows. */
  private async rerun(): Promise<void> {
    await this.loadContext();
    if (this.snapshot?.text.trim()) await this.run();
    else this.render();
  }

  private body(): HTMLElement {
    const optimize = this.operation === 'optimize';
    const original = this.snapshot?.text ?? '';
    const before = original
      ? h(
          'div',
          { class: 'before-block' },
          h('span', { class: 'micro-label' }, optimize ? 'Your idea' : 'Your message'),
          h('p', { class: this.expandedOriginal ? 'expanded' : '' }, original),
          original.length > 220 || original.split('\n').length > 3
            ? h(
                'button',
                {
                  class: 'more',
                  type: 'button',
                  onclick: trusted(() => {
                    this.expandedOriginal = !this.expandedOriginal;
                    this.render();
                  }),
                },
                this.expandedOriginal ? 'Show less' : 'Show all',
              )
            : null,
        )
      : null;

    const badge =
      this.phase === 'loading'
        ? h('span', { class: 'output-badge' }, 'Thinking')
        : this.phase === 'result'
          ? h('span', { class: 'output-badge ready' }, 'Ready')
          : this.phase === 'consent'
            ? h('span', { class: 'output-badge' }, 'Your call')
            : h('span', { class: 'output-badge error' }, 'Needs attention');

    const heading = h(
      'div',
      { class: 'after-heading' },
      h(
        'span',
        { class: 'micro-label' },
        icon('sparkles', 13),
        this.phase === 'loading'
          ? optimize
            ? 'Refining your idea'
            : 'Polishing your message'
          : optimize
            ? 'Your idea, elevated'
            : 'Your message, refined',
      ),
      badge,
    );

    let content: HTMLElement | HTMLElement[];
    if (this.phase === 'loading') content = this.loadingView(optimize);
    else if (this.phase === 'result' && this.result) content = this.resultView(this.result);
    else if (this.phase === 'consent' && this.consent) content = this.consentView(this.consent);
    else content = this.errorView();

    const historyRow = this.historyRow();
    return h('div', { class: 'panel-body' }, before, h('div', { class: 'after-block' }, heading, content), historyRow);
  }

  private loadingView(optimize: boolean): HTMLElement {
    return h(
      'div',
      { class: 'shimmer', role: 'status', 'aria-live': 'polite' },
      h('span'),
      h('span'),
      h('span'),
      h(
        'p',
        null,
        optimize ? 'Adding a little structure to your spark…' : 'Smoothing the rough edges…',
        h('button', { class: 'quiet-button', type: 'button', style: 'height:26px', onclick: trusted(() => this.cancel()) }, 'Cancel'),
      ),
    );
  }

  private resultView(result: OperationResult): HTMLElement[] {
    const textarea = h('textarea', {
      class: 'result',
      'aria-label': 'Result (you can edit it before replacing)',
      spellcheck: 'true',
      oninput: (event: Event) => {
        this.resultDraft = (event.target as HTMLTextAreaElement).value;
      },
    });
    textarea.value = this.resultDraft;

    const pills: HTMLElement[] = [];
    if (result.source.kind === 'local') pills.push(h('span', { class: 'meta-pill' }, icon('computer', 12), 'Local engine'));
    else pills.push(h('span', { class: 'meta-pill', title: result.source.modelId }, icon('cloud', 12), `${result.source.providerName} · ${result.source.modelId}`));
    if (result.operation === 'optimize' && result.technique) {
      const applied = result.technique === 'auto' && result.appliedTechnique ? ` → ${techniqueInfo(result.appliedTechnique).label}` : '';
      pills.push(h('span', { class: 'meta-pill' }, `${techniqueInfo(result.technique).label}${applied}`));
    }
    if (result.operation === 'refine' && result.tone) pills.push(h('span', { class: 'meta-pill' }, toneInfo(result.tone).label));

    const notes = result.notes.filter((n) => n.code !== 'auto-selected');
    return [
      textarea,
      h('div', { class: 'meta-line' }, pills),
      notes.length ? h('div', { class: 'notes' }, notes.map((n) => h('p', null, icon('info', 13), n.message))) : h('span'),
    ];
  }

  private consentView(consent: ConsentInfo): HTMLElement {
    return h(
      'div',
      { class: 'message-card' },
      h('h3', null, 'Firefox needs your permission'),
      h('p', null, `Before MetaPrompt can send text to ${consent.providerName}, allow it once in MetaPrompt settings.`),
      h(
        'div',
        { class: 'message-actions' },
        h('button', { class: 'primary-button', type: 'button', onclick: trusted(() => void this.openSettings()) }, icon('settings', 14), 'Open settings'),
        h('button', { class: 'ghost-button', type: 'button', onclick: trusted(() => this.useLocal()) }, icon('computer', 14), 'Use local engine'),
      ),
    );
  }

  private errorView(): HTMLElement {
    const error = this.error ?? { code: 'UNKNOWN' as const, message: '', retryable: true };
    const { title, hint } = describeError(error);
    const showDetail = error.message && error.code !== 'EMPTY_INPUT' && error.code !== 'CANCELLED';
    const canUseLocal = this.context?.engine.mode === 'provider' && !this.forceLocal && !NO_LOCAL_FALLBACK.has(error.code);
    const actions: HTMLElement[] = [];
    if (error.code !== 'EMPTY_INPUT' && this.snapshot?.text.trim()) {
      actions.push(h('button', { class: 'ghost-button', type: 'button', onclick: trusted(() => void this.rerun()) }, icon('refresh', 14), 'Retry'));
    }
    if (canUseLocal) {
      actions.push(h('button', { class: 'primary-button', type: 'button', onclick: trusted(() => this.useLocal()) }, icon('computer', 14), 'Use local engine'));
    }
    if (SETTINGS_ERRORS.has(error.code)) {
      actions.push(h('button', { class: 'ghost-button', type: 'button', onclick: trusted(() => void this.openSettings()) }, icon('settings', 14), 'Settings'));
    }
    return h(
      'div',
      { class: 'message-card', role: 'alert' },
      h('h3', null, title),
      h('p', null, error.code === 'EMPTY_INPUT' || error.code === 'CANCELLED' ? error.message || hint : hint),
      showDetail ? h('p', { class: 'detail' }, error.message) : null,
      actions.length ? h('div', { class: 'message-actions' }, actions) : null,
    );
  }

  private historyRow(): HTMLElement | null {
    const engine = this.context?.engine;
    if (engine?.mode !== 'provider' || this.forceLocal || !this.context?.prefs.includeHistory) return null;
    if (!this.options.platform.selectors.history || !this.options.tracker.historyAvailable()) return null;
    return h(
      'label',
      { class: 'history-row' },
      h('input', {
        type: 'checkbox',
        checked: this.includeHistory,
        onchange: trusted((event) => {
          this.includeHistory = (event.target as HTMLInputElement).checked;
          void this.rerun();
        }),
      }),
      `Include the last 4 chat messages as context (sent to ${engine.providerName})`,
    );
  }

  private actions(): HTMLElement {
    const ready = this.phase === 'result';
    const selection = this.snapshot?.selection ? 'Replace selection' : 'Replace in input';
    return h(
      'div',
      { class: 'panel-actions' },
      h('button', { class: 'primary-button', type: 'button', disabled: !ready, onclick: trusted(() => void this.apply()) }, icon('arrow', 15), selection),
      h(
        'button',
        { class: 'ghost-button', type: 'button', disabled: this.phase === 'loading' || !this.snapshot?.text.trim(), onclick: trusted(() => void this.rerun()) },
        icon('refresh', 14, this.phase === 'loading' ? 'spinning' : ''),
        'Regenerate',
      ),
      h(
        'button',
        {
          class: 'icon-button',
          type: 'button',
          title: 'Copy result',
          'aria-label': 'Copy result',
          disabled: !ready,
          onclick: trusted(() => {
            void copyText(this.resultDraft).then((ok) => this.toast(ok ? 'Copied to clipboard.' : 'Copy failed.', { kind: ok ? 'info' : 'error' }));
          }),
        },
        icon('copy', 16),
      ),
    );
  }

  private foot(): HTMLElement {
    const engine = this.context?.engine;
    if (engine?.mode === 'provider' && !this.forceLocal) {
      return h('div', { class: 'panel-foot' }, icon('shield', 12), `Sent to ${engine.host} only when you run it. Nothing changes until you replace.`);
    }
    return h('div', { class: 'panel-foot' }, icon('lock', 12), 'Local engine. Your words never leave your browser.');
  }

  private useLocal(): void {
    this.forceLocal = true;
    void this.run();
  }

  private async openSettings(): Promise<void> {
    await this.options.messenger.send({ type: 'content/openSettings' }).catch(() => undefined);
  }
}
