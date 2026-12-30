// Offline support. This caches ONLY this site's own static files so the app opens without a
// connection. It never touches API calls, and your documents are never stored here.
const VERSION = 'pss-2026-12-28-1';
const FILES = [
  './',
  'index.html',
  'styles.css',
  'app.js',
  'js/engine.js',
  'js/store.js',
  'js/proof.js',
  'js/core/text.js',
  'js/core/redact.js',
  'js/core/owner.js',
  'js/core/draft.js',
  'js/core/pdf.js',
  'vendor/pdfkit.standalone.js',
  'manifest.webmanifest',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(VERSION)
      .then((cache) => cache.addAll(FILES))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.pathname.includes('/api/')) return;
  event.respondWith(handle(event, req));
});

// Serve from the cache right away and refresh it in the background (so updates arrive on the next visit).
async function handle(event, req) {
  const cache = await caches.open(VERSION);
  const hit = await cache.match(req, { ignoreSearch: true });
  const refresh = fetch(req)
    .then((res) => {
      if (res.ok && res.type === 'basic') cache.put(req, res.clone());
      return res;
    })
    .catch(() => null);
  if (hit) {
    event.waitUntil(refresh);
    return hit;
  }
  return (await refresh) || new Response('You are offline and this file was not saved yet.', { status: 503, headers: { 'content-type': 'text/plain' } });
}
