import { isRefineToneId, isTechniqueId, normalizeSiteDomain, validateModelId } from '@metaprompt/core';
import { createProviderConfig } from '@metaprompt/providers';
import type { ExtensionApi } from '../shared/browser.ts';
import type { Prefs } from '../shared/state.ts';
import { SCHEMA_VERSION, type Store } from './store.ts';

/** Storage keys written by MetaPrompt 2.x. */
export const LEGACY_SYNC_KEYS = ['geminiApiKey', 'selectedModel', 'selectedTechnique', 'selectedMode'] as const;
export const LEGACY_LOCAL_KEYS = ['customSites', 'cachedModels', 'modelsTimestamp', 'enhanceCount', 'lastUsed'] as const;

/** How long the 2.x key stays in browser sync so other synced browsers can migrate too. */
export const LEGACY_SYNC_GRACE_MS = 14 * 24 * 60 * 60 * 1000;
export const LEGACY_SYNC_CLEANUP_KEY = 'mp.legacySyncCleanupAt';

export interface MigrationReport {
  migrated: boolean;
  fromVersion: number;
  geminiKeyMoved: boolean;
  modelNeedsChoice: boolean;
  sites: number;
}

/**
 * Upgrades MetaPrompt 2.x storage to schema 3:
 * - the Gemini key is copied to local-only storage; the synced copy is removed
 *   after a grace period so other synced browsers can migrate first,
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
  if (legacySync.selectedMode === 'refine') {
    // 2.x applied the chosen mode on every site.
    prefs.aiSitesAction = 'refine';
    prefs.otherSitesAction = 'refine';
    if (isRefineToneId(technique)) prefs.defaultTone = technique;
  } else if (isTechniqueId(technique)) {
    prefs.defaultTechnique = technique;
  }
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
  // Checks the saved key, not just the provider entry, so an interrupted migration completes on rerun.
  if (key && !(await store.getSecrets('gemini')).apiKey) {
    const legacyModel = typeof legacySync.selectedModel === 'string' ? legacySync.selectedModel : 'auto';
    const model = legacyModel !== 'auto' ? validateModelId(legacyModel) : null;
    if (!(await store.getProvider('gemini'))) {
      const config = createProviderConfig('gemini', {
        id: 'gemini',
        selectedModelId: model?.ok ? model.id : null,
        manualModels: model?.ok ? [model.id] : [],
      });
      await store.upsertProvider(config);
    }
    await store.setSecrets('gemini', { apiKey: key });
    await store.setEngine({ mode: 'provider', activeProviderId: 'gemini' });
    report.geminiKeyMoved = true;
    report.modelNeedsChoice = !model?.ok;
  }

  await store.setSchema(SCHEMA_VERSION);
  report.migrated = true;

  // Remove legacy data only after the new data is safely stored. The synced key
  // waits for the grace period (see cleanupLegacySync).
  if (key) await api.storage.local.set({ [LEGACY_SYNC_CLEANUP_KEY]: Date.now() + LEGACY_SYNC_GRACE_MS });
  await api.storage.local.remove(['cachedModels', 'modelsTimestamp']);
  return report;
}

/** Removes the 2.x Gemini key from browser sync once the grace period has passed. */
export async function cleanupLegacySync(api: ExtensionApi, now = Date.now()): Promise<boolean> {
  const marker = (await api.storage.local.get(LEGACY_SYNC_CLEANUP_KEY))[LEGACY_SYNC_CLEANUP_KEY];
  if (typeof marker !== 'number' || now < marker) return false;
  try {
    await (api.storage.sync ?? api.storage.local).remove('geminiApiKey');
  } catch {
    return false;
  }
  await api.storage.local.remove(LEGACY_SYNC_CLEANUP_KEY);
  return true;
}
