const model = 'Qwen2.5-0.5B-Instruct-q4f32_1-MLC';
const weights = 'https://huggingface.co/mlc-ai/' + model + '/resolve/8e6ec5f417c7d0e1414703ef619b8a24686e3ab0/';
const wasm = 'https://raw.githubusercontent.com/mlc-ai/binary-mlc-llm-libs/5b7251f3bdce957be2a7bf73a6f6c560d9874df4/web-llm-models/v0_2_80/Qwen2-0.5B-Instruct-q4f32_1-ctx4k_cs1k-webgpu.wasm';
const runtime = 'https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@0.2.80/lib/index.js';
const runtimeCache = 'hotteai-local-model:' + new URL('./', import.meta.url).href + ':0.2.80';

// WebLLM 0.2.80 reads these URLs from its Cache Storage namespaces. Each file
// is verified during the explicit installation before becoming visible there.
export const localModelAssets = [
  [runtimeCache, runtime, 6010255, 'ef77cc550c47c441f0243d7d173864548164814a9565c1a9a0b8b57f82167199'],
  ['webllm/wasm', wasm, 4980266, 'e9e8485cdb34adba3afa3b01ea31d323a96fc95e2cf04535f5f5841336efbe94'],
  ['webllm/config', weights + 'mlc-chat-config.json', 2041, '6ac10b5805b22c82f1867d9be61530d03755e8741c2b7335f120ffa1c15ae8f1'],
  ...[
    ['tokenizer.json', 7031645, 'c0382117ea329cdf097041132f6d735924b697924d6f6fc3945713e96ce87539'],
    ['tensor-cache.json', 102431, 'bfb7adf1d3c1b8ea6606e6f126a126c575ce39381a4712ca65da992beb177e98'],
    ['params_shard_0.bin', 68067328, 'cb329fab0c8928aa483b43cf425b8dc19c9b669418c102c0411f45fb0a515b55'],
    ['params_shard_1.bin', 33234176, '08da1b93fd5d427aa7dafb5af8e2ffc68a630698186eb41abb1229f090fdd990'],
    ['params_shard_2.bin', 33505280, '114106e371472c94f39c28834f95a44924eeac8202d9520bbb46d5f7457657c4'],
    ['params_shard_3.bin', 33053696, '2de95c1472f18315d1bf1e26c34a79b2f3645141e221d9a7da825203ea6ee90e'],
    ['params_shard_4.bin', 33020928, '8e6f54644b2cbbb9c041083c1e3a8a3475e3a5b37e5e361140e35cff5f50d9e6'],
    ['params_shard_5.bin', 29211648, 'e78186d6ef6ddc381b5d1846ebb7c3ddc62bf5a1bc9544966fca084f5305f8a3'],
    ['params_shard_6.bin', 33297408, '8d625775408fb8ffc99430e4293a7283cd372683965b982649c73daa856cb41d'],
    ['params_shard_7.bin', 14605824, '5d333f26220b8c084c5019b0e25ff2bebf1cccbc7c1f1a59724f9ba6d4afb5a9']
  ].map(([file, size, hash]) => ['webllm/model', weights + file, size, hash])
];

export const localModelBytes = localModelAssets.reduce((sum, [, , bytes]) => sum + bytes, 0);
export const localModelInfo = {name: 'Qwen2.5 0.5B', model, downloadMB: Math.ceil(localModelBytes / 1000000)};
export const localModelConfig = {
  useIndexedDBCache: false,
  model_list: [{model_id: model, model: weights, model_lib: wasm, overrides: {context_window_size: 4096}}]
};

const notInstalled = 'Lokales Modell fehlt oder der Browser hat Teile des Downloads entfernt.';
const verificationUrl = new URL('./hotteai-model-verification', import.meta.url).href;
const verification = localModelAssets.map(([, , , hash]) => hash).join(' ');
const assetCaches = [...new Set(localModelAssets.map(([name]) => name))];
let worker = null;
let pending = false;

export async function markLocalModelVerified() {
  const cache = await caches.open(runtimeCache);
  await cache.put(verificationUrl, new Response(verification));
}

export async function verifiedLocalModelCached() {
  const existing = await caches.keys();
  if (assetCaches.some(name => !existing.includes(name))) return false;
  const keys = new Map(await Promise.all(assetCaches.map(async name => {
    const cache = await caches.open(name);
    return [name, new Set((await cache.keys()).map(request => request.url))];
  })));
  if (localModelAssets.some(([name, url]) => !keys.get(name).has(url))) return false;
  const marker = await caches.match(verificationUrl, {cacheName: runtimeCache});
  if (marker && await marker.text() === verification) return true;

  // Migrate existing downloads. WebKit reads the body for Cache.match(), so
  // inspect one older entry at a time and use keys only for subsequent checks.
  for (const [cacheName, url, bytes, hash] of localModelAssets) {
    const response = await caches.match(url, {cacheName});
    const verified = response?.headers.get('X-HotteAI-SHA256') === hash
      && Number(response.headers.get('Content-Length')) === bytes;
    await response?.body?.cancel().catch(() => {});
    if (!verified) return false;
  }
  await markLocalModelVerified();
  return true;
}

export async function localModelStatus() {
  if (!globalThis.isSecureContext || !globalThis.navigator?.gpu || !globalThis.Worker || !globalThis.caches) {
    return {state: 'unsupported', message: 'Das lokale Modell benötigt Safari mit WebGPU oder einen anderen WebGPU-fähigen Browser und eine sichere Verbindung.'};
  }
  try {
    return await verifiedLocalModelCached()
      ? {state: 'installed', message: localModelInfo.name + ' ist auf diesem Gerät gespeichert.'}
      : {state: 'not_installed', message: notInstalled};
  } catch {
    return {state: 'unsupported', message: 'Safari oder der Browser erlaubt keinen lokalen Modellspeicher.'};
  }
}

function resetWorker() {
  worker?.terminate();
  worker = null;
}

function runWorker(command, payload, {signal, onProgress, timeout}) {
  if (signal?.aborted) return Promise.reject(signal.reason);
  if (pending) return Promise.reject(Error('Das lokale Modell ist gerade beschäftigt.'));
  try {
    worker ??= new Worker(new URL('./local-model-worker.js', import.meta.url), {type: 'module', name: 'HotteAI lokal'});
  } catch {
    return Promise.reject(Error('Der Browser konnte die lokale KI nicht starten.'));
  }
  pending = true;
  const activeWorker = worker;
  return new Promise((resolve, reject) => {
    const finish = (error, value) => {
      pending = false;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      activeWorker.onmessage = activeWorker.onerror = activeWorker.onmessageerror = null;
      if (error) {
        resetWorker();
        reject(error);
      } else {
        resolve(value);
      }
    };
    const abort = () => finish(signal.reason || new DOMException('Abgebrochen.', 'AbortError'));
    const timer = setTimeout(() => finish(Error('Zeitlimit des lokalen Modells erreicht.')), timeout);
    signal?.addEventListener('abort', abort, {once: true});
    activeWorker.onerror = activeWorker.onmessageerror =
      () => finish(Error('Das lokale Modell konnte nicht ausgeführt werden. Prüfe den freien Gerätespeicher und WebGPU.'));
    activeWorker.onmessage = ({data}) => {
      if (data?.type === 'progress') onProgress?.({progress: data.progress, text: data.text});
      else if (data?.type === 'success') finish(null, data.value);
      else if (data?.type === 'error') finish(Error(data.message));
    };
    try {
      activeWorker.postMessage({command, payload});
    } catch (error) {
      finish(error);
    }
  });
}

export async function installLocalModel({signal, onProgress} = {}) {
  const status = await localModelStatus();
  if (status.state === 'unsupported') throw Error(status.message);
  await runWorker('install', null, {signal, onProgress, timeout: 15 * 60 * 1000});
  return localModelStatus();
}

export async function removeLocalModel() {
  if (pending) throw Error('Stoppe zuerst den Download oder die laufende Antwort.');
  resetWorker();
  await Promise.all(localModelAssets.map(async ([cacheName, url]) => {
    if (await caches.has(cacheName)) await (await caches.open(cacheName)).delete(url);
  }));
  if (await caches.has(runtimeCache)) await (await caches.open(runtimeCache)).delete(verificationUrl);
  return localModelStatus();
}

const encoder = new TextEncoder();
const byteLength = text => encoder.encode(text).byteLength;

function trimToBytes(text, limit) {
  if (byteLength(text) <= limit) return text;
  const bytes = new Uint8Array(limit);
  const {read} = encoder.encodeInto(text, bytes);
  return text.slice(0, read).trimEnd();
}

export function compactLocalMessages(messages) {
  const last = messages.findLastIndex(message => message.role === 'user' && message.content?.trim());
  if (last < 0) throw Error('Eine Nachricht fehlt.');
  const rules = 'Antworte auf Deutsch. Gib Unsicherheit offen an. Erfinde keine Quellen und täusche keine Aktionen vor.';
  const persona = messages[0]?.role === 'system' ? messages[0].content : '';
  const system = rules + (persona ? '\n' + trimToBytes(persona, 660) : '');
  const current = trimToBytes(messages[last].content.trim(), 2500);
  const history = [];
  // Byte fallback tokens can consume one token per byte. Reserve room for
  // message separators, the system prompt and up to 600 new tokens.
  let budget = 3100 - byteLength(system) - byteLength(current);
  for (let i = last - 1; i >= 0 && history.length < 6 && budget > 80; i--) {
    const {role, content} = messages[i];
    if (!['user', 'assistant'].includes(role) || !content?.trim()) continue;
    const excerpt = trimToBytes(content.trim(), Math.min(850, budget - 32));
    history.unshift({role, content: excerpt});
    budget -= byteLength(excerpt) + 32;
  }
  if (history[0]?.role === 'assistant') history.shift();
  return [{role: 'system', content: system}, ...history, {role: 'user', content: current}];
}

export async function generateLocalReply({messages, temperature = 0.5, deep = false, signal, onProgress}) {
  const status = await localModelStatus();
  if (status.state !== 'installed') throw Error(status.message);
  return runWorker('generate', {
    messages: compactLocalMessages(messages),
    temperature: Number.isFinite(temperature) ? Math.min(1, Math.max(0, temperature)) : 0.5,
    maxTokens: deep ? 600 : 420
  }, {signal, onProgress, timeout: 5 * 60 * 1000});
}
