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
    ready: true,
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

/** A rich-text field such as Instagram's or LinkedIn's message box. */
function setupEditable(text: string): HTMLElement {
  document.body.innerHTML = `<div id="dm" contenteditable="true" role="textbox">${text}</div>`;
  return document.getElementById('dm')!;
}

function trackerFor(el: HTMLElement): TargetTracker {
  const tracker = new TargetTracker(linkedin, () => false);
  tracker.start();
  el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  el.focus();
  return tracker;
}

/** Replaces document.execCommand: `apply` handles insertText (returns true), or null to reject it. */
function fakeExecCommand(apply: ((value: string) => void) | null): void {
  Object.defineProperty(document, 'execCommand', {
    configurable: true,
    value: (command: string, _ui?: boolean, value?: string) => {
      if (command !== 'insertText' || !apply) return false;
      apply(value ?? '');
      return true;
    },
  });
}

function button(shadow: ShadowRoot, label: RegExp): HTMLButtonElement | undefined {
  return [...shadow.querySelectorAll('button')].find((b) => label.test(b.textContent ?? '') || label.test(b.getAttribute('aria-label') ?? ''));
}

beforeEach(() => {
  window.getSelection()?.removeAllRanges();
  document.body.innerHTML = '';
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn(async () => undefined) } });
});
afterEach(() => {
  vi.restoreAllMocks();
  delete (document as { execCommand?: unknown }).execCommand;
  document.getElementById('metaprompt-v3-host')?.remove();
});

describe('TargetTracker', () => {
  it('snapshots a textarea and its selection, then writes only the selection', async () => {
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
    expect(await tracker.write(snap, 'the bug')).toBe('replaced');
    expect(textarea.value).toBe('please fix the bug now');
    expect(events).toEqual(['input']);
    expect(await tracker.restore(snap)).toBe(true);
    expect(textarea.value).toBe('please fix teh bug now');
  });

  it('refuses to overwrite a field that changed after the snapshot', async () => {
    document.body.innerHTML = '<textarea id="t"></textarea>';
    const textarea = document.getElementById('t') as HTMLTextAreaElement;
    textarea.value = 'first draft';
    textarea.focus();
    const tracker = new TargetTracker(chatgpt, () => false);
    const snap = tracker.snapshot()!;
    textarea.value = 'first draft plus more typing';
    expect(await tracker.write(snap, 'REPLACEMENT')).toBe('conflict');
    expect(textarea.value).toBe('first draft plus more typing');
  });

  it('waits for editors that apply the text a moment later, like Instagram', async () => {
    const dm = setupEditable('i love u');
    const tracker = trackerFor(dm);
    const snap = tracker.snapshot()!;
    const pasted = vi.fn();
    dm.addEventListener('paste', pasted);
    // Lexical cancels the native insert and applies its own update shortly after.
    fakeExecCommand((value) => setTimeout(() => (dm.textContent = value), 40));
    expect(await tracker.write(snap, 'I love you.')).toBe('replaced');
    expect(dm.textContent).toBe('I love you.');
    expect(pasted).not.toHaveBeenCalled();
    // Undo goes through the same path.
    expect(await tracker.restore(snap)).toBe(true);
    expect(dm.textContent).toBe('i love u');
  });

  it('pastes into editors that ignore insertText', async () => {
    const dm = setupEditable('hello');
    const tracker = trackerFor(dm);
    const snap = tracker.snapshot()!;
    fakeExecCommand(null);
    let seen = '';
    dm.addEventListener('paste', (event) => {
      event.preventDefault();
      seen = (event as ClipboardEvent).clipboardData?.getData('text/plain') ?? '';
      setTimeout(() => (dm.textContent = seen), 30);
    });
    expect(await tracker.write(snap, 'Hello!')).toBe('replaced');
    expect(seen).toBe('Hello!');
    expect(dm.textContent).toBe('Hello!');
  });

  it('reports a failure only when the editor rejects every way of inserting', async () => {
    const dm = setupEditable('original text');
    const tracker = trackerFor(dm);
    const snap = tracker.snapshot()!;
    fakeExecCommand(null);
    dm.addEventListener('input', () => (dm.textContent = 'original text'));
    expect(await tracker.write(snap, 'new text')).toBe('failed');
    expect(dm.textContent).toBe('original text');
  });

  it('works on the whole text box, not the paragraph that was clicked', async () => {
    document.body.innerHTML = '<div id="box" contenteditable="true"><p id="p1"><span>first line</span></p><p id="p2"><span>second line</span></p></div>';
    const box = document.getElementById('box')!;
    const tracker = new TargetTracker(chatgpt, () => false);
    tracker.start();
    document.querySelector('#p2 span')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    const snap = tracker.snapshot()!;
    expect(snap.element).toBe(box);
    expect(snap.text).toContain('first line');
    expect(snap.text).toContain('second line');
    // The editor re-creates its paragraphs; MetaPrompt still reads the live box.
    fakeExecCommand((value) => setTimeout(() => (box.innerHTML = `<p>${value}</p>`), 20));
    expect(await tracker.write(snap, 'One clear line.')).toBe('replaced');
    expect(box.textContent).toBe('One clear line.');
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

describe('click to replace (default, like 2.x)', () => {
  function setupField(value = 'make a snake game in python') {
    document.body.innerHTML = '<textarea id="t"></textarea>';
    const textarea = document.getElementById('t') as HTMLTextAreaElement;
    textarea.value = value;
    textarea.focus();
    return textarea;
  }
  const toastText = (shadow: ShadowRoot) => shadow.querySelector('.toast')?.textContent ?? '';

  it('uses a closed shadow root so pages cannot reach the UI', () => {
    const { panel } = mountPanel();
    expect(panel.host.isConnected).toBe(true);
    expect(panel.host.shadowRoot).toBeNull();
  });

  it('replaces the text right away, says which engine was used, and offers Undo', async () => {
    const textarea = setupField();
    const { panel, shadow, sent } = mountPanel(chatgpt, LOCAL_CONTEXT, [{ ok: true, result: result('You are a senior Python developer…') }]);
    await panel.trigger();
    await flush();
    expect(textarea.value).toBe('You are a senior Python developer…');
    expect(panel.isOpen).toBe(false); // no review panel
    expect(sent.find((m) => m.type === 'content/run')).toMatchObject({ operation: 'optimize', technique: 'auto', engine: 'default' });
    expect(toastText(shadow())).toContain('Enhanced with local template.');
    click(button(shadow(), /^Undo$/));
    expect(textarea.value).toBe('make a snake game in python');
  });

  it('replaces text in editors that update a moment later, with no copy-and-paste error', async () => {
    const dm = setupEditable('i love u n want to kiss u');
    fakeExecCommand((value) => setTimeout(() => (dm.textContent = value), 40));
    const refine: ContentContext = { ...LOCAL_CONTEXT, prefs: { ...DEFAULT_PREFS, mode: 'refine', defaultTone: 'casual' } };
    const { panel, shadow } = mountPanel(linkedin, refine, [{ ok: true, result: result('I love you and want to kiss you.', { operation: 'refine' }) }]);
    dm.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    dm.focus();
    await panel.trigger();
    expect(dm.textContent).toBe('I love you and want to kiss you.');
    expect(toastText(shadow())).toContain('Enhanced with local template.');
    expect(toastText(shadow())).not.toContain('paste');
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
  });

  it('names the AI provider when it was used', async () => {
    setupField();
    const { panel, shadow } = mountPanel(chatgpt, PROVIDER_CONTEXT, [
      { ok: true, result: result('AI prompt', { source: { kind: 'provider', providerId: 'p1', providerName: 'OpenRouter', modelId: 'openai/gpt-5.5' } }) },
    ]);
    await panel.trigger();
    await flush();
    expect(toastText(shadow())).toContain('Enhanced with OpenRouter.');
  });

  it('falls back to the local template when the provider fails, and says why', async () => {
    const textarea = setupField();
    const { panel, shadow, sent } = mountPanel(chatgpt, PROVIDER_CONTEXT, [
      { ok: false, error: { code: 'INSUFFICIENT_CREDITS', message: 'Your prepayment credits are depleted.', retryable: false, providerName: 'Google Gemini' } },
      (m) => ({ ok: true, result: result(`local (${(m as { engine: string }).engine})`) }),
    ]);
    await panel.trigger();
    await flush();
    await flush();
    const runs = sent.filter((m) => m.type === 'content/run');
    expect(runs.map((m) => (m as { engine: string }).engine)).toEqual(['default', 'local']);
    expect(textarea.value).toBe('local (local)');
    expect(panel.isOpen).toBe(false);
    expect(toastText(shadow())).toContain('Google Gemini: out of credits. Used the local template instead.');
    expect(button(shadow(), /^Settings$/)).toBeDefined();
    expect(button(shadow(), /^Undo$/)).toBeDefined();
  });

  it('shows a short message when there is no text, without running anything', async () => {
    document.body.innerHTML = '<textarea id="t"></textarea>';
    (document.getElementById('t') as HTMLTextAreaElement).focus();
    const { panel, shadow, sent } = mountPanel();
    await panel.trigger();
    expect(toastText(shadow())).toContain('Type something in the text box first.');
    expect(panel.isOpen).toBe(false);
    expect(sent.some((m) => m.type === 'content/run')).toBe(false);
  });

  it('never writes a slow result into a different field', async () => {
    document.body.innerHTML = '<textarea id="a"></textarea><textarea id="b"></textarea>';
    const a = document.getElementById('a') as HTMLTextAreaElement;
    const b = document.getElementById('b') as HTMLTextAreaElement;
    a.value = 'first idea';
    a.focus();
    let release: (() => void) | undefined;
    const slow = new Promise<RunResponse>((resolve) => {
      release = () => resolve({ ok: true, result: result('late result') });
    });
    const sent: ContentMessage[] = [];
    let shadow: ShadowRoot | null = null;
    const original = HTMLElement.prototype.attachShadow;
    vi.spyOn(HTMLElement.prototype, 'attachShadow').mockImplementation(function (this: HTMLElement, init: ShadowRootInit) {
      shadow = original.call(this, init);
      return shadow;
    });
    let panel: MetaPromptPanel | null = null;
    const tracker = new TargetTracker(chatgpt, (node) => panel?.owns(node) ?? false);
    panel = new MetaPromptPanel({
      platform: chatgpt,
      tracker,
      css: '',
      messenger: {
        async send<T>(message: ContentMessage): Promise<T> {
          sent.push(message);
          if (message.type === 'content/context') return { ok: true, context: LOCAL_CONTEXT } as T;
          if (message.type === 'content/run') return (await slow) as T;
          return { ok: true } as T;
        },
      },
    });
    panel.mount();
    const first = panel.trigger();
    await flush();
    b.focus(); // empty field
    await panel.trigger();
    release?.();
    await first;
    await flush();
    expect(b.value).toBe('');
    expect(a.value).toBe('first idea');
    expect(sent.some((m) => m.type === 'content/cancel')).toBe(true);
    expect(shadow).not.toBeNull();
  });

  it('uses the selected technique or tone on any site', async () => {
    setupField('hey can u send it tmrw');
    const refine: ContentContext = { ...LOCAL_CONTEXT, prefs: { ...DEFAULT_PREFS, mode: 'refine', defaultTone: 'casual' } };
    const onChatgpt = mountPanel(chatgpt, refine, [{ ok: true, result: result('x', { operation: 'refine' }) }]);
    await onChatgpt.panel.trigger();
    expect(onChatgpt.sent.find((m) => m.type === 'content/run')).toMatchObject({ operation: 'refine', tone: 'casual' });
    onChatgpt.panel.host.remove();
    vi.restoreAllMocks();

    setupField('write a function to sort a list');
    const optimize: ContentContext = { ...LOCAL_CONTEXT, prefs: { ...DEFAULT_PREFS, mode: 'optimize', defaultTechnique: 'cot' } };
    const onLinkedin = mountPanel(linkedin, optimize, [{ ok: true, result: result('y') }]);
    await onLinkedin.panel.trigger();
    expect(onLinkedin.sent.find((m) => m.type === 'content/run')).toMatchObject({ operation: 'optimize', technique: 'cot' });
  });

  it('shows what it is doing while it works', async () => {
    setupField();
    let release: (() => void) | undefined;
    const pending = new Promise<RunResponse>((resolve) => {
      release = () => resolve({ ok: true, result: result('done', { source: { kind: 'provider', providerId: 'p1', providerName: 'OpenRouter', modelId: 'm' } }) });
    });
    const { panel, shadow } = mountPanel(chatgpt, PROVIDER_CONTEXT, [() => undefined as never]);
    const run = (panel as unknown as { options: { messenger: { send: (m: ContentMessage) => Promise<unknown> } } }).options.messenger;
    const original = run.send.bind(run);
    run.send = (m: ContentMessage) => (m.type === 'content/run' ? (pending as Promise<unknown>) : original(m));
    const done = panel.trigger();
    await flush();
    await flush();
    expect(toastText(shadow())).toContain('Optimizing with OpenRouter…');
    release?.();
    await done;
    await flush();
    expect(toastText(shadow())).toContain('Enhanced with OpenRouter.');
  });

  it('has no hover label on the sparkle', () => {
    const { shadow } = mountPanel();
    expect(shadow().querySelector('.fab-tooltip')).toBeNull();
    expect(shadow().querySelector('.fab')?.getAttribute('title')).toBeNull();
  });

  it('sends recent chat only when the setting is on', async () => {
    setupField();
    document.body.insertAdjacentHTML('beforeend', '<div data-message-author-role="user">earlier question</div>');
    const off = mountPanel(chatgpt, PROVIDER_CONTEXT, [{ ok: true, result: result('one') }]);
    await off.panel.trigger();
    expect((off.sent.find((m) => m.type === 'content/run') as { history?: string[] }).history).toBeUndefined();
    off.panel.host.remove();
    vi.restoreAllMocks(); // the next mount installs its own attachShadow spy

    const textarea = document.getElementById('t') as HTMLTextAreaElement;
    textarea.value = 'make a snake game in python';
    textarea.focus();
    const on = mountPanel(chatgpt, { ...PROVIDER_CONTEXT, prefs: { ...DEFAULT_PREFS, includeHistory: true } }, [{ ok: true, result: result('two') }]);
    await on.panel.trigger();
    expect((on.sent.find((m) => m.type === 'content/run') as { history?: string[] }).history).toEqual(['earlier question']);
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
});

describe('review panel (optional setting)', () => {
  const REVIEW_LOCAL: ContentContext = { ...LOCAL_CONTEXT, prefs: { ...DEFAULT_PREFS, reviewFirst: true } };
  const REVIEW_PROVIDER: ContentContext = { ...PROVIDER_CONTEXT, prefs: { ...DEFAULT_PREFS, reviewFirst: true } };
  function setupField(value = 'make a snake game in python') {
    document.body.innerHTML = '<textarea id="t"></textarea>';
    const textarea = document.getElementById('t') as HTMLTextAreaElement;
    textarea.value = value;
    textarea.focus();
    return textarea;
  }

  it('keeps the original text until the user clicks Replace', async () => {
    const textarea = setupField();
    const { panel, shadow } = mountPanel(chatgpt, REVIEW_LOCAL, [{ ok: true, result: result('You are a senior Python developer…') }]);
    await panel.trigger();
    await flush();
    expect(panel.currentPhase).toBe('result');
    expect(textarea.value).toBe('make a snake game in python');
    const resultBox = shadow().querySelector('textarea.result') as HTMLTextAreaElement;
    resultBox.value = 'Edited by me';
    resultBox.dispatchEvent(new Event('input'));
    click(button(shadow(), /Replace in input/));
    await flush();
    expect(textarea.value).toBe('Edited by me');
    click(button(shadow(), /^Undo$/));
    await flush();
    expect(textarea.value).toBe('make a snake game in python');
  });

  it('shows provider errors with a local option and does not change the text', async () => {
    const textarea = setupField();
    const { panel, shadow, sent } = mountPanel(chatgpt, REVIEW_PROVIDER, [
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
});
