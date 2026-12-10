const scope = self.registration.scope;
const cachePrefix = `hotteai-shell:${scope}:`;
const cacheName = `${cachePrefix}4.3.0-heygen`;
const speechSamples = ['./speech-samples/thorsten.mp3', './speech-samples/mls.mp3']
  .map(path => new URL(path, scope).href);
const shell = [
  './', './index.html', './manifest.webmanifest', './icon.png',
  './math.js', './local-model.js', './local-model-worker.js',
  './hotteai.css', './hotteai-hero.webp', './speech.js', './dev-ui.js', './dev-ui.css',
  './neural-speech.js', './neural-speech-worker.js', './project-archive.js', './local-project.js',
  './local-agent.js', './local-agent-panel.js', './attachments.js', './document-readers.js',
  './voice-conversation.js', './voice-conversation.css', './voice-capture-worklet.js'
].map(path => new URL(path, scope).href).concat(speechSamples);

// Safari probes audio with byte ranges even when the file comes from the offline cache.
async function sampleRange(response, header) {
  const range = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!range || !(range[1] || range[2])) return response;

  const audio = await response.blob();
  const size = audio.size;
  const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
  const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  if (start >= size || start > end) {
    return new Response(null, {
      status: 416,
      headers: {'Accept-Ranges': 'bytes', 'Content-Range': `bytes */${size}`}
    });
  }
  return new Response(audio.slice(start, end + 1), {
    status: 206,
    headers: {
      'Accept-Ranges': 'bytes',
      'Content-Length': String(end - start + 1),
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Content-Type': response.headers.get('Content-Type') || 'audio/mpeg'
    }
  });
}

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
    const stored = await cache.match(url.href);
    if (!stored) return fetch(request);
    const range = request.headers.get('Range');
    return range && speechSamples.includes(url.href) ? sampleRange(stored, range) : stored;
  })());
});
