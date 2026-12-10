const TRANSCRIPTIONS = 'https://api.groq.com/openai/v1/audio/transcriptions';
const MODEL = 'whisper-large-v3-turbo';
const REQUEST_MS = 60_000;
const MAX_AUDIO_BYTES = 6 * 1024 * 1024;
const MAX_AUDIO_SECONDS = 90;
const MAX_RESPONSE_BYTES = 128 * 1024;
const WAV_TYPES = new Set(['audio/wav', 'audio/x-wav', 'audio/wave', 'audio/vnd.wave', 'application/octet-stream']);
const decoder = new TextDecoder('utf-8', { fatal: true });

export class GroqVoiceError extends Error {
  constructor(message, status, code, retryAfter) {
    super(message);
    this.name = 'GroqVoiceError';
    this.requestStatus = this.status = status;
    this.code = code;
    if (retryAfter !== undefined) this.retryAfter = retryAfter;
  }
}

function voiceKey(env) {
  if (typeof env.GROQ_API_KEY !== 'string') return '';
  const key = env.GROQ_API_KEY.trim();
  return /^[\x21-\x7e]+$/u.test(key) ? key : '';
}

export function groqVoiceStatus(env) {
  if (env.GROQ_FREE_ONLY !== 'true') {
    return { ready: false, message: 'Ein bestätigter Groq-Gratiszugang für Spracherkennung fehlt.' };
  }
  if (!voiceKey(env)) return { ready: false, message: 'Der Groq-Zugang für Spracherkennung fehlt am Worker.' };
  return { ready: true, message: 'Groq Whisper ist für einen bestätigten Gratiszugang eingerichtet.' };
}

function invalidAudio(message = 'Die Datei enthält keine unterstützte PCM-WAV-Aufnahme.') {
  return new GroqVoiceError(message, 422, 'invalid_audio');
}

function audioTooLarge() {
  return new GroqVoiceError('Die Aufnahme überschreitet 6 MiB.', 413, 'audio_limit');
}

function invalidResponse() {
  return new GroqVoiceError('Groq hat kein gültiges Transkript geliefert.', 502, 'invalid_response');
}

async function boundedBody(body, limit, overflow, signal) {
  const chunks = [];
  let size = 0;
  const reader = body.getReader();
  const cancel = () => { void reader.cancel(signal.reason).catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        void reader.cancel().catch(() => {});
        throw overflow();
      }
      chunks.push(value);
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let position = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, position);
    position += chunk.byteLength;
  }
  return bytes;
}

function waveParts(bytes) {
  if (bytes.length < 44) throw invalidAudio();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0) !== 0x52494646 || view.getUint32(8) !== 0x57415645 || view.getUint32(4, true) + 8 !== bytes.length) {
    throw invalidAudio();
  }
  let format;
  let data;
  let position = 12;
  let chunks = 0;
  while (position < bytes.length) {
    if (position + 8 > bytes.length || ++chunks > 128) throw invalidAudio();
    const kind = view.getUint32(position);
    const size = view.getUint32(position + 4, true);
    const start = position + 8;
    position = start + size + size % 2;
    if (position > bytes.length) throw invalidAudio();
    if (kind === 0x666d7420) { // fmt
      if (format || size < 16 || view.getUint16(start, true) !== 1) throw invalidAudio();
      const channels = view.getUint16(start + 2, true);
      const rate = view.getUint32(start + 4, true);
      const byteRate = view.getUint32(start + 8, true);
      const align = view.getUint16(start + 12, true);
      const bits = view.getUint16(start + 14, true);
      if (![1, 2].includes(channels) || rate < 8000 || rate > 48000 || bits !== 16 ||
          align !== channels * 2 || byteRate !== rate * align) throw invalidAudio();
      format = { channels, rate, byteRate, align };
    } else if (kind === 0x64617461) { // data
      if (data || !size) throw invalidAudio();
      data = bytes.subarray(start, start + size);
    }
  }
  if (!format || !data || data.length % format.align) throw invalidAudio();
  if (data.length > format.byteRate * MAX_AUDIO_SECONDS) {
    throw invalidAudio('Die Aufnahme ist länger als 90 Sekunden.');
  }
  return { ...format, data };
}

function wavBlob({ channels, rate, byteRate, align, data }) {
  const header = new DataView(new ArrayBuffer(44));
  header.setUint32(0, 0x52494646);
  header.setUint32(4, data.length + 36, true);
  header.setUint32(8, 0x57415645);
  header.setUint32(12, 0x666d7420);
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, channels, true);
  header.setUint32(24, rate, true);
  header.setUint32(28, byteRate, true);
  header.setUint16(32, align, true);
  header.setUint16(34, 16, true);
  header.setUint32(36, 0x64617461);
  header.setUint32(40, data.length, true);
  // Rebuild the header so the provider receives audio only, without attached WAV metadata.
  return new Blob([header.buffer, data], { type: 'audio/wav' });
}

function parseRetryAfter(value) {
  if (!value) return undefined;
  const seconds = /^\d+$/u.test(value) ? Number(value) : Math.ceil((Date.parse(value) - Date.now()) / 1000);
  return Number.isSafeInteger(seconds) && seconds >= 0 ? seconds : undefined;
}

function upstreamError(response) {
  if (response.status === 429) {
    return new GroqVoiceError('Das kostenlose Groq-Kontingent für Spracherkennung ist derzeit nicht verfügbar.',
      429, 'quota', parseRetryAfter(response.headers.get('Retry-After')));
  }
  if (response.status === 413) return audioTooLarge();
  if ([400, 415, 422].includes(response.status)) return invalidAudio('Groq konnte die PCM-WAV-Aufnahme nicht lesen.');
  if ([401, 402, 403, 404].includes(response.status)) {
    return new GroqVoiceError('Der kostenlose Groq-Zugang für Spracherkennung wurde abgelehnt.', 503, 'configuration');
  }
  return new GroqVoiceError('Groq-Spracherkennung ist vorübergehend nicht erreichbar.', 502, 'upstream');
}

async function readAudio(request, signal) {
  const contentType = request.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
  const encoding = request.headers.get('Content-Encoding');
  if (!WAV_TYPES.has(contentType) || (encoding && encoding.toLowerCase() !== 'identity')) {
    throw new GroqVoiceError('Für Groq wird eine PCM-WAV-Aufnahme erwartet.', 415, 'audio_type');
  }
  const declared = request.headers.get('Content-Length');
  if (declared !== null && !/^\d+$/u.test(declared)) throw invalidAudio('Die Anfrage hat eine ungültige Dateilänge.');
  if (declared !== null && Number(declared) > MAX_AUDIO_BYTES) throw audioTooLarge();
  if (!request.body) throw invalidAudio('Die Anfrage enthält keine Aufnahme.');
  const bytes = await boundedBody(request.body, MAX_AUDIO_BYTES, audioTooLarge, signal).catch(error => {
    signal.throwIfAborted();
    if (error instanceof GroqVoiceError) throw error;
    throw invalidAudio('Die Aufnahme konnte nicht vollständig gelesen werden.');
  });
  if (declared !== null && Number(declared) !== bytes.length) throw invalidAudio('Die Aufnahme wurde nicht vollständig übertragen.');
  return wavBlob(waveParts(bytes));
}

export async function transcribeGroqVoice(request, env) {
  if (request.headers.get('X-Voice-Consent') !== 'groq-free') {
    throw new GroqVoiceError('Bestätige die kostenlose Groq-Spracherkennung vor dem Senden der Aufnahme.', 403, 'consent');
  }
  const availability = groqVoiceStatus(env);
  if (!availability.ready) throw new GroqVoiceError(availability.message, 503, 'configuration');
  const key = voiceKey(env);
  const deadline = AbortSignal.timeout(REQUEST_MS);
  const signal = AbortSignal.any([request.signal, deadline]);
  try {
    const blob = await readAudio(request, signal);
    const form = new FormData();
    form.set('file', blob, 'aufnahme.wav');
    form.set('model', MODEL);
    form.set('language', 'de');
    form.set('response_format', 'json');
    form.set('temperature', '0');
    const response = await fetch(TRANSCRIPTIONS, {
      method: 'POST', headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' },
      body: form, signal, redirect: 'error'
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw upstreamError(response);
    }
    if (!response.body) throw invalidResponse();
    let data;
    try {
      const body = await boundedBody(response.body, MAX_RESPONSE_BYTES, invalidResponse, signal);
      data = JSON.parse(decoder.decode(body));
    } catch (error) {
      signal.throwIfAborted();
      throw invalidResponse();
    }
    if (typeof data?.text !== 'string' || data.text.length > 20_000 || data.text.includes('\0') || data.text.includes(key)) {
      throw invalidResponse();
    }
    return { text: data.text.trim() };
  } catch (error) {
    if (request.signal.aborted) throw request.signal.reason;
    if (deadline.aborted) throw new GroqVoiceError('Zeitlimit bei der Groq-Spracherkennung erreicht.', 504, 'timeout');
    if (error instanceof GroqVoiceError) throw error;
    throw new GroqVoiceError('Groq-Spracherkennung ist vorübergehend nicht erreichbar.', 502, 'upstream');
  }
}
