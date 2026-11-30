import {
  MODEL_TEST_MESSAGES,
  MetaPromptError,
  type CompletionClient,
  type CompletionResult,
  type PresetId,
  type PromptMessages,
  type Protocol,
  type ProviderAdapter,
  type ProviderConfig,
  type ProviderTarget,
  type RequestContext,
} from '@metaprompt/core';
import { anthropicAdapter } from './adapters/anthropic.ts';
import { geminiAdapter } from './adapters/gemini.ts';
import { openAiAdapter } from './adapters/openai.ts';
import { DEFAULT_REQUIRED_MAX_TOKENS, MAX_REQUIRED_MAX_TOKENS, presetFor } from './presets.ts';

const ADAPTERS: Readonly<Record<Protocol, ProviderAdapter>> = {
  gemini: geminiAdapter,
  openai: openAiAdapter,
  anthropic: anthropicAdapter,
};

export function getAdapter(protocol: Protocol): ProviderAdapter {
  return ADAPTERS[protocol];
}

function randomId(): string {
  const cryptoApi = globalThis.crypto as Crypto | undefined;
  if (cryptoApi?.randomUUID) return cryptoApi.randomUUID();
  return `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Creates a provider configuration from a preset. Model IDs are never pre-filled. */
export function createProviderConfig(presetId: PresetId, overrides: Partial<ProviderConfig> = {}): ProviderConfig {
  const preset = presetFor(presetId);
  const now = Date.now();
  return {
    id: randomId(),
    presetId: preset.id,
    name: preset.name,
    protocol: preset.protocol,
    baseUrl: preset.baseUrl,
    authStyle: preset.authStyle,
    discovery: 'auto',
    manualModels: [],
    selectedModelId: null,
    allowLocalNetwork: false,
    maxTokensParam: preset.maxTokensParam,
    maxOutputTokens: null,
    customHeaderNames: [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

/**
 * Output budget for protocols that require one. Uses the model's own limit
 * when discovery reported it, capped so a single rewrite stays bounded.
 */
export function requiredMaxTokens(modelMaxOutput: number | undefined): number {
  if (!modelMaxOutput) return DEFAULT_REQUIRED_MAX_TOKENS;
  return Math.max(256, Math.min(modelMaxOutput, MAX_REQUIRED_MAX_TOKENS));
}

/** Binds a provider and model into the CompletionClient the core expects. */
export function createCompletionClient(
  target: ProviderTarget,
  modelId: string,
  ctx: RequestContext,
  options: { modelMaxOutputTokens?: number } = {},
): CompletionClient {
  const adapter = getAdapter(target.config.protocol);
  return {
    providerId: target.config.id,
    providerName: target.config.name,
    modelId,
    async complete(messages: PromptMessages) {
      const result = await adapter.complete(
        target,
        modelId,
        { messages, maxOutputTokens: requiredMaxTokens(options.modelMaxOutputTokens) },
        ctx,
      );
      return { text: result.text, truncated: result.truncated };
    },
  };
}

/**
 * Runs a tiny real request against one model. Success means the model answered
 * with this key; it is the only check that marks a model as verified.
 */
export async function testModel(target: ProviderTarget, modelId: string, ctx: RequestContext): Promise<CompletionResult> {
  if (!modelId.trim()) throw new MetaPromptError('NO_MODEL', 'Choose a model to test.');
  const adapter = getAdapter(target.config.protocol);
  try {
    return await adapter.complete(target, modelId, { messages: MODEL_TEST_MESSAGES, maxOutputTokens: 1024 }, ctx);
  } catch (error) {
    // A reachable model that answered with an empty or truncated body still proved access.
    if (error instanceof MetaPromptError && error.code === 'EMPTY_RESPONSE') {
      return { text: '', truncated: true };
    }
    throw error;
  }
}

export function presetBaseUrl(presetId: PresetId): string {
  return presetFor(presetId).baseUrl;
}
