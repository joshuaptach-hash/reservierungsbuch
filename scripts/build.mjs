// Baut die Web-Dateien nach public/ und den Server nach functions/index.js
import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

rmSync('public', { recursive: true, force: true });
mkdirSync('public', { recursive: true });
for (const f of ['index.html', 'app.html', 'guest.html', 'manifest.webmanifest', 'sw.js', 'icon-192.png', 'icon-512.png']) cpSync('web/' + f, 'public/' + f);
await build({ entryPoints: ['web/app.js'], bundle: true, format: 'esm', target: 'es2020', minify: true, outfile: 'public/app.js', legalComments: 'none' });
// Versionsnummer an die Programmdatei hängen, damit kein Browser eine alte Fassung aus dem Zwischenspeicher nimmt
const ver = createHash('sha256').update(readFileSync('public/app.js')).digest('hex').slice(0, 10);
writeFileSync('public/app.html', readFileSync('public/app.html', 'utf8').replace('src="/app.js"', `src="/app.js?v=${ver}"`));
await build({ entryPoints: ['functions/src/index.js'], bundle: true, platform: 'node', target: 'node22', format: 'cjs', packages: 'external', outfile: 'functions/index.js' });
console.log('Build fertig.');
