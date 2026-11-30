/**
 * Minimal typed facade over the WebExtension APIs MetaPrompt uses. Firefox
 * exposes the promise-based `browser` namespace; Chrome MV3's `chrome`
 * namespace also returns promises. No polyfill is needed for this subset.
 */

export type StorageKeys = string | string[] | Record<string, unknown> | null | undefined;

export interface StorageArea {
  get(keys?: StorageKeys): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
  setAccessLevel?(options: { accessLevel: 'TRUSTED_CONTEXTS' | 'TRUSTED_AND_UNTRUSTED_CONTEXTS' }): Promise<void>;
}

export interface MessageSender {
  id?: string;
  url?: string;
  origin?: string;
  frameId?: number;
  tab?: { id?: number; url?: string };
}

export interface PermissionSet {
  origins?: string[];
  permissions?: string[];
  /** Firefox 140+: built-in data collection consent. */
  data_collection?: string[];
}

export interface RegisteredContentScript {
  id: string;
  matches?: string[];
  js?: string[];
  runAt?: 'document_start' | 'document_end' | 'document_idle';
  allFrames?: boolean;
  persistAcrossSessions?: boolean;
}

type Listener<Args extends unknown[], R = void> = {
  addListener(callback: (...args: Args) => R): void;
};

export interface ExtensionApi {
  runtime: {
    id: string;
    getURL(path: string): string;
    getManifest(): { version: string; manifest_version: number; name: string };
    sendMessage(message: unknown): Promise<unknown>;
    openOptionsPage(): Promise<void>;
    onMessage: Listener<[unknown, MessageSender, (response: unknown) => void], boolean | void>;
    onInstalled: Listener<[{ reason: string; previousVersion?: string }]>;
    onStartup: Listener<[]>;
  };
  storage: {
    local: StorageArea;
    sync?: StorageArea;
    session?: StorageArea;
  };
  permissions: {
    contains(permissions: PermissionSet): Promise<boolean>;
    request(permissions: PermissionSet): Promise<boolean>;
  };
  scripting?: {
    registerContentScripts(scripts: RegisteredContentScript[]): Promise<void>;
    unregisterContentScripts(filter?: { ids?: string[] }): Promise<void>;
    getRegisteredContentScripts(filter?: { ids?: string[] }): Promise<RegisteredContentScript[]>;
    executeScript(injection: { target: { tabId: number; allFrames?: boolean }; files: string[] }): Promise<unknown>;
  };
  tabs?: {
    query(query: { url?: string[]; active?: boolean; currentWindow?: boolean }): Promise<Array<{ id?: number; url?: string }>>;
    create(properties: { url: string }): Promise<unknown>;
  };
}

export function getApi(): ExtensionApi {
  const g = globalThis as { browser?: ExtensionApi; chrome?: ExtensionApi };
  const api = g.browser ?? g.chrome;
  if (!api?.runtime) throw new Error('WebExtension APIs are not available in this context.');
  return api;
}

export function isFirefoxApi(api: ExtensionApi): boolean {
  try {
    return api.runtime.getURL('').startsWith('moz-extension://');
  } catch {
    return false;
  }
}
