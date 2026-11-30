import type {
  AuthStyle,
  ConnectionTestResult,
  ErrorPayload,
  MaxTokensParam,
  Operation,
  OperationResult,
  PresetId,
  Protocol,
  RefineToneId,
  TechniqueId,
} from '@metaprompt/core';
import type {
  EngineMode,
  EngineSummary,
  KeyStorageMode,
  ModelRow,
  ModelStatus,
  Prefs,
  ProviderView,
} from './state.ts';

/* ── Content script → background ─────────────────────────────────────────── */

export interface ContentContextRequest {
  type: 'content/context';
}
export interface ContentContext {
  prefs: Prefs;
  engine: EngineSummary;
}

export interface ContentRunRequest {
  type: 'content/run';
  requestId: string;
  operation: Operation;
  text: string;
  technique?: TechniqueId;
  tone?: RefineToneId;
  /** Sent only when the user ticked "include recent chat" for this request. */
  history?: string[];
  /** `local` forces the offline engine for this request. */
  engine: 'default' | 'local';
}

export type ConsentInfo =
  | { kind: 'provider'; providerId: string; providerName: string; host: string; privacyNote: string }
  | { kind: 'browser'; providerName: string };

export type RunResponse =
  | { ok: true; result: OperationResult }
  | { ok: false; error: ErrorPayload; consent?: ConsentInfo };

export interface ContentConsentRequest {
  type: 'content/consent';
  providerId: string;
}
export interface ContentCancelRequest {
  type: 'content/cancel';
  requestId: string;
}
export interface ContentOpenSettingsRequest {
  type: 'content/openSettings';
}
export interface ContentFontsRequest {
  type: 'content/fonts';
}
export interface FontPayload {
  family: string;
  weight: string;
  style: 'normal' | 'italic';
  base64: string;
}

export type ContentMessage =
  | ContentContextRequest
  | ContentRunRequest
  | ContentConsentRequest
  | ContentCancelRequest
  | ContentOpenSettingsRequest
  | ContentFontsRequest;

/* ── Extension pages (popup / options) → background ──────────────────────── */

export interface ProviderDraft {
  id?: string;
  presetId: PresetId;
  name?: string;
  protocol?: Protocol;
  baseUrl?: string;
  authStyle?: AuthStyle;
  discovery?: 'auto' | 'manual';
  manualModels?: string[];
  allowLocalNetwork?: boolean;
  maxTokensParam?: MaxTokensParam;
  maxOutputTokens?: number | null;
}

export interface UiState {
  version: string;
  browser: 'firefox' | 'chrome';
  prefs: Prefs;
  engine: { mode: EngineMode; activeProviderId: string | null };
  providers: ProviderView[];
  sites: string[];
  keyStorage: KeyStorageMode;
  /** Firefox 140+ built-in data consent for sending text to providers. */
  browserConsent: { supported: boolean; granted: boolean };
  /** False when the user revoked MetaPrompt's site access. */
  hostAccess: boolean;
}

export interface ModelsResponse {
  ok: boolean;
  rows: ModelRow[];
  fetchedAt: number | null;
  truncated: boolean;
  authVerified: boolean | null;
  discovery: 'auto' | 'manual';
  error?: ErrorPayload;
}

export type UiMessage =
  | { type: 'ui/state' }
  | { type: 'ui/savePrefs'; prefs: Partial<Prefs> }
  | { type: 'ui/setEngine'; mode: EngineMode; activeProviderId?: string | null }
  | {
      type: 'ui/saveProvider';
      draft: ProviderDraft;
      /** `undefined` keeps the saved key, `''` clears it. */
      apiKey?: string;
      /** `undefined` keeps the saved headers. */
      headers?: Array<{ name: string; value: string }>;
      activate?: boolean;
    }
  | { type: 'ui/deleteProvider'; providerId: string }
  | { type: 'ui/selectModel'; providerId: string; modelId: string }
  | { type: 'ui/addManualModel'; providerId: string; modelId: string }
  | { type: 'ui/models'; providerId: string; refresh: boolean }
  | { type: 'ui/testConnection'; providerId: string }
  | { type: 'ui/testModel'; providerId: string; modelId: string }
  | { type: 'ui/grantConsent'; providerId: string }
  | { type: 'ui/addSite'; domain: string }
  | { type: 'ui/removeSite'; domain: string }
  | { type: 'ui/setKeyStorage'; mode: KeyStorageMode }
  | { type: 'ui/clearKeys' };

export type UiResponse<T> = ({ ok: true } & T) | { ok: false; error: ErrorPayload };

export interface SaveProviderResult {
  provider: ProviderView;
  warnings: string[];
}
export interface ConnectionResult {
  result: ConnectionTestResult;
}
export interface ModelTestResult {
  status: ModelStatus;
}

export const MESSAGE_TYPES_FOR_CONTENT: ReadonlySet<string> = new Set<ContentMessage['type']>([
  'content/context',
  'content/run',
  'content/consent',
  'content/cancel',
  'content/openSettings',
  'content/fonts',
]);
