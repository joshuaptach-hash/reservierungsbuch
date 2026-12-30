// Baut die Web-Dateien nach public/ und den Server nach supabase/functions/api/index.js
import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

rmSync('public', { recursive: true, force: true });
mkdirSync('public', { recursive: true });
for (const f of ['index.html', 'app.html', 'guest.html', 'manifest.webmanifest', 'sw.js', 'icon-192.png', 'icon-512.png']) cpSync('web/' + f, 'public/' + f);
// Die Gästeseite ruft den Server direkt bei Supabase auf
const { SUPABASE } = await import('../shared/site.js');
writeFileSync('public/guest.html', readFileSync('public/guest.html', 'utf8').replace('__SUPABASE_URL__', SUPABASE.url));
await build({ entryPoints: ['web/app.js'], bundle: true, format: 'esm', target: 'es2020', minify: true, outfile: 'public/app.js', legalComments: 'none' });
// Versionsnummer an die Programmdatei hängen, damit kein Browser eine alte Fassung aus dem Zwischenspeicher nimmt
const ver = createHash('sha256').update(readFileSync('public/app.js')).digest('hex').slice(0, 10);
writeFileSync('public/app.html', readFileSync('public/app.html', 'utf8').replace('src="/app.js"', `src="/app.js?v=${ver}"`));
// Server: eine einzige Datei für die Supabase Edge Function
await build({ entryPoints: ['server/api.js'], bundle: true, platform: 'neutral', target: 'es2022', format: 'esm', external: ['npm:*', 'jsr:*', 'node:*'], outfile: 'supabase/functions/api/index.js', legalComments: 'none' });
console.log('Build fertig.');
