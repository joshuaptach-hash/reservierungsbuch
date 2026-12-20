// Offline-Start der Admin-App. Die Daten selbst puffert Firestore. Bei neuen Versionen die Nummer hochzählen.
const CACHE = 'rb-app-v3';
const SHELL = ['/app', '/app.js', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n !== CACHE).map(n => caches.delete(n)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || !SHELL.includes(u.pathname)) return; // Gästeseite und Server-Aufrufe nie aus dem Cache
  // Erst Netz (damit Updates ankommen), ohne Netz aus dem Cache
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => { if (r.ok) { const c = r.clone(); caches.open(CACHE).then(x => x.put(u.pathname, c)); } return r; }).catch(() => caches.match(u.pathname)));
});
