import { MetaPromptError } from './errors.ts';
import type { Operation } from './types.ts';

export const MAX_OUTPUT_CHARS = 100_000;

const PREAMBLE =
  /^(?:sure[!,.]?\s*|okay[!,.]?\s*|certainly[!,.]?\s*)?(?:here(?:'s| is)\s+(?:your|the|a|an)?\s*(?:optimi[sz]ed|improved|rewritten|refined|polished|enhanced|better|final|revised)?\s*(?:prompt|version|message|text|draft)[^\n]*?:\s*\n+)/i;

/**
 * Cleans raw model output:
 * - removes `<think>` blocks emitted by some reasoning models,
 * - strips a "Here is your prompt:" style preamble,
 * - unwraps output that is entirely one plain/markdown code fence,
 * - removes quotes wrapping an entire refined message.
 * Throws EMPTY_RESPONSE when nothing usable remains.
 */
export function cleanModelOutput(raw: string, operation: Operation): string {
  let text = raw.replace(/\r\n?/g, '\n');
  text = text.replace(/<(think|thinking|reasoning)>[\s\S]*?<\/\1>/gi, '');
  text = text.replace(/^[\s\S]*?<\/think>/i, (m) => (/<think>/i.test(m) ? m : '')); // unterminated opening
  text = text.trim();
  text = text.replace(PREAMBLE, '');

  const fenced = /^```(?:text|markdown|md|prompt|plaintext)?\s*\n([\s\S]*?)\n```$/i.exec(text);
  if (fenced && !fenced[1]!.includes('```')) text = fenced[1]!;

  if (operation === 'refine') {
    const quoted = /^(["“”'])([\s\S]+)\1$/.exec(text) ?? /^“([\s\S]+)”$/.exec(text);
    if (quoted) {
      const inner = quoted[quoted.length - 1]!;
      if (!/["“”]/.test(inner)) text = inner;
    }
  }

  text = text.trim();
  if (!text) throw new MetaPromptError('EMPTY_RESPONSE', 'The model returned no usable text.');
  return text.length > MAX_OUTPUT_CHARS ? text.slice(0, MAX_OUTPUT_CHARS) : text;
}
