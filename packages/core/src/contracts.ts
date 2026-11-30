import type { PromptMessages } from './types.ts';

/**
 * Provider contracts. Implementations live in @metaprompt/providers; the core
 * only depends on these shapes, never on a specific vendor API.
 */

/** Wire protocol spoken by an endpoint. */
export type Protocol = 'gemini' | 'openai' | 'anthropic';

/** Built-in provider presets. `custom` is any user-configured endpoint. */
export type PresetId = 'gemini' | 'openrouter' | 'nvidia' | 'anthropic' | 'custom';

/** How the API key is sent. The key is never put in a URL. */
export type AuthStyle = 'bearer' | 'x-api-key' | 'api-key' | 'x-goog-api-key' | 'none';

/** Which output-token parameter an OpenAI-compatible endpoint accepts, if any. */
export type MaxTokensParam = 'none' | 'max_tokens' | 'max_completion_tokens';

export interface ProviderConfig {
  id: string;
  presetId: PresetId;
  name: string;
  protocol: Protocol;
  /** Normalized base URL without a trailing slash. */
  baseUrl: string;
  authStyle: AuthStyle;
  /** `auto` fetches the model catalog; `manual` uses `manualModels` only. */
  discovery: 'auto' | 'manual';
  manualModels: string[];
  selectedModelId: string | null;
  allowLocalNetwork: boolean;
  maxTokensParam: MaxTokensParam;
  /** Output-token limit to send. `null` lets the provider decide. */
  maxOutputTokens: number | null;
  /** Names of custom headers; their values are stored with the secrets. */
  customHeaderNames: string[];
  createdAt: number;
  updatedAt: number;
}

export interface ProviderSecrets {
  apiKey?: string;
  headers?: Record<string, string>;
}

export interface ProviderTarget {
  config: ProviderConfig;
  secrets: ProviderSecrets;
}

export type ModelKind = 'chat' | 'non-chat' | 'unknown';

export interface DiscoveredModel {
  id: string;
  displayName?: string;
  description?: string;
  contextLength?: number;
  maxOutputTokens?: number;
  /** True when the provider reports zero prompt and completion pricing. */
  isFree?: boolean;
  kind: ModelKind;
  deprecated?: boolean;
}

export interface ModelListResult {
  models: DiscoveredModel[];
  pages: number;
  /** True when the page limit was reached before the catalog ended. */
  truncated: boolean;
  /**
   * `true` when listing proved the API key works, `null` when the endpoint
   * does not require a key to list models (so the key is still unverified).
   */
  authVerified: boolean | null;
}

export interface CompletionRequest {
  messages: PromptMessages;
  /** Upper bound for output tokens when the protocol requires or allows one. */
  maxOutputTokens?: number;
}

export interface CompletionResult {
  text: string;
  truncated: boolean;
  finishReason?: string;
}

export interface ConnectionTestResult {
  /** `true` key accepted, `null` endpoint reachable but key not checked. */
  authVerified: boolean | null;
  detail: string;
  info?: Record<string, string | number | boolean | null>;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface RequestContext {
  fetch: FetchLike;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface ProviderAdapter {
  readonly protocol: Protocol;
  listModels(target: ProviderTarget, ctx: RequestContext): Promise<ModelListResult>;
  complete(
    target: ProviderTarget,
    modelId: string,
    request: CompletionRequest,
    ctx: RequestContext,
  ): Promise<CompletionResult>;
  testConnection(target: ProviderTarget, ctx: RequestContext): Promise<ConnectionTestResult>;
}

/** Verification state of a model, kept separate from discovery. */
export type ModelState = 'discovered' | 'manual' | 'verified' | 'failed';
