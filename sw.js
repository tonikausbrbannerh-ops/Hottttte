const scope = self.registration.scope;
const cachePrefix = `hotteai-shell:${scope}:`;
const cacheName = `${cachePrefix}3.1.5`;
const shell = ['./', './index.html', './manifest.webmanifest', './icon.png']
  .map(path => new URL(path, scope).href);

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll(shell.map(url => new Request(url, {cache: 'reload'})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith(cachePrefix) && name !== cacheName) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  url.search = '';
  if (request.method !== 'GET' || !shell.includes(url.href)) return;

  event.respondWith((async () => {
    let response;
    try {
      response = await fetch(request, {cache: 'no-cache'});
      if (response.status < 500) return response;
    } catch {
      // The installed app shell can still open without a network connection.
    }
    const cache = await caches.open(cacheName);
    return await cache.match(url.href) || response || Response.error();
  })());
});
