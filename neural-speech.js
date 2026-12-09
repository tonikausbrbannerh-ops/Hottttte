const CDN = 'https://cdn.jsdelivr.net/npm/';
const VOICES = 'https://huggingface.co/rhasspy/piper-voices/resolve/375a0fe641dea077c2a47b4e9a056d6da521eed3/de/de_DE/';
const CACHE = 'hotteai-piper-v1:' + new URL('./', import.meta.url).href;
const HASH_HEADER = 'X-HotteAI-SHA256';
const activeInstalls = new Map();
const pending = new Map();
let worker;
let requestId = 0;

function asset(url, bytes, sha256, type) {
  return Object.freeze({url, bytes, sha256, type});
}

const runtime = Object.freeze({
  ort: asset(CDN + 'onnxruntime-web@1.18.0/dist/ort.wasm.min.js', 142930,
    '90533a3fd7006df7f897c0d63c468996da5c8e430e39964d92ebe586c4996614', 'text/javascript'),
  ortWasm: asset(CDN + 'onnxruntime-web@1.18.0/dist/ort-wasm-simd.wasm', 10595041,
    'f533b5f21790563d7556c611c3835ac65848ee326da2689aac54ed7d9cc8c6a4', 'application/wasm'),
  piper: asset(CDN + '@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize.js', 120714,
    'fef0c2fc442d24fdef5c7c7cc37d5da2314407640fe11ab1bfe347c723dff19b', 'text/javascript'),
  piperWasm: asset(CDN + '@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize.wasm', 635212,
    'b777cd107a91d2bcc6a1ea46f2c26a662a7407394fe84589198aeaa83dd7a9d6', 'application/wasm'),
  piperData: asset(CDN + '@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize.data', 18077249,
    '29f1025eb23a5b5c192cd14a6efbce4509402ff265405072ee6f7d1a09b78f8c', 'application/octet-stream')
});

const models = {
  thorsten: {
    name: 'Thorsten',
    model: asset(VOICES + 'thorsten/medium/de_DE-thorsten-medium.onnx?download=true', 63201294,
      '7e64762d8e5118bb578f2eea6207e1a35a8e0c30595010b666f983fc87bb7819', 'application/octet-stream'),
    config: asset(VOICES + 'thorsten/medium/de_DE-thorsten-medium.onnx.json', 4819,
      '974adee790533adb273a1ac88f49027d2a1b8f0f2cf4905954a4791e79264e85', 'application/json')
  },
  mls: {
    name: 'MLS · Hans',
    speakerKey: '4536',
    model: asset(VOICES + 'mls/medium/de_DE-mls-medium.onnx?download=true', 76961079,
      '69cd1d2aa5a35839a518966fcc4924b5f93e5f8c948ed0752b1a616ad53f65bf', 'application/octet-stream'),
    config: asset(VOICES + 'mls/medium/de_DE-mls-medium.onnx.json', 8948,
      'b0af1c89ddfdc72d32e015729b0e89b99eec13c2c8caa1db7488d98e9e570b40', 'application/json')
  }
};

const runtimeBytes = Object.values(runtime).reduce((sum, item) => sum + item.bytes, 0);
export const NEURAL_VOICES = Object.freeze(Object.entries(models).map(([id, model]) => Object.freeze({
  id, name: model.name, downloadMB: Math.ceil((runtimeBytes + model.model.bytes + model.config.bytes) / 1e6)
})));

function modelFor(id) {
  if (!Object.hasOwn(models, id)) throw Error('Unbekannte neuronale Stimme.');
  return models[id];
}

function supported() {
  if (!globalThis.isSecureContext || !globalThis.caches || !globalThis.crypto?.subtle || !globalThis.Worker) return false;
  // This validated v128 instruction sequence probes the SIMD backend without downloading anything.
  return globalThis.WebAssembly?.validate(new Uint8Array([
    0,97,115,109,1,0,0,0,1,4,1,96,0,0,3,2,1,0,10,30,1,28,0,65,0,253,15,253,12,
    0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,253,186,1,26,11
  ]));
}

function cacheName(part) {
  return CACHE + ':' + part;
}

function marker(id) {
  return new URL('./.hotteai-speech/' + id, import.meta.url).href;
}

async function cachedAsset(cache, item) {
  const response = await cache.match(item.url);
  return response?.headers.get(HASH_HEADER) === item.sha256 && Number(response.headers.get('Content-Length')) === item.bytes
    ? response : null;
}

export async function neuralVoiceStatus(id) {
  const model = modelFor(id);
  if (!supported()) return {state: 'unsupported', message: 'Dieser Browser unterstützt die lokale neuronale Sprachausgabe nicht.'};
  try {
    if (!await caches.has(cacheName(id)) || !await caches.has(cacheName('runtime'))) return {state: 'not_installed'};
    const voiceCache = await caches.open(cacheName(id));
    const ready = await voiceCache.match(marker(id));
    if (await ready?.text() !== model.model.sha256) return {state: 'not_installed'};
    const runtimeCache = await caches.open(cacheName('runtime'));
    const assets = await Promise.all([
      ...Object.values(runtime).map(item => cachedAsset(runtimeCache, item)),
      cachedAsset(voiceCache, model.config), cachedAsset(voiceCache, model.model)
    ]);
    return {state: assets.every(Boolean) ? 'installed' : 'not_installed'};
  } catch {
    return {state: 'unsupported', message: 'Der lokale Speicher für neuronale Stimmen ist nicht verfügbar.'};
  }
}

async function downloadAsset(cache, item, signal, progress) {
  signal.throwIfAborted();
  if (await cachedAsset(cache, item)) {
    progress(item.bytes);
    return;
  }
  const response = await fetch(item.url, {signal, credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer'});
  if (!response.ok || !response.body) throw Error('Sprachdatei konnte nicht geladen werden (HTTP ' + response.status + ').');
  const reader = response.body.getReader();
  const bytes = new Uint8Array(item.bytes);
  let length = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      if (length + value.byteLength > bytes.length) throw Error('Sprachdatei hat eine unerwartete Größe.');
      bytes.set(value, length);
      length += value.byteLength;
      progress(length);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  if (length !== bytes.length) throw Error('Sprachdatei wurde unvollständig geladen.');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hash = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
  if (hash !== item.sha256) throw Error('Prüfsumme der Sprachdatei stimmt nicht.');
  signal.throwIfAborted();
  await cache.put(item.url, new Response(bytes, {headers: {
    'Content-Type': item.type, 'Content-Length': String(item.bytes), [HASH_HEADER]: hash
  }}));
}

async function prepareVoice(id, model, signal, onProgress) {
  const voiceCache = await caches.open(cacheName(id));
  const runtimeCache = await caches.open(cacheName('runtime'));
  const items = [
    ...Object.values(runtime).map(item => ({cache: runtimeCache, item})),
    {cache: voiceCache, item: model.config}, {cache: voiceCache, item: model.model}
  ];
  const total = items.reduce((sum, {item}) => sum + item.bytes, 0);
  let done = 0;
  await voiceCache.delete(marker(id));
  onProgress?.({progress: 0, text: 'Sprachdateien werden geladen und geprüft.'});
  for (const {cache, item} of items) {
    await downloadAsset(cache, item, signal, length => onProgress?.({progress: Math.min(0.99, (done + length) / total)}));
    done += item.bytes;
  }
  signal.throwIfAborted();
  await voiceCache.put(marker(id), new Response(model.model.sha256));
  onProgress?.({progress: 1, text: model.name + ' ist offline verfügbar.'});
}

export async function installNeuralVoice(id, {signal, onProgress} = {}) {
  const model = modelFor(id);
  if (!supported()) throw Error('Dieser Browser unterstützt die lokale neuronale Sprachausgabe nicht.');
  signal?.throwIfAborted();
  if (activeInstalls.has(id)) throw Error('Diese Stimme wird bereits geladen.');
  const controller = new AbortController();
  const abort = () => controller.abort(signal.reason);
  signal?.addEventListener('abort', abort, {once: true});
  const promise = prepareVoice(id, model, controller.signal, onProgress);
  activeInstalls.set(id, {controller, promise});
  try {
    await promise;
  } catch (error) {
    if (error?.name === 'QuotaExceededError') throw Error('Der lokale Speicher reicht für diese Stimme nicht aus.');
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
    activeInstalls.delete(id);
  }
}

export async function removeNeuralVoice(id) {
  modelFor(id);
  const install = activeInstalls.get(id);
  install?.controller.abort();
  await install?.promise.catch(() => {});
  stopWorker(new DOMException('Stimme entfernt.', 'AbortError'));
  if (!globalThis.caches) return;
  await caches.delete(cacheName(id));
  const remaining = await caches.keys();
  if (!Object.keys(models).some(voice => remaining.includes(cacheName(voice)))) await caches.delete(cacheName('runtime'));
}

// Used by the classic Worker after loading this module. Only verified cache entries reach the runtime.
export async function readVoiceAssets(id) {
  const model = modelFor(id);
  const voiceCache = await caches.open(cacheName(id));
  const markerResponse = await voiceCache.match(marker(id));
  if (await markerResponse?.text() !== model.model.sha256) throw Error('Installiere die gewählte Stimme zuerst.');
  const runtimeCache = await caches.open(cacheName('runtime'));
  const read = async (cache, item) => {
    const response = await cachedAsset(cache, item);
    if (!response) throw Error('Eine Sprachdatei fehlt. Installiere die Stimme erneut.');
    return response;
  };
  return {
    runtime: name => read(runtimeCache, runtime[name]),
    config: () => read(voiceCache, model.config),
    model: () => read(voiceCache, model.model),
    speakerKey: model.speakerKey
  };
}

function stopWorker(error) {
  worker?.terminate();
  worker = undefined;
  for (const request of pending.values()) request.finish(error);
}

function speechWorker() {
  if (worker) return worker;
  const next = new Worker(new URL('./neural-speech-worker.js', import.meta.url));
  next.onmessage = ({data}) => {
    if (worker !== next) return;
    const request = pending.get(data?.requestId);
    if (!request) return;
    if (data.error) {
      stopWorker(Error(data.error));
      return;
    }
    request.finish(null, {audio: new Float32Array(data.audio), sampleRate: data.sampleRate, playbackRate: data.playbackRate});
  };
  next.onerror = () => {
    if (worker === next) stopWorker(Error('Die neuronale Stimme konnte nicht gestartet werden.'));
  };
  next.onmessageerror = () => {
    if (worker === next) stopWorker(Error('Neurale Audiodaten konnten nicht gelesen werden.'));
  };
  worker = next;
  return next;
}

export async function generateNeuralSpeech({id, text, rate = 1, pitch = 1, signal}) {
  modelFor(id);
  signal?.throwIfAborted();
  if (typeof text !== 'string' || !text.trim() || text.length > 1600) throw Error('Der Textabschnitt ist leer oder zu lang.');
  const status = await neuralVoiceStatus(id);
  signal?.throwIfAborted();
  if (status.state !== 'installed') throw Error(status.message || 'Installiere die gewählte Stimme zuerst.');
  const target = speechWorker();
  const idForRequest = ++requestId;
  return new Promise((resolve, reject) => {
    const abort = () => stopWorker(signal.reason ?? new DOMException('Abgebrochen.', 'AbortError'));
    const timeout = setTimeout(() => stopWorker(Error('Die Stimme hat zu lange für diesen Abschnitt gebraucht.')), 120000);
    const finish = (error, output) => {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
      pending.delete(idForRequest);
      if (error) reject(error);
      else resolve(output);
    };
    pending.set(idForRequest, {finish});
    signal?.addEventListener('abort', abort, {once: true});
    try { target.postMessage({requestId: idForRequest, id, text, rate, pitch}); }
    catch (error) { finish(error); }
  });
}
