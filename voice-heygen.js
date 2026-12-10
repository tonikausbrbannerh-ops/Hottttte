const ORIGIN = 'https://api.heygen.com';
const VOICES_PATH = '/v3/models/audio/voices?type=private&limit=100';
const STREAM_PATH = '/v3/models/audio/tts/stream';
const FREE_MODEL = 'heygen-voice-1-turbo-free';
const PAID_MODELS = new Set(['heygen-voice-1', 'heygen-voice-1-turbo']);
const MAX_TEXT = 10_000;
const MAX_REQUEST_BYTES = 12 * MAX_TEXT + 512;
const MAX_ERROR_BYTES = 8192;
const MAX_DIRECTORY_BYTES = 2 * 1024 * 1024;
const MAX_DIRECTORY_PAGES = 20;
const MAX_PART_BYTES = 4 * 1024 * 1024;
const MAX_AUDIO_BYTES = 96 * 1024 * 1024;
const MAX_EVENT_LENGTH = 4 * Math.ceil(MAX_PART_BYTES / 3) + 8192;
const MAX_AUDIO_PARTS = 256;
const STATUS_TIMEOUT_MS = 20_000;
const STREAM_TIMEOUT_MS = 180_000;
const IDLE_TIMEOUT_MS = 15_000;
const VOICE_CACHE_MS = 60_000;
const voiceCache = new Map();
const encoder = new TextEncoder();
const unavailable = 'HeyGen ist auf diesem Worker nicht freigegeben.';

class VoiceError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function configuration(env) {
  if (env.HOTTEAI_HEYGEN_ENABLED !== 'true') return null;
  const key = typeof env.HEYGEN_API_KEY === 'string' ? env.HEYGEN_API_KEY.trim() : '';
  const voice = typeof env.HOTTEAI_HEYGEN_VOICE_ID === 'string' ? env.HOTTEAI_HEYGEN_VOICE_ID.trim() : '';
  const model = String(env.HOTTEAI_HEYGEN_MODEL ?? FREE_MODEL).trim();
  if (!/^[!-~]{1,2048}$/.test(key) || !/^[\w-]{1,128}$/.test(voice)) return null;
  if (model === FREE_MODEL) return {key, voice, model, mode: 'free'};
  if (PAID_MODELS.has(model) && env.HOTTEAI_HEYGEN_ALLOW_PAID === 'true') return {key, voice, model, mode: 'paid'};
  return null;
}

function deadline(parent, total) {
  const controller = new AbortController();
  const signals = [controller.signal, AbortSignal.timeout(total)];
  if (parent) signals.push(parent);
  return {controller, signal: AbortSignal.any(signals)};
}

function safeError(error, signal) {
  if (error instanceof VoiceError) return error;
  if (signal?.reason?.name === 'TimeoutError' || error?.name === 'TimeoutError') {
    return new VoiceError(504, 'HeyGen hat das Zeitlimit erreicht. Der Auftrag wurde nicht erneut gesendet.');
  }
  if (signal?.aborted || error?.name === 'AbortError') return new VoiceError(499, 'Die HeyGen-Anfrage wurde abgebrochen.');
  return new VoiceError(502, 'Die HeyGen-Verbindung ist fehlgeschlagen. Der Auftrag wurde nicht erneut gesendet.');
}

async function boundedIO(flight, operation) {
  const {signal, controller} = flight;
  if (signal.aborted) throw safeError(signal.reason, signal);
  const timer = setTimeout(() => controller.abort(new DOMException('HeyGen timeout', 'TimeoutError')), IDLE_TIMEOUT_MS);
  let abort;
  const interrupted = new Promise((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, {once: true});
  });
  try {
    const result = await Promise.race([operation(), interrupted]);
    signal.throwIfAborted();
    return result;
  } catch (error) {
    throw safeError(error, signal);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
}

async function requestProvider(config, flight, method, path, accept, body) {
  const headers = {'X-Api-Key': config.key, Accept: accept, 'Accept-Encoding': 'identity'};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await boundedIO(flight, () => fetch(ORIGIN + path, {
    method, headers, body, signal: flight.signal, redirect: 'manual'
  }));
  const type = response.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
  if (response.status === 402 && config.mode === 'free' && path === STREAM_PATH && type === 'application/json') {
    const data = await readJson(response.body, reader => boundedIO(flight, () => reader.read()), MAX_ERROR_BYTES, 502,
      'HeyGen hat keine verwertbare Fehlermeldung geliefert.').catch(() => null);
    if (data?.error?.code === 'insufficient_credit' && data.error.param === 'model') {
      throw new VoiceError(402, 'Die kostenlosen HeyGen-Aufrufe dieses Workspaces sind aufgebraucht.', 'quota');
    }
    throw new VoiceError(402, 'HeyGen hat den Auftrag wegen einer Kontobeschränkung abgelehnt.');
  }
  if (response.status !== 200) {
    void response.body?.cancel().catch(() => {});
    const status = response.status;
    if (status === 402) throw new VoiceError(402, 'HeyGen hat den Auftrag wegen einer Kontobeschränkung abgelehnt.');
    if (status === 429) throw new VoiceError(429, 'HeyGen hat das Anfragelimit erreicht. Der Auftrag wurde nicht erneut gesendet.');
    if (status === 401 || status === 403) throw new VoiceError(502, 'HeyGen hat den Zugang oder die Stimme abgelehnt.');
    throw new VoiceError(502, 'HeyGen hat keine verwertbare Antwort geliefert. Der Auftrag wurde nicht erneut gesendet.');
  }
  if (type !== accept || !response.body) {
    void response.body?.cancel().catch(() => {});
    throw new VoiceError(502, 'HeyGen hat ein unerwartetes Antwortformat geliefert.');
  }
  return response.body;
}

async function readJson(body, read, limit, errorStatus, errorMessage) {
  const reader = body?.getReader();
  if (!reader) throw new VoiceError(errorStatus, errorMessage);
  const decoder = new TextDecoder('utf-8', {fatal: true});
  const parts = [];
  let length = 0;
  try {
    for (;;) {
      const {done, value} = await read(reader);
      if (done) break;
      length += value.byteLength;
      if (length > limit) throw new VoiceError(errorStatus === 400 ? 413 : errorStatus, errorMessage);
      parts.push(decoder.decode(value, {stream: true}));
    }
    return JSON.parse(parts.join('') + decoder.decode());
  } catch (error) {
    if (error instanceof VoiceError) throw error;
    throw new VoiceError(errorStatus, errorMessage);
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function verifyPrivateVoice(config, flight) {
  const fingerprint = await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify([config.key, config.voice, config.model])));
  const cacheKey = btoa(String.fromCharCode(...new Uint8Array(fingerprint)));
  if (voiceCache.get(cacheKey) > Date.now()) return;
  const tokens = new Set();
  let path = VOICES_PATH;
  for (let pageIndex = 0; pageIndex < MAX_DIRECTORY_PAGES; pageIndex++) {
    const body = await requestProvider(config, flight, 'GET', path, 'application/json');
    const page = await readJson(body, reader => boundedIO(flight, () => reader.read()), MAX_DIRECTORY_BYTES, 502,
      'HeyGen hat keine gültige Stimmenliste geliefert.');
    if (!Array.isArray(page?.data)) throw new VoiceError(502, 'HeyGen hat keine gültige Stimmenliste geliefert.');
    const entry = page.data.find(voice => voice?.voice_id === config.voice);
    if (entry) {
      if (entry.status !== 'ACTIVE' || !['instant', 'professional'].includes(entry.mode)) {
        throw new VoiceError(403, 'Die konfigurierte private HeyGen-Stimme ist nicht aktiv.');
      }
      if (entry.mode === 'professional' && config.model !== 'heygen-voice-1') {
        throw new VoiceError(403, 'Diese professionelle HeyGen-Stimme benötigt das Standardmodell mit Kostenfreigabe.');
      }
      voiceCache.delete(cacheKey);
      voiceCache.set(cacheKey, Date.now() + VOICE_CACHE_MS);
      if (voiceCache.size > 64) voiceCache.delete(voiceCache.keys().next().value);
      return;
    }
    if (page.has_more === false) break;
    const token = page.next_token;
    if (page.has_more !== true || typeof token !== 'string' || !token || token.length > 1024 || tokens.has(token)) {
      throw new VoiceError(502, 'HeyGen hat eine ungültige Fortsetzung für die Stimmenliste geliefert.');
    }
    tokens.add(token);
    path = VOICES_PATH + '&token=' + encodeURIComponent(token);
  }
  throw new VoiceError(403, 'Die konfigurierte Stimme gehört nicht zu den abrufbaren privaten HeyGen-Stimmen.');
}

function canonicalAudio(encoded) {
  const invalid = () => new VoiceError(502, 'HeyGen hat keinen gültigen PCM-WAV-Abschnitt geliefert.');
  if (typeof encoded !== 'string' || !encoded || encoded.length > MAX_EVENT_LENGTH) throw invalid();
  let bytes;
  try {
    if (typeof Uint8Array.fromBase64 === 'function') bytes = Uint8Array.fromBase64(encoded);
    else {
      const binary = atob(encoded);
      bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
    }
  } catch { throw invalid(); }
  if (bytes.length < 44 || bytes.length > MAX_PART_BYTES) throw invalid();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const riffEnd = view.getUint32(4, true) + 8;
  if (view.getUint32(0) !== 0x52494646 || view.getUint32(8) !== 0x57415645 || riffEnd !== bytes.length) throw invalid();
  let format = false;
  let pcm;
  let cursor = 12;
  while (cursor + 8 <= riffEnd) {
    const type = view.getUint32(cursor);
    const size = view.getUint32(cursor + 4, true);
    const start = cursor + 8;
    const end = start + size;
    cursor = end + (size % 2);
    if (cursor > riffEnd) throw invalid();
    if (type === 0x666d7420) {
      if (format || size < 16 || view.getUint16(start, true) !== 1 || view.getUint16(start + 2, true) !== 1 ||
          view.getUint32(start + 4, true) !== 44100 || view.getUint32(start + 8, true) !== 88200 ||
          view.getUint16(start + 12, true) !== 2 || view.getUint16(start + 14, true) !== 16) throw invalid();
      format = true;
    } else if (type === 0x64617461) {
      if (!format || pcm || !size || size % 2) throw invalid();
      pcm = bytes.subarray(start, end);
    }
  }
  if (cursor !== riffEnd || !pcm) throw invalid();
  if (bytes.length === pcm.length + 44 && pcm.byteOffset === bytes.byteOffset + 44) {
    return {audio: encoded, bytes: bytes.length};
  }
  const wav = new Uint8Array(44 + pcm.length);
  const header = new DataView(wav.buffer);
  header.setUint32(0, 0x52494646);
  header.setUint32(4, wav.length - 8, true);
  header.setUint32(8, 0x57415645);
  header.setUint32(12, 0x666d7420);
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 1, true);
  header.setUint32(24, 44100, true);
  header.setUint32(28, 88200, true);
  header.setUint16(32, 2, true);
  header.setUint16(34, 16, true);
  header.setUint32(36, 0x64617461);
  header.setUint32(40, pcm.length, true);
  wav.set(pcm, 44);
  if (typeof wav.toBase64 === 'function') return {audio: wav.toBase64(), bytes: wav.length};
  const parts = [];
  for (let offset = 0; offset < wav.length; offset += 16384) {
    parts.push(String.fromCharCode(...wav.subarray(offset, offset + 16384)));
  }
  return {audio: btoa(parts.join('')), bytes: wav.length};
}

async function* ssePayloads(reader, flight) {
  const decoder = new TextDecoder('utf-8', {fatal: true});
  let pending = '';
  let fields = [];
  let length = 0;
  for (;;) {
    const {value, done} = await boundedIO(flight, () => reader.read());
    if (done) return;
    pending += decoder.decode(value, {stream: true});
    let start = 0;
    for (let end; (end = pending.indexOf('\n', start)) !== -1; start = end + 1) {
      if (end - start > MAX_EVENT_LENGTH) throw new VoiceError(502, 'Ein HeyGen-Audioabschnitt überschreitet das Übertragungslimit.');
      const line = pending.slice(start, end).replace(/\r$/, '');
      if (!line && fields.length) {
        yield fields.join('\n');
        fields = [];
        length = 0;
      } else if (line.startsWith('data:')) {
        const data = line.slice(line[5] === ' ' ? 6 : 5);
        length += data.length + 1;
        if (length > MAX_EVENT_LENGTH) throw new VoiceError(502, 'Ein HeyGen-Audioabschnitt überschreitet das Übertragungslimit.');
        fields.push(data);
      }
    }
    pending = pending.slice(start);
    if (pending.length > MAX_EVENT_LENGTH) throw new VoiceError(502, 'Ein HeyGen-Audioabschnitt überschreitet das Übertragungslimit.');
  }
}

async function* audioEvents(reader, flight) {
  let index = 0;
  let total = 0;
  for await (const data of ssePayloads(reader, flight)) {
    if (data === '[DONE]') {
      if (!index) throw new VoiceError(502, 'HeyGen hat kein Audio erzeugt.');
      return;
    }
    let item;
    try { item = JSON.parse(data); } catch { throw new VoiceError(502, 'HeyGen hat ungültige Audiodaten gesendet.'); }
    if (item?.type === 'error') throw new VoiceError(502, 'HeyGen hat die Sprachausgabe unterbrochen. Der Auftrag wurde nicht erneut gesendet.');
    if (item?.type !== 'audio' || item.part_index !== index) throw new VoiceError(502, 'HeyGen hat einen unerwarteten Audioabschnitt geliefert.');
    const {audio, bytes} = canonicalAudio(item.audio);
    total += bytes;
    if (index >= MAX_AUDIO_PARTS || total > MAX_AUDIO_BYTES) throw new VoiceError(502, 'Das HeyGen-Audio überschreitet das Übertragungslimit.');
    yield {type: 'audio', part_index: index, audio};
    index++;
  }
  throw new VoiceError(502, 'Die HeyGen-Übertragung wurde vorzeitig beendet. Der Auftrag wurde nicht erneut gesendet.');
}

function replyStream(body, flight) {
  const reader = body.getReader();
  const events = audioEvents(reader, flight);
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return new ReadableStream({
    async pull(controller) {
      try {
        const {value, done} = await events.next();
        if (closed) return;
        controller.enqueue(encoder.encode('data: ' + (done ? '[DONE]' : JSON.stringify(value)) + '\n\n'));
        if (done) {
          close();
          controller.close();
        }
      } catch (error) {
        if (closed) return;
        const failure = safeError(error, flight.signal);
        const payload = {type: 'error', detail: failure.message, status: failure.status};
        controller.enqueue(encoder.encode('data: ' + JSON.stringify(payload) + '\n\n'));
        close();
        controller.close();
      }
    },
    cancel(reason) {
      flight.controller.abort(reason);
      close();
      void events.return().catch(() => {});
    }
  });
}

export async function heygenVoiceStatus(env, signal) {
  const config = configuration(env);
  if (!config) return {ready: false, mode: null, message: unavailable, remaining: null};
  const flight = deadline(signal, STATUS_TIMEOUT_MS);
  try {
    await verifyPrivateVoice(config, flight);
    return {ready: true, mode: config.mode, message: 'Die private HeyGen-Stimme ist verfügbar.', remaining: null};
  } catch (error) {
    return {ready: false, mode: config.mode, message: safeError(error, flight.signal).message, remaining: null};
  }
}

export async function synthesizeHeyGenVoice(request, env) {
  const config = configuration(env);
  const flight = deadline(request.signal, STREAM_TIMEOUT_MS);
  try {
    if (!config) throw new VoiceError(503, unavailable);
    if (request.method !== 'POST') throw new VoiceError(405, 'Diese Route erwartet eine POST-Anfrage.');
    if (request.headers.get('X-Voice-Consent') !== 'heygen-' + config.mode) {
      throw new VoiceError(403, 'Bestätige die konfigurierte HeyGen-Nutzung ausdrücklich vor der Sprachausgabe.');
    }
    if (request.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
      throw new VoiceError(415, 'Erwartet wird ein JSON-Textauftrag.');
    }
    const invalid = 'Erwartet wird ein gültiger HeyGen-Text mit 1 bis 10.000 Zeichen.';
    if (Number(request.headers.get('Content-Length') || 0) > MAX_REQUEST_BYTES) throw new VoiceError(413, invalid);
    const data = await readJson(request.body, reader => boundedIO(flight, () => reader.read()), MAX_REQUEST_BYTES, 400, invalid);
    const text = typeof data?.text === 'string' ? data.text.trim() : '';
    if (!text || [...text].length > MAX_TEXT || text.includes('\0') || /\p{Surrogate}/u.test(text)) throw new VoiceError(400, invalid);
    await verifyPrivateVoice(config, flight);
    const body = JSON.stringify({model: config.model, voice_id: config.voice, text, language: 'de', with_timestamps: false});
    const response = await requestProvider(config, flight, 'POST', STREAM_PATH, 'text/event-stream', body);
    return new Response(replyStream(response, flight), {headers: {
      'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform',
      'X-Content-Type-Options': 'nosniff', 'X-Accel-Buffering': 'no'
    }});
  } catch (error) {
    const failure = safeError(error, flight.signal);
    return Response.json({error: failure.message, ...(failure.code && {code: failure.code})}, {
      status: failure.status, headers: {'Cache-Control': 'no-store'}
    });
  }
}
