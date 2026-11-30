import { autoTechniqueFor, detectIntent, detectLanguage } from '../intent.ts';
import type { ConcreteTechniqueId, IntentId, TechniqueId } from '../types.ts';
import { INTENT_PROFILES, type IntentProfile } from './profiles.ts';

export interface LocalOptimization {
  text: string;
  appliedTechnique: ConcreteTechniqueId;
  intent: IntentId;
  language: string | null;
}

function withArticle(phrase: string): string {
  return /^[aeiou]/i.test(phrase) ? `an ${phrase}` : `a ${phrase}`;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function bullets(items: readonly string[]): string {
  return items.map((item) => `- ${item}`).join('\n');
}

function numbered(items: readonly string[]): string {
  return items.map((item, i) => `${i + 1}. ${item}`).join('\n');
}

/** Puts multi-line input on its own lines so templates stay readable. */
function inline(task: string): string {
  return task.includes('\n') ? `\n${task}` : ` ${task}`;
}

interface TemplateContext {
  task: string;
  profile: IntentProfile;
  language: string | null;
}

const TEMPLATES: Readonly<Record<ConcreteTechniqueId, (ctx: TemplateContext) => string>> = {
  persona: ({ task, profile, language }) =>
    [
      `You are ${withArticle(profile.expert(language))}.`,
      '',
      'Task:',
      task,
      '',
      'Requirements:',
      bullets(profile.requirements(language)),
      '',
      'Output format:',
      numbered(profile.outputFormat),
    ].join('\n'),

  cot: ({ task, profile, language }) =>
    [
      `Act as ${withArticle(profile.expert(language))}.`,
      '',
      'Task:',
      task,
      '',
      'Before answering, think through the problem step by step:',
      numbered(profile.reasoningSteps),
      '',
      'Show your reasoning for each step, then give your final answer under a clear "Final answer" heading.',
    ].join('\n'),

  few_shot: ({ task, profile, language }) => {
    const [first, second] = profile.examples;
    return [
      `You are ${withArticle(profile.expert(language))}. Study the examples below, then complete the task in the same format, style and level of detail.`,
      '',
      'Example 1',
      `Input: ${first.input}`,
      'Output:',
      first.output,
      '',
      'Example 2',
      `Input: ${second.input}`,
      'Output:',
      second.output,
      '',
      'Now complete this task:',
      `Input:${inline(task)}`,
      'Output:',
    ].join('\n');
  },

  zero_shot: ({ task, profile, language }) =>
    [
      `**Role:** ${capitalize(profile.expert(language))}`,
      `**Task:**${inline(task)}`,
      '**Constraints:**',
      bullets(profile.requirements(language)),
      '**Output Format:**',
      bullets(profile.outputFormat),
    ].join('\n'),

  react: ({ task, profile, language }) =>
    [
      `You are ${withArticle(profile.expert(language))}. Solve the task using the ReAct pattern (Reason + Act).`,
      '',
      'Task:',
      task,
      '',
      'Work in repeated cycles:',
      'Thought: reason about what you know and what to do next.',
      `Action: take one concrete step, for example: ${profile.reactActions.join('; ')}.`,
      'Observation: record what the step revealed.',
      '',
      'Repeat Thought → Action → Observation until you have enough information, then finish with:',
      'Final Answer: a complete answer to the task that meets these requirements:',
      bullets(profile.requirements(language)),
    ].join('\n'),
};

/**
 * Technique-aware local optimization. Pure, synchronous and offline: it never
 * touches the network and works without any API key.
 */
export function optimizeLocally(text: string, technique: TechniqueId = 'auto'): LocalOptimization {
  const task = text.trim();
  const intent = detectIntent(task);
  const language = detectLanguage(task);
  const appliedTechnique = technique === 'auto' ? autoTechniqueFor(intent) : technique;
  const profile = INTENT_PROFILES[intent];
  return {
    text: TEMPLATES[appliedTechnique]({ task, profile, language }),
    appliedTechnique,
    intent,
    language,
  };
}
