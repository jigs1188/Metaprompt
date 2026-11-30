# MetaPrompt — AI Prompt Engineer & Optimizer

> **Your words. Reframed.** Turn rough ideas into great prompts and polish your messages, right where you type. Works offline with built-in templates, or with your own AI provider key. Free, open source, no sign-up.

[![Firefox Add-on](https://img.shields.io/badge/Firefox-Add--on-CB7087.svg)](https://addons.mozilla.org/en-US/firefox/addon/metaprompt-ai-prompt-engineer/)
[![License: MIT](https://img.shields.io/badge/License-MIT-EDBECA.svg)](LICENSE)
[![Manifest V3](https://img.shields.io/badge/Manifest-V3-FFD6DC.svg)](https://developer.chrome.com/docs/extensions/develop/migrate)

MetaPrompt adds a small sparkle button to ChatGPT, Gemini, Claude, LinkedIn and any other site you enable. Type a rough idea, press **Alt + Shift + P**, review the improved version, and replace your text with one click. Nothing changes until you say so.

<p>
  <img src="docs/screenshots/popup-optimize.png" alt="MetaPrompt popup, Optimize tab" width="260">
  <img src="docs/screenshots/popup-refiner.png" alt="MetaPrompt popup, Refiner tab" width="260">
  <img src="docs/screenshots/popup-settings-provider.png" alt="MetaPrompt popup, Settings tab with an AI provider" width="260">
</p>
<p><img src="docs/screenshots/in-page-panel.png" alt="MetaPrompt review panel on a chat page" width="800"></p>

---

## What it does

| | Optimize | Refine |
|---|---|---|
| **For** | Prompts you send to an AI | Messages you send to people |
| **Where by default** | ChatGPT, Gemini, Claude | LinkedIn and the sites you add |
| **Options** | Auto, Expert Persona, Chain of Thought, Few-Shot, Zero-Shot, ReAct | Grammar Fix, Professional, Casual |

You can switch between Optimize and Refine, and change the technique or tone, right in the panel for each run.

### Two engines, your choice

- **Local templates (default).** Runs entirely in your browser, offline, with no key and no account. Every technique and tone works locally. Local refinement fixes spelling, texting shorthand, capitalization and punctuation; writing a brand-new message from an instruction such as *"tell her she did great"* needs an AI provider.
- **Your own AI provider.** Bring a key for one of these, and MetaPrompt rewrites with a real model:

| Provider | Key from | Notes |
|---|---|---|
| Google Gemini | [Google AI Studio](https://aistudio.google.com/app/apikey) | Free tier available. On the free tier Google may use prompts to improve its products. |
| OpenRouter | [openrouter.ai/keys](https://openrouter.ai/keys) | Hundreds of models; free models are marked. Free models may log prompts depending on your OpenRouter privacy settings. |
| NVIDIA NIM | [build.nvidia.com](https://build.nvidia.com/) | NVIDIA API Catalog. Self-hosted NIM works as a custom endpoint. |
| Anthropic Claude | [Claude Console](https://platform.claude.com/docs/en/manage-claude/authentication) | Needs a Console API key. A Claude.ai or Claude Code subscription does **not** include an API key. |
| Custom endpoint | Your server | Any OpenAI-compatible, Anthropic-compatible or Gemini-compatible API, including Ollama, LM Studio, vLLM and gateways. |

**Models are discovered live** from each provider, so new models show up without an extension update. MetaPrompt keeps "discovered" separate from "tested": **Test model** sends a tiny request to confirm a model really works with your key. If an endpoint cannot list models, enter the model ID manually.

If a provider fails (bad key, rate limit, outage), MetaPrompt tells you what happened and offers **Retry** or **Use local engine**. It never switches providers or models behind your back.

---

## Install

### Firefox

**[Install MetaPrompt from Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/metaprompt-ai-prompt-engineer/)** (Firefox 140 or later).

### Chrome, Edge, Brave, Opera

1. Download `metaprompt-chrome.zip` from the [Releases page](https://github.com/jigs1188/Metaprompt/releases) when a release is published, or build it yourself (see [Development](#development)).
2. Unzip it.
3. Open `chrome://extensions` (Edge: `edge://extensions`, Brave: `brave://extensions`, Opera: `opera://extensions`).
4. Turn on **Developer mode** and click **Load unpacked**.
5. Select the unzipped folder (the one that contains `manifest.json`).

Chrome 116 or later is required.

### Safari (macOS)

Build the Chrome version, then convert it with Xcode:

```bash
xcrun safari-web-extension-converter dist/chrome --project-location ~/Desktop
```

Run the generated project in Xcode and enable MetaPrompt in Safari → Settings → Extensions.

---

## How to use

1. Open ChatGPT, Gemini, Claude, LinkedIn, or a site you enabled.
2. Type your idea in the message box. To improve only part of it, select that part.
3. Click the **sparkle** in the bottom-right corner, or press **Alt + Shift + P**.
4. Review the result. You can edit it, switch the technique or tone, or regenerate.
5. Click **Replace in input** (or **Replace selection**). Changed your mind? Click **Undo**.

### Add your own sites

Popup → **Refiner** → **Custom external sites** → type a domain such as `mail.google.com` → **Add**. MetaPrompt starts working there right away, including in tabs that are already open.

### Connect an AI provider

Popup → **Settings** → **AI provider** → choose a provider → paste your key → **Save & use**. Then pick a model from the list (use **Free** to filter OpenRouter's free models) and, optionally, **Test model**. The first time you send text to a provider, MetaPrompt asks you to confirm where your text goes.

For **Ollama** or **LM Studio**, choose **Custom**, set the base URL (for example `http://localhost:11434/v1`), and tick **Local or private network**. Your local server must allow browser-extension origins: Ollama needs `OLLAMA_ORIGINS=chrome-extension://*,moz-extension://*`, and LM Studio needs **Enable CORS**. Firefox upgrades plain `http://` requests to `https://` for addresses other than `localhost`, so use `localhost` or https for servers on your network.

### Prompt techniques

| Technique | Best for | What it adds |
|---|---|---|
| **Auto** | Anything | Detects what the prompt is for and picks a technique |
| **Expert Persona** | Domain tasks | The right expert role, requirements and output format |
| **Chain of Thought** | Debugging, maths, logic | Numbered reasoning steps before the answer |
| **Few-Shot** | Format-specific output | Worked examples before the task |
| **Zero-Shot** | Quick, direct tasks | Role, Task, Constraints, Output Format |
| **ReAct** | Research, multi-step work | A Thought → Action → Observation loop |

---

## Privacy and security

- **Local by default.** In local mode nothing leaves your browser.
- **You choose where text goes.** With a provider, your text is sent only to that provider, only when you run MetaPrompt, and only after you confirm the first time. Firefox 140+ also asks for its built-in data-sharing permission.
- **Keys stay on your device.** Keys are stored in local extension storage (never synced), or only for the current browser session if you turn off **Remember API keys**. They are sent in request headers, never in URLs, and never given to the scripts that run on web pages.
- **No chat history by default.** You can opt in to send the last few chat messages as context, per request.
- **No accounts, analytics or tracking.** Fonts and icons are bundled; the extension makes no third-party requests of its own.

Details, including remaining limitations: [docs/SECURITY.md](docs/SECURITY.md).

---

## Upgrading from 2.x

Your settings move over automatically. A few things change; see [CHANGELOG.md](CHANGELOG.md) for the full list.

- Your Gemini key moves to local-only storage and is removed from browser sync. Other devices that synced it need the key again.
- If you used **Auto** model selection, pick a Gemini model once in Settings. MetaPrompt no longer cycles through a hidden list of models.
- MetaPrompt now shows the result for review before replacing your text. Turn off **Review before replacing** in Settings for the old one-click behaviour, with Undo.
- Firefox 140 or later is required.

---

## Development

Requirements: Node.js 22.12+ (24 recommended) and npm.

```bash
npm ci
npm run build        # dist/firefox, dist/chrome and their zips
npm test             # unit and integration tests (no API keys needed)
npm run typecheck
npm run lint:firefox # Mozilla's add-on linter on dist/firefox
npm run check        # all of the above
npm run preview      # popup + in-page panel preview at http://127.0.0.1:4319
```

Load `dist/firefox` in Firefox via `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on…** → `manifest.json`, or `dist/chrome` via **Load unpacked**. Reproducible build notes for store reviewers are in [docs/BUILDING.md](docs/BUILDING.md).

### Project structure

```
packages/core/          @metaprompt/core: techniques, local engine, instructions, contracts, validation
packages/providers/     @metaprompt/providers: Gemini, OpenAI-compatible and Anthropic adapters
apps/browser-extension/
  src/background/       storage, migration, provider routing, consent, message router
  src/content/          sparkle button, review panel, text-field handling
  src/ui/               popup and options page, design tokens
  src/shared/           messages, platforms, icons, DOM helpers
  test/                 background, content (DOM) and popup integration tests
scripts/                build, preview, icon generators
```

The core package has no browser or vendor dependencies, so it can be reused by future IDE integrations.

---

## Troubleshooting

- **The sparkle doesn't appear.** Make sure you're on a supported or enabled site, then reload the page. After updating the extension, reload tabs that were already open.
- **"Choose a model first".** Open Settings and pick a model for your provider.
- **"API key rejected".** Re-copy the whole key from the provider's console and save it again in Settings. Use **Test** to check it.
- **"Rate limit reached".** Wait and retry, pick another model, or use the local engine.
- **A local server doesn't respond.** Check the base URL, the **Local or private network** option, and your server's CORS / allowed-origins setting.
- **"The text box changed".** MetaPrompt won't overwrite text you edited after starting. The result is copied to your clipboard so you can paste it.

---

## Contributing

Pull requests are welcome, especially for new site integrations, better local templates and translations. Please run `npm run check` before opening a PR.

## License and credits

MIT — see [LICENSE](LICENSE).

Bundled fonts: Instrument Serif, Manrope and JetBrains Mono (SIL Open Font License 1.1). Icons: [Remix Icon](https://remixicon.com) (Apache License 2.0).
