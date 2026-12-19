// Only handle navigation to the editor. Media and editing require the local service.
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.mode === 'navigate' && url.origin === self.location.origin && url.pathname === '/') {
    event.respondWith(fetch(event.request).catch(() => new Response(
      '<!doctype html><title>Clip Studio offline</title><h1>Clip Studio is offline</h1><p>Start the local service and reload to edit video.</p>',
      {headers: {'Content-Type': 'text/html; charset=utf-8'}}
    )));
  }
});
