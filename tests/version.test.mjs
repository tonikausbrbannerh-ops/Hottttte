import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {VERSION} from '../math.js';
import {CHAT_WORKER_CAPABILITIES, compareVersions, workerCompatibility} from '../version.js';
import chatWorker from '../worker.js';
import devWorker from '../dev-worker.js';

const origin = 'https://tonikausbrbannerh-ops.github.io';
const token = 'hotteai-test-access-431-only';
const headers = {Origin: origin, Authorization: 'Bearer ' + token};
const health = version => ({ok: true, calculator: true, version});

function pcmWave(rate, samples = rate) {
  const audio = Buffer.alloc(44 + samples * 2);
  audio.write('RIFF', 0);
  audio.writeUInt32LE(audio.length - 8, 4);
  audio.write('WAVEfmt ', 8);
  audio.writeUInt32LE(16, 16);
  audio.writeUInt16LE(1, 20);
  audio.writeUInt16LE(1, 22);
  audio.writeUInt32LE(rate, 24);
  audio.writeUInt32LE(rate * 2, 28);
  audio.writeUInt16LE(2, 32);
  audio.writeUInt16LE(16, 34);
  audio.write('data', 36);
  audio.writeUInt32LE(audio.length - 44, 40);
  return audio;
}

test('HotteAI compares semantic releases numerically and rejects malformed versions', () => {
  assert.equal(compareVersions('3.10.0', '3.9.9'), 1);
  assert.equal(compareVersions('4.3.1-rc.2', '4.3.1-rc.10'), -1);
  assert.equal(compareVersions('4.3.1-rc.1', '4.3.1'), -1);
  assert.equal(compareVersions('4.3.1+front', '4.3.1+chat'), 0);
  assert.equal(compareVersions('4.3', '4.3.1'), null);
  assert.equal(compareVersions('4.3.01', '4.3.1'), null);
  assert.equal(compareVersions('4.3.1-rc.01', '4.3.1'), null);
});

test('worker version fallbacks preserve legacy chat and explicit capabilities gate coding separately', () => {
  assert.equal(workerCompatibility(health('3.1.9')).chat, false);
  assert.equal(workerCompatibility(health('3.2.0')).chat, true);
  assert.equal(workerCompatibility(health('4.2.9')).localCoding, false);
  assert.equal(workerCompatibility(health('4.3.0')).localCoding, true);
  assert.equal(workerCompatibility(health('5.0.0')).chat, false);
  assert.equal(workerCompatibility({...health('5.0.0'), capabilities: CHAT_WORKER_CAPABILITIES}).chat, true);
  assert.equal(workerCompatibility({...health('4.3.9'), capabilities: {...CHAT_WORKER_CAPABILITIES, localCoding: false}}).localCoding, false);
  assert.equal(workerCompatibility({...health('4.3.9'), capabilities: {...CHAT_WORKER_CAPABILITIES, costControl: false}}).chat, false);
  assert.equal(workerCompatibility({...health('4.3.9'), capabilities: {...CHAT_WORKER_CAPABILITIES, chatProtocol: 2}}).chat, false);
  assert.equal(workerCompatibility({...health('4.3.9'), calculator: false}).chat, false);
});

test('chat and development workers report the same release through their own health and API responses', async () => {
  const chat = await chatWorker.fetch(new Request('https://chat.example/health', {headers}), {APP_TOKEN: token});
  assert.equal(chat.status, 200);
  const body = await chat.json();
  assert.equal(body.version, VERSION);
  assert.deepEqual(body.capabilities, CHAT_WORKER_CAPABILITIES);
  assert.equal(workerCompatibility(body).localCoding, true);
  const dev = await devWorker.fetch(new Request('https://development.example/api/dev', {headers}), {
    DEV_ACCESS_TOKEN: token, DEV_FRONTEND_ORIGIN: origin + '/',
    DEV_JOBS: {idFromName: name => name, get: () => ({fetch: async () => Response.json({jobs: []})})}
  });
  assert.equal(dev.status, 200);
  assert.equal(dev.headers.get('X-HotteAI-Version'), VERSION);
  assert.match(dev.headers.get('Access-Control-Expose-Headers'), /X-HotteAI-Version/);
  assert.deepEqual(await dev.json(), {jobs: []});
});

test('release builds retain the two Cloudflare services and dashboard configuration', () => {
  const config = file => JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'));
  const chat = config('../wrangler.json');
  const development = config('../wrangler.dev.json');
  for (const [worker, name, main] of [[chat, 'hotteai-05d1', 'worker.js'], [development, 'hotteai-development', 'dev-worker.js']]) {
    assert.equal(worker.name, name);
    assert.equal(worker.main, main);
    assert.equal(worker.keep_vars, true);
    assert.equal(worker.workers_dev, true);
    assert.ok(Object.keys(worker.vars || {}).every(variable => !/HEYGEN|(?:_TOKEN|_SECRET|_API_KEY)$/.test(variable)));
  }
  assert.deepEqual(development.durable_objects.bindings, [{name: 'DEV_JOBS', class_name: 'DevelopmentJobs'}]);
});

test('voice routes use the chat bearer and exact allowed origin, with a consent header in preflight', async ({mock}) => {
  const outbound = mock.method(globalThis, 'fetch', async () => assert.fail('CORS/auth must not call a voice provider'));
  const env = {APP_TOKEN: token};
  for (const [path, method] of [['health', 'GET'], ['synthesize', 'POST'], ['transcribe', 'POST']]) {
    const url = `https://chat.example/voice/${path}`;
    const preflight = await chatWorker.fetch(new Request(url, {method: 'OPTIONS', headers: {
      Origin: origin, 'Access-Control-Request-Method': method,
      'Access-Control-Request-Headers': 'authorization,content-type,x-voice-consent'
    }}), env);
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), origin);
    const allowed = preflight.headers.get('Access-Control-Allow-Headers').toLowerCase().split(/\s*,\s*/);
    for (const key of ['authorization', 'content-type', 'x-voice-consent']) assert.ok(allowed.includes(key));

    const forbidden = await chatWorker.fetch(new Request(url, {method, headers: {...headers, Origin: origin + '.example'}}), env);
    assert.equal(forbidden.status, 403);
    assert.equal(forbidden.headers.get('Access-Control-Allow-Origin'), null);
    const unauthorized = await chatWorker.fetch(new Request(url, {method, headers: {Origin: origin}}), env);
    assert.equal(unauthorized.status, 401);
    assert.equal(unauthorized.headers.get('Access-Control-Allow-Origin'), origin);
    const wrongBearer = await chatWorker.fetch(new Request(url, {method, headers: {...headers, Authorization: 'Bearer another-code'}}), env);
    assert.equal(wrongBearer.status, 401);
  }
  assert.equal(outbound.mock.callCount(), 0);
});

test('authorized voice health reports unavailable integrations without a provider request', async ({mock}) => {
  const outbound = mock.method(globalThis, 'fetch', async () => assert.fail('Voice readiness only inspects configuration'));
  const response = await chatWorker.fetch(new Request('https://chat.example/voice/health', {headers}), {APP_TOKEN: token});
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), origin);
  assert.match(response.headers.get('Cache-Control'), /no-store/);
  const body = await response.json();
  assert.deepEqual(Object.keys(body).sort(), ['heygen', 'transcription']);
  assert.deepEqual(Object.keys(body.heygen).sort(), ['message', 'mode', 'ready', 'remaining']);
  assert.equal(body.heygen.ready, false);
  assert.equal(body.heygen.mode, null);
  assert.equal(body.heygen.remaining, null);
  assert.ok(body.heygen.message);
  assert.deepEqual(Object.keys(body.transcription).sort(), ['message', 'ready']);
  assert.equal(body.transcription.ready, false);
  assert.ok(body.transcription.message);
  const providerKey = 'hotteai-groq-voice-test-key';
  const configured = await chatWorker.fetch(new Request('https://chat.example/voice/health', {headers}), {
    APP_TOKEN: token, GROQ_API_KEY: providerKey, GROQ_FREE_ONLY: 'true'
  });
  assert.equal(configured.status, 200);
  const details = await configured.json();
  assert.equal(details.transcription.ready, true);
  assert.equal(details.heygen.ready, false);
  assert.equal(JSON.stringify(details).includes(providerKey), false);
  assert.equal(outbound.mock.callCount(), 0);
});

test('voice transcription reaches Groq through the Worker only with free-plan and audio consent', async ({mock}) => {
  const providerKey = 'hotteai-groq-voice-test-key';
  const audio = pcmWave(16_000);
  const outbound = mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://api.groq.com/openai/v1/audio/transcriptions');
    assert.equal(options.method, 'POST');
    assert.equal(new Headers(options.headers).get('Authorization'), 'Bearer ' + providerKey);
    assert.equal(options.body.get('language'), 'de');
    assert.equal(options.body.get('file').type, 'audio/wav');
    return Response.json({text: 'Moin, hier ist meine Testaufnahme.'});
  });
  const env = {APP_TOKEN: token, GROQ_API_KEY: providerKey, GROQ_FREE_ONLY: 'true'};
  const request = (consent) => new Request('https://chat.example/voice/transcribe', {method: 'POST', headers: {
    ...headers, 'Content-Type': 'audio/wav', ...(consent && {'X-Voice-Consent': consent})
  }, body: audio});
  assert.equal((await chatWorker.fetch(request(), env)).status, 403);
  assert.equal((await chatWorker.fetch(request('heygen-free'), env)).status, 403);
  assert.equal((await chatWorker.fetch(request('groq-free'), {...env, GROQ_FREE_ONLY: 'false'})).status, 503);
  assert.equal(outbound.mock.callCount(), 0);
  const response = await chatWorker.fetch(request('groq-free'), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), origin);
  assert.deepEqual(await response.json(), {text: 'Moin, hier ist meine Testaufnahme.'});
  assert.equal(outbound.mock.callCount(), 1);
});

test('the configured production voice streams the first HeyGen audio event with CORS before the provider finishes', {timeout: 5000}, async ({mock}) => {
  const providerKey = 'hotteai-heygen-test-key';
  const voice = 'hotteai-test-private-voice';
  const env = {
    APP_TOKEN: token, HEYGEN_API_KEY: providerKey, HOTTEAI_HEYGEN_VOICE_ID: voice,
    HOTTEAI_HEYGEN_ENABLED: 'true', HOTTEAI_HEYGEN_MODEL: 'heygen-voice-1-turbo-free', HOTTEAI_HEYGEN_ALLOW_PAID: 'false'
  };
  const audio = pcmWave(44_100, 160).toString('base64');
  const encoder = new TextEncoder();
  let finish;
  const outbound = mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(new Headers(options.headers).get('X-Api-Key'), providerKey);
    assert.equal(new Headers(options.headers).get('Authorization'), null);
    if (options.method === 'GET') {
      assert.equal(url, 'https://api.heygen.com/v3/models/audio/voices?type=private&limit=100');
      return Response.json({data: [{voice_id: voice, status: 'ACTIVE', mode: 'instant'}], has_more: false});
    }
    assert.equal(url, 'https://api.heygen.com/v3/models/audio/tts/stream');
    assert.deepEqual(JSON.parse(options.body), {model: 'heygen-voice-1-turbo-free', voice_id: voice, text: 'Moin!', language: 'de', with_timestamps: false});
    return new Response(new ReadableStream({start(controller) {
      controller.enqueue(encoder.encode('data: ' + JSON.stringify({type: 'audio', part_index: 0, audio}) + '\n\n'));
      finish = () => { controller.enqueue(encoder.encode('data: [DONE]\n\n')); controller.close(); };
    }}), {headers: {'Content-Type': 'text/event-stream'}});
  });
  const request = (consent) => new Request('https://chat.example/voice/synthesize', {method: 'POST', headers: {
    ...headers, 'Content-Type': 'application/json', 'X-Voice-Consent': consent
  }, body: JSON.stringify({text: 'Moin!'})});
  assert.equal((await chatWorker.fetch(request('heygen-paid'), env)).status, 403);
  assert.equal(outbound.mock.callCount(), 0);
  const readiness = await chatWorker.fetch(new Request('https://chat.example/voice/health', {headers}), env);
  assert.equal(readiness.status, 200);
  const capability = await readiness.json();
  assert.equal(capability.heygen.ready, true);
  assert.equal(capability.heygen.mode, 'free');
  assert.equal(capability.heygen.remaining, null);
  assert.ok(!JSON.stringify(capability).includes(providerKey) && !JSON.stringify(capability).includes(voice));
  assert.equal(outbound.mock.callCount(), 1);
  const response = await chatWorker.fetch(request('heygen-free'), env);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('Content-Type'), /^text\/event-stream/);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), origin);
  assert.match(response.headers.get('Cache-Control'), /no-store, no-transform/);
  const reader = response.body.getReader(), decoder = new TextDecoder();
  const first = await reader.read();
  assert.equal(first.done, false);
  assert.deepEqual(JSON.parse(decoder.decode(first.value).trim().slice('data: '.length)), {type: 'audio', part_index: 0, audio});
  finish();
  assert.equal(decoder.decode((await reader.read()).value), 'data: [DONE]\n\n');
  assert.equal((await reader.read()).done, true);
  assert.equal(outbound.mock.callCount(), 2);
});
