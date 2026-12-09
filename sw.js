const scope = self.registration.scope;
const cachePrefix = `hotteai-shell:${scope}:`;
const cacheName = `${cachePrefix}4.0.1`;
const shell = [
  './', './index.html', './manifest.webmanifest', './icon.png',
  './math.js', './local-model.js', './local-model-worker.js',
  './hotteai.css', './hotteai-hero.webp', './speech.js', './dev-ui.js', './dev-ui.css'
]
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
    const cache = await caches.open(cacheName);
    // Keep HTML and its modules on the installed release until the next shell is ready.
    return await cache.match(url.href) || fetch(request);
  })());
});
