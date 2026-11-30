/** What MetaPrompt does with the user's text. */
export type Operation = 'optimize' | 'refine';

/** Prompt-engineering techniques used by the "optimize" operation. */
export type TechniqueId = 'auto' | 'persona' | 'cot' | 'few_shot' | 'zero_shot' | 'react';

/** A technique other than `auto`: what Auto resolves to. */
export type ConcreteTechniqueId = Exclude<TechniqueId, 'auto'>;

/** Tones used by the "refine" operation. */
export type RefineToneId = 'grammar' | 'professional' | 'casual';

/** Coarse intent of a prompt, used by Auto and by the local templates. */
export type IntentId =
  | 'debugging'
  | 'reasoning'
  | 'coding'
  | 'data'
  | 'research'
  | 'strategy'
  | 'analysis'
  | 'explanation'
  | 'transform'
  | 'writing'
  | 'general';

export interface OperationRequest {
  operation: Operation;
  /** The user's original text. Never modified by MetaPrompt. */
  text: string;
  /** Optimize only. Defaults to `auto`. */
  technique?: TechniqueId;
  /** Refine only. Defaults to `grammar`. */
  tone?: RefineToneId;
  /**
   * Recent conversation messages. Only sent when the user explicitly opted in.
   * Ignored by the local engine.
   */
  history?: readonly string[];
}

export type ResultSource =
  | { kind: 'local' }
  | { kind: 'provider'; providerId: string; providerName: string; modelId: string };

export type ResultNoteCode =
  | 'auto-selected'
  | 'local-refine-limited'
  | 'instruction-detected-local'
  | 'truncated'
  | 'unchanged';

export interface ResultNote {
  code: ResultNoteCode;
  message: string;
}

export interface OperationResult {
  text: string;
  operation: Operation;
  technique?: TechniqueId;
  /** For `auto`: the technique that was applied (local) or suggested (provider). */
  appliedTechnique?: ConcreteTechniqueId;
  tone?: RefineToneId;
  intent: IntentId;
  source: ResultSource;
  notes: ResultNote[];
}

/** System + user message pair sent to a provider. */
export interface PromptMessages {
  system: string;
  user: string;
}
