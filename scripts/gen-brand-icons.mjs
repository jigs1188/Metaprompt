// Renders the MetaPrompt brand mark (italic serif "m" on a rose tile) to the
// toolbar/store PNGs in apps/browser-extension/icons. Run once after a design
// change: node scripts/gen-brand-icons.mjs
//
// Font: Instrument Serif Italic (SIL OFL 1.1), downloaded from the official
// google/fonts repository into node_modules/.cache (not committed).
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = join(ROOT, 'node_modules', '.cache', 'metaprompt-fonts');
const FONT_URL = 'https://raw.githubusercontent.com/google/fonts/main/ofl/instrumentserif/InstrumentSerif-Italic.ttf';
const FONT_PATH = join(CACHE, 'InstrumentSerif-Italic.ttf');
const OUT = join(ROOT, 'apps', 'browser-extension', 'icons');

const ROSE = '#CB7087';
const CREAM = '#FFF1E4';

async function ensureFont() {
  if (existsSync(FONT_PATH)) return;
  mkdirSync(CACHE, { recursive: true });
  const response = await fetch(FONT_URL);
  if (!response.ok) throw new Error(`Font download failed: HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  // TrueType files start with 0x00010000 or "true".
  const magic = bytes.subarray(0, 4).toString('hex');
  if (magic !== '00010000' && magic !== '74727565') throw new Error('Downloaded file is not a TrueType font');
  writeFileSync(FONT_PATH, bytes);
}

function svg(size) {
  // Small sizes get a slightly larger glyph and smaller corner radius for legibility.
  const small = size <= 32;
  const radius = small ? 22 : 26;
  const fontSize = small ? 150 : 138;
  const baseline = small ? 104 : 100;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">
  <rect x="2" y="2" width="124" height="124" rx="${radius}" fill="${ROSE}"/>
  <text x="61" y="${baseline}" text-anchor="middle" font-family="Instrument Serif" font-style="italic" font-size="${fontSize}" fill="${CREAM}">m</text>
</svg>`;
}

await ensureFont();
mkdirSync(OUT, { recursive: true });
for (const size of [16, 32, 48, 128]) {
  const resvg = new Resvg(svg(size), {
    fitTo: { mode: 'width', value: size },
    font: { fontFiles: [FONT_PATH], loadSystemFonts: false, defaultFontFamily: 'Instrument Serif' },
  });
  const png = resvg.render().asPng();
  writeFileSync(join(OUT, `icon${size}.png`), png);
  console.log(`icon${size}.png  ${png.length} bytes`);
}
writeFileSync(join(OUT, 'icon.svg'), svg(128).replace(/<text[^>]*>m<\/text>/, `<text x="61" y="100" text-anchor="middle" font-family="'Instrument Serif', Georgia, serif" font-style="italic" font-size="138" fill="${CREAM}">m</text>`));
console.log('icon.svg written');
