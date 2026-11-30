# MetaPrompt security and privacy model

This document describes how MetaPrompt 3.0 handles your text and API keys, what it protects against, and the limits that remain.

## Data flows

| Mode | What leaves the browser | Where it goes | When |
|---|---|---|---|
| Local engine | Nothing | — | — |
| AI provider (key saved) | The text you are improving (your selection or the whole field) | The provider endpoint you configured | Only when you click the sparkle or press the shortcut |
| AI provider, chat context on | Plus up to 4 recent chat messages (300 characters each) | The same provider | Only if you turned on **Send recent chat as context** |
| Settings: Test / Refresh / Test model | A model-list request, a key check, or the fixed text "Reply with the single word: OK" | The selected provider | Only when you click those buttons |

MetaPrompt has no server, account system, analytics or telemetry. Fonts and icons are bundled, so the popup and panel make no third-party requests.

## API keys

- Stored in `storage.local` (never `storage.sync`), or in `storage.session` when **Remember API keys** is off. Upgrading from 2.x copies the Gemini key out of `storage.sync`; the synced copy is deleted 14 days later so other synced browsers can upgrade first.
- Read only by the background script. Content scripts never receive keys: they get a non-secret summary (provider name, host, model). Extension pages receive only a masked hint such as `••••3456`.
- Sent only in request headers (`x-goog-api-key`, `Authorization: Bearer`, `x-api-key` or `api-key`), never in URLs. 2.x sent the Gemini key as a `?key=` query parameter.
- Removed from any error text shown in the UI (exact-match and common key patterns).
- Requests use `credentials: 'omit'`, `referrerPolicy: 'no-referrer'` and `redirect: 'manual'`. Redirects are refused, so a key cannot follow a redirect to another host.

## Message boundary

The background script treats content scripts as less trusted, following Chrome's and Mozilla's guidance:

- Settings, provider, key, model and site operations (`ui/*`) are accepted only from the extension's own pages (`sender.url` under the extension origin) and from this extension's ID.
- Content scripts (`content/*`) can only run an operation, read non-secret context, cancel, open settings and load fonts.
- All message fields are type- and size-checked.

## In-page UI

- The sparkle and panel live in a **closed** shadow root, so page scripts cannot read or reach into them.
- Clicks and key presses that a page synthesizes (`isTrusted === false`) are ignored.
- The page's text changes only after you click the sparkle or press the shortcut (or, with **Review before replacing** on, after you click **Replace**). **Undo** restores the original. If the field changed while MetaPrompt was working, nothing is overwritten; the result is copied instead. To place text, MetaPrompt uses the browser's insert-text command or a paste event sent only to that text box, and **Undo** sends Ctrl+Z (⌘Z) to that box. It writes to the clipboard only when a box refuses the text, and never reads the clipboard.
- Each result names the engine that produced it (a provider name or the local template).
- The UI is built with `createElement` and text nodes only (no `innerHTML`), which is safe with untrusted text and on pages that enforce Trusted Types.

## Custom endpoints

- Public hosts must use `https://`.
- Loopback and private-network hosts (`localhost`, `127.0.0.0/8`, `10/8`, `172.16/12`, `192.168/16`, `100.64/10`, `fc00::/7`, `.local`, `.lan`, `.internal`, single-label names) require the explicit **Local or private network** option.
- Link-local and reserved addresses, including cloud metadata (`169.254.169.254`, `fe80::/10`, `metadata.google.internal`), are always rejected.
- Credentials, query strings and fragments in the base URL are rejected.
- Changing a custom endpoint to a different host removes its saved key and headers unless you enter new ones, so credentials are never sent to a host they were not saved for.
- Custom headers are validated and cannot set `Authorization`, `x-api-key`, `x-goog-api-key`, `api-key`, cookies, `Host`, `Origin`, `Referer`, `Content-Type`, `anthropic-*` protocol headers, `Sec-*`, `Proxy-*` or `X-Forwarded-*`. They are stored with the secrets. Header values are applied first, so authentication and protocol headers always win.
- Built-in presets (Gemini, OpenRouter, NVIDIA, Anthropic) have fixed endpoints that cannot be edited.

## Permissions

| Permission | Why |
|---|---|
| `storage` | Settings and keys |
| `scripting` | Register the content script for sites you add, and inject it into already-open tabs |
| Host access to all sites | Lets MetaPrompt run on any site you enable without a permission prompt each time, and lets the background reach the provider endpoint you configure. The content script itself is static only on ChatGPT, Gemini, Claude and LinkedIn; other sites get it only after you add them. |

Removed in 3.0: `alarms` (the keep-alive hack), `activeTab` (unused), and the content script that ran on every page.

Firefox (140+): the manifest declares no required data collection and two optional categories, `websiteContent` and `personalCommunications`, because provider mode sends text from web pages (including direct messages) to a service you choose. Until you allow it on the settings page, MetaPrompt uses the local template and the notice explains why.

## Known limitations and residual risks

- **Keys are not encrypted at rest.** Browsers offer no encrypted secret storage to extensions. On Firefox, content scripts can technically read `storage.local`; MetaPrompt's own content script never does, and Chrome's storage is restricted to trusted contexts. Use session-only keys if this matters to you.
- **DNS rebinding.** Validation checks the hostname you type; it cannot see what a public hostname resolves to. Only use custom endpoints you trust.
- **Provider data policies apply.** Free tiers (for example Gemini's free tier and some OpenRouter free models) may log or train on prompts. Each provider's note in Settings links this risk; avoid sending sensitive text there.
- **Local servers must allow extension origins** (Ollama `OLLAMA_ORIGINS`, LM Studio CORS), and Firefox upgrades plain `http://` to `https://` for non-loopback addresses.
- **Broad host access is retained** so that custom sites keep working exactly as in 2.x. A future version could switch to per-site optional permissions.

## Reporting a vulnerability

Please open a private security advisory on the GitHub repository rather than a public issue.
