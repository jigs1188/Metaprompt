import { isRefineToneId, isTechniqueId, normalizeSiteDomain, validateModelId } from '@metaprompt/core';
import { createProviderConfig } from '@metaprompt/providers';
import type { ExtensionApi } from '../shared/browser.ts';
import type { Prefs } from '../shared/state.ts';
import { SCHEMA_VERSION, type Store } from './store.ts';

/** Storage keys written by MetaPrompt 2.x. */
export const LEGACY_SYNC_KEYS = ['geminiApiKey', 'selectedModel', 'selectedTechnique', 'selectedMode'] as const;
export const LEGACY_LOCAL_KEYS = ['customSites', 'cachedModels', 'modelsTimestamp', 'enhanceCount', 'lastUsed'] as const;

export interface MigrationReport {
  migrated: boolean;
  fromVersion: number;
  geminiKeyMoved: boolean;
  modelNeedsChoice: boolean;
  sites: number;
}

/**
 * Upgrades MetaPrompt 2.x storage to schema 3:
 * - the Gemini key moves from storage.sync to local-only storage,
 * - the single global technique/mode becomes separate prompt and refine defaults,
 * - "Auto" model selection becomes "choose a model" (no hidden fallback chain),
 * - custom sites are kept.
 * New data is written before legacy data is removed, so an interrupted
 * migration can safely run again.
 */
export async function migrate(api: ExtensionApi, store: Store): Promise<MigrationReport> {
  const fromVersion = await store.getSchema();
  const report: MigrationReport = { migrated: false, fromVersion, geminiKeyMoved: false, modelNeedsChoice: false, sites: 0 };
  if (fromVersion >= SCHEMA_VERSION) return report;

  const syncArea = api.storage.sync ?? api.storage.local;
  let legacySync: Record<string, unknown> = {};
  try {
    legacySync = await syncArea.get([...LEGACY_SYNC_KEYS]);
  } catch {
    /* sync unavailable */
  }
  const legacyLocal = await api.storage.local.get([...LEGACY_LOCAL_KEYS]);

  // Preferences: 2.x stored one global chip that was either a technique or a tone.
  const prefs: Partial<Prefs> = {};
  const technique = legacySync.selectedTechnique;
  if (legacySync.selectedMode === 'refine' && isRefineToneId(technique)) prefs.defaultTone = technique;
  else if (isTechniqueId(technique)) prefs.defaultTechnique = technique;
  if (Object.keys(prefs).length) await store.setPrefs(prefs);

  // Custom sites.
  const sites = Array.isArray(legacyLocal.customSites)
    ? legacyLocal.customSites
        .map((s) => (typeof s === 'string' ? normalizeSiteDomain(s) : null))
        .filter((r): r is { ok: true; domain: string } => !!r && r.ok)
        .map((r) => r.domain)
    : [];
  if (sites.length) await store.setSites([...(await store.getSites()), ...sites]);
  report.sites = sites.length;

  // Gemini key and model.
  const key = typeof legacySync.geminiApiKey === 'string' ? legacySync.geminiApiKey.trim() : '';
  if (key && !(await store.getProviders()).some((p) => p.id === 'gemini')) {
    const legacyModel = typeof legacySync.selectedModel === 'string' ? legacySync.selectedModel : 'auto';
    const model = legacyModel !== 'auto' ? validateModelId(legacyModel) : null;
    const config = createProviderConfig('gemini', {
      id: 'gemini',
      selectedModelId: model?.ok ? model.id : null,
      manualModels: model?.ok ? [model.id] : [],
    });
    await store.upsertProvider(config);
    await store.setSecrets('gemini', { apiKey: key });
    await store.setEngine({ mode: 'provider', activeProviderId: 'gemini' });
    report.geminiKeyMoved = true;
    report.modelNeedsChoice = !model?.ok;
  }

  await store.setSchema(SCHEMA_VERSION);
  report.migrated = true;

  // Remove legacy data only after the new data is safely stored.
  try {
    await syncArea.remove('geminiApiKey');
  } catch {
    /* ignore */
  }
  await api.storage.local.remove(['cachedModels', 'modelsTimestamp']);
  return report;
}
