import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compactLocalMessages, generateLocalReply, installLocalModel,
  localModelAssets, localModelStatus, removeLocalModel
} from '../local-model.js';

function fakeBrowser(t, {installed = true, hang = false} = {}) {
  const cacheNames = [...new Set(localModelAssets.map(([name]) => name))];
  const saved = new Map(installed ? localModelAssets.map(([name, url, bytes, hash]) => [
    name + url, new Response(null, {headers: {'Content-Length': String(bytes), 'X-HotteAI-SHA256': hash}})
  ]) : []);
  const requests = [];
  let workers = 0;
  let terminated = 0;
  const globals = {
    isSecureContext: true,
    navigator: {gpu: {}},
    caches: {
      match: async (url, {cacheName}) => saved.get(cacheName + url)?.clone(),
      keys: async () => cacheNames,
      has: async name => cacheNames.includes(name),
      open: async name => ({
        keys: async () => [...saved.keys()]
          .filter(key => key.startsWith(name))
          .map(key => new Request(key.slice(name.length))),
        put: async (url, response) => saved.set(name + url, response),
        delete: async url => saved.delete(name + url)
      })
    },
    Worker: class {
      constructor() { workers++; }
      terminate() { terminated++; }
      postMessage(request) {
        requests.push(request);
        if (hang) return;
        queueMicrotask(() => {
          this.onmessage?.({data: {type: 'progress', progress: 0.5, text: 'Lade das Modell …'}});
          this.onmessage?.({data: {type: 'success', value: {text: 'Lokal erzeugt'}}});
        });
      }
    }
  };
  for (const [name, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, {value, configurable: true, writable: true});
    t.after(() => original ? Object.defineProperty(globalThis, name, original) : delete globalThis[name]);
  }
  return {saved, requests, workerCount: () => workers, terminated: () => terminated};
}

test('local context keeps the latest user request, recent history and valid Unicode within its token budget', () => {
  const current = 'Ä'.repeat(2500) + '😀';
  const bounded = compactLocalMessages([
    {role: 'system', content: 'Schreibe einfach. '.repeat(500)},
    {role: 'user', content: 'Welche Sprache?'},
    {role: 'assistant', content: 'Deutsch.'},
    {role: 'user', content: current}
  ]);
  assert.equal(bounded[0].role, 'system');
  assert.match(bounded[0].content, /Schreibe einfach/);
  assert.equal(bounded.at(-1).role, 'user');
  assert.match(bounded.at(-1).content, /^Ä+$/);
  assert.ok(bounded.reduce((sum, {content}) => sum + Buffer.byteLength(content), 0) <= 3400);
  assert.deepEqual(compactLocalMessages([{role: 'user', content: 'Erste Frage'}, {role: 'assistant', content: 'Antwort'}, {role: 'user', content: 'Zweite Frage'}]).slice(1).map(message => message.content), [
    'Erste Frage', 'Antwort', 'Zweite Frage'
  ]);
  assert.throws(() => compactLocalMessages([]), /Nachricht fehlt/);
});

test('model installation is an explicit action and does not send chat content', async t => {
  const {requests, workerCount, terminated} = fakeBrowser(t);
  assert.equal((await localModelStatus()).state, 'installed');
  assert.equal(workerCount(), 0);
  const events = [];
  await installLocalModel({onProgress: event => events.push(event)});
  assert.deepEqual(requests, [{command: 'install', payload: null}]);
  assert.equal(events[0].progress, 0.5);
  const answer = await generateLocalReply({
    messages: [{role: 'user', content: 'Privater Chat'}], temperature: 1.4
  });
  assert.equal(answer.text, 'Lokal erzeugt');
  assert.equal(requests[1].command, 'generate');
  assert.equal(requests[1].payload.temperature, 1);
  assert.equal(requests[1].payload.messages.at(-1).content, 'Privater Chat');
  assert.equal(workerCount(), 1);
  assert.equal((await removeLocalModel()).state, 'not_installed');
  assert.equal(terminated(), 1);
});

test('a missing model shard blocks generation without an automatic download', async t => {
  const {saved, workerCount} = fakeBrowser(t);
  const [name, url] = localModelAssets.at(-1);
  saved.delete(name + url);
  assert.equal((await localModelStatus()).state, 'not_installed');
  await assert.rejects(generateLocalReply({messages: [{role: 'user', content: 'Hallo'}]}), /Modell fehlt/);
  assert.equal(workerCount(), 0);
});

test('aborting a local answer terminates the worker and rejects the pending operation', async t => {
  const {requests, terminated} = fakeBrowser(t, {hang: true});
  const controller = new AbortController();
  const pending = generateLocalReply({
    messages: [{role: 'user', content: 'Hallo'}],
    deep: true,
    signal: controller.signal
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests[0].payload.maxTokens, 600);
  controller.abort();
  await assert.rejects(pending, {name: 'AbortError'});
  assert.equal(terminated(), 1);
});

test('runtime network access and Cache.add stay blocked even with Internet available', async t => {
  const nativeFetch = t.mock.method(globalThis, 'fetch', async () => new Response('local'));
  const cacheDownloads = [];
  class FakeCache {
    async add(...args) { cacheDownloads.push(args); }
    async addAll(...args) { cacheDownloads.push(args); }
  }
  globalThis.Cache = FakeCache;
  globalThis.location = {href: 'https://hotteai.example/local-model-worker.js'};
  t.after(() => {
    delete globalThis.Cache;
    delete globalThis.location;
    delete globalThis.onmessage;
  });
  await import('../local-model-worker.js');
  await assert.rejects(fetch('https://provider.example/api'), /Modelldatei fehlt/);
  await assert.rejects(fetch(new Request('https://cdn.example/shard')), /Modelldatei fehlt/);
  await assert.rejects(new FakeCache().add('https://cdn.example/shard'), /Modelldatei fehlt/);
  await assert.rejects(new FakeCache().addAll(['https://cdn.example/shard']), /Modelldatei fehlt/);
  assert.equal(nativeFetch.mock.callCount(), 0);
  assert.deepEqual(cacheDownloads, []);
  assert.equal(await (await fetch('data:application/octet-stream;base64,')).text(), 'local');
});
