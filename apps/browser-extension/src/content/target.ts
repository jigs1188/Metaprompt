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
          this.lastFocused = node;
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
    if (!(el instanceof HTMLElement)) return false;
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
      if (current instanceof HTMLElement && this.isEditable(current)) return current;
      current = current.parentNode;
    }
    return null;
  }

  /** Same priority order as 2.x: selection → last focused → active element → platform selectors → any visible field. */
  findTarget(): HTMLElement | null {
    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0) {
      const fromSelection = this.closestEditable(selection.anchorNode);
      if (fromSelection) return fromSelection;
    }
    if (this.lastFocused?.isConnected && this.isEditable(this.lastFocused)) return this.lastFocused;
    const active = document.activeElement;
    if (active && active !== document.body && this.isEditable(active)) return active;

    // Platform selectors first (any editable match, as in 2.x).
    for (const selector of this.platform.selectors.textarea.split(',').map((s) => s.trim()).filter(Boolean)) {
      try {
        const match = [...document.querySelectorAll(selector)].find((el) => this.isEditable(el));
        if (match) return match as HTMLElement;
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
        if (el === document.activeElement) return el;
        const rect = el.getBoundingClientRect();
        if (!visible && rect.width > 0 && rect.height > 0) visible = el;
      }
      if (visible) return visible;
    }
    return visible;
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

  /** Writes the approved text. Refuses to overwrite a field that changed since the snapshot. */
  write(snapshot: Snapshot, text: string): WriteOutcome {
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

    element.focus();
    const selection = window.getSelection();
    let range: Range;
    if (snapshot.selection && 'range' in snapshot.selection) {
      range = snapshot.selection.range;
      if (!element.contains(range.commonAncestorContainer)) return 'conflict';
    } else {
      range = document.createRange();
      range.selectNodeContents(element);
    }
    selection?.removeAllRanges();
    selection?.addRange(range);

    let inserted = false;
    try {
      inserted = document.execCommand('insertText', false, text);
    } catch {
      inserted = false;
    }
    if (!inserted) {
      // Fallback for editors without execCommand support.
      range.deleteContents();
      range.insertNode(document.createTextNode(text));
      element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
    }
    const probe = normalize(text).slice(0, 40);
    return normalize(this.getText(element)).includes(probe) ? 'replaced' : 'failed';
  }

  /** Puts the original text back after a replacement. */
  restore(snapshot: Snapshot): boolean {
    const { element } = snapshot;
    if (!element.isConnected) return false;
    if (snapshot.kind === 'input' && isTextInput(element)) {
      setNativeValue(element, snapshot.fullText);
      return true;
    }
    element.focus();
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    let ok = false;
    try {
      ok = document.execCommand('insertText', false, snapshot.fullText);
    } catch {
      ok = false;
    }
    if (!ok) {
      element.textContent = snapshot.fullText;
      element.dispatchEvent(new InputEvent('input', { bubbles: true }));
    }
    return true;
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
