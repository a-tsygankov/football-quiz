// Quiz Arena service worker. Follows the default update mechanism in
// a-tsygankov/tools skills/pwa-reference/UPDATE.md: precache the release, wait,
// activate only when the page posts SKIP_WAITING.
const VERSION = '0.21.0';
const PREFIX = 'quiz-arena-';
const CACHE = PREFIX + VERSION;
const SHELL = '/quiz/';
const ASSETS = [
  SHELL,
  '/quiz/party',
  '/quiz/quiz.css',
  '/quiz/app/main.js',
  '/quiz/app/pack.js',
  '/quiz/app/scoring.js',
  '/quiz/app/version.js',
  '/quiz/app/protocol.js',
  '/quiz/app/room.js',
  '/quiz/app/shell.js',
  '/quiz/app/party.js',
  '/quiz/quiz.webmanifest',
  '/quiz/quiz-192.png',
  '/quiz/quiz-512.png',
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(ASSETS.map(url => new Request(url, {cache: 'reload'})))));
  // No skipWaiting() here: the page offers a reload.
});

self.addEventListener('message', event => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(n => n.startsWith(PREFIX) && n !== CACHE).map(n => caches.delete(n)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  // The version manifest, pack list, packs and clips always come from the server (local service or cloud).
  if (!ASSETS.includes(url.pathname) && !(request.mode === 'navigate' && (url.pathname === SHELL || url.pathname === '/quiz/party'))) return;
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(async () => (await caches.match(url.pathname, {cacheName: CACHE})) || (await caches.match(SHELL, {cacheName: CACHE})) || offline()));
    return;
  }
  event.respondWith(caches.match(url.pathname, {cacheName: CACHE}).then(hit => hit || fetch(request)));
});

function offline() {
  return new Response(
    '<!doctype html><title>Quiz Arena offline</title><h1>Quiz Arena is offline</h1><p>Check your connection, or start the local service, then reload to play.</p>',
    {headers: {'Content-Type': 'text/html; charset=utf-8'}},
  );
}
