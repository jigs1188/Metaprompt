import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  TECHNIQUES,
  autoTechniqueFor,
  detectIntent,
  detectLanguage,
  optimizeLocally,
  runLocal,
  type ConcreteTechniqueId,
  type TechniqueId,
} from '../src/index.ts';

const PROMPT = 'write a function to find prime numbers in python';

const MARKERS: Record<ConcreteTechniqueId, string[]> = {
  persona: ['You are a', 'Task:', 'Requirements:', 'Output format:'],
  cot: ['Act as a', 'think through the problem step by step', '1. ', 'Final answer'],
  few_shot: ['Example 1', 'Example 2', 'Input:', 'Output:', 'Now complete this task:'],
  zero_shot: ['**Role:**', '**Task:**', '**Constraints:**', '**Output Format:**'],
  react: ['ReAct', 'Thought:', 'Action:', 'Observation:', 'Final Answer:'],
};

describe('local optimization: every technique works offline', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(Object.entries(MARKERS))('%s produces its own structure', (technique, markers) => {
    const { text, appliedTechnique } = optimizeLocally(PROMPT, technique as ConcreteTechniqueId);
    expect(appliedTechnique).toBe(technique);
    for (const marker of markers) expect(text).toContain(marker);
    expect(text).toContain(PROMPT);
  });

  it('all six techniques are available and produce distinct concrete prompts', () => {
    expect(TECHNIQUES.map((t) => t.id)).toEqual(['auto', 'persona', 'cot', 'few_shot', 'zero_shot', 'react']);
    const outputs = (['persona', 'cot', 'few_shot', 'zero_shot', 'react'] as const).map(
      (t) => optimizeLocally(PROMPT, t).text,
    );
    expect(new Set(outputs).size).toBe(5);
  });

  it('auto resolves to a concrete technique and matches that template exactly', () => {
    const auto = optimizeLocally(PROMPT, 'auto');
    expect(auto.appliedTechnique).not.toBe('auto');
    expect(auto.text).toBe(optimizeLocally(PROMPT, auto.appliedTechnique).text);
  });

  it('uses the detected programming language in the expert role', () => {
    expect(optimizeLocally(PROMPT, 'persona').text).toContain('Python');
    expect(optimizeLocally(PROMPT, 'zero_shot').text).toContain('**Role:** Senior software engineer specializing in Python');
  });

  it('keeps multi-line prompts intact', () => {
    const multi = 'Refactor this:\nconst a = 1\nconst b = 2';
    for (const technique of ['persona', 'cot', 'few_shot', 'zero_shot', 'react'] as const) {
      expect(optimizeLocally(multi, technique).text).toContain(multi);
    }
  });

  it('never touches the network', () => {
    const fetchSpy = vi.fn(() => {
      throw new Error('network must not be used');
    });
    vi.stubGlobal('fetch', fetchSpy);
    for (const technique of TECHNIQUES.map((t) => t.id) as TechniqueId[]) {
      runLocal({ operation: 'optimize', text: PROMPT, technique });
    }
    for (const tone of ['grammar', 'professional', 'casual'] as const) {
      runLocal({ operation: 'refine', text: 'hey can u send it tmrw', tone });
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('auto mode picks a technique from intent', () => {
  it.each([
    ['my code has a null pointer error', 'debugging', 'cot'],
    ['why does this code fail', 'debugging', 'cot'],
    ['solve this equation for x: 2x + 3 = 11', 'reasoning', 'cot'],
    ['write a function to sort an array', 'coding', 'persona'],
    ['generate sample data in json format for 5 users', 'data', 'few_shot'],
    ['research whether remote work increases productivity and cite sources', 'research', 'react'],
    ['how should I price and market my new startup product', 'strategy', 'persona'],
    ['compare React vs Vue', 'analysis', 'cot'],
    ['explain how blockchain works', 'explanation', 'persona'],
    ['summarize this article', 'transform', 'zero_shot'],
    ['write a blog post about AI', 'writing', 'persona'],
    ['help me with my project', 'general', 'zero_shot'],
  ] as const)('"%s" → %s → %s', (prompt, intent, technique) => {
    expect(detectIntent(prompt)).toBe(intent);
    expect(autoTechniqueFor(intent)).toBe(technique);
    expect(optimizeLocally(prompt, 'auto').appliedTechnique).toBe(technique);
  });

  it('reports the automatic choice as a note', () => {
    const result = runLocal({ operation: 'optimize', text: 'compare React vs Vue', technique: 'auto' });
    expect(result.appliedTechnique).toBe('cot');
    expect(result.notes.find((n) => n.code === 'auto-selected')?.message).toContain('Chain of Thought');
    expect(result.source).toEqual({ kind: 'local' });
  });
});

describe('language detection', () => {
  it.each([
    ['build a react app in typescript', 'TypeScript'],
    ['node script to parse csv', 'JavaScript'],
    ['java spring service', 'Java'],
    ['optimize this C++ loop', 'C++'],
    ['a C# console app', 'C#'],
    ['an sql query for top customers', 'SQL'],
    ['plan a holiday', null],
  ])('%s → %s', (prompt, language) => {
    expect(detectLanguage(prompt)).toBe(language);
  });
});
