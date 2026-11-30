import { getApi } from '../shared/browser.ts';
import { createRouter } from './router.ts';
import { BackgroundService } from './service.ts';
import { Store } from './store.ts';

const api = getApi();
const store = new Store(api);
const service = new BackgroundService({
  api,
  store,
  fetch: (input, init) => globalThis.fetch(input, init),
});

// Listeners are registered synchronously at top level so events wake the
// Firefox event page / Chrome service worker reliably.
api.runtime.onMessage.addListener(createRouter(service, api));
api.runtime.onInstalled.addListener((details) => {
  void service.onInstalled(details.reason).catch((error: unknown) => console.warn('[MetaPrompt] install step failed', error));
});
api.runtime.onStartup.addListener(() => {
  void service.onStartup().catch((error: unknown) => console.warn('[MetaPrompt] startup step failed', error));
});

// Chrome: keep extension storage (including keys) away from content scripts.
// Firefox has no equivalent, so content scripts there never read storage at all.
void api.storage.local.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' }).catch(() => undefined);
void api.storage.sync?.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' }).catch(() => undefined);
