import type { AuthStyle, MaxTokensParam, PresetId, Protocol } from '@metaprompt/core';

/**
 * Capability registry for built-in providers. It describes how to talk to each
 * provider. It deliberately contains NO model IDs: models always come from live
 * discovery or explicit user configuration.
 */
export interface PresetDefinition {
  id: PresetId;
  name: string;
  protocol: Protocol;
  /** Empty for `custom`. */
  baseUrl: string;
  baseUrlEditable: boolean;
  authStyle: AuthStyle;
  keyRequired: boolean;
  keyPlaceholder: string;
  keyUrl?: string;
  docsUrl?: string;
  /** Listing models works without a valid key, so it does not verify the key. */
  publicModelList: boolean;
  maxTokensParam: MaxTokensParam;
  /** Headers MetaPrompt always sends to this provider. Never user-controlled. */
  fixedHeaders?: Readonly<Record<string, string>>;
  /** Endpoint (relative to the base URL) that checks the key without running a model. */
  keyCheckPath?: string;
  /** Some hosted APIs default to streaming; MetaPrompt always asks for one JSON response. */
  sendStreamFalse: boolean;
  /** Provider reports per-model pricing, so free models can be flagged. */
  reportsPricing: boolean;
  summary: string;
  privacyNote: string;
}

export const PRESETS: Readonly<Record<PresetId, PresetDefinition>> = {
  gemini: {
    id: 'gemini',
    name: 'Google Gemini',
    protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    baseUrlEditable: false,
    authStyle: 'x-goog-api-key',
    keyRequired: true,
    keyPlaceholder: 'AIza…',
    keyUrl: 'https://aistudio.google.com/app/apikey',
    docsUrl: 'https://aistudio.google.com/docs/models',
    publicModelList: false,
    maxTokensParam: 'none',
    sendStreamFalse: false,
    reportsPricing: false,
    summary: 'Free key from Google AI Studio.',
    privacyNote:
      'On the free tier, Google may use prompts and responses to improve its products. Avoid sending sensitive information.',
  },
  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter',
    protocol: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    baseUrlEditable: false,
    authStyle: 'bearer',
    keyRequired: true,
    keyPlaceholder: 'sk-or-…',
    keyUrl: 'https://openrouter.ai/keys',
    docsUrl: 'https://openrouter.ai/docs/guides/overview/models',
    publicModelList: true,
    maxTokensParam: 'max_tokens',
    fixedHeaders: {
      'HTTP-Referer': 'https://github.com/jigs1188/Metaprompt',
      'X-OpenRouter-Title': 'MetaPrompt',
    },
    keyCheckPath: '/key',
    sendStreamFalse: false,
    reportsPricing: true,
    summary: 'Hundreds of models, including free ones.',
    privacyNote:
      'Free models may be served by providers that log or train on prompts, depending on your OpenRouter privacy settings.',
  },
  nvidia: {
    id: 'nvidia',
    name: 'NVIDIA NIM',
    protocol: 'openai',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    baseUrlEditable: false,
    authStyle: 'bearer',
    keyRequired: true,
    keyPlaceholder: 'nvapi-…',
    keyUrl: 'https://build.nvidia.com/',
    docsUrl: 'https://docs.api.nvidia.com/nim/reference/llm-apis',
    publicModelList: true,
    maxTokensParam: 'max_tokens',
    sendStreamFalse: true,
    reportsPricing: false,
    summary: 'NVIDIA API Catalog. Self-hosted NIM works as a custom endpoint.',
    privacyNote: "NVIDIA's hosted API is intended for prototyping, research and testing.",
  },
  anthropic: {
    id: 'anthropic',
    name: 'Anthropic Claude',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    baseUrlEditable: false,
    authStyle: 'x-api-key',
    keyRequired: true,
    keyPlaceholder: 'sk-ant-…',
    keyUrl: 'https://platform.claude.com/docs/en/manage-claude/authentication',
    docsUrl: 'https://platform.claude.com/docs/en/api/models/list',
    publicModelList: false,
    maxTokensParam: 'none',
    sendStreamFalse: false,
    reportsPricing: false,
    summary:
      'Needs a Claude Console API key. A Claude.ai or Claude Code subscription does not include an API key.',
    privacyNote: 'Requests are billed to your Claude Console account.',
  },
  custom: {
    id: 'custom',
    name: 'Custom endpoint',
    protocol: 'openai',
    baseUrl: '',
    baseUrlEditable: true,
    authStyle: 'bearer',
    keyRequired: false,
    keyPlaceholder: 'Optional API key',
    publicModelList: true,
    maxTokensParam: 'none',
    sendStreamFalse: true,
    reportsPricing: false,
    summary: 'Any OpenAI-compatible, Anthropic-compatible or Gemini-compatible endpoint, including self-hosted servers.',
    privacyNote: 'Your text is sent to the endpoint you configured.',
  },
};

export const PRESET_ORDER: readonly PresetId[] = ['gemini', 'openrouter', 'nvidia', 'anthropic', 'custom'];

export function presetFor(id: PresetId): PresetDefinition {
  return PRESETS[id] ?? PRESETS.custom;
}

/** Default output-token budget when a protocol requires one (Anthropic). */
export const DEFAULT_REQUIRED_MAX_TOKENS = 8192;
/** Upper bound applied to discovered model limits. Thinking tokens count toward it. */
export const MAX_REQUIRED_MAX_TOKENS = 16_000;
