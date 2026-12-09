import {
  localModelAssets, localModelBytes, localModelConfig, localModelInfo,
  markLocalModelVerified, verifiedLocalModelCached
} from './local-model.js';

const download = globalThis.fetch.bind(globalThis);
const noNetwork = () => Promise.reject(Error('Eine lokale Modelldatei fehlt. Lade das Modell erneut über die Einstellungen.'));

// Keep the runtime offline even when a cache entry disappears or its loader
// attempts Cache.add(), which otherwise performs its own internal fetch.
globalThis.fetch = (input, options) => {
  const url = new URL(input?.url ?? input, globalThis.location.href);
  return ['data:', 'blob:'].includes(url.protocol) ? download(input, options) : noNetwork();
};
Cache.prototype.add = noNetwork;
Cache.prototype.addAll = noNetwork;

let engine = null;
let busy = false;

function progress(fraction, text) {
  globalThis.postMessage({type: 'progress', progress: fraction, text});
}

async function install() {
  const adapter = await navigator.gpu?.requestAdapter({powerPreference: 'high-performance'});
  if (!adapter) {
    throw Error('WebGPU steht in diesem Browser nicht für den lokalen Modellprozess zur Verfügung.');
  }
  const limits = adapter.limits;
  // Match WebLLM's minimum limits before transferring the model files.
  if (limits.maxBufferSize < 256 * 1024 * 1024
      || limits.maxStorageBufferBindingSize < 128 * 1024 * 1024
      || limits.maxComputeWorkgroupStorageSize < 32 * 1024
      || limits.maxStorageBuffersPerShaderStage < 10) {
    throw Error('WebGPU stellt in diesem Browser zu wenig Ressourcen für das lokale Modell bereit.');
  }
  if (!await verifiedLocalModelCached()) await downloadFiles();
  await loadEngine(true);
  progress(1, 'Lokales Modell bereit.');
}

async function downloadFiles() {
  let downloaded = 0;
  for (const [cacheName, url, bytes, hash] of localModelAssets) {
    const cache = await caches.open(cacheName);
    const entry = await cache.match(url);
    progress(downloaded / localModelBytes * 0.9, 'Lade das Modell auf dieses Gerät …');
    const verified = entry?.headers.get('X-HotteAI-SHA256') === hash
      && Number(entry.headers.get('Content-Length')) === bytes;
    await entry?.body?.cancel().catch(() => {});
    if (!verified) {
      let buffer;
      try {
        const response = await download(url, {
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          signal: AbortSignal.timeout(180000)
        });
        if (!response.ok) throw Error('HTTP ' + response.status);
        buffer = await response.arrayBuffer();
      } catch {
        throw Error('Der Modelldownload wurde unterbrochen. Versuche es online erneut. Bereits geprüfte Dateien bleiben gespeichert.');
      }
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', buffer));
      const actual = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
      if (buffer.byteLength !== bytes || actual !== hash) {
        throw Error('Eine Modelldatei konnte nicht verifiziert werden. Starte den Download erneut.');
      }
      await cache.put(url, new Response(buffer, {
        headers: {'Content-Length': String(bytes), 'X-HotteAI-SHA256': hash}
      }));
    }
    downloaded += bytes;
  }
  await markLocalModelVerified();
}

async function loadEngine(installing = false) {
  if (engine) return engine;
  if (!navigator.gpu) throw Error('WebGPU steht für den lokalen Modellprozess nicht zur Verfügung.');
  progress(installing ? 0.9 : 0, 'Starte das lokale Modell …');
  const [cacheName, url, , hash] = localModelAssets[0];
  const response = await caches.match(url, {cacheName});
  if (response?.headers.get('X-HotteAI-SHA256') !== hash) return noNetwork();
  const blobUrl = URL.createObjectURL(new Blob([await response.arrayBuffer()], {type: 'text/javascript'}));
  try {
    const {CreateMLCEngine} = await import(blobUrl);
    engine = await CreateMLCEngine(localModelInfo.model, {
      appConfig: localModelConfig,
      logLevel: 'ERROR',
      initProgressCallback: ({progress: value, text}) => {
        const compiling = text.startsWith('Loading GPU shader modules');
        const complete = text.startsWith('Finish loading');
        const fraction = complete ? 1 : (Number(compiling) + value) / 2;
        progress(installing ? 0.9 + fraction * 0.1 : fraction, compiling
          ? 'Bereite WebGPU auf diesem Gerät vor …'
          : 'Lade das Modell in den Gerätespeicher …');
      }
    });
    return engine;
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

async function generate({messages, temperature, maxTokens}) {
  const local = await loadEngine();
  const completion = await local.chat.completions.create({
    messages, temperature, max_tokens: maxTokens, stream: false
  });
  const choice = completion?.choices?.[0];
  const text = choice?.message?.content?.trim();
  if (!text) throw Error('Das lokale Modell hat keine Antwort erzeugt.');
  return {
    text,
    finish: choice.finish_reason || 'stop',
    sources: [],
    calculations: [],
    notes: ['Lokal auf diesem Gerät berechnet.'],
    totalTokens: Number(completion.usage?.total_tokens) || 0,
    provider: 'Lokal · ' + localModelInfo.name,
    version: '3.2'
  };
}

globalThis.onmessage = async ({data}) => {
  if (busy) return;
  busy = true;
  try {
    let value;
    if (data?.command === 'install') await install();
    else if (data?.command === 'generate') value = await generate(data.payload);
    else throw Error('Unbekannter lokaler Modellbefehl.');
    globalThis.postMessage({type: 'success', value});
  } catch (error) {
    const message = error.name === 'QuotaExceededError'
      ? 'Für das Modell steht zu wenig Browserspeicher zur Verfügung.'
      : /^(Die |Der |Das |Eine |Für |WebGPU |Unbekannter )/.test(error.message)
        ? error.message
        : 'Das lokale Modell konnte nicht gestartet oder ausgeführt werden. Prüfe WebGPU und den freien Gerätespeicher.';
    globalThis.postMessage({type: 'error', message});
  } finally {
    busy = false;
  }
};
