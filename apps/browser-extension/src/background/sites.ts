import type { ExtensionApi } from '../shared/browser.ts';
import { CUSTOM_SITES_SCRIPT_ID, STATIC_MATCHES, customSiteMatches } from '../shared/platforms.ts';

export const CONTENT_SCRIPT_FILE = 'content.js';

/**
 * Keeps the dynamic content-script registration for user-enabled sites in sync
 * with storage. The static manifest entry covers ChatGPT, Gemini, Claude and
 * LinkedIn; everything else runs only on sites the user added.
 */
export async function syncCustomSiteScripts(api: ExtensionApi, sites: readonly string[]): Promise<void> {
  const scripting = api.scripting;
  if (!scripting) return;
  const matches = sites.flatMap(customSiteMatches);
  try {
    const existing = await scripting.getRegisteredContentScripts({ ids: [CUSTOM_SITES_SCRIPT_ID] });
    if (existing.length) await scripting.unregisterContentScripts({ ids: [CUSTOM_SITES_SCRIPT_ID] });
  } catch {
    /* nothing registered yet */
  }
  if (!matches.length) return;
  await scripting.registerContentScripts([
    {
      id: CUSTOM_SITES_SCRIPT_ID,
      matches,
      js: [CONTENT_SCRIPT_FILE],
      runAt: 'document_idle',
      persistAcrossSessions: true,
    },
  ]);
}

/** Injects the content script into already-open tabs so users do not have to reload. */
export async function injectIntoOpenTabs(api: ExtensionApi, patterns: readonly string[]): Promise<number> {
  if (!api.scripting || !api.tabs || !patterns.length) return 0;
  let injected = 0;
  let tabs: Array<{ id?: number; url?: string }> = [];
  try {
    tabs = await api.tabs.query({ url: [...patterns] });
  } catch {
    return 0;
  }
  await Promise.all(
    tabs.map(async (tab) => {
      if (tab.id === undefined) return;
      try {
        await api.scripting!.executeScript({ target: { tabId: tab.id }, files: [CONTENT_SCRIPT_FILE] });
        injected += 1;
      } catch {
        /* restricted page or tab closed */
      }
    }),
  );
  return injected;
}

export function allContentPatterns(sites: readonly string[]): string[] {
  return [...STATIC_MATCHES, ...sites.flatMap(customSiteMatches)];
}
