# Changelog

## 3.0.0

A provider-agnostic rewrite with a new design. Local optimization stays the default and works offline.

### Added

- **AI providers:** Google Gemini, OpenRouter, NVIDIA NIM, Anthropic Claude, and custom OpenAI-, Anthropic- or Gemini-compatible endpoints (including Ollama, LM Studio and self-hosted NIM), each with its own key.
- **Live model discovery** with pagination and caching, manual model IDs when discovery is unsupported, and a **Test model** check. Discovered, manual, tested and failed models are labelled separately.
- **Undo** after every replacement, and a notice saying which engine produced the text.
- **Optional review panel** (Settings → More options): see and edit the result before it replaces your text, switch technique or tone per run, regenerate or copy.
- **Local engine for every technique and tone.** All six prompt techniques produce their own structure offline; Grammar Fix, Professional and Casual work offline for spelling, shorthand, capitalization and punctuation.
- **Smarter Auto:** picks a technique from the prompt's intent (for example Chain of Thought for debugging, ReAct for research, Few-Shot for format-specific output).
- **Two popup tabs:** **Prompts & Refine** shows the six prompt techniques and the three refiner tones together; click one and it applies on every site, as in 2.x. **Settings** holds providers, models, your sites and more options, inside the popup. Session-only key storage, light and dark themes.
- **Progress notice** while the AI works, for example *Optimizing with Google Gemini…*.
- **New design**: a calmer, branded popup in navy, deep blue, teal and stone (#0F3057, #00587A, #008891, #E7E7DE), Instrument Serif, Manrope and JetBrains Mono (bundled), Remix Icon plus provider logos, and new toolbar icons.

### Changed

- Optimize and Refine are separate operations. As in 2.x, the technique or tone selected in the popup applies on AI chat sites and every other site alike. The optional review panel can switch it for a single run.
- The sparkle no longer shows a hover label; the shortcut is listed in the popup.
- Text is placed directly in rich message boxes again, including Instagram, WhatsApp Web and Facebook (Lexical), ChatGPT and Claude (ProseMirror) and Gemini (Quill). MetaPrompt works on the whole box, keeps paragraphs, waits for editors that update a moment later, and Undo uses the editor's own history. The "copied, press Ctrl+V" notice appears only if a box refuses the text.
- When a provider fails, MetaPrompt still replaces your text using the local template, as 2.x did, but the notice now names the reason and links to Settings. It never switches providers or models behind your back.
- The extension is now built from TypeScript with esbuild. Load `dist/firefox` or `dist/chrome`, not the repository root.

### Security and privacy

- API keys moved from `storage.sync` to local-only (or session-only) storage, are sent only in headers (no more `?key=` in URLs), and never reach content scripts.
- Settings and key operations are accepted only from the extension's own pages.
- Every result names the engine that produced it; Firefox data-collection consent declared.
- Chat history is opt-in per request and off by default (2.x sent it automatically whenever a key was set).
- Custom endpoints and headers are validated; redirects are refused.
- The content script no longer runs on every website: it runs on ChatGPT, Gemini, Claude, LinkedIn and the sites you add.
- Removed the `alarms` and `activeTab` permissions, the service-worker keep-alive loop, an unused device-fingerprint script, and the remote Google Fonts request in the popup.

### Breaking changes

- **Firefox 140+** is required (Chrome 116+).
- **Gemini key in sync:** the key is copied to local storage and removed from browser sync 14 days after the upgrade. Browsers still on 2.x after that need the key again.
- **"Auto (Best available)" model** is gone: choose a model once in Settings (until then, the local template is used and the notice says so). The hardcoded fallback list had become outdated: most of its models were retired by Google or about to be.
- The Gemini request no longer sends `BLOCK_NONE` safety overrides; Gemini 2.5 and later default to no blocking, so behaviour is unchanged on current models.
- The in-page `test.html` page was removed; the test suite replaces it.

## 2.0.0

- Firefox support, live Gemini model discovery, and the Response Refiner.
