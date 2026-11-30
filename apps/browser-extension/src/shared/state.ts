import {
  DEFAULT_TECHNIQUE,
  DEFAULT_TONE,
  isOperation,
  isRefineToneId,
  isTechniqueId,
  type ErrorCode,
  type ModelKind,
  type Operation,
  type ProviderConfig,
  type RefineToneId,
  type TechniqueId,
} from '@metaprompt/core';

export type ThemePref = 'light' | 'dark' | 'system';
export type EngineMode = 'local' | 'provider';
export type KeyStorageMode = 'persistent' | 'session';

/** Non-secret preferences. Synced across the user's browsers when sync is available. */
export interface Prefs {
  defaultTechnique: TechniqueId;
  defaultTone: RefineToneId;
  /** Action on ChatGPT, Gemini and Claude. */
  aiSitesAction: Operation;
  /** Action on LinkedIn and custom sites. */
  otherSitesAction: Operation;
  /**
   * Show the result in a review panel before replacing. Off by default: like
   * 2.x, MetaPrompt replaces the text directly and offers Undo.
   */
  reviewFirst: boolean;
  /** Offer to send recent chat messages as context. Off by default. */
  includeHistory: boolean;
  theme: ThemePref;
}

export const DEFAULT_PREFS: Readonly<Prefs> = {
  defaultTechnique: DEFAULT_TECHNIQUE,
  defaultTone: DEFAULT_TONE,
  aiSitesAction: 'optimize',
  otherSitesAction: 'refine',
  reviewFirst: false,
  includeHistory: false,
  theme: 'light',
};

export function sanitizePrefs(raw: unknown): Prefs {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    defaultTechnique: isTechniqueId(r.defaultTechnique) ? r.defaultTechnique : DEFAULT_PREFS.defaultTechnique,
    defaultTone: isRefineToneId(r.defaultTone) ? r.defaultTone : DEFAULT_PREFS.defaultTone,
    aiSitesAction: isOperation(r.aiSitesAction) ? r.aiSitesAction : DEFAULT_PREFS.aiSitesAction,
    otherSitesAction: isOperation(r.otherSitesAction) ? r.otherSitesAction : DEFAULT_PREFS.otherSitesAction,
    reviewFirst: typeof r.reviewFirst === 'boolean' ? r.reviewFirst : DEFAULT_PREFS.reviewFirst,
    includeHistory: typeof r.includeHistory === 'boolean' ? r.includeHistory : DEFAULT_PREFS.includeHistory,
    theme: r.theme === 'light' || r.theme === 'dark' || r.theme === 'system' ? r.theme : DEFAULT_PREFS.theme,
  };
}

export interface EngineState {
  mode: EngineMode;
  activeProviderId: string | null;
}

export const DEFAULT_ENGINE: Readonly<EngineState> = { mode: 'local', activeProviderId: null };

export type ModelStatusState = 'verified' | 'failed';

export interface ModelStatus {
  state: ModelStatusState;
  at: number;
  code?: ErrorCode;
  message?: string;
}

/** What the settings UI shows for one model. */
export interface ModelRow {
  id: string;
  displayName?: string;
  contextLength?: number;
  isFree?: boolean;
  kind: ModelKind;
  deprecated?: boolean;
  source: 'discovered' | 'manual';
  status: 'discovered' | 'manual' | 'verified' | 'failed';
  statusCode?: ErrorCode;
  statusMessage?: string;
}

/** Provider as shown to extension pages. Never contains secret values. */
export interface ProviderView {
  config: ProviderConfig;
  hasKey: boolean;
  keyHint: string | null;
  headerNames: string[];
  host: string;
  preset: {
    name: string;
    summary: string;
    keyUrl?: string;
    keyPlaceholder: string;
    keyRequired: boolean;
    privacyNote: string;
    publicModelList: boolean;
    reportsPricing: boolean;
    baseUrlEditable: boolean;
  };
}

/** Engine summary given to content scripts. Never contains keys. */
export type EngineSummary =
  | { mode: 'local' }
  | {
      mode: 'provider';
      providerId: string;
      providerName: string;
      modelId: string | null;
      host: string;
      /** Key (when required) and model are set, so runs use this provider. */
      ready: boolean;
      /** Firefox 140+: built-in data collection consent still missing. */
      browserConsentNeeded: boolean;
      privacyNote: string;
    };

/** Firefox data-collection categories MetaPrompt declares as optional. */
export const DATA_COLLECTION_CATEGORIES = ['websiteContent', 'personalCommunications'] as const;
