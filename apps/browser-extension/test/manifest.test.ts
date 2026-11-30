import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error -- plain ESM build script without type declarations
import { FIREFOX_ADDON_ID, FIREFOX_OPTIONAL_DATA, manifestFor } from '../../../scripts/build.mjs';
import { DATA_COLLECTION_CATEGORIES } from '../src/shared/state.ts';
import { STATIC_MATCHES } from '../src/shared/platforms.ts';

type Manifest = Record<string, any>;

describe('generated manifests', () => {
  const firefox = manifestFor('firefox') as Manifest;
  const chrome = manifestFor('chrome') as Manifest;

  it('keeps the add-on ID AMO signed, so existing Firefox users keep getting updates', () => {
    expect(FIREFOX_ADDON_ID).toBe('metaprompt@yourdomain.com');
    expect(firefox.browser_specific_settings.gecko.id).toBe('metaprompt@yourdomain.com');
  });

  it('declares Firefox data collection accurately', () => {
    expect(firefox.browser_specific_settings.gecko.data_collection_permissions).toEqual({
      required: ['none'],
      optional: [...DATA_COLLECTION_CATEGORIES],
    });
    expect(FIREFOX_OPTIONAL_DATA).toEqual([...DATA_COLLECTION_CATEGORIES]);
    expect(firefox.browser_specific_settings.gecko.strict_min_version).toBe('140.0');
  });

  it('uses the right background type per browser', () => {
    expect(firefox.background).toEqual({ scripts: ['background.js'] });
    expect(chrome.background).toEqual({ service_worker: 'background.js' });
    expect(chrome.browser_specific_settings).toBeUndefined();
  });

  it('drops unused permissions and limits the static content script to supported sites', () => {
    for (const manifest of [firefox, chrome]) {
      expect(manifest.permissions).toEqual(['storage', 'scripting']);
      expect(manifest.permissions).not.toContain('alarms');
      expect(manifest.permissions).not.toContain('activeTab');
      expect(manifest.content_scripts).toEqual([{ matches: [...STATIC_MATCHES], js: ['content.js'], run_at: 'document_idle' }]);
      expect(JSON.stringify(manifest.content_scripts)).not.toContain('<all_urls>');
      expect(manifest.options_ui).toEqual({ page: 'options.html', open_in_tab: true });
      expect(manifest.description.length).toBeLessThanOrEqual(132);
    }
    expect(STATIC_MATCHES).toEqual([
      'https://chatgpt.com/*',
      'https://chat.openai.com/*',
      'https://gemini.google.com/*',
      'https://claude.ai/*',
      'https://*.linkedin.com/*',
    ]);
  });

  it('versions stay in sync', () => {
    const root = JSON.parse(readFileSync(join(__dirname, '../../../package.json'), 'utf8')) as { version: string };
    expect(firefox.version).toBe(root.version);
    expect(chrome.version).toBe(root.version);
  });
});
