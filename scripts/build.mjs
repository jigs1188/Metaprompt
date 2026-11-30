// Builds the MetaPrompt extension for Firefox and Chromium browsers.
//   node scripts/build.mjs            → dist/firefox, dist/chrome and their zips
//   node scripts/build.mjs --no-zip   → skip the zip files
//
// Output is bundled but NOT minified, so store reviewers (AMO) can read it.
import { cpSync, createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import archiver from 'archiver';
import * as esbuild from 'esbuild';
import { STATIC_MATCHES } from '../apps/browser-extension/src/shared/platforms.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const APP = join(ROOT, 'apps', 'browser-extension');
const SRC = join(APP, 'src');
const DIST = join(ROOT, 'dist');
const require = createRequire(import.meta.url);

/** The ID AMO signed for the published add-on. Changing it would cut existing users off from updates. */
export const FIREFOX_ADDON_ID = 'metaprompt@yourdomain.com';
const FIREFOX_MIN_VERSION = '140.0';
const FIREFOX_ANDROID_MIN_VERSION = '142.0';
const CHROME_MIN_VERSION = '116';
/** Must match DATA_COLLECTION_CATEGORIES in src/shared/state.ts (checked by tests). */
export const FIREFOX_OPTIONAL_DATA = ['websiteContent', 'personalCommunications'];

const TARGETS = {
  firefox: { esTarget: ['firefox140'] },
  chrome: { esTarget: ['chrome116'] },
};

const ENTRY_POINTS = {
  background: join(SRC, 'background', 'index.ts'),
  content: join(SRC, 'content', 'index.ts'),
  popup: join(SRC, 'ui', 'popup.ts'),
};

const STATIC_FILES = ['ui/popup.html', 'ui/options.html', 'ui/popup.css', 'ui/tokens.css', 'ui/fonts.css'];

const FONTS = [
  ['@fontsource-variable/manrope', 'files/manrope-latin-wght-normal.woff2'],
  ['@fontsource/instrument-serif', 'files/instrument-serif-latin-400-normal.woff2'],
  ['@fontsource/instrument-serif', 'files/instrument-serif-latin-400-italic.woff2'],
  ['@fontsource/jetbrains-mono', 'files/jetbrains-mono-latin-400-normal.woff2'],
  ['@fontsource/jetbrains-mono', 'files/jetbrains-mono-latin-500-normal.woff2'],
];

function packageDir(name) {
  return dirname(require.resolve(`${name}/package.json`));
}

export function manifestFor(browser) {
  const base = JSON.parse(readFileSync(join(APP, 'manifest.json'), 'utf8'));
  const manifest = JSON.parse(JSON.stringify(base).replace('"__STATIC_MATCHES__"', JSON.stringify(STATIC_MATCHES)));
  if (browser === 'firefox') {
    manifest.background = { scripts: ['background.js'] };
    manifest.browser_specific_settings = {
      gecko: {
        id: FIREFOX_ADDON_ID,
        strict_min_version: FIREFOX_MIN_VERSION,
        data_collection_permissions: { required: ['none'], optional: FIREFOX_OPTIONAL_DATA },
      },
      gecko_android: { strict_min_version: FIREFOX_ANDROID_MIN_VERSION },
    };
  } else {
    manifest.background = { service_worker: 'background.js' };
    manifest.minimum_chrome_version = CHROME_MIN_VERSION;
  }
  return manifest;
}

function thirdPartyNotices() {
  const sections = [
    'MetaPrompt bundles the following third-party assets.',
    '',
    'Fonts (SIL Open Font License 1.1): Manrope, Instrument Serif, JetBrains Mono.',
    'Provider logos for NVIDIA, OpenRouter and Anthropic: Simple Icons (CC0 1.0), https://simpleicons.org. The logos are trademarks of their owners.',
    'Font files come from the Fontsource packages; each license text is in fonts/.',
    '',
    `Icons: Remix Icon ${JSON.parse(readFileSync(join(packageDir('remixicon'), 'package.json'), 'utf8')).version} (Apache License 2.0), https://remixicon.com`,
    '',
  ];
  return sections.join('\n');
}

async function bundle(browser, outDir) {
  await esbuild.build({
    entryPoints: ENTRY_POINTS,
    outdir: outDir,
    entryNames: '[name]',
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: TARGETS[browser].esTarget,
    minify: false,
    sourcemap: false,
    legalComments: 'inline',
    charset: 'utf8',
    loader: { '.css': 'text' },
    logLevel: 'warning',
  });
}

function copyStatic(outDir) {
  for (const file of STATIC_FILES) cpSync(join(SRC, file), join(outDir, file.split('/').pop()));
  mkdirSync(join(outDir, 'icons'), { recursive: true });
  for (const size of [16, 32, 48, 128]) cpSync(join(APP, 'icons', `icon${size}.png`), join(outDir, 'icons', `icon${size}.png`));
  mkdirSync(join(outDir, 'fonts'), { recursive: true });
  const licensed = new Set();
  for (const [pkg, file] of FONTS) {
    const dir = packageDir(pkg);
    cpSync(join(dir, file), join(outDir, 'fonts', file.split('/').pop()));
    if (!licensed.has(pkg) && existsSync(join(dir, 'LICENSE'))) {
      cpSync(join(dir, 'LICENSE'), join(outDir, 'fonts', `LICENSE-${pkg.split('/').pop()}.txt`));
      licensed.add(pkg);
    }
  }
  cpSync(join(ROOT, 'LICENSE'), join(outDir, 'LICENSE'));
  writeFileSync(join(outDir, 'THIRD_PARTY_NOTICES.txt'), thirdPartyNotices());
}

function zip(sourceDir, outPath) {
  return new Promise((resolve, reject) => {
    const output = createWriteStream(outPath);
    const archive = archiver('zip', { zlib: { level: 9 } });
    output.on('close', () => resolve(archive.pointer()));
    archive.on('error', reject);
    archive.pipe(output);
    archive.directory(sourceDir, false);
    void archive.finalize();
  });
}

const REQUIRED_OUTPUT = [
  'manifest.json',
  'background.js',
  'content.js',
  'popup.js',
  'popup.html',
  'options.html',
  'popup.css',
  'tokens.css',
  'fonts.css',
  'icons/icon16.png',
  'icons/icon128.png',
  'fonts/manrope-latin-wght-normal.woff2',
];

async function main() {
  const makeZip = !process.argv.includes('--no-zip');
  rmSync(DIST, { recursive: true, force: true });
  for (const browser of Object.keys(TARGETS)) {
    const outDir = join(DIST, browser);
    mkdirSync(outDir, { recursive: true });
    await bundle(browser, outDir);
    copyStatic(outDir);
    writeFileSync(join(outDir, 'manifest.json'), `${JSON.stringify(manifestFor(browser), null, 2)}\n`);
    const missing = REQUIRED_OUTPUT.filter((file) => !existsSync(join(outDir, file)));
    if (missing.length) throw new Error(`${browser} build is missing: ${missing.join(', ')}`);
    if (makeZip) {
      const bytes = await zip(outDir, join(DIST, `metaprompt-${browser}.zip`));
      console.log(`✓ ${browser}: dist/${browser} and dist/metaprompt-${browser}.zip (${Math.round(bytes / 1024)} KB)`);
    } else {
      console.log(`✓ ${browser}: dist/${browser}`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
