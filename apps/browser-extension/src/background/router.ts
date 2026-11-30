import { MAX_INPUT_CHARS, MetaPromptError, toErrorPayload, type ErrorPayload } from '@metaprompt/core';
import type { ExtensionApi, MessageSender } from '../shared/browser.ts';
import type { ContentMessage, UiMessage } from '../shared/messages.ts';
import type { BackgroundService } from './service.ts';

type Handler = (message: unknown, sender: MessageSender, sendResponse: (response: unknown) => void) => boolean;

const MAX_HISTORY_ITEMS = 20;

function forbidden(message: string): { ok: false; error: ErrorPayload } {
  return { ok: false, error: { code: 'FORBIDDEN', message, retryable: false } };
}

/** True for popup, options and other pages served from this extension. */
export function isExtensionPage(api: ExtensionApi, sender: MessageSender): boolean {
  const base = api.runtime.getURL('');
  if (sender.url) return sender.url.startsWith(base);
  if (sender.origin) return base.startsWith(sender.origin);
  return false;
}

function str(value: unknown, max: number): string {
  if (typeof value !== 'string') throw new MetaPromptError('INVALID_CONFIG', 'Invalid message.');
  if (value.length > max) throw new MetaPromptError('INPUT_TOO_LARGE', 'Message is too large.');
  return value;
}

function tabKey(sender: MessageSender): string {
  return `${sender.tab?.id ?? 'page'}:${sender.frameId ?? 0}`;
}

async function handleContent(service: BackgroundService, message: ContentMessage, sender: MessageSender): Promise<unknown> {
  switch (message.type) {
    case 'content/context':
      return { ok: true, context: await service.contentContext() };
    case 'content/run': {
      const history = Array.isArray(message.history)
        ? message.history.slice(-MAX_HISTORY_ITEMS).map((h) => str(h, 4_000))
        : undefined;
      const request = {
        type: 'content/run' as const,
        requestId: str(message.requestId, 100),
        operation: message.operation,
        text: str(message.text, MAX_INPUT_CHARS * 2),
        engine: message.engine === 'local' ? ('local' as const) : ('default' as const),
        ...(message.technique ? { technique: message.technique } : {}),
        ...(message.tone ? { tone: message.tone } : {}),
        ...(history ? { history } : {}),
      };
      return service.run(request, tabKey(sender));
    }
    case 'content/consent':
      await service.contentConsent(str(message.providerId, 200));
      return { ok: true };
    case 'content/cancel':
      return { ok: true, cancelled: service.cancel(str(message.requestId, 100), tabKey(sender)) };
    case 'content/openSettings':
      await service.openSettings();
      return { ok: true };
    case 'content/fonts':
      return { ok: true, fonts: await service.fonts() };
    default:
      throw new MetaPromptError('INVALID_CONFIG', 'Unknown message.');
  }
}

async function handleUi(service: BackgroundService, message: UiMessage): Promise<unknown> {
  switch (message.type) {
    case 'ui/state':
      return { ok: true, state: await service.uiState() };
    case 'ui/savePrefs':
      return { ok: true, prefs: await service.savePrefs(message.prefs ?? {}) };
    case 'ui/setEngine':
      await service.setEngine(message.mode === 'provider' ? 'provider' : 'local', message.activeProviderId);
      return { ok: true };
    case 'ui/saveProvider': {
      const input: Parameters<BackgroundService['saveProvider']>[0] = { draft: message.draft };
      if (message.apiKey !== undefined) input.apiKey = str(message.apiKey, 5_000);
      if (message.headers !== undefined) input.headers = message.headers;
      if (message.activate !== undefined) input.activate = message.activate === true;
      return { ok: true, ...(await service.saveProvider(input)) };
    }
    case 'ui/deleteProvider':
      await service.deleteProvider(str(message.providerId, 200));
      return { ok: true };
    case 'ui/selectModel':
      await service.selectModel(str(message.providerId, 200), str(message.modelId, 300));
      return { ok: true };
    case 'ui/addManualModel':
      await service.addManualModel(str(message.providerId, 200), str(message.modelId, 300));
      return { ok: true };
    case 'ui/models':
      return service.models(str(message.providerId, 200), message.refresh === true);
    case 'ui/testConnection':
      return { ok: true, result: await service.testConnection(str(message.providerId, 200)) };
    case 'ui/testModel':
      return { ok: true, status: await service.testModel(str(message.providerId, 200), str(message.modelId, 300)) };
    case 'ui/grantConsent':
      await service.grantConsent(str(message.providerId, 200));
      return { ok: true };
    case 'ui/addSite':
      return { ok: true, sites: await service.addSite(str(message.domain, 300)) };
    case 'ui/removeSite':
      return { ok: true, sites: await service.removeSite(str(message.domain, 300)) };
    case 'ui/setKeyStorage':
      await service.setKeyStorage(message.mode);
      return { ok: true };
    case 'ui/clearKeys':
      await service.clearKeys();
      return { ok: true };
    default:
      throw new MetaPromptError('INVALID_CONFIG', 'Unknown message.');
  }
}

/**
 * Routes runtime messages. Content scripts are treated as less trusted: they
 * may only run operations, read non-secret context and confirm consent for the
 * active provider. Settings, keys and provider management are reachable only
 * from the extension's own pages.
 */
export function createRouter(service: BackgroundService, api: ExtensionApi): Handler {
  return (message, sender, sendResponse) => {
    if (sender.id !== api.runtime.id) return false;
    const type = message && typeof message === 'object' ? (message as { type?: unknown }).type : undefined;
    if (typeof type !== 'string') return false;

    const fromPage = isExtensionPage(api, sender);
    let work: Promise<unknown>;
    if (type.startsWith('ui/')) {
      if (!fromPage) {
        sendResponse(forbidden('Settings can only be changed from MetaPrompt’s own pages.'));
        return false;
      }
      work = handleUi(service, message as UiMessage);
    } else if (type.startsWith('content/')) {
      if (!sender.tab && !fromPage) {
        sendResponse(forbidden('Unknown sender.'));
        return false;
      }
      work = handleContent(service, message as ContentMessage, sender);
    } else {
      return false;
    }

    work.then(sendResponse, (error: unknown) => sendResponse({ ok: false, error: toErrorPayload(error) }));
    return true; // keep the channel open for the async response (works in Chrome and Firefox)
  };
}
