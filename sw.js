// Keeps the app itself (not the notes) available with no signal.
//
// IMPORTANT: change VERSION whenever any file below changes, otherwise
// installed copies keep serving the old one.
const VERSION = 'v1';
const CACHE = `callus-${VERSION}`;

const SHELL = [
  './',
  'index.html',
  'styles.css',
  'app.js',
  'backup.js',
  'cards.js',
  'editor.js',
  'library.js',
  'model.js',
  'reading.js',
  'storage.js',
  'store.js',
  'topics.js',
  'ui.js',
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      // 'reload' skips the browser's HTTP cache, so an update is really new.
      .then((cache) => cache.addAll(SHELL.map((url) => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      // Only touch Callus caches: other apps on this github.io share the origin.
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('callus-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  const wanted = request.mode === 'navigate' ? 'index.html' : request;
  event.respondWith(
    caches.open(CACHE)
      .then((cache) => cache.match(wanted, { ignoreSearch: true }))
      .then((cached) => cached || fetch(request)),
  );
});
