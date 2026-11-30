import tokensCss from '../ui/tokens.css';
import { getApi, type ExtensionApi } from '../shared/browser.ts';
import type { ContentMessage } from '../shared/messages.ts';
import { detectPlatform } from '../shared/platforms.ts';
import panelCss from './panel.css';
import { MetaPromptPanel, type Messenger } from './panel.ts';
import { TargetTracker } from './target.ts';

/**
 * Content script. Runs on ChatGPT, Gemini, Claude, LinkedIn (static manifest
 * entry) and on sites the user enabled (dynamic registration). It never reads
 * extension storage and never sees API keys; everything goes through messages.
 */

function createMessenger(api: ExtensionApi): Messenger {
  return {
    async send<T>(message: ContentMessage): Promise<T> {
      // The background may be waking up; retry briefly like 2.x did.
      for (let attempt = 0; ; attempt += 1) {
        try {
          if (!api.runtime?.id) throw new Error('Extension context invalidated.');
          return (await api.runtime.sendMessage(message)) as T;
        } catch (error) {
          const text = error instanceof Error ? error.message : String(error);
          const retryable = /receiving end does not exist|could not establish connection/i.test(text);
          if (!retryable || attempt >= 3) throw error;
          await new Promise((resolve) => setTimeout(resolve, 300 * (attempt + 1)));
        }
      }
    },
  };
}

function boot(): void {
  const flag = window as Window & { __metapromptV3?: boolean };
  if (flag.__metapromptV3) return; // already running in this script world
  flag.__metapromptV3 = true;

  // After an update the previous version's script may still run in its own world.
  // The DOM is shared, so an attribute on <html> tells it to stand down.
  const instance = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  document.documentElement.setAttribute('data-metaprompt-instance', instance);
  const current = () => document.documentElement.getAttribute('data-metaprompt-instance') === instance;

  // Remove buttons left behind by older versions in this tab.
  document.getElementById('metaprompt-button-host')?.remove();
  document.getElementById('metaprompt-v3-host')?.remove();

  const api = getApi();
  const platform = detectPlatform(location.hostname);
  let panel: MetaPromptPanel | null = null;
  const tracker = new TargetTracker(platform, (node) => panel?.owns(node) ?? false);
  panel = new MetaPromptPanel({ platform, tracker, messenger: createMessenger(api), css: `${tokensCss}\n${panelCss}` });

  tracker.start();
  panel.mount();

  document.addEventListener(
    'keydown',
    (event) => {
      if (!current()) return;
      if (event.isTrusted === false || !event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey) return;
      if (event.code !== 'KeyP' && event.key.toLowerCase() !== 'p') return;
      if (panel?.owns(event.target as Node)) return; // typing inside the panel
      event.preventDefault();
      event.stopPropagation();
      void panel?.trigger();
    },
    true,
  );

  // Single-page apps sometimes rebuild the document; keep the sparkle attached.
  const observer = new MutationObserver(() => {
    if (!current()) {
      observer.disconnect();
      panel?.host.remove();
      return;
    }
    panel?.ensureMounted();
  });
  observer.observe(document.documentElement, { childList: true, attributes: true, attributeFilter: ['data-metaprompt-instance'] });
}

boot();
