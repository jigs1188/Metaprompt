import type { ExtensionApi, MessageSender, PermissionSet, RegisteredContentScript, StorageArea, StorageKeys } from '../src/shared/browser.ts';

/** In-memory storage area with WebExtension get/set/remove semantics. */
export class FakeArea implements StorageArea {
  readonly data = new Map<string, unknown>();
  accessLevel: string | null = null;

  async get(keys?: StorageKeys): Promise<Record<string, unknown>> {
    const out: Record<string, unknown> = {};
    if (keys === null || keys === undefined) {
      for (const [k, v] of this.data) out[k] = structuredClone(v);
      return out;
    }
    if (typeof keys === 'string' || Array.isArray(keys)) {
      for (const k of typeof keys === 'string' ? [keys] : keys) if (this.data.has(k)) out[k] = structuredClone(this.data.get(k));
      return out;
    }
    for (const [k, fallback] of Object.entries(keys)) out[k] = this.data.has(k) ? structuredClone(this.data.get(k)) : fallback;
    return out;
  }

  async set(items: Record<string, unknown>): Promise<void> {
    for (const [k, v] of Object.entries(items)) this.data.set(k, structuredClone(v));
  }

  async remove(keys: string | string[]): Promise<void> {
    for (const k of typeof keys === 'string' ? [keys] : keys) this.data.delete(k);
  }

  async setAccessLevel(options: { accessLevel: string }): Promise<void> {
    this.accessLevel = options.accessLevel;
  }
}

type Handler = (message: unknown, sender: MessageSender, sendResponse: (response: unknown) => void) => boolean | void;

export interface FakeBrowserOptions {
  firefox?: boolean;
  /** Firefox 140+ data-collection consent: granted, not granted, or API missing. */
  dataCollection?: boolean | 'unsupported';
  hostAccess?: boolean;
  tabs?: Array<{ id?: number; url?: string }>;
}

export function createFakeBrowser(options: FakeBrowserOptions = {}) {
  const local = new FakeArea();
  const sync = new FakeArea();
  const session = new FakeArea();
  const registered: RegisteredContentScript[] = [];
  const executed: Array<{ tabId: number; files: string[] }> = [];
  const requested: PermissionSet[] = [];
  const listeners: Handler[] = [];
  const state = {
    dataCollection: options.dataCollection ?? (options.firefox ? false : 'unsupported'),
    hostAccess: options.hostAccess ?? true,
    optionsOpened: 0,
  };
  const base = options.firefox ? 'moz-extension://5f1c-test-uuid/' : 'chrome-extension://abcdefghijklmnop/';

  const api: ExtensionApi = {
    runtime: {
      id: 'metaprompt-test-id',
      getURL: (path) => `${base}${path.replace(/^\//, '')}`,
      getManifest: () => ({ version: '3.0.0', manifest_version: 3, name: 'MetaPrompt' }),
      sendMessage: async () => {
        throw new Error('sendMessage is not wired in this test');
      },
      openOptionsPage: async () => {
        state.optionsOpened += 1;
      },
      onMessage: { addListener: (cb) => listeners.push(cb as Handler) },
      onInstalled: { addListener: () => undefined },
      onStartup: { addListener: () => undefined },
    },
    storage: { local, sync, session },
    permissions: {
      async contains(set) {
        if (set.data_collection) {
          if (state.dataCollection === 'unsupported') throw new Error('Unexpected property "data_collection"');
          return state.dataCollection === true;
        }
        if (set.origins) return state.hostAccess;
        return true;
      },
      async request(set) {
        requested.push(set);
        if (set.data_collection && state.dataCollection !== 'unsupported') state.dataCollection = true;
        if (set.origins) state.hostAccess = true;
        return true;
      },
    },
    scripting: {
      async registerContentScripts(scripts) {
        for (const script of scripts) {
          if (registered.some((r) => r.id === script.id)) throw new Error(`Duplicate script id ${script.id}`);
          registered.push(structuredClone(script));
        }
      },
      async unregisterContentScripts(filter) {
        for (const id of filter?.ids ?? registered.map((r) => r.id)) {
          const index = registered.findIndex((r) => r.id === id);
          if (index >= 0) registered.splice(index, 1);
        }
      },
      async getRegisteredContentScripts(filter) {
        return registered.filter((r) => !filter?.ids || filter.ids.includes(r.id));
      },
      async executeScript(injection) {
        executed.push({ tabId: injection.target.tabId, files: injection.files });
        return [];
      },
    },
    tabs: {
      async query() {
        return options.tabs ?? [];
      },
      async create() {
        return {};
      },
    },
  };

  const extensionPage: MessageSender = { id: api.runtime.id, url: api.runtime.getURL('popup.html') };
  const contentScript: MessageSender = { id: api.runtime.id, url: 'https://chatgpt.com/c/1', tab: { id: 7 }, frameId: 0 };

  return { api, local, sync, session, registered, executed, requested, listeners, state, extensionPage, contentScript };
}

/** Calls a router handler and resolves with whatever it sends back. */
export function dispatch(handler: Handler, message: unknown, sender: MessageSender): Promise<unknown> {
  return new Promise((resolve) => {
    const asyncReply = handler(message, sender, resolve);
    if (asyncReply !== true) setTimeout(() => resolve(undefined), 0);
  });
}
