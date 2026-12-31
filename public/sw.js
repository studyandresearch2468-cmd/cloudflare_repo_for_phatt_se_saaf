// Offline support. This caches ONLY this site's own static files so the app opens without a
// connection. It never touches API calls, and your documents are never stored here.
const VERSION = 'pss-2026-12-31-1';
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
      .then((cache) => cache.addAll(FILES.map((f) => new Request(f, { cache: 'reload' }))))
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

// Online: always the newest copy of a file (and keep it for later). Offline, or when the connection is very slow:
// the copy saved earlier. This way a new version shows up on the very next page load, not one visit later.
async function handle(event, req) {
  const cache = await caches.open(VERSION);
  const network = fetch(req).then((res) => {
    if (res.ok && res.type === 'basic') event.waitUntil(cache.put(req, res.clone()));
    return res;
  });
  const slow = new Promise((_, reject) => setTimeout(() => reject(new Error('slow')), 6000));
  try {
    return await Promise.race([network, slow]);
  } catch {
    const hit = (await cache.match(req, { ignoreSearch: true })) || (req.mode === 'navigate' ? await cache.match('index.html') : null);
    if (hit) {
      network.catch(() => {}); // the slow request may still finish and refresh the saved copy
      return hit;
    }
    return network.catch(() => new Response('You are offline and this file was not saved yet.', { status: 503, headers: { 'content-type': 'text/plain' } }));
  }
}
