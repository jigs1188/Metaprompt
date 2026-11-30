# Building MetaPrompt from source

These steps reproduce the packages submitted to Firefox Add-ons (AMO) and used for Chrome.

## Environment

- Any OS (tested on Windows 11 and Linux). AMO's default reviewer environment (Ubuntu 24.04, Node 24, npm 11) works.
- Node.js 22.12 or later (24 recommended), npm 10 or later.

All build tools are open source and installed from `package-lock.json`: TypeScript, esbuild, Vitest, web-ext, archiver. Fonts (Fontsource) and icons (Remix Icon) come from npm packages too. No network access is needed during the build beyond `npm ci`.

## Steps

```bash
npm ci
npm run build
```

Output:

- `dist/firefox/` and `dist/metaprompt-firefox.zip` — the Firefox package
- `dist/chrome/` and `dist/metaprompt-chrome.zip` — the Chromium package

The bundles are produced by `scripts/build.mjs` with esbuild. They are **not minified** and keep their structure, so `dist/firefox/background.js`, `content.js` and `popup.js` can be read directly and compared with `apps/browser-extension/src`.

## Verify

```bash
npm test             # all tests run offline with mocked provider APIs
npm run lint:firefox # Mozilla's add-on linter
```

## Source layout

- `packages/core/src` — prompt techniques, local engine and validation (no browser APIs)
- `packages/providers/src` — provider adapters (Gemini, OpenAI-compatible, Anthropic)
- `apps/browser-extension/src` — background, content script and popup sources
- `apps/browser-extension/manifest.json` — base manifest; `scripts/build.mjs` adds the per-browser background entry, the static content-script matches and the Firefox `browser_specific_settings`

Generated files committed to the repository:

- `apps/browser-extension/src/shared/icons.generated.ts` — from `npm run gen:icons` (Remix Icon paths)
- `apps/browser-extension/icons/*.png` — from `npm run gen:brand-icons` (downloads Instrument Serif from the official google/fonts repository)

## Notes for reviewers

- MetaPrompt does not load or execute remote code. All network requests go to the AI provider endpoint the user configured, using the user's own key.
- The local engine works without any account or key. To review provider mode, a free Google AI Studio or OpenRouter key is enough.
