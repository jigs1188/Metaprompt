import type { PlatformDef } from '../shared/platforms.ts';

/**
 * Finds the text field the user is working in, snapshots it, and writes back
 * only after the user approves. The detection strategies are carried over from
 * MetaPrompt 2.x (detectPlatform.js); writing is now conflict-checked and
 * reversible.
 */

export type FieldKind = 'input' | 'editable';

export interface Snapshot {
  element: HTMLElement;
  kind: FieldKind;
  /** Whole field text when the snapshot was taken. */
  fullText: string;
  /** The text MetaPrompt works on: the selection, or the whole field. */
  text: string;
  selection: { start: number; end: number } | { range: Range } | null;
}

export type WriteOutcome = 'replaced' | 'conflict' | 'failed';

const GENERIC_SELECTORS = [
  '[contenteditable="true"]',
  '[contenteditable="plaintext-only"]',
  '[role="textbox"]',
  '.ql-editor',
  '.msg-form__contenteditable',
  '[aria-label*="Write a message"]',
  '[aria-label*="message"]',
  'textarea',
  'input[type="text"]',
];

function isTextInput(el: Element): el is HTMLTextAreaElement | HTMLInputElement {
  if (el instanceof HTMLTextAreaElement) return true;
  return el instanceof HTMLInputElement && ['text', 'search', 'email', 'url', ''].includes(el.type);
}

function normalize(text: string): string {
  return text.replace(/ /g, ' ').replace(/\s+/g, ' ').trim();
}

export class TargetTracker {
  private lastFocused: HTMLElement | null = null;

  constructor(
    private readonly platform: PlatformDef,
    private readonly isOwnNode: (node: Node | null) => boolean,
  ) {}

  /** Remembers the last editable field the user interacted with. */
  start(): void {
    const record = (event: Event) => {
      let node = event.target as Node | null;
      if (!node || this.isOwnNode(node)) return;
      if (node.nodeType === Node.TEXT_NODE) node = node.parentNode;
      while (node && node !== document.body && node !== document) {
        if (node instanceof HTMLElement && this.isEditable(node)) {
          this.lastFocused = this.host(node);
          return;
        }
        node = node.parentNode;
      }
    };
    document.addEventListener('focusin', record, true);
    document.addEventListener('mousedown', record, true);
    document.addEventListener('keyup', record, true);
  }

  isEditable(el: Element | null): el is HTMLElement {
    if (!(el instanceof HTMLElement) || !el.isConnected) return false;
    if (this.isOwnNode(el)) return false;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    if (isTextInput(el)) return !el.readOnly && !el.disabled;
    const ce = el.getAttribute('contenteditable');
    return el.isContentEditable || (ce !== null && ce !== 'false' && ce !== 'inherit') || el.getAttribute('role') === 'textbox';
  }

  private closestEditable(node: Node | null): HTMLElement | null {
    let current: Node | null = node && node.nodeType === Node.TEXT_NODE ? node.parentNode : node;
    while (current && current !== document.body && current !== document) {
      if (current instanceof HTMLElement && this.isEditable(current)) return this.host(current);
      current = current.parentNode;
    }
    return null;
  }

  /**
   * The whole text box. Rich editors (ProseMirror, Lexical, Quill) make every
   * paragraph and span inside the box editable too, and re-create those nodes
   * as you type, so MetaPrompt always works on the outermost editable element.
   */
  host(el: HTMLElement): HTMLElement {
    if (isTextInput(el)) return el;
    let host = el;
    for (let parent = host.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      const ce = parent.getAttribute('contenteditable');
      const editable = parent.isContentEditable || (ce !== null && ce !== 'false' && ce !== 'inherit');
      if (!editable || this.isOwnNode(parent)) break;
      host = parent;
    }
    return host;
  }

  /** Same priority order as 2.x: selection → last focused → active element → platform selectors → any visible field. */
  findTarget(): HTMLElement | null {
    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0) {
      const fromSelection = this.closestEditable(selection.anchorNode);
      if (fromSelection) return fromSelection;
    }
    if (this.lastFocused?.isConnected && this.isEditable(this.lastFocused)) return this.host(this.lastFocused);
    const active = document.activeElement;
    if (active && active !== document.body && this.isEditable(active)) return this.host(active);

    // Platform selectors first (any editable match, as in 2.x).
    for (const selector of this.platform.selectors.textarea.split(',').map((s) => s.trim()).filter(Boolean)) {
      try {
        const match = [...document.querySelectorAll(selector)].find((el) => this.isEditable(el));
        if (match) return this.host(match as HTMLElement);
      } catch {
        /* invalid selector on this page */
      }
    }

    // Last resort: any visible editable element, preferring the focused one.
    let visible: HTMLElement | null = null;
    for (const selector of GENERIC_SELECTORS) {
      let elements: NodeListOf<Element>;
      try {
        elements = document.querySelectorAll(selector);
      } catch {
        continue;
      }
      for (const el of elements) {
        if (!this.isEditable(el)) continue;
        if (el === document.activeElement) return this.host(el);
        const rect = el.getBoundingClientRect();
        if (!visible && rect.width > 0 && rect.height > 0) visible = el;
      }
      if (visible) return this.host(visible);
    }
    return visible ? this.host(visible) : null;
  }

  getText(el: HTMLElement): string {
    if (isTextInput(el)) return el.value;
    const text = el.innerText;
    return typeof text === 'string' && text.length ? text : (el.textContent ?? '');
  }

  /** Captures the field and selection before MetaPrompt changes anything. */
  snapshot(): Snapshot | null {
    const element = this.findTarget();
    if (!element) return null;
    const fullText = this.getText(element);

    if (isTextInput(element)) {
      const start = element.selectionStart ?? 0;
      const end = element.selectionEnd ?? 0;
      const hasSelection = end > start && document.activeElement === element;
      return {
        element,
        kind: 'input',
        fullText,
        text: hasSelection ? fullText.slice(start, end) : fullText,
        selection: hasSelection ? { start, end } : null,
      };
    }

    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0 && !selection.isCollapsed) {
      const range = selection.getRangeAt(0);
      if (element.contains(range.commonAncestorContainer)) {
        const selected = selection.toString();
        if (selected.trim() && normalize(selected) !== normalize(fullText)) {
          return { element, kind: 'editable', fullText, text: selected, selection: { range: range.cloneRange() } };
        }
      }
    }
    return { element, kind: 'editable', fullText, text: fullText, selection: null };
  }

  /**
   * Writes the approved text. Refuses to overwrite a field that changed since
   * the snapshot. Resolves once the page's editor has accepted the text.
   */
  async write(snapshot: Snapshot, text: string): Promise<WriteOutcome> {
    const { element } = snapshot;
    if (!element.isConnected) return 'failed';
    if (normalize(this.getText(element)) !== normalize(snapshot.fullText)) return 'conflict';

    if (snapshot.kind === 'input' && isTextInput(element)) {
      const sel = snapshot.selection && 'start' in snapshot.selection ? snapshot.selection : null;
      const value = sel ? snapshot.fullText.slice(0, sel.start) + text + snapshot.fullText.slice(sel.end) : text;
      setNativeValue(element, value);
      const caret = sel ? sel.start + text.length : value.length;
      try {
        element.focus();
        element.setSelectionRange(caret, caret);
      } catch {
        /* some input types do not support selection */
      }
      return 'replaced';
    }

    let range: Range | null = null;
    if (snapshot.selection && 'range' in snapshot.selection) {
      range = snapshot.selection.range;
      if (!element.contains(range.commonAncestorContainer)) return 'conflict';
    }
    // Same text as before: nothing to change, and nothing to report as a failure.
    if (normalize(text) === normalize(snapshot.text)) return 'replaced';
    return (await this.insert(element, range, text)) ? 'replaced' : 'failed';
  }

  /** Puts the original text back after a replacement. */
  async restore(snapshot: Snapshot): Promise<boolean> {
    const { element } = snapshot;
    if (!element.isConnected) return false;
    if (snapshot.kind === 'input' && isTextInput(element)) {
      setNativeValue(element, snapshot.fullText);
      return true;
    }
    const original = normalize(snapshot.fullText);
    const isOriginal = () => normalize(this.getText(element)) === original;
    if (isOriginal()) return true;
    // The editor's own undo (Ctrl+Z / ⌘Z sent to this box only) brings back the
    // exact paragraphs and formatting. Chat editors keep their own history.
    try {
      element.focus({ preventScroll: true });
    } catch {
      element.focus();
    }
    if (sendUndoShortcut(element) && (await this.waitFor(isOriginal))) return true;
    if (isOriginal()) return true;
    // Otherwise type the original back in. The result is checked either way.
    await this.insert(element, null, snapshot.fullText);
    return isOriginal();
  }

  /**
   * Inserts text into a rich-text field, the way 2.x did, and confirms it
   * landed. Editors such as Lexical (Instagram, WhatsApp, Facebook) and
   * Draft.js apply the change a moment later, so the check waits for the field
   * to update instead of reading it straight away.
   *
   * 1. execCommand('insertText'): works in most editors and keeps their undo.
   * 2. A paste event: editors that ignore 1 handle pasted text themselves.
   *    Lexical fields get this first, because Lexical keeps line breaks for
   *    pasted text but drops them from inserted text.
   * 3. A direct DOM edit, the last-resort fallback from 2.x.
   */
  private async insert(element: HTMLElement, range: Range | null, text: string): Promise<boolean> {
    const before = normalize(this.getText(element));
    const unchanged = () => normalize(this.getText(element)) === before;
    const strategies = [() => execInsert(text), () => dispatchPaste(element, text)];
    if (element.closest('[data-lexical-editor]')) strategies.reverse();

    for (const attempt of strategies) {
      if (!unchanged()) break;
      await this.select(element, range);
      if (attempt() && (await this.settles(element, before))) return true;
    }

    if (unchanged()) {
      const target = await this.select(element, range);
      try {
        target.deleteContents();
        target.insertNode(document.createTextNode(text));
        if (text.includes('\n') && !range) element.style.whiteSpace = 'pre-wrap';
        element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
      } catch {
        return false;
      }
      // Some editors undo outside DOM edits; give them a moment to do so.
      await delay(60);
    }
    return !unchanged();
  }

  /**
   * Selects the snapshot's range, or the whole field, then lets the editor see
   * the new selection before anything is inserted (as when a user selects text
   * and then types).
   */
  private async select(element: HTMLElement, range: Range | null): Promise<Range> {
    try {
      element.focus({ preventScroll: true });
    } catch {
      element.focus();
    }
    const target = range ?? wholeFieldRange(element);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(target);
    await selectionSettled();
    return target;
  }

  /** True once the field's text differs from `before`, waiting up to `timeoutMs`. */
  private settles(element: HTMLElement, before: string, timeoutMs = 300): Promise<boolean> {
    return this.waitFor(() => normalize(this.getText(element)) !== before, timeoutMs);
  }

  /** Polls `check` until it passes or `timeoutMs` runs out. Editors may update a moment later. */
  private async waitFor(check: () => boolean, timeoutMs = 300): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (check()) return true;
      if (Date.now() >= deadline) return false;
      await delay(20);
    }
  }

  /** Last few chat messages; only called when the user opted in for this request. */
  history(limit = 4, maxChars = 300): string[] {
    const selector = this.platform.selectors.history;
    if (!selector) return [];
    try {
      return Array.from(document.querySelectorAll<HTMLElement>(selector))
        .slice(-limit)
        .map((el) => (el.innerText || el.textContent || '').trim().slice(0, maxChars))
        .filter(Boolean);
    } catch {
      return [];
    }
  }

  historyAvailable(): boolean {
    return Boolean(this.platform.selectors.history) && this.history(1).length > 0;
  }
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * A range from the field's first character to its last, like the browser's
 * own select-all. Editors such as Lexical do not accept a selection anchored
 * on the field element itself, so the ends are placed inside text nodes.
 */
function wholeFieldRange(element: HTMLElement): Range {
  const range = document.createRange();
  range.selectNodeContents(element);
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let first: Text | null = null;
  let last: Text | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const textNode = node as Text;
    if (!textNode.data.length) continue;
    first ??= textNode;
    last = textNode;
  }
  if (first && last) {
    range.setStart(first, 0);
    range.setEnd(last, last.data.length);
  }
  return range;
}

/** Waits for the page to process the selection change (a few milliseconds at most). */
function selectionSettled(timeoutMs = 50): Promise<void> {
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout>;
    const done = () => {
      document.removeEventListener('selectionchange', done);
      clearTimeout(timer);
      // Let the editor's own selectionchange listener run first.
      setTimeout(resolve, 0);
    };
    timer = setTimeout(done, timeoutMs);
    document.addEventListener('selectionchange', done);
  });
}

function execInsert(text: string): boolean {
  try {
    return document.execCommand('insertText', false, text);
  } catch {
    return false;
  }
}

const IS_APPLE = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/**
 * Sends Ctrl+Z (⌘Z on Apple devices) to one text box so its editor undoes its
 * last change. Unlike execCommand('undo'), this cannot reach other fields.
 * Returns true when the editor handled the shortcut.
 */
function sendUndoShortcut(element: HTMLElement): boolean {
  try {
    const event = new KeyboardEvent('keydown', {
      key: 'z',
      code: 'KeyZ',
      ctrlKey: !IS_APPLE,
      metaKey: IS_APPLE,
      bubbles: true,
      cancelable: true,
    });
    // Older editors still read the legacy key codes.
    Object.defineProperty(event, 'keyCode', { get: () => 90 });
    Object.defineProperty(event, 'which', { get: () => 90 });
    return !element.dispatchEvent(event);
  } catch {
    return false;
  }
}

/** Offers the text as a paste. Returns true when the page's editor took it over. */
function dispatchPaste(element: HTMLElement, text: string): boolean {
  try {
    const data = new DataTransfer();
    data.setData('text/plain', text);
    const event = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
    return !element.dispatchEvent(event);
  } catch {
    return false;
  }
}

/** Sets a value through the native setter so React and other frameworks notice the change. */
function setNativeValue(el: HTMLTextAreaElement | HTMLInputElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.cssText = 'position:fixed;top:-1000px;opacity:0';
    document.documentElement.appendChild(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  }
}
