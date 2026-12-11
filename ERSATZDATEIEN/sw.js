const scope = self.registration.scope;
const cachePrefix = `hotteai-shell:${scope}:`;
const stagedPrefix = `${cachePrefix}release:`;
const release = '5.0.0';
const shellRevision = 'intelligence-5-0-0';
const cacheName = `${stagedPrefix}${release}:${shellRevision}`;
const speechSamples = ['./speech-samples/thorsten.mp3', './speech-samples/mls.mp3']
  .map(path => new URL(path, scope).href);
const shell = [
  './', './index.html', './manifest.webmanifest', './icon.png',
  './math.js', './version.js', './local-model.js', './local-model-worker.js',
  './hotteai.css', './hotteai-hero.webp', './speech.js', './dev-ui.js', './dev-ui.css',
  './neural-speech.js', './neural-speech-worker.js', './project-archive.js', './local-project.js',
  './local-agent.js', './local-agent-panel.js', './attachments.js', './document-readers.js',
  './voice-conversation.js', './voice-conversation.css', './voice-capture-worklet.js', './voice-profile-store.js'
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

async function prepareShell() {
  const previous = await caches.keys();
  if (self.registration.active && previous.includes(cacheName)) throw Error('Eine geänderte App benötigt einen neuen Build-Stand.');
  const replies = await Promise.all(shell.map(async url => {
    const revision = new URL(url);
    revision.searchParams.set('hotteai-release', release);
    revision.searchParams.set('hotteai-build', shellRevision);
    const response = await fetch(revision, {cache: 'reload', redirect: 'error'});
    if (!response.ok) throw Error(`Die App-Datei fehlt: ${new URL(url).pathname}`);
    if (new URL(url).pathname.endsWith('.js') && response.headers.get('Content-Type')?.includes('text/html')) {
      throw Error('Für ein App-Modul wurde HTML geliefert.');
    }
    const body = await response.arrayBuffer();
    const headers = new Headers(response.headers);
    headers.delete('Content-Encoding');
    headers.set('Content-Length', String(body.byteLength));
    return new Response(body, {status: response.status, headers});
  }));
  const marker = `<meta name="hotteai-version" content="${release}">`;
  const buildMarker = `<meta name="hotteai-build" content="${shellRevision}">`;
  const entryPages = await Promise.all(replies.slice(0, 2).map(response => response.clone().text()));
  const versionSource = await replies[shell.indexOf(new URL('./math.js', scope).href)].clone().text();
  if (versionSource.match(/\bVERSION\s*=\s*['"]([^'"]+)['"]/u)?.[1] !== release ||
      !entryPages.every(page => page.includes(marker) && page.includes(buildMarker))) {
    throw Error('App-Dateien gehören zu verschiedenen Build-Ständen.');
  }
  const cache = await caches.open(cacheName);
  try {
    for (const [index, url] of shell.entries()) await cache.put(url, replies[index]);
  } catch (error) {
    await caches.delete(cacheName);
    throw error;
  }
  // Older shells have no update controls. They can reload the migrated shell after activation.
  const legacyCache = previous.some(name => name.startsWith(cachePrefix) && !name.startsWith(stagedPrefix));
  if (legacyCache && !previous.some(name => name.startsWith(stagedPrefix))) await self.skipWaiting();
}

self.addEventListener('install', event => event.waitUntil(prepareShell()));
self.addEventListener('message', event => {
  if (event.data?.type === 'HOTTEAI_ACTIVATE_UPDATE' && event.source?.url?.startsWith(scope)) {
    event.waitUntil(self.skipWaiting());
  }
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
