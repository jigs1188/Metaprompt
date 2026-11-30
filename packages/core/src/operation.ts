import { DEFAULT_TECHNIQUE, DEFAULT_TONE, isRefineToneId, isTechniqueId, techniqueInfo } from './catalog.ts';
import { MetaPromptError } from './errors.ts';
import { buildOptimizeMessages, buildRefineMessages } from './instructions.ts';
import { autoTechniqueFor, detectIntent, detectLanguage } from './intent.ts';
import { optimizeLocally } from './local/optimize.ts';
import { refineLocally } from './local/refine.ts';
import { cleanModelOutput } from './postprocess.ts';
import type {
  ConcreteTechniqueId,
  IntentId,
  Operation,
  OperationRequest,
  OperationResult,
  PromptMessages,
  RefineToneId,
  ResultNote,
  TechniqueId,
} from './types.ts';

export const MAX_INPUT_CHARS = 30_000;
export const MAX_HISTORY_ITEMS = 8;
export const MAX_HISTORY_ITEM_CHARS = 2_000;

export interface PreparedOperation {
  operation: Operation;
  text: string;
  technique?: TechniqueId;
  tone?: RefineToneId;
  intent: IntentId;
  language: string | null;
  /** Technique Auto applies (local) or suggests (provider). */
  suggested?: ConcreteTechniqueId;
  history: string[];
  messages: PromptMessages;
}

/** Validates and normalizes a request. Throws EMPTY_INPUT / INPUT_TOO_LARGE. */
export function prepareOperation(request: OperationRequest): PreparedOperation {
  const text = typeof request.text === 'string' ? request.text.trim() : '';
  if (!text) throw new MetaPromptError('EMPTY_INPUT', 'There is no text to work with.');
  if (text.length > MAX_INPUT_CHARS) {
    throw new MetaPromptError('INPUT_TOO_LARGE', `Text is limited to ${MAX_INPUT_CHARS.toLocaleString('en-US')} characters.`);
  }
  const history = (request.history ?? [])
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .slice(-MAX_HISTORY_ITEMS)
    .map((item) => item.trim().slice(0, MAX_HISTORY_ITEM_CHARS));
  const intent = detectIntent(text);
  const language = detectLanguage(text);

  if (request.operation === 'refine') {
    const tone = isRefineToneId(request.tone) ? request.tone : DEFAULT_TONE;
    return {
      operation: 'refine',
      text,
      tone,
      intent,
      language,
      history,
      messages: buildRefineMessages({ text, tone, history }),
    };
  }

  const technique = isTechniqueId(request.technique) ? request.technique : DEFAULT_TECHNIQUE;
  const suggested = autoTechniqueFor(intent);
  return {
    operation: 'optimize',
    text,
    technique,
    intent,
    language,
    suggested,
    history,
    messages: buildOptimizeMessages({ text, technique, suggested, intent, history }),
  };
}

function baseResult(prepared: PreparedOperation): Omit<OperationResult, 'text' | 'source' | 'notes'> {
  const result: Omit<OperationResult, 'text' | 'source' | 'notes'> = {
    operation: prepared.operation,
    intent: prepared.intent,
  };
  if (prepared.technique) result.technique = prepared.technique;
  if (prepared.tone) result.tone = prepared.tone;
  return result;
}

/** Runs entirely offline. Never touches the network and needs no API key. */
export function runLocal(request: OperationRequest): OperationResult {
  const prepared = prepareOperation(request);
  const notes: ResultNote[] = [];

  if (prepared.operation === 'refine') {
    const refined = refineLocally(prepared.text, prepared.tone ?? DEFAULT_TONE);
    notes.push({
      code: 'local-refine-limited',
      message: 'The local engine fixes spelling, shorthand, capitalization and punctuation. Connect an AI provider for full rewrites.',
    });
    if (refined.instructionDetected) {
      notes.push({
        code: 'instruction-detected-local',
        message: 'This looks like an instruction ("tell her…"). Writing a new message from an instruction needs an AI provider.',
      });
    }
    if (refined.text === prepared.text) {
      notes.push({ code: 'unchanged', message: 'No local fixes were needed.' });
    }
    return { ...baseResult(prepared), text: refined.text, source: { kind: 'local' }, notes };
  }

  const optimized = optimizeLocally(prepared.text, prepared.technique ?? DEFAULT_TECHNIQUE);
  const result: OperationResult = {
    ...baseResult(prepared),
    text: optimized.text,
    appliedTechnique: optimized.appliedTechnique,
    source: { kind: 'local' },
    notes,
  };
  if (prepared.technique === 'auto') {
    notes.push({
      code: 'auto-selected',
      message: `Auto chose ${techniqueInfo(optimized.appliedTechnique).label} for this ${optimized.intent} prompt.`,
    });
  }
  return result;
}

/** A provider bound to one model, ready to answer a system + user message pair. */
export interface CompletionClient {
  readonly providerId: string;
  readonly providerName: string;
  readonly modelId: string;
  complete(messages: PromptMessages): Promise<{ text: string; truncated: boolean }>;
}

/**
 * Runs the operation with an AI provider. Errors propagate unchanged: the
 * caller decides whether to offer the local engine. Nothing falls back silently.
 */
export async function runWithClient(request: OperationRequest, client: CompletionClient): Promise<OperationResult> {
  const prepared = prepareOperation(request);
  const response = await client.complete(prepared.messages);
  const text = cleanModelOutput(response.text, prepared.operation);
  const notes: ResultNote[] = [];
  if (response.truncated) {
    notes.push({ code: 'truncated', message: 'The model stopped early, so the result may be cut off.' });
  }
  const result: OperationResult = {
    ...baseResult(prepared),
    text,
    source: {
      kind: 'provider',
      providerId: client.providerId,
      providerName: client.providerName,
      modelId: client.modelId,
    },
    notes,
  };
  if (prepared.operation === 'optimize' && prepared.technique === 'auto' && prepared.suggested) {
    result.appliedTechnique = prepared.suggested;
    notes.push({
      code: 'auto-selected',
      message: `Auto suggested ${techniqueInfo(prepared.suggested).label}; the model made the final choice.`,
    });
  }
  return result;
}
