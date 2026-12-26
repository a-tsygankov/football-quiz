// Clip Studio editor shell. The editor renders MP4 and MOV files in the browser, so once
// installed it opens and edits even while the local service is stopped. Navigation and the
// shell are network-first; the version check, media and every service API go to the network.
const VERSION = '0.21.0';
const CACHE = 'clip-studio-editor-' + VERSION;
const MODULES = ['media.js', 'mp4.js', 'decode.js', 'gl.js', 'night.js', 'captions.js', 'mux.js', 'zip.js', 'preview.js'];
// "/" for the local service, "/studio/" for the online studio: the shell lives next to this file.
const BASE = new URL('./', self.location.href).pathname;
const SHELL = [
  '', `editor.css?v=${VERSION}`, `editor.js?v=${VERSION}`, `timeline.js?v=${VERSION}`, `answer.js?v=${VERSION}`,
  'editor.webmanifest', 'editor-192.png', 'editor-512.png',
  `browser/media.js?v=${VERSION}`, `browser/preview.js?v=${VERSION}`, ...MODULES.map(name => 'browser/' + name),
].map(path => BASE + path);
const OFFLINE = BASE === '/'
  ? '<!doctype html><title>Clip Studio offline</title><h1>Clip Studio is offline</h1><p>Start the local service and reload to edit video.</p>'
  : '<!doctype html><title>Clip Studio offline</title><h1>Clip Studio is offline</h1><p>Reconnect and reload to edit video.</p>';

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)).catch(() => {}).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('clip-studio-editor-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const request = event.request, url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  const key = url.pathname + url.search;
  const navigation = request.mode === 'navigate' && url.pathname === BASE;
  if (!navigation && !SHELL.includes(key)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const response = await fetch(request);
      if (response.ok) await cache.put(navigation ? BASE : key, response.clone());
      return response;
    } catch {
      return (await cache.match(navigation ? BASE : key)) ||
        new Response(OFFLINE, {status: 503, headers: {'Content-Type': 'text/html; charset=utf-8'}});
    }
  })());
});
