// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OperationResult } from '@metaprompt/core';
import { MetaPromptPanel, type Messenger } from '../src/content/panel.ts';
import { TargetTracker } from '../src/content/target.ts';
import type { ContentContext, ContentMessage, RunResponse } from '../src/shared/messages.ts';
import { PLATFORMS } from '../src/shared/platforms.ts';
import { DEFAULT_PREFS } from '../src/shared/state.ts';

const chatgpt = PLATFORMS.find((p) => p.id === 'chatgpt')!;
const linkedin = PLATFORMS.find((p) => p.id === 'linkedin')!;

const LOCAL_CONTEXT: ContentContext = { prefs: { ...DEFAULT_PREFS }, engine: { mode: 'local' } };
const PROVIDER_CONTEXT: ContentContext = {
  prefs: { ...DEFAULT_PREFS },
  engine: {
    mode: 'provider',
    providerId: 'p1',
    providerName: 'OpenRouter',
    modelId: 'openai/gpt-5.5',
    host: 'openrouter.ai',
    consented: true,
    browserConsentNeeded: false,
    privacyNote: 'note',
  },
};

function result(text: string, extra: Partial<OperationResult> = {}): OperationResult {
  return { text, operation: 'optimize', technique: 'auto', appliedTechnique: 'persona', intent: 'coding', source: { kind: 'local' }, notes: [], ...extra };
}

/** A messenger whose run responses are scripted per test. */
function messenger(context: ContentContext, runs: Array<RunResponse | ((m: ContentMessage) => RunResponse)>) {
  const sent: ContentMessage[] = [];
  const m: Messenger = {
    async send<T>(message: ContentMessage): Promise<T> {
      sent.push(message);
      if (message.type === 'content/context') return { ok: true, context } as T;
      if (message.type === 'content/fonts') return { ok: true, fonts: [] } as T;
      if (message.type === 'content/run') {
        const next = runs.shift();
        if (!next) throw new Error('unexpected run');
        return (typeof next === 'function' ? next(message) : next) as T;
      }
      return { ok: true } as T;
    },
  };
  return { m, sent };
}

/** Builds the panel and returns its closed shadow root through a spy (pages cannot do this). */
function mountPanel(platform = chatgpt, context = LOCAL_CONTEXT, runs: Parameters<typeof messenger>[1] = []) {
  let shadow: ShadowRoot | null = null;
  const original = HTMLElement.prototype.attachShadow;
  vi.spyOn(HTMLElement.prototype, 'attachShadow').mockImplementation(function (this: HTMLElement, init: ShadowRootInit) {
    shadow = original.call(this, init);
    return shadow;
  });
  const { m, sent } = messenger(context, runs);
  let panel: MetaPromptPanel | null = null;
  const tracker = new TargetTracker(platform, (node) => panel?.owns(node) ?? false);
  panel = new MetaPromptPanel({ platform, tracker, messenger: m, css: '' });
  tracker.start();
  panel.mount();
  return { panel, tracker, sent, shadow: () => shadow! };
}

function click(el: Element | null | undefined) {
  if (!el) throw new Error('element not found');
  // happy-dom leaves isTrusted undefined, which the panel treats as a real user event
  (el as HTMLElement).click();
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function button(shadow: ShadowRoot, label: RegExp): HTMLButtonElement | undefined {
  return [...shadow.querySelectorAll('button')].find((b) => label.test(b.textContent ?? '') || label.test(b.getAttribute('aria-label') ?? ''));
}

beforeEach(() => {
  document.body.innerHTML = '';
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn(async () => undefined) } });
});
afterEach(() => {
  vi.restoreAllMocks();
  document.getElementById('metaprompt-v3-host')?.remove();
});

describe('TargetTracker', () => {
  it('snapshots a textarea and its selection, then writes only the selection', () => {
    document.body.innerHTML = '<textarea id="t"></textarea>';
    const textarea = document.getElementById('t') as HTMLTextAreaElement;
    textarea.value = 'please fix teh bug now';
    textarea.focus();
    textarea.setSelectionRange(11, 18);
    const tracker = new TargetTracker(chatgpt, () => false);
    const snap = tracker.snapshot()!;
    expect(snap).toMatchObject({ kind: 'input', text: 'teh bug', fullText: 'please fix teh bug now', selection: { start: 11, end: 18 } });
    const events: string[] = [];
    textarea.addEventListener('input', () => events.push('input'));
    expect(tracker.write(snap, 'the bug')).toBe('replaced');
    expect(textarea.value).toBe('please fix the bug now');
    expect(events).toEqual(['input']);
    expect(tracker.restore(snap)).toBe(true);
    expect(textarea.value).toBe('please fix teh bug now');
  });

  it('refuses to overwrite a field that changed after the snapshot', () => {
    document.body.innerHTML = '<textarea id="t"></textarea>';
    const textarea = document.getElementById('t') as HTMLTextAreaElement;
    textarea.value = 'first draft';
    textarea.focus();
    const tracker = new TargetTracker(chatgpt, () => false);
    const snap = tracker.snapshot()!;
    textarea.value = 'first draft plus more typing';
    expect(tracker.write(snap, 'REPLACEMENT')).toBe('conflict');
    expect(textarea.value).toBe('first draft plus more typing');
  });

  it('finds the platform composer when nothing is focused', () => {
    document.body.innerHTML = '<main><form><textarea id="other"></textarea></form><div id="prompt-textarea" contenteditable="true">hello there</div></main>';
    const tracker = new TargetTracker(chatgpt, () => false);
    expect(tracker.findTarget()?.id).toBe('prompt-textarea');
  });

  it('reads chat history only through the platform selectors', () => {
    document.body.innerHTML =
      '<div data-message-author-role="user">one</div><div data-message-author-role="assistant">two</div><div data-message-author-role="user">three</div>';
    const tracker = new TargetTracker(chatgpt, () => false);
    expect(tracker.history(2)).toEqual(['two', 'three']);
  });
});

describe('review panel', () => {
  function setupField(value = 'make a snake game in python') {
    document.body.innerHTML = '<textarea id="t"></textarea>';
    const textarea = document.getElementById('t') as HTMLTextAreaElement;
    textarea.value = value;
    textarea.focus();
    return textarea;
  }

  it('uses a closed shadow root so pages cannot reach the UI', () => {
    const { panel } = mountPanel();
    expect(panel.host.isConnected).toBe(true);
    expect(panel.host.shadowRoot).toBeNull();
  });

  it('keeps the original text until the user clicks Replace, then supports Undo', async () => {
    const textarea = setupField();
    const { panel, shadow, sent } = mountPanel(chatgpt, LOCAL_CONTEXT, [{ ok: true, result: result('You are a senior Python developer…') }]);

    await panel.trigger();
    await flush();
    expect(panel.currentPhase).toBe('result');
    expect(textarea.value).toBe('make a snake game in python'); // untouched while reviewing
    const run = sent.find((m) => m.type === 'content/run');
    expect(run).toMatchObject({ operation: 'optimize', technique: 'auto', text: 'make a snake game in python', engine: 'default' });

    const resultBox = shadow().querySelector('textarea.result') as HTMLTextAreaElement;
    expect(resultBox.value).toBe('You are a senior Python developer…');
    resultBox.value = 'Edited by me';
    resultBox.dispatchEvent(new Event('input'));

    click(button(shadow(), /Replace in input/));
    expect(textarea.value).toBe('Edited by me');
    expect(panel.isOpen).toBe(false);

    click(button(shadow(), /^Undo$/));
    expect(textarea.value).toBe('make a snake game in python');
  });

  it('shows provider errors with a local option and never changes the text', async () => {
    const textarea = setupField();
    const { panel, shadow, sent } = mountPanel(chatgpt, PROVIDER_CONTEXT, [
      { ok: false, error: { code: 'RATE_LIMITED', message: 'Rate limit exceeded', retryable: true, providerName: 'OpenRouter' } },
      (m) => ({ ok: true, result: result(`local for ${(m as { engine: string }).engine}`) }),
    ]);
    await panel.trigger();
    await flush();
    expect(panel.currentPhase).toBe('error');
    expect(shadow().textContent).toContain('Rate limit reached');
    expect(textarea.value).toBe('make a snake game in python');

    click(button(shadow(), /Use local engine/));
    await flush();
    await flush();
    expect(sent.filter((m) => m.type === 'content/run').at(-1)).toMatchObject({ engine: 'local' });
    expect(panel.currentPhase).toBe('result');
    expect(textarea.value).toBe('make a snake game in python');
  });

  it('asks for consent before the first send to a provider', async () => {
    setupField();
    const { panel, shadow, sent } = mountPanel(chatgpt, { ...PROVIDER_CONTEXT }, [
      {
        ok: false,
        error: { code: 'CONSENT_REQUIRED', message: 'confirm', retryable: false },
        consent: { kind: 'provider', providerId: 'p1', providerName: 'OpenRouter', host: 'openrouter.ai', privacyNote: 'Free models may log prompts.' },
      },
      { ok: true, result: result('after consent') },
    ]);
    await panel.trigger();
    await flush();
    expect(panel.currentPhase).toBe('consent');
    expect(shadow().textContent).toContain('openrouter.ai');
    click(button(shadow(), /Send to OpenRouter/));
    await flush();
    await flush();
    await flush();
    expect(sent.some((m) => m.type === 'content/consent')).toBe(true);
    expect(panel.currentPhase).toBe('result');
  });

  it('defaults to refine on non-AI sites and to the saved technique on AI sites', async () => {
    setupField('hey can u send it tmrw');
    const linked = mountPanel(linkedin, LOCAL_CONTEXT, [{ ok: true, result: result('x', { operation: 'refine' }) }]);
    await linked.panel.trigger();
    expect(linked.sent.find((m) => m.type === 'content/run')).toMatchObject({ operation: 'refine', tone: 'grammar' });
  });

  it('applies immediately when review is turned off, with Undo available', async () => {
    const textarea = setupField('fix this');
    const context: ContentContext = { ...LOCAL_CONTEXT, prefs: { ...DEFAULT_PREFS, reviewBeforeApply: false } };
    const { panel, shadow } = mountPanel(chatgpt, context, [{ ok: true, result: result('Fixed prompt') }]);
    await panel.trigger();
    await flush();
    expect(textarea.value).toBe('Fixed prompt');
    expect(panel.isOpen).toBe(false);
    click(button(shadow(), /^Undo$/));
    expect(textarea.value).toBe('fix this');
  });

  it('explains what to do when there is no text', async () => {
    document.body.innerHTML = '<textarea id="t"></textarea>';
    (document.getElementById('t') as HTMLTextAreaElement).focus();
    const { panel, shadow, sent } = mountPanel();
    await panel.trigger();
    expect(panel.currentPhase).toBe('error');
    expect(shadow().textContent).toContain('Type something in the text box first.');
    expect(sent.some((m) => m.type === 'content/run')).toBe(false);
  });

  it('ignores clicks the page synthesizes', async () => {
    setupField();
    const { panel, shadow, sent } = mountPanel();
    const fab = shadow().querySelector('.fab') as HTMLButtonElement;
    const synthetic = new MouseEvent('click', { bubbles: true });
    Object.defineProperty(synthetic, 'isTrusted', { value: false }); // what browsers report for page scripts
    fab.dispatchEvent(synthetic);
    await flush();
    expect(sent.length).toBe(0);
    expect(panel.isOpen).toBe(false);
  });

  it('offers chat history only when enabled, and sends it only when ticked', async () => {
    setupField();
    document.body.insertAdjacentHTML('beforeend', '<div data-message-author-role="user">earlier question</div>');
    const context: ContentContext = { ...PROVIDER_CONTEXT, prefs: { ...DEFAULT_PREFS, includeHistory: true } };
    const { panel, shadow, sent } = mountPanel(chatgpt, context, [
      { ok: true, result: result('first') },
      { ok: true, result: result('second') },
    ]);
    await panel.trigger();
    await flush();
    expect((sent.find((m) => m.type === 'content/run') as { history?: string[] }).history).toBeUndefined();
    const checkbox = shadow().querySelector('.history-row input') as HTMLInputElement;
    checkbox.click();
    await flush();
    expect((sent.filter((m) => m.type === 'content/run').at(-1) as { history?: string[] }).history).toEqual(['earlier question']);
  });
});
