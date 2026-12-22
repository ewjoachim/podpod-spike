// Caches the app shell so the page opens in Airplane Mode (offline test).
// Audio is deliberately NOT cached here: the saved copy lives in IndexedDB and
// plays from a blob: URL, which avoids having to answer Safari's byte-range
// requests from a service worker.
const VERSION = 'spike-v1';
const SHELL = ['./', 'index.html', 'app.js', 'manifest.webmanifest', 'icon-180.png', 'icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.includes('/audio/')) return;
  // network first (so updates show up), cache as fallback when offline
  e.respondWith(
    fetch(e.request)
      .then((resp) => { const copy = resp.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); return resp; })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('index.html'))),
  );
});
