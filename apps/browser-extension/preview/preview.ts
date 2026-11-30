// Development preview (never shipped): runs the real popup and in-page panel
// against an in-memory browser API. Build and serve with `npm run preview`.
import type { FetchLike } from '@metaprompt/core';
import { createRouter } from '../src/background/router.ts';
import { BackgroundService } from '../src/background/service.ts';
import { Store } from '../src/background/store.ts';
import { MetaPromptPanel } from '../src/content/panel.ts';
import { TargetTracker } from '../src/content/target.ts';
import type { ContentMessage } from '../src/shared/messages.ts';
import { PLATFORMS } from '../src/shared/platforms.ts';
import tokensCss from '../src/ui/tokens.css';
import panelCss from '../src/content/panel.css';
import { createFakeBrowser, dispatch } from '../test/fakeBrowser.ts';

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
const demoFetch: FetchLike = async (url, init) => {
  if (url.endsWith('/models')) {
    return json({
      data: [
        { id: 'meta-llama/llama-4-scout:free', name: 'Llama 4 Scout (free)', pricing: { prompt: '0', completion: '0' }, architecture: { output_modalities: ['text'] } },
        { id: 'openai/gpt-5.5', name: 'GPT-5.5', pricing: { prompt: '0.000002', completion: '0.00001' }, architecture: { output_modalities: ['text'] } },
      ],
    });
  }
  if (url.endsWith('/key')) return json({ data: { label: 'demo', is_free_tier: true } });
  if (url.endsWith('/chat/completions')) {
    await new Promise((r) => setTimeout(r, 900));
    const body = JSON.parse(String(init?.body ?? '{}')) as { model?: string };
    return json({ choices: [{ message: { content: `**Role:** Expert web designer and developer\n**Task:** Build a modern, responsive website.\n**Constraints:**\n- Accessible, fast, mobile-first\n**Output Format:**\n- Working code with a short walkthrough\n\n(demo response from ${body.model})` }, finish_reason: 'stop' }] });
  }
  return new Response('{}', { status: 404 });
};

const fake = createFakeBrowser();

// ?view=settings renders the options page, like the real Settings tab. The
// in-memory storage survives that navigation through sessionStorage.
const settingsView = new URLSearchParams(location.search).get('view') === 'settings';
if (settingsView) document.body.dataset.mode = 'page';
const SAVE_KEY = 'mp-preview-storage';
const areas = { local: fake.local, sync: fake.sync, session: fake.session };
try {
  const saved = JSON.parse(sessionStorage.getItem(SAVE_KEY) ?? 'null') as Record<string, Record<string, unknown>> | null;
  for (const [name, area] of Object.entries(areas)) for (const [k, v] of Object.entries(saved?.[name] ?? {})) area.data.set(k, v);
} catch {
  // Storage blocked: the preview simply starts fresh.
}
const persist = () => {
  try {
    sessionStorage.setItem(SAVE_KEY, JSON.stringify(Object.fromEntries(Object.entries(areas).map(([name, area]) => [name, Object.fromEntries(area.data)]))));
  } catch {
    // Ignore: persistence is a preview convenience.
  }
};

const store = new Store(fake.api);
const service = new BackgroundService({ api: fake.api, store, fetch: demoFetch });
const router = createRouter(service, fake.api);
fake.api.runtime.sendMessage = async (message) => {
  const response = await dispatch(router, message, String((message as { type?: string }).type).startsWith('ui/') ? fake.extensionPage : fake.contentScript);
  persist();
  return response;
};
fake.api.runtime.openOptionsPage = async () => {
  persist();
  location.href = '?view=settings';
};
(globalThis as { browser?: unknown }).browser = fake.api;
// The popup closes itself after opening Settings; a preview tab must not.
window.close = () => undefined;

// In-page panel on a fake ChatGPT composer (popup view only).
const platform = PLATFORMS.find((p) => p.id === 'chatgpt')!;
let panel: MetaPromptPanel | null = null;
const tracker = new TargetTracker(platform, (node) => panel?.owns(node) ?? false);
panel = new MetaPromptPanel({
  platform,
  tracker,
  css: `${tokensCss}\n${panelCss}`,
  messenger: { send: <T,>(message: ContentMessage) => fake.api.runtime.sendMessage(message) as Promise<T> },
  mountPoint: () => document.getElementById('chat')!,
});
if (!settingsView) {
  tracker.start();
  panel.mount();
}
document.addEventListener('keydown', (event) => {
  if (event.altKey && event.shiftKey && event.code === 'KeyP') {
    event.preventDefault();
    void panel?.trigger();
  }
});
(window as unknown as { mpTrigger: () => Promise<void> }).mpTrigger = () => panel!.trigger();

// The popup renders into #root.
await import('../src/ui/popup.ts');
