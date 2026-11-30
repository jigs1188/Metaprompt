/**
 * Sites MetaPrompt supports out of the box, with the DOM selectors carried over
 * from 2.x. Other sites work through the "Custom external sites" setting.
 */

export type PlatformId = 'chatgpt' | 'gemini' | 'claude' | 'linkedin' | 'generic';
export type PlatformKind = 'ai' | 'other';

export interface PlatformSelectors {
  textarea: string;
  history: string;
}

export interface PlatformDef {
  id: PlatformId;
  name: string;
  kind: PlatformKind;
  /** Hostnames (and their subdomains) this platform covers. */
  hosts: string[];
  /** Match patterns for the static content script. */
  matches: string[];
  url?: string;
  selectors: PlatformSelectors;
}

export const PLATFORMS: readonly PlatformDef[] = [
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    kind: 'ai',
    hosts: ['chatgpt.com', 'chat.openai.com'],
    matches: ['https://chatgpt.com/*', 'https://chat.openai.com/*'],
    url: 'https://chatgpt.com',
    selectors: {
      textarea:
        '#prompt-textarea, div[contenteditable="true"][id="prompt-textarea"], div[contenteditable="true"][role="textbox"], main form textarea',
      history: 'div[data-message-author-role="user"], div[data-message-author-role="assistant"]',
    },
  },
  {
    id: 'gemini',
    name: 'Gemini',
    kind: 'ai',
    hosts: ['gemini.google.com'],
    matches: ['https://gemini.google.com/*'],
    url: 'https://gemini.google.com',
    selectors: {
      textarea: '.ql-editor, div[contenteditable="true"][role="textbox"], div[role="textbox"]',
      history: 'user-query, model-response, .user-query, .model-response',
    },
  },
  {
    id: 'claude',
    name: 'Claude',
    kind: 'ai',
    hosts: ['claude.ai'],
    matches: ['https://claude.ai/*'],
    url: 'https://claude.ai',
    selectors: {
      textarea: 'div[contenteditable="true"], fieldset div[contenteditable="true"]',
      history: '.font-user-message, .font-claude-message',
    },
  },
  {
    id: 'linkedin',
    name: 'LinkedIn',
    kind: 'other',
    hosts: ['linkedin.com'],
    matches: ['https://*.linkedin.com/*'],
    selectors: {
      textarea:
        '.msg-form__contenteditable, [contenteditable="true"], [contenteditable="plaintext-only"], [role="textbox"], .msg-form__textarea, textarea',
      history: '.msg-s-event-listitem__body, .msg-s-message-group-listitem__message-container',
    },
  },
];

export const GENERIC_PLATFORM: PlatformDef = {
  id: 'generic',
  name: 'Website',
  kind: 'other',
  hosts: [],
  matches: [],
  selectors: {
    textarea:
      'textarea, input[type="text"], div[contenteditable="true"], div[contenteditable="plaintext-only"], *[contenteditable="true"], *[contenteditable="plaintext-only"], div[role="textbox"], [data-artdeco-is-focused]',
    history: '',
  },
};

export const STATIC_MATCHES: readonly string[] = PLATFORMS.flatMap((p) => p.matches);

/** AI chat sites shown in the popup's "Works where you do" row. */
export const AI_PLATFORMS = PLATFORMS.filter((p) => p.kind === 'ai');

function hostMatches(hostname: string, host: string): boolean {
  return hostname === host || hostname.endsWith(`.${host}`);
}

/** The content script only runs where MetaPrompt is enabled, so unknown hosts are custom sites. */
export function detectPlatform(hostname: string): PlatformDef {
  const host = hostname.toLowerCase();
  return PLATFORMS.find((p) => p.hosts.some((h) => hostMatches(host, h))) ?? GENERIC_PLATFORM;
}

/** Match patterns for a user-enabled custom site (the domain and its subdomains). */
export function customSiteMatches(domain: string): string[] {
  return [`https://*.${domain}/*`, `http://*.${domain}/*`];
}

export const CUSTOM_SITES_SCRIPT_ID = 'metaprompt-custom-sites';
