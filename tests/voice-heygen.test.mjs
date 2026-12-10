import assert from 'node:assert/strict';
import {test} from 'node:test';
import {heygenVoiceStatus, synthesizeHeyGenVoice} from '../voice-heygen.js';

const root = 'https://api.heygen.com';
const voices = '/v3/models/audio/voices?type=private&limit=100';
const speech = '/v3/models/audio/tts/stream';
const freeModel = 'heygen-voice-1-turbo-free';
const encoder = new TextEncoder();
const hidden = 'pretend-provider-internal-secret-value';

function config(id, overrides = {}) {
  return {HOTTEAI_HEYGEN_ENABLED: 'true', HEYGEN_API_KEY: `test-key-${id}`,
    HOTTEAI_HEYGEN_VOICE_ID: `private-${id}`, ...overrides};
}

function request(consent, text = 'Moin, hier ist Hotte.', extra = {}) {
  const headers = {'Content-Type': 'application/json', ...(consent && {'X-Voice-Consent': consent})};
  return new Request('https://worker.example/voice/synthesize', {method: 'POST', headers, body: JSON.stringify({text, ...extra})});
}

function privateEntry(env, status = 'ACTIVE', mode = 'instant') {
  return {voice_id: env.HOTTEAI_HEYGEN_VOICE_ID, status, mode, name: 'Beispielstimme', language: 'de',
    created_at: 1703200000, failure_reason: null, preview_audio_url: status === 'ACTIVE' ? 'https://audio.example/' + hidden : null};
}

function page(data, next = null) {
  return Response.json({data, has_more: next !== null, next_token: next});
}

function mime(chunks) {
  const values = [...chunks];
  return new Response(new ReadableStream({pull(controller) {
    if (values.length) controller.enqueue(encoder.encode(values.shift()));
    else controller.close();
  }}), {headers: {'Content-Type': 'text/event-stream; charset=utf-8'}});
}

function waveBytes({sampleRate = 44100, metadata = ''} = {}) {
  const extra = Buffer.from(metadata);
  const insert = extra.length ? 8 + extra.length + extra.length % 2 : 0;
  const wav = Buffer.alloc(48 + insert);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  if (insert) {
    wav.write('LIST', 36);
    wav.writeUInt32LE(extra.length, 40);
    extra.copy(wav, 44);
  }
  wav.write('data', 36 + insert);
  wav.writeUInt32LE(4, 40 + insert);
  wav.writeUInt16LE(234, 44 + insert);
  return wav;
}

function frame(part = 0, bytes = waveBytes()) {
  return 'data: ' + JSON.stringify({type: 'audio', part_index: part, audio: bytes.toString('base64'), metadata: hidden}) + '\r\n\r\n';
}

function mockProvider(t, respond) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({url, ...options, headers: new Headers(options.headers)});
    return respond(calls.at(-1), calls.length);
  });
  return calls;
}

test('Worker HeyGen requires exact opt-in and voice config, paid gate, and matching consent', async t => {
  const calls = mockProvider(t, () => assert.fail('Unexpected upstream fetch'));
  const defaultOff = config('default', {HOTTEAI_HEYGEN_ENABLED: undefined});
  assert.deepEqual(await heygenVoiceStatus(defaultOff), {ready: false, mode: null, remaining: null,
    message: 'HeyGen ist auf diesem Worker nicht freigegeben.'});
  assert.equal((await synthesizeHeyGenVoice(request('heygen-free'), defaultOff)).status, 503);
  assert.equal((await heygenVoiceStatus(config('off', {HOTTEAI_HEYGEN_ENABLED: 'false'}))).ready, false);
  assert.equal((await synthesizeHeyGenVoice(request('heygen-free'), config('off', {HOTTEAI_HEYGEN_ENABLED: 'false'}))).status, 503);
  assert.equal((await synthesizeHeyGenVoice(request('heygen-free'),
    config('legacy', {HOTTEAI_HEYGEN_VOICE_ID: undefined, HEYGEN_VOICE_ID: 'legacy-id'}))).status, 503);
  assert.equal((await synthesizeHeyGenVoice(request('heygen-free'), config('pay', {HOTTEAI_HEYGEN_MODEL: 'heygen-voice-1'}))).status, 503);
  assert.equal((await synthesizeHeyGenVoice(request('heygen-paid'), config('free'))).status, 403);
  assert.equal((await synthesizeHeyGenVoice(request(null), config('free'))).status, 403);
  assert.equal((await synthesizeHeyGenVoice(request('heygen-free', 'a'.repeat(10_001)), config('text'))).status, 400);
  assert.equal(calls.length, 0);
});

test('Private voice lookup is paginated, scoped to the configured identity, and cached without exposing values', async t => {
  const env = config('lookup');
  const calls = mockProvider(t, (_, count) => count === 1 ? page([privateEntry(config('same-name'))], 'login?redirect=x') : page([privateEntry(env)]));
  const state = await heygenVoiceStatus(env);
  assert.deepEqual(Object.keys(state).sort(), ['message', 'mode', 'ready', 'remaining']);
  assert.equal(state.ready, true);
  assert.equal(state.mode, 'free');
  assert.equal(state.remaining, null);
  assert.equal((await heygenVoiceStatus(env)).ready, true);
  assert.deepEqual(calls.map(call => call.url), [root + voices, root + voices + '&token=login%3Fredirect%3Dx']);
  assert.ok(calls.every(call => call.method === 'GET' && call.redirect === 'manual' && call.headers.get('x-api-key') === env.HEYGEN_API_KEY));
  assert.doesNotMatch(JSON.stringify(state), /private-lookup|test-key-lookup|pretend-provider|Beispielstimme/);
});

test('The fixed free speech endpoint receives only approved text and config, and reconstructs streamed standalone WAVs', async t => {
  const env = config('wav');
  const dirtyFrame = frame(0, waveBytes({metadata: hidden}));
  const calls = mockProvider(t, call => call.method === 'GET' ? page([privateEntry(env)]) : mime([
    ': vendor comment\r\n', dirtyFrame.slice(0, 27), dirtyFrame.slice(27), frame(1), 'data: [DONE]\n\n'
  ]));
  const result = await synthesizeHeyGenVoice(request('heygen-free', 'Moin, hier ist Hotte.', {voice_id: hidden, api_key: hidden}), env);
  assert.equal(result.status, 200);
  assert.match(result.headers.get('Content-Type'), /^text\/event-stream/);
  const payload = await result.text();
  const output = payload.match(/^data: (.*)$/gm).map(line => line.slice(6));
  assert.deepEqual(output.slice(0, -1).map(JSON.parse), [0, 1].map(part_index => ({
    type: 'audio', part_index, audio: waveBytes().toString('base64')
  })));
  assert.equal(output.at(-1), '[DONE]');
  assert.equal(calls[1].url, root + speech);
  assert.equal(calls[1].headers.get('accept'), 'text/event-stream');
  assert.deepEqual(JSON.parse(calls[1].body), {model: freeModel, voice_id: env.HOTTEAI_HEYGEN_VOICE_ID,
    text: 'Moin, hier ist Hotte.', language: 'de', with_timestamps: false});
  assert.doesNotMatch(payload, /pretend-provider|vendor comment|test-key-wav|private-wav/);
});

test('Professional and deactivated private voices are blocked before free synthesis', async t => {
  const env = config('profession');
  const pending = config('pending');
  const calls = mockProvider(t, call => call.headers.get('x-api-key') === env.HEYGEN_API_KEY
    ? page([privateEntry(env, 'ACTIVE', 'professional')]) : page([privateEntry(pending, 'PENDING')]));
  assert.equal((await synthesizeHeyGenVoice(request('heygen-free'), env)).status, 403);
  assert.equal((await synthesizeHeyGenVoice(request('heygen-free'), pending)).status, 403);
  assert.deepEqual(calls.map(call => call.method), ['GET', 'GET']);
});

test('Paid standard mode requires both gates and quotas never cause retries, a redirect or another model', async t => {
  const env = config('paid', {HOTTEAI_HEYGEN_MODEL: 'heygen-voice-1', HOTTEAI_HEYGEN_ALLOW_PAID: 'true'});
  const calls = mockProvider(t, call => call.method === 'GET' ? page([privateEntry(env, 'ACTIVE', 'professional')]) :
    new Response(hidden, {status: 429, headers: {Location: 'https://other.invalid/', 'Retry-After': '1'}}));
  assert.equal((await synthesizeHeyGenVoice(request('heygen-free'), env)).status, 403);
  assert.equal(calls.length, 0);
  const result = await synthesizeHeyGenVoice(request('heygen-paid'), env);
  assert.equal(result.status, 429);
  assert.doesNotMatch(await result.text(), /pretend-provider|other.invalid|private-paid|test-key-paid/);
  assert.equal(calls.length, 2);
  assert.equal(JSON.parse(calls[1].body).model, 'heygen-voice-1');
  assert.equal(calls[1].redirect, 'manual');
});

test('Only the documented free-model 402 error confirms exhaustion; temporary throttling does not', async t => {
  const env = config('exhaustion');
  const outcomes = [
    {status: 402, code: 'insufficient_credit', param: 'model'},
    {status: 402, code: 'insufficient_credit', param: null},
    {status: 402, code: 'usage_limit_reached', param: 'model'},
    {status: 429, code: 'rate_limit_exceeded', param: 'model'}
  ];
  const calls = mockProvider(t, call => {
    if (call.method === 'GET') return page([privateEntry(env)]);
    const {status, code, param} = outcomes.shift();
    return Response.json({error: {code, param, message: hidden, doc_url: 'https://audio.example/' + hidden}}, {status,
      headers: {'X-RateLimit-Remaining': '0'}});
  });
  const exhausted = await synthesizeHeyGenVoice(request('heygen-free'), env);
  assert.equal(exhausted.status, 402);
  assert.deepEqual(await exhausted.json(), {error: 'Die kostenlosen HeyGen-Aufrufe dieses Workspaces sind aufgebraucht.', code: 'quota'});
  for (const status of [402, 402, 429]) {
    const response = await synthesizeHeyGenVoice(request('heygen-free'), env);
    assert.equal(response.status, status);
    const payload = await response.json();
    assert.equal(payload.code, undefined);
    assert.doesNotMatch(payload.error, /aufgebraucht|pretend-provider/);
  }
  assert.equal((await heygenVoiceStatus(env)).remaining, null);
  assert.deepEqual(calls.map(call => call.method), ['GET', 'POST', 'POST', 'POST', 'POST']);
  assert.ok(calls.slice(1).every(call => JSON.parse(call.body).model === freeModel));
});

test('Malformed parts, truncated responses and provider details cannot produce valid DONE frames', async t => {
  const env = config('malformed');
  const resultBodies = [
    [frame(0, waveBytes({sampleRate: 24000})), 'data: [DONE]\n\n'],
    [frame(0)],
    [frame(0), 'data: ' + JSON.stringify({type: 'error', detail: hidden}) + '\n\n'],
    [frame(2), 'data: [DONE]\n\n']
  ];
  mockProvider(t, call => call.method === 'GET' ? page([privateEntry(env)]) : mime(resultBodies.shift()));
  for (let index = 0; index < 4; index++) {
    const result = await synthesizeHeyGenVoice(request('heygen-free'), env);
    const payload = await result.text();
    assert.match(payload, /"type":"error"/);
    assert.doesNotMatch(payload, /\[DONE\]|pretend-provider/);
  }
});

test('A complete first audio part reaches the client without waiting for later provider audio', async t => {
  const env = config('incremental');
  let release;
  let aborted = false;
  const source = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(frame()));
      release = () => controller.enqueue(encoder.encode('data: [DONE]\n\n'));
    },
    cancel() { aborted = true; }
  });
  mockProvider(t, call => call.method === 'GET' ? page([privateEntry(env)]) :
    new Response(source, {headers: {'Content-Type': 'text/event-stream'}}));
  const result = await synthesizeHeyGenVoice(request('heygen-free'), env);
  const reader = result.body.getReader();
  const first = await reader.read();
  assert.equal(first.done, false);
  assert.match(new TextDecoder().decode(first.value), /"part_index":0/);
  release();
  const last = await reader.read();
  assert.equal(new TextDecoder().decode(last.value), 'data: [DONE]\n\n');
  assert.equal((await reader.read()).done, true);
  assert.equal(aborted, true);
});
