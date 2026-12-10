import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GroqVoiceError, groqVoiceStatus, transcribeGroqVoice } from '../voice-groq.js';

const env = { GROQ_FREE_ONLY: 'true', GROQ_API_KEY: 'test-groq-secret-for-transport' };
const limit = 6 * 1024 * 1024;

function wav({ samples = 160, metadata = '' } = {}) {
  const pcm = Buffer.alloc(samples * 2, 0x66);
  const tag = Buffer.from(metadata);
  const extra = tag.length ? 8 + tag.length + tag.length % 2 : 0;
  const bytes = Buffer.alloc(44 + pcm.length + extra);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(16_000, 24);
  bytes.writeUInt32LE(32_000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  if (extra) {
    bytes.write('JUNK', 36);
    bytes.writeUInt32LE(tag.length, 40);
    tag.copy(bytes, 44);
  }
  bytes.write('data', 36 + extra);
  bytes.writeUInt32LE(pcm.length, 40 + extra);
  pcm.copy(bytes, 44 + extra);
  return bytes;
}

function request(body = wav(), headers = {}, signal) {
  return new Request('https://worker.example/transcribe', {
    method: 'POST', body, duplex: 'half', signal,
    headers: { 'Content-Type': 'audio/wav', 'X-Voice-Consent': 'groq-free', Authorization: 'Bearer app-access', ...headers }
  });
}

function error(expectedStatus, expectedCode) {
  return value => value instanceof GroqVoiceError && value.requestStatus === expectedStatus && value.code === expectedCode;
}

function forbidFetch(t) {
  return t.mock.method(globalThis, 'fetch', () => { throw Error('Provider must not see the recording'); });
}

test('requires explicit Groq route consent and server-side free-only configuration before any fetch', async t => {
  const fetch = forbidFetch(t);
  await assert.rejects(transcribeGroqVoice(request(wav(), { 'X-Voice-Consent': '' }), env), error(403, 'consent'));
  await assert.rejects(transcribeGroqVoice(request(wav(), { 'X-Voice-Consent': 'groq-paid' }), env), error(403, 'consent'));
  await assert.rejects(transcribeGroqVoice(request(), { ...env, GROQ_FREE_ONLY: 'false' }), error(503, 'configuration'));
  await assert.rejects(transcribeGroqVoice(request(), { GROQ_FREE_ONLY: 'true' }), error(503, 'configuration'));
  assert.equal(groqVoiceStatus(env).ready, true);
  assert.equal(groqVoiceStatus({ ...env, GROQ_API_KEY: 'line\nbreak' }).ready, false);
  assert.doesNotMatch(JSON.stringify(groqVoiceStatus(env)), /test-groq-secret/u);
  assert.equal(fetch.mock.callCount(), 0);
});

test('sends one fixed-model multipart request with PCM audio only and no browser bearer', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://api.groq.com/openai/v1/audio/transcriptions');
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'Bearer ' + env.GROQ_API_KEY);
    assert.ok(!JSON.stringify(options.headers).includes('app-access'));
    assert.equal(options.body.get('language'), 'de');
    assert.equal(options.body.get('model'), 'whisper-large-v3-turbo');
    assert.equal(options.body.get('response_format'), 'json');
    assert.equal(options.body.get('temperature'), '0');
    const audio = options.body.get('file');
    assert.equal(audio.name, 'aufnahme.wav');
    assert.equal(audio.type, 'audio/wav');
    assert.deepEqual(Buffer.from(await audio.arrayBuffer()), wav());
    return Response.json({ text: '  Der Test ist verständlich. \n' });
  });
  const bytes = wav({ metadata: 'private WAV header tag' });
  const result = await transcribeGroqVoice(request(bytes, { 'Content-Length': String(bytes.length) }), env);
  assert.deepEqual(result, { text: 'Der Test ist verständlich.' });
  assert.equal(fetch.mock.callCount(), 1);
});

test('rejects invalid PCM headers, non-WAV audio and extended duration before sending audio', async t => {
  const fetch = forbidFetch(t);
  await assert.rejects(transcribeGroqVoice(request(Buffer.from('not a wave')), env), error(422, 'invalid_audio'));
  await assert.rejects(transcribeGroqVoice(request(wav(), { 'Content-Type': 'audio/webm' }), env), error(415, 'audio_type'));
  await assert.rejects(transcribeGroqVoice(request(wav(), { 'Content-Encoding': 'gzip' }), env), error(415, 'audio_type'));
  await assert.rejects(transcribeGroqVoice(request(wav(), { 'Content-Length': '1, 2' }), env), error(422, 'invalid_audio'));
  await assert.rejects(transcribeGroqVoice(request(wav(), { 'Content-Length': '44' }), env), error(422, 'invalid_audio'));
  const badByteRate = wav({ samples: 16_000 });
  badByteRate.writeUInt32LE(0x7fffffff, 28);
  await assert.rejects(transcribeGroqVoice(request(badByteRate), env), error(422, 'invalid_audio'));
  const truncated = wav();
  truncated.writeUInt32LE(0xffffffff, 40);
  await assert.rejects(transcribeGroqVoice(request(truncated), env), error(422, 'invalid_audio'));
  await assert.rejects(transcribeGroqVoice(request(wav({ samples: 16_000 * 90 + 1 })), env), /länger als 90 Sekunden/u);
  assert.equal(fetch.mock.callCount(), 0);
});

test('stops reading an oversize stream even without Content-Length and never uploads it', async t => {
  const fetch = forbidFetch(t);
  await assert.rejects(transcribeGroqVoice(request(wav(), { 'Content-Length': String(limit + 1) }), env), error(413, 'audio_limit'));
  let cancelled = false;
  const body = new ReadableStream({
    start(stream) {
      stream.enqueue(new Uint8Array(limit));
      stream.enqueue(new Uint8Array(1));
    },
    cancel() { cancelled = true; }
  });
  await assert.rejects(transcribeGroqVoice(request(body), env), error(413, 'audio_limit'));
  assert.ok(cancelled);
  assert.equal(fetch.mock.callCount(), 0);
});

test('maps provider status without forwarding upstream data and does not retry quota or auth failures', async t => {
  const cases = [
    [429, 429, 'quota', 27], [401, 503, 'configuration'], [402, 503, 'configuration'],
    [403, 503, 'configuration'], [400, 422, 'invalid_audio'], [413, 413, 'audio_limit'], [503, 502, 'upstream']
  ];
  let index = 0;
  const fetch = t.mock.method(globalThis, 'fetch', () => {
    const [status] = cases[index++];
    return new Response('private provider details ' + env.GROQ_API_KEY, { status, headers: { 'Retry-After': '27' } });
  });
  for (const [, status, code, retryAfter] of cases) {
    await assert.rejects(transcribeGroqVoice(request(), env), value => {
      assert.ok(error(status, code)(value));
      assert.equal(value.retryAfter, retryAfter);
      assert.doesNotMatch(value.message, /private provider|test-groq-secret/u);
      return true;
    });
  }
  assert.equal(fetch.mock.callCount(), cases.length);
});

test('rejects malformed or oversized provider results and does not disclose its configured secret', async t => {
  const results = [new Response('wrong output'), Response.json({ text: env.GROQ_API_KEY }),
    new Response('x'.repeat(129 * 1024)), Response.json({ text: 10 })];
  const fetch = t.mock.method(globalThis, 'fetch', () => results.shift());
  for (let index = 0; index < 4; index += 1) {
    await assert.rejects(transcribeGroqVoice(request(), env), error(502, 'invalid_response'));
  }
  assert.equal(fetch.mock.callCount(), 4);
});

test('forwards client cancellation and hides rejected redirects and network errors', async t => {
  const controller = new AbortController();
  let started;
  const entered = new Promise(resolve => { started = resolve; });
  const fetch = t.mock.method(globalThis, 'fetch', (url, { signal }) => {
    if (fetch.mock.callCount() > 0) throw new TypeError('redirect blocked: private location');
    return new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      started();
    });
  });
  const pending = transcribeGroqVoice(request(wav(), {}, controller.signal), env);
  await entered;
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  await assert.rejects(transcribeGroqVoice(request(), env), value =>
    error(502, 'upstream')(value) && !value.message.includes('private location'));
  assert.equal(fetch.mock.callCount(), 2);
});
