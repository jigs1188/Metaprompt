import type { Operation, RefineToneId, TechniqueId } from './types.ts';

export interface CatalogEntry<Id extends string> {
  id: Id;
  label: string;
  icon: string;
  /** Short chip subtitle. */
  summary: string;
  /** Tooltip / longer description. */
  description: string;
}

export const TECHNIQUES: readonly CatalogEntry<TechniqueId>[] = [
  {
    id: 'auto',
    label: 'Auto',
    icon: '🤖',
    summary: 'Picks the best fit',
    description: 'Detects what the prompt is for and applies the most suitable technique.',
  },
  {
    id: 'persona',
    label: 'Expert Persona',
    icon: '🎭',
    summary: 'Domain expert role',
    description: 'Derives the right expert role for your domain.',
  },
  {
    id: 'cot',
    label: 'Chain of Thought',
    icon: '🧠',
    summary: 'Step-by-step logic',
    description: 'Forces step-by-step reasoning before answering. Great for logic, maths and debugging.',
  },
  {
    id: 'few_shot',
    label: 'Few-Shot',
    icon: '📋',
    summary: 'Learn by example',
    description: 'Adds examples before the task. Great for format-specific output.',
  },
  {
    id: 'zero_shot',
    label: 'Zero-Shot',
    icon: '⚡',
    summary: 'Direct & structured',
    description: 'Clean role, task, constraints and output format. Fast and direct.',
  },
  {
    id: 'react',
    label: 'ReAct',
    icon: '🔄',
    summary: 'Reason + act loop',
    description: 'Reason, act, observe loop. Great for research and multi-step tasks.',
  },
];

export const REFINE_TONES: readonly CatalogEntry<RefineToneId>[] = [
  {
    id: 'grammar',
    label: 'Grammar Fix',
    icon: '✏️',
    summary: 'Correct & polish',
    description: 'Fixes grammar, spelling and punctuation while keeping your voice.',
  },
  {
    id: 'professional',
    label: 'Professional',
    icon: '👔',
    summary: 'Formal & confident',
    description: 'Makes the text sound formal and professional.',
  },
  {
    id: 'casual',
    label: 'Casual',
    icon: '👋',
    summary: 'Friendly & natural',
    description: 'Makes the text sound friendly and natural.',
  },
];

export const OPERATIONS: readonly CatalogEntry<Operation>[] = [
  {
    id: 'optimize',
    label: 'Optimize prompt',
    icon: '🚀',
    summary: 'Prompt for an AI',
    description: 'Rewrites a rough prompt into a structured, high-quality prompt for an AI assistant.',
  },
  {
    id: 'refine',
    label: 'Refine message',
    icon: '✨',
    summary: 'Message for people',
    description: 'Polishes a message, email or post that you will send to people.',
  },
];

export const DEFAULT_TECHNIQUE: TechniqueId = 'auto';
export const DEFAULT_TONE: RefineToneId = 'grammar';

const TECHNIQUE_IDS = new Set<string>(TECHNIQUES.map((t) => t.id));
const TONE_IDS = new Set<string>(REFINE_TONES.map((t) => t.id));

export function isTechniqueId(value: unknown): value is TechniqueId {
  return typeof value === 'string' && TECHNIQUE_IDS.has(value);
}

export function isRefineToneId(value: unknown): value is RefineToneId {
  return typeof value === 'string' && TONE_IDS.has(value);
}

export function isOperation(value: unknown): value is Operation {
  return value === 'optimize' || value === 'refine';
}

export function techniqueInfo(id: TechniqueId): CatalogEntry<TechniqueId> {
  return TECHNIQUES.find((t) => t.id === id) ?? TECHNIQUES[0]!;
}

export function toneInfo(id: RefineToneId): CatalogEntry<RefineToneId> {
  return REFINE_TONES.find((t) => t.id === id) ?? REFINE_TONES[0]!;
}
