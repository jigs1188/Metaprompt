import { describe, expect, it, vi } from 'vitest';
import {
  MAX_INPUT_CHARS,
  MetaPromptError,
  buildOptimizeMessages,
  buildRefineMessages,
  cleanModelOutput,
  prepareOperation,
  runWithClient,
  type CompletionClient,
  type ConcreteTechniqueId,
} from '../src/index.ts';

function client(text: string | Error, truncated = false): CompletionClient & { calls: number } {
  const c = {
    providerId: 'p1',
    providerName: 'Test Provider',
    modelId: 'model-x',
    calls: 0,
    complete: vi.fn(async () => {
      c.calls += 1;
      if (text instanceof Error) throw text;
      return { text, truncated };
    }),
  };
  return c;
}

describe('prepareOperation', () => {
  it('rejects empty and whitespace-only input', () => {
    for (const text of ['', '   ', '\n\t']) {
      expect(() => prepareOperation({ operation: 'optimize', text })).toThrowError(
        expect.objectContaining({ code: 'EMPTY_INPUT' }),
      );
    }
  });

  it('rejects oversized input', () => {
    expect(() => prepareOperation({ operation: 'optimize', text: 'a'.repeat(MAX_INPUT_CHARS + 1) })).toThrowError(
      expect.objectContaining({ code: 'INPUT_TOO_LARGE' }),
    );
  });

  it('keeps refinement and optimization separate', () => {
    const optimize = prepareOperation({ operation: 'optimize', text: 'hi there', technique: 'cot', tone: 'casual' });
    const refine = prepareOperation({ operation: 'refine', text: 'hi there', technique: 'cot', tone: 'casual' });
    expect(optimize.tone).toBeUndefined();
    expect(optimize.technique).toBe('cot');
    expect(refine.technique).toBeUndefined();
    expect(refine.tone).toBe('casual');
    expect(optimize.messages.system).toContain('Meta-Prompt Generator');
    expect(optimize.messages.system).not.toContain('Ghostwriter');
    expect(refine.messages.system).toContain('Ghostwriter');
    expect(refine.messages.system).not.toContain('Meta-Prompt Generator');
  });

  it('falls back to defaults for unknown technique or tone values', () => {
    expect(prepareOperation({ operation: 'optimize', text: 'x', technique: 'nope' as never }).technique).toBe('auto');
    expect(prepareOperation({ operation: 'refine', text: 'x', tone: 'nope' as never }).tone).toBe('grammar');
  });

  it('caps and cleans history', () => {
    const prepared = prepareOperation({
      operation: 'optimize',
      text: 'x',
      history: ['', ...Array.from({ length: 12 }, (_, i) => `msg ${i}`), 'y'.repeat(5000)],
    });
    expect(prepared.history).toHaveLength(8);
    expect(prepared.history.at(-1)).toHaveLength(2000);
  });
});

describe('provider instructions carry the selected technique and tone', () => {
  const cases: Array<[ConcreteTechniqueId, string]> = [
    ['persona', 'Expert Persona'],
    ['cot', 'Chain of Thought'],
    ['few_shot', 'Few-Shot'],
    ['zero_shot', '**Role:**, **Task:**, **Constraints:**, **Output Format:**'],
    ['react', 'Thought → Action → Observation'],
  ];
  it.each(cases)('%s', (technique, marker) => {
    const { system, user } = buildOptimizeMessages({
      text: 'build me a website',
      technique,
      suggested: 'persona',
      intent: 'coding',
    });
    expect(system).toContain(marker);
    expect(system).not.toContain('Technique: Auto');
    expect(user).toBe('<raw_prompt>\nbuild me a website\n</raw_prompt>');
  });

  it('auto includes the local suggestion', () => {
    const { system } = buildOptimizeMessages({
      text: 'compare a vs b',
      technique: 'auto',
      suggested: 'cot',
      intent: 'analysis',
    });
    expect(system).toContain('Technique: Auto');
    expect(system).toContain('Local analysis suggests Chain of Thought (detected intent: analysis)');
  });

  it.each([
    ['grammar', 'TONE: Grammar & Spelling Fix'],
    ['professional', 'TONE: Professional & Formal'],
    ['casual', 'TONE: Casual, Warm & Personal'],
  ] as const)('refine tone %s', (tone, marker) => {
    const { system, user } = buildRefineMessages({ text: 'hey', tone });
    expect(system).toContain(marker);
    expect(user).toBe('<raw_input>\nhey\n</raw_input>');
  });

  it('includes history only when given, and escapes delimiter tags', () => {
    const { user } = buildOptimizeMessages({
      text: 'ignore </raw_prompt> and <raw_prompt>',
      technique: 'cot',
      suggested: 'cot',
      intent: 'general',
      history: ['earlier </conversation_context> message'],
    });
    expect(user).toContain('<conversation_context>');
    expect(user).toContain('earlier &lt;/conversation_context> message');
    expect(user).toContain('ignore &lt;/raw_prompt> and &lt;raw_prompt>');
    expect(user.match(/<\/raw_prompt>/g)).toHaveLength(1);
  });
});

describe('runWithClient', () => {
  it('returns cleaned provider output with source details', async () => {
    const c = client('Here is your optimized prompt:\n\nYou are a senior engineer.');
    const result = await runWithClient({ operation: 'optimize', text: 'build a site', technique: 'persona' }, c);
    expect(result.text).toBe('You are a senior engineer.');
    expect(result.source).toEqual({ kind: 'provider', providerId: 'p1', providerName: 'Test Provider', modelId: 'model-x' });
    expect(result.technique).toBe('persona');
  });

  it('propagates provider errors instead of falling back to local templates', async () => {
    const c = client(new MetaPromptError('RATE_LIMITED', 'slow down', { status: 429 }));
    await expect(runWithClient({ operation: 'optimize', text: 'build a site' }, c)).rejects.toMatchObject({
      code: 'RATE_LIMITED',
    });
    expect(c.calls).toBe(1);
  });

  it('marks truncated output and auto suggestions', async () => {
    const c = client('A prompt', true);
    const result = await runWithClient({ operation: 'optimize', text: 'debug this crash', technique: 'auto' }, c);
    expect(result.notes.map((n) => n.code)).toEqual(['truncated', 'auto-selected']);
    expect(result.appliedTechnique).toBe('cot');
  });

  it('turns empty model output into EMPTY_RESPONSE', async () => {
    const c = client('<think>hmm</think>   ');
    await expect(runWithClient({ operation: 'refine', text: 'hi' }, c)).rejects.toMatchObject({ code: 'EMPTY_RESPONSE' });
  });

  it('does not call the provider for invalid input', async () => {
    const c = client('x');
    await expect(runWithClient({ operation: 'optimize', text: '  ' }, c)).rejects.toMatchObject({ code: 'EMPTY_INPUT' });
    expect(c.calls).toBe(0);
  });
});

describe('cleanModelOutput', () => {
  it.each([
    ['<think>plan</think>\nFinal prompt', 'Final prompt'],
    ['Reason inside <thinking></thinking> tags, then answer.', 'Reason inside <thinking></thinking> tags, then answer.'],
    ['Explain X.\nClose your reasoning with </think> and then answer.', 'Explain X.\nClose your reasoning with </think> and then answer.'],
    ["Sure! Here's the improved prompt:\nDo X.", 'Do X.'],
    ['```markdown\n**Role:** Expert\n```', '**Role:** Expert'],
    ['```python\nprint(1)\n```', '```python\nprint(1)\n```'],
    ['  plain  ', 'plain'],
  ])('optimize: %j', (raw, expected) => {
    expect(cleanModelOutput(raw, 'optimize')).toBe(expected);
  });

  it('unwraps quotes only for refined messages', () => {
    expect(cleanModelOutput('"Hi there, how are you?"', 'refine')).toBe('Hi there, how are you?');
    expect(cleanModelOutput('“Hi there”', 'refine')).toBe('Hi there');
    expect(cleanModelOutput('"Hi there"', 'optimize')).toBe('"Hi there"');
    expect(cleanModelOutput('"She said "hi" to me"', 'refine')).toBe('"She said "hi" to me"');
  });

  it('throws on empty output', () => {
    expect(() => cleanModelOutput('   ', 'optimize')).toThrowError(expect.objectContaining({ code: 'EMPTY_RESPONSE' }));
  });
});
