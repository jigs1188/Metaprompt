// Development preview of the popup and in-page panel with an in-memory browser
// API (no extension install needed). Not part of the shipped extension.
//   node scripts/preview.mjs          → build dist/preview and serve it on http://127.0.0.1:4319
//   node scripts/preview.mjs --build  → build only
import { cpSync, createReadStream, existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const APP = join(ROOT, 'apps', 'browser-extension');
const OUT = join(ROOT, 'dist', 'preview');
const require = createRequire(import.meta.url);

rmSync(OUT, { recursive: true, force: true });
mkdirSync(join(OUT, 'fonts'), { recursive: true });
await esbuild.build({
  entryPoints: [join(APP, 'preview', 'preview.ts')],
  outfile: join(OUT, 'preview.js'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['chrome116', 'firefox140'],
  loader: { '.css': 'text' },
  logLevel: 'warning',
});
cpSync(join(APP, 'preview', 'index.html'), join(OUT, 'index.html'));
for (const file of ['popup.css', 'tokens.css', 'fonts.css']) cpSync(join(APP, 'src', 'ui', file), join(OUT, file));
for (const [pkg, file] of [
  ['@fontsource-variable/manrope', 'files/manrope-latin-wght-normal.woff2'],
  ['@fontsource/instrument-serif', 'files/instrument-serif-latin-400-normal.woff2'],
  ['@fontsource/instrument-serif', 'files/instrument-serif-latin-400-italic.woff2'],
  ['@fontsource/jetbrains-mono', 'files/jetbrains-mono-latin-400-normal.woff2'],
  ['@fontsource/jetbrains-mono', 'files/jetbrains-mono-latin-500-normal.woff2'],
]) {
  cpSync(join(dirname(require.resolve(`${pkg}/package.json`)), file), join(OUT, 'fonts', file.split('/').pop()));
}
console.log('Preview built in dist/preview');

if (!process.argv.includes('--build')) {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
  const port = Number(process.env.PORT ?? 4319);
  createServer((req, res) => {
    const path = normalize(decodeURIComponent((req.url ?? '/').split('?')[0])).replace(/^([/\\])+/, '');
    const file = join(OUT, path || 'index.html');
    if (!file.startsWith(OUT) || !existsSync(file) || statSync(file).isDirectory()) {
      res.writeHead(404).end('Not found');
      return;
    }
    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
    createReadStream(file).pipe(res);
  }).listen(port, '127.0.0.1', () => console.log(`Preview at http://127.0.0.1:${port}`));
}
