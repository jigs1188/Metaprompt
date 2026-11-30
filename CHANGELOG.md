# Changelog

## 3.0.0

A provider-agnostic rewrite with a new design. Local optimization stays the default and works offline.

### Added

- **AI providers:** Google Gemini, OpenRouter, NVIDIA NIM, Anthropic Claude, and custom OpenAI-, Anthropic- or Gemini-compatible endpoints (including Ollama, LM Studio and self-hosted NIM), each with its own key.
- **Live model discovery** with pagination and caching, manual model IDs when discovery is unsupported, and a **Test model** check. Discovered, manual, tested and failed models are labelled separately.
- **Review panel:** see and edit the result before it touches your text, switch technique or tone per run, regenerate, copy, and **Undo** after replacing.
- **Local engine for every technique and tone.** All six prompt techniques produce their own structure offline; Grammar Fix, Professional and Casual work offline for spelling, shorthand, capitalization and punctuation.
- **Smarter Auto:** picks a technique from the prompt's intent (for example Chain of Thought for debugging, ReAct for research, Few-Shot for format-specific output).
- **Settings page** in a tab, session-only key storage, default action per site type, light and dark themes.
- **New design** based on the MetaPrompt Figma toolkit: rose palette (#CB7087, #EDBECA, #FFD6DC, #FFF1E4), Instrument Serif, Manrope and JetBrains Mono (bundled), Remix Icon, new toolbar icons.

### Changed

- Optimize and Refine are separate operations. AI chat sites default to Optimize and other sites to Refine; both can be changed per run and in Settings.
- Provider errors are shown with **Retry** and **Use local engine**. MetaPrompt no longer falls back to templates or switches models silently.
- The extension is now built from TypeScript with esbuild. Load `dist/firefox` or `dist/chrome`, not the repository root.

### Security and privacy

- API keys moved from `storage.sync` to local-only (or session-only) storage, are sent only in headers (no more `?key=` in URLs), and never reach content scripts.
- Settings and key operations are accepted only from the extension's own pages.
- One-time consent per provider before text is sent; Firefox data-collection consent declared.
- Chat history is opt-in per request and off by default (2.x sent it automatically whenever a key was set).
- Custom endpoints and headers are validated; redirects are refused.
- The content script no longer runs on every website: it runs on ChatGPT, Gemini, Claude, LinkedIn and the sites you add.
- Removed the `alarms` and `activeTab` permissions, the service-worker keep-alive loop, an unused device-fingerprint script, and the remote Google Fonts request in the popup.

### Breaking changes

- **Firefox 140+** is required (Chrome 116+).
- **Gemini key and other devices:** the key is removed from browser sync during the upgrade, so other synced devices need the key again.
- **"Auto (Best available)" model** is gone: choose a model once in Settings. The hardcoded fallback list had become outdated: most of its models were retired by Google or about to be.
- **Review before replacing** is on by default. Turn it off in Settings to apply results immediately (Undo is still offered).
- The Gemini request no longer sends `BLOCK_NONE` safety overrides; Gemini 2.5 and later default to no blocking, so behaviour is unchanged on current models.
- The in-page `test.html` page was removed; the test suite replaces it.

## 2.0.0

- Firefox support, live Gemini model discovery, and the Response Refiner.
