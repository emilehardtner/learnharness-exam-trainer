// Builds the plugin into dist/: bundles the frontend (with pdf.js), copies the
// backend, styles, manifest and the pdf.js font/cmap/wasm assets.
import { build } from 'esbuild';
import { cp, mkdir, rm, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const pdfjs = path.join(root, 'node_modules', 'pdfjs-dist');
await rm(dist, { recursive: true, force: true });
await mkdir(path.join(dist, 'assets'), { recursive: true });
await build({ entryPoints: [path.join(root, 'src', 'main.js')], bundle: true, format: 'esm', target: 'chrome120', minify: true, legalComments: 'external', outfile: path.join(dist, 'main.js') });
await build({ entryPoints: [path.join(root, 'src', 'backend.cjs')], bundle: true, platform: 'node', format: 'cjs', target: 'node20', outfile: path.join(dist, 'backend.cjs') });
for (const f of ['styles.css', 'manifest.json']) await copyFile(path.join(root, 'src', f), path.join(dist, f));
for (const f of ['LICENSE', 'THIRD-PARTY.md']) await copyFile(path.join(root, f), path.join(dist, f));
for (const d of ['standard_fonts', 'cmaps', 'wasm']) await cp(path.join(pdfjs, d), path.join(dist, 'assets', d), { recursive: true });
await copyFile(path.join(pdfjs, 'LICENSE'), path.join(dist, 'assets', 'PDFJS-LICENSE.txt'));
console.log('built', dist);
