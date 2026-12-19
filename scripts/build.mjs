// Baut die Web-Dateien nach public/ und den Server nach functions/index.js
import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'node:fs';

rmSync('public', { recursive: true, force: true });
mkdirSync('public', { recursive: true });
for (const f of ['index.html', 'app.html', 'guest.html', 'manifest.webmanifest', 'sw.js', 'icon-192.png', 'icon-512.png']) cpSync('web/' + f, 'public/' + f);
await build({ entryPoints: ['web/app.js'], bundle: true, format: 'esm', target: 'es2020', minify: true, outfile: 'public/app.js', legalComments: 'none' });
await build({ entryPoints: ['functions/src/index.js'], bundle: true, platform: 'node', target: 'node22', format: 'cjs', packages: 'external', outfile: 'functions/index.js' });
console.log('Build fertig.');
