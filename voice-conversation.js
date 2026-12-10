import {speechSegments, speechText} from './speech.js';
import {clearVoiceDraft, loadVoiceDraft, storeVoiceDraft} from './voice-profile-store.js';

const MAX_PROFILE_BYTES = 20 * 1024 * 1024;
const MAX_AUDIO_BYTES = 6 * 1024 * 1024;
const MAX_TRANSCRIPTION_SECONDS = 90;
const MAX_PROFILE_SECONDS = 30;
const MAX_TURN_SECONDS = 30;
const OUTPUT_RATE = 16000;
const SERVICE_KEY = 'hotteai-voice-service';
const CONNECTION_KEY = 'hotteai-voice-connection';
const LISTENING = 'Ich höre zu …';
const ECHO_TAIL_MS = 260;
const CLOUD_PROBE_CACHE_MS = 12000;
const SERVICE_BUSY_DELAYS = [300, 750, 1500, 3000, 5000];
const HEYGEN_TEXT_LIMIT = 10000;
const MAX_SPEECH_BYTES = 24 * 1024 * 1024;
const MAX_STREAM_PART = 6 * 1024 * 1024;
const MAX_STREAM_BYTES = 64 * 1024 * 1024;
const STREAM_STALL_MS = 60000;
const VOICE_TEST_TEXT = 'Hallo, hier ist HotteAI. Dies ist eine Hörprobe mit deiner eingerichteten Stimme.';

function voiceOrigin(value) {
  let url;
  try { url = new URL(value); } catch { throw Error('Gib die vollständige Adresse deines Sprachdienstes ein.'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) ||
      url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw Error('Verwende eine HTTPS-Adresse ohne Zusatzpfad. HTTP ist für den Dienst auf diesem Gerät möglich.');
  }
  return url.origin;
}

function micError(error) {
  const messages = {
    NotAllowedError: 'Mikrofonzugriff wurde verweigert. Erlaube das Mikrofon in den Website-Einstellungen.',
    NotFoundError: 'Der Browser hat kein Mikrofon gefunden.',
    NotReadableError: 'Das Mikrofon ist belegt oder antwortet nicht.',
    OverconstrainedError: 'Das Mikrofon unterstützt die benötigte Aufnahme nicht.',
    SecurityError: 'Diese Seite darf das Mikrofon nicht öffnen. Verwende eine sichere HTTPS-Adresse.'
  };
  return Error(messages[error?.name] || error?.message || 'Das Mikrofon konnte nicht geöffnet werden.');
}

function closeAudio(context) {
  if (context?.state !== 'closed') void context?.close().catch(() => {});
}

function audioContext() {
  const Context = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!Context) throw Error('Dieser Browser unterstützt keine Web-Audio-Wiedergabe.');
  return new Context();
}

function retryDelay(milliseconds, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    }, milliseconds);
    const cancel = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener('abort', cancel, {once: true});
  });
}

function checkWav(audio) {
  const header = new Uint8Array(audio, 0, Math.min(12, audio.byteLength));
  const riff = header.length === 12 && String.fromCharCode(...header.slice(0, 4)) === 'RIFF' &&
    String.fromCharCode(...header.slice(8, 12)) === 'WAVE';
  if (!riff || audio.byteLength > MAX_SPEECH_BYTES) throw Error('Der Sprachdienst hat keine gültige WAV-Antwort geliefert.');
  return audio;
}

async function callService(service, path, {method = 'GET', body, type, consent, signal, timeout = 90000, consume} = {}) {
  if (!service) throw Error('Verbinde zuerst deinen Sprachdienst.');
  const direct = path.startsWith('/voice/');
  signal?.throwIfAborted();
  const control = new AbortController();
  const cancel = () => control.abort(signal.reason);
  const timer = setTimeout(() => control.abort(new DOMException('Zeitlimit', 'TimeoutError')), timeout);
  signal?.addEventListener('abort', cancel, {once: true});
  const headers = {Authorization: 'Bearer ' + service.token};
  if (type) headers['Content-Type'] = type;
  if (consent) headers['X-Voice-Consent'] = consent;
  if (consume) headers.Accept = 'text/event-stream';
  try {
    const response = await fetch(service.origin + path, {
      method, headers, body, signal: control.signal, credentials: 'omit', cache: 'no-store',
      redirect: 'error', referrerPolicy: 'no-referrer'
    });
    if (!response.ok) {
      const details = await response.json().catch(() => ({}));
      const messages = {
        401: direct ? 'Der Chat-Worker hat den Zugang abgelehnt. Prüfe deinen vorhandenen Chat-Zugang.'
          : 'Zugangscode abgelehnt. Prüfe den Zugangscode des Sprachdienstes.',
        403: direct ? 'Zugang verweigert. Prüfe die Freigabe für deine HotteAI-GitHub-Pages-Adresse am Chat-Worker.'
          : 'Zugang verweigert. Prüfe die Freigabe für diese HotteAI-Adresse am Sprachdienst.',
        413: 'Die Audiodatei ist für den Sprachdienst zu groß.',
        429: 'Der Sprachdienst verarbeitet gerade eine andere Anfrage.'
      };
      const detail = typeof details.error === 'string' && details.error.slice(0, 300);
      const unsupported = path === '/voice/health' && response.status === 404
        ? 'Richte die direkte Sprachverbindung am Chat-Worker ein oder wähle den privaten Sprachdienst.' : '';
      const error = Error(unsupported || (response.status !== 401 && (consume || direct) && detail) || messages[response.status] || detail ||
        'Der Sprachdienst meldet HTTP ' + response.status + '.');
      error.status = response.status;
      error.code = typeof details.code === 'string' ? details.code : '';
      error.temporary = response.status === 429 || response.status === 408 || response.status >= 500;
      throw error;
    }
    if (consume) {
      clearTimeout(timer);
      return await consume(response, control.signal);
    }
    if (path === '/synthesize') {
      if (Number(response.headers.get('Content-Length') || 0) > MAX_SPEECH_BYTES) throw Error('Die erzeugte Antwort ist zu groß.');
      return checkWav(await response.arrayBuffer());
    }
    const result = await response.json().catch(() => null);
    if (!result || typeof result !== 'object') throw Error('Der Sprachdienst hat eine ungültige Antwort geliefert.');
    return result;
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    if (control.signal.reason?.name === 'TimeoutError') {
      throw Object.assign(Error(direct ? 'Der Chat-Worker hat zu lange gebraucht.' : 'Der Sprachdienst hat zu lange gebraucht.'), {temporary: true});
    }
    if (error instanceof TypeError) {
      const message = direct
        ? 'Der Chat-Worker ist für die Sprachfunktion nicht erreichbar. Prüfe den vorhandenen Chat-Zugang und die Freigabe deiner HotteAI-GitHub-Pages-Adresse.'
        : 'Der Sprachdienst ist nicht erreichbar. Prüfe Adresse, HTTPS und die Freigabe für diese HotteAI-Adresse.';
      throw Object.assign(Error(message), {temporary: true});
    }
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

function wavRecord(frames, sourceRate) {
  const length = frames.reduce((sum, frame) => sum + frame.length, 0);
  const input = new Float32Array(length);
  let offset = 0;
  for (const frame of frames) {
    input.set(frame, offset);
    offset += frame.length;
  }
  const ratio = sourceRate / OUTPUT_RATE;
  const count = Math.floor(length / ratio);
  const bytes = new ArrayBuffer(44 + count * 2);
  const view = new DataView(bytes);
  for (const [position, label] of [[0, 'RIFF'], [8, 'WAVE'], [12, 'fmt '], [36, 'data']]) {
    for (let index = 0; index < label.length; index++) view.setUint8(position + index, label.charCodeAt(index));
  }
  view.setUint32(4, bytes.byteLength - 8, true);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, OUTPUT_RATE, true);
  view.setUint32(28, OUTPUT_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  view.setUint32(40, count * 2, true);
  for (let index = 0; index < count; index++) {
    const start = index * ratio;
    const left = Math.floor(start);
    let sample = 0;
    if (ratio > 1) {
      const end = Math.min(input.length, start + ratio);
      for (let position = left; position < Math.ceil(end); position++) {
        sample += input[position] * (Math.min(position + 1, end) - Math.max(position, start));
      }
      sample /= end - start;
    } else sample = input[left] + ((input[left + 1] ?? input[left]) - input[left]) * (start - left);
    sample = Math.min(1, Math.max(-1, sample));
    view.setInt16(44 + index * 2, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
  }
  return new Blob([bytes], {type: 'audio/wav'});
}

function canonicalRecording(header) {
  if (header.byteLength < 44) return false;
  const view = new DataView(header);
  return view.getUint32(0) === 0x52494646 && view.getUint32(8) === 0x57415645 &&
    view.getUint32(12) === 0x666d7420 && view.getUint32(16, true) === 16 &&
    view.getUint16(20, true) === 1 && view.getUint16(22, true) === 1 &&
    view.getUint32(24, true) === OUTPUT_RATE && view.getUint16(34, true) === 16 &&
    view.getUint32(36) === 0x64617461;
}

async function prepareCloudRecording(file, signal) {
  if (canonicalRecording(await file.slice(0, 44).arrayBuffer())) {
    signal?.throwIfAborted();
    return file;
  }
  const context = audioContext();
  try {
    const bytes = await file.arrayBuffer();
    signal?.throwIfAborted();
    const audio = await context.decodeAudioData(bytes);
    signal?.throwIfAborted();
    if (audio.duration > MAX_TRANSCRIPTION_SECONDS) throw Error('Für die Spracherkennung sind maximal 90 Sekunden pro Aufnahme möglich.');
    const mono = new Float32Array(audio.length);
    for (let channel = 0; channel < audio.numberOfChannels; channel++) {
      const samples = audio.getChannelData(channel);
      for (let index = 0; index < mono.length; index++) mono[index] += samples[index] / audio.numberOfChannels;
    }
    return wavRecord([mono], audio.sampleRate);
  } catch (error) {
    signal?.throwIfAborted();
    if (error?.name === 'EncodingError' || error?.name === 'NotSupportedError') {
      throw Error('Wähle für den Chat-Worker eine WAV-Datei oder ein vom Browser unterstütztes Audioformat.');
    }
    throw error;
  } finally { closeAudio(context); }
}

class SpeechGate {
  constructor(rate, begin, end) {
    this.rate = rate;
    this.begin = begin;
    this.end = end;
    this.noise = 0.003;
    this.reset();
  }

  reset() {
    this.lead = [];
    this.leadMs = 0;
    this.streak = [];
    this.streakMs = 0;
    this.frames = null;
    this.elapsed = 0;
    this.quiet = 0;
  }

  feed(frame, playback, echoSafe) {
    if (playback && !echoSafe && !this.frames) { this.reset(); return; }
    const ms = frame.length * 1000 / this.rate;
    let power = 0;
    for (const sample of frame) power += sample * sample;
    const rms = Math.sqrt(power / frame.length);
    const floor = Math.min(0.06, this.noise * 3);
    const voiced = rms >= Math.max(playback && !this.frames ? 0.028 : 0.010, floor);
    if (this.frames) {
      this.frames.push(frame);
      this.elapsed += ms;
      this.quiet = voiced ? 0 : this.quiet + ms;
      if (this.quiet >= 650 || this.elapsed >= MAX_TURN_SECONDS * 1000) {
        const frames = this.frames;
        let trim = this.quiet - 150;
        while (trim > 0 && frames.length > 1) {
          const lastMs = frames.at(-1).length * 1000 / this.rate;
          if (lastMs > trim) break;
          frames.pop();
          trim -= lastMs;
        }
        this.reset();
        this.end(frames);
      }
      return;
    }
    if (!voiced) {
      if (!playback) this.noise = this.noise * 0.97 + rms * 0.03;
      this.streak = [];
      this.streakMs = 0;
    }
    if (!playback) {
      this.lead.push(frame);
      this.leadMs += ms;
      while (this.leadMs > 220) this.leadMs -= this.lead.shift().length * 1000 / this.rate;
    }
    if (!voiced) return;
    this.streak.push(frame);
    this.streakMs += ms;
    if (this.streakMs < (playback ? 200 : 100)) return;
    this.frames = playback ? this.streak.slice() : this.lead.slice();
    this.elapsed = playback ? this.streakMs : this.leadMs;
    this.begin();
  }
}

function stopTracks(stream) {
  for (const track of stream?.getTracks() ?? []) track.stop();
}

async function attachMicrophone(session, onFrame, onEnded) {
  if (!navigator.mediaDevices?.getUserMedia) throw Error('Mikrofonzugriff benötigt einen unterstützten Browser und eine sichere HTTPS-Adresse.');
  const {context, controller} = session;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({video: false, audio: {
      channelCount: {ideal: 1}, echoCancellation: true, noiseSuppression: true, autoGainControl: true
    }});
  } catch (error) { throw micError(error); }
  if (controller.signal.aborted) { stopTracks(stream); throw controller.signal.reason; }
  session.stream = stream;
  const track = stream.getAudioTracks()[0];
  if (!track) throw Error('Der Browser hat keinen Mikrofonkanal geöffnet.');
  track.addEventListener('ended', onEnded, {once: true});
  const echo = track.getSettings?.().echoCancellation;
  session.echoSafe = echo === true || (echo === undefined && navigator.mediaDevices.getSupportedConstraints?.().echoCancellation === true);
  session.micSource = context.createMediaStreamSource(stream);
  let capture;
  if (context.audioWorklet && typeof globalThis.AudioWorkletNode === 'function') {
    try {
      await context.audioWorklet.addModule(new URL('./voice-capture-worklet.js', import.meta.url));
      controller.signal.throwIfAborted();
      capture = new AudioWorkletNode(context, 'hotte-voice-capture', {
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1
      });
      capture.port.onmessage = event => onFrame(event.data);
    } catch (error) {
      if (controller.signal.aborted) throw error;
      if (capture) capture.port.close();
      capture = undefined;
    }
  }
  if (!capture && typeof context.createScriptProcessor === 'function') {
    capture = context.createScriptProcessor(1024, 1, 1);
    capture.onaudioprocess = event => onFrame(event.inputBuffer.getChannelData(0).slice());
  }
  if (!capture) throw Error('Dieser Browser unterstützt keine kontinuierliche Mikrofonaufnahme.');
  session.capture = capture;
  session.micSource.connect(capture);
  // The processor emits silence. Its connection drives capture without monitoring the mic.
  capture.connect(context.destination);
}

function detachMicrophone(session) {
  if (session.capture?.port) session.capture.port.close();
  else if (session.capture) session.capture.onaudioprocess = null;
  session.capture?.disconnect();
  session.micSource?.disconnect();
  stopTracks(session.stream);
  closeAudio(session.context);
}

function playback(context, buffer, signal, onStart, onEnd) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    const finish = error => {
      signal.removeEventListener('abort', cancel);
      source.onended = null;
      source.disconnect();
      onEnd?.();
      if (error) reject(error);
      else resolve();
    };
    const cancel = () => {
      source.onended = null;
      try { source.stop(); } catch { /* Playback may have just finished. */ }
      finish(signal.reason);
    };
    signal.addEventListener('abort', cancel, {once: true});
    source.onended = () => finish();
    try {
      source.start();
      onStart?.();
    } catch (error) { finish(error); }
  });
}

async function readStreamChunk(reader) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(Error('Der HeyGen-Audiostream liefert gerade keine weiteren Daten.'), {temporary: true})), STREAM_STALL_MS);
  });
  try { return await Promise.race([reader.read(), timeout]); }
  finally { clearTimeout(timer); }
}

async function* voiceStreamEvents(response, signal) {
  if (!response.body?.getReader || !/^text\/event-stream(?:;|$)/i.test(response.headers.get('Content-Type') || '')) {
    throw Error('Der Sprachdienst hat keinen HeyGen-Audiostream geliefert.');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const cancel = () => { void reader.cancel(signal.reason).catch(() => {}); };
  signal.addEventListener('abort', cancel, {once: true});
  let pending = '', searchFrom = 0, seen = 0, data = [], dataSize = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const {done, value} = await readStreamChunk(reader);
      signal.throwIfAborted();
      if (done) return;
      seen += value.byteLength;
      if (seen > MAX_STREAM_BYTES) throw Error('Der HeyGen-Audiostream ist zu groß.');
      pending += decoder.decode(value, {stream: true});
      let end, begin = 0;
      while ((end = pending.indexOf('\n', searchFrom)) !== -1) {
        const row = pending.slice(begin, end).replace(/\r$/, '');
        begin = searchFrom = end + 1;
        if (row === '') {
          if (data.length) yield data.join('\n');
          data = [];
          dataSize = 0;
        } else if (row.startsWith('data:')) {
          const value = row.slice(5).replace(/^ /, '');
          dataSize += value.length + 1;
          if (dataSize > MAX_STREAM_PART) throw Error('Ein HeyGen-Audioabschnitt ist zu groß.');
          data.push(value);
        }
      }
      pending = pending.slice(begin);
      if (pending.length + dataSize > MAX_STREAM_PART) throw Error('Ein HeyGen-Audioabschnitt ist zu groß.');
      searchFrom = pending.length;
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function speechPlaybackQueue(context, signal, onStart, onEnd) {
  const scheduled = new Set();
  let nextStart = 0;
  let wake;

  function changed(delay) {
    signal.throwIfAborted();
    return new Promise(resolve => {
      const timer = delay === undefined ? undefined : setTimeout(done, delay);
      function done() {
        clearTimeout(timer);
        if (wake === done) wake = undefined;
        resolve();
      }
      wake = done;
    });
  }

  function release(source) {
    if (!scheduled.delete(source)) return;
    source.onended = null;
    source.disconnect();
    if (!scheduled.size) onEnd?.();
    wake?.();
  }

  function stop() {
    for (const source of scheduled) {
      source.onended = null;
      try { source.stop(); } catch { /* The source may have just finished. */ }
      release(source);
    }
    wake?.();
  }

  async function enqueue(buffer) {
    if (!Number.isFinite(buffer.duration) || buffer.duration <= 0) throw Error('Ein HeyGen-Audioabschnitt ist leer.');
    while (scheduled.size) {
      const delay = Math.ceil((nextStart - context.currentTime - 4) * 1000);
      if (scheduled.size >= 6) await changed();
      else if (delay > 0) await changed(Math.min(delay, 500));
      else break;
    }
    signal.throwIfAborted();
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    const first = scheduled.size === 0;
    const start = nextStart > context.currentTime ? nextStart : context.currentTime + 0.035;
    scheduled.add(source);
    source.onended = () => release(source);
    try { source.start(start); }
    catch (error) { release(source); throw error; }
    nextStart = start + buffer.duration;
    if (first) onStart?.();
  }

  async function drain() {
    while (scheduled.size) await changed();
    signal.throwIfAborted();
  }

  signal.addEventListener('abort', stop, {once: true});
  return {enqueue, drain, close() { signal.removeEventListener('abort', stop); stop(); }};
}

async function playHeyGenStream(context, response, signal, onStart, onEnd) {
  const queue = speechPlaybackQueue(context, signal, onStart, onEnd);
  let nextPart = 0;
  let done = false;
  try {
    for await (const data of voiceStreamEvents(response, signal)) {
      if (data === '[DONE]') { done = true; break; }
      let event;
      try { event = JSON.parse(data); }
      catch { throw Error('Der Sprachdienst hat einen ungültigen HeyGen-Abschnitt geliefert.'); }
      if (event?.type === 'error') {
        throw Error(typeof event.detail === 'string' ? event.detail.slice(0, 300) : 'Der HeyGen-Audiostream wurde unterbrochen.');
      }
      if (event?.type !== 'audio' || event.part_index !== nextPart || typeof event.audio !== 'string') {
        throw Error('Die HeyGen-Audioabschnitte sind unvollständig oder in falscher Reihenfolge.');
      }
      let bytes;
      try { bytes = Uint8Array.from(atob(event.audio), value => value.charCodeAt(0)); }
      catch { throw Error('Ein HeyGen-Audioabschnitt ist beschädigt.'); }
      const audio = await context.decodeAudioData(checkWav(bytes.buffer));
      await queue.enqueue(audio);
      nextPart++;
    }
    if (!done || nextPart === 0) throw Error('Der HeyGen-Audiostream ist unvollständig.');
    await queue.drain();
  } finally { queue.close(); }
}

export function initVoiceConversation({
  onTurn, beforeOpen = () => {}, stopExistingSpeech = () => {},
  getCloudVoiceAccess = () => null,
  formatSpeech = text => speechText(text, 'standard')
}) {
  const element = id => document.getElementById(id);
  const dialog = element('voiceConversationDialog');
  const serviceForm = element('voiceServiceConnect');
  const address = element('voiceServiceUrl');
  const token = element('voiceServiceToken');
  const serviceMode = element('voiceServiceMode');
  const cloudCheck = element('voiceCloudCheck');
  const cloudStatus = element('voiceCloudStatus');
  const groqConsent = element('voiceCloudGroqConsent');
  const providerSelect = element('voiceOutputProvider');
  const settingsProvider = element('settingsVoiceOutputProvider');
  const settingsVoiceStatus = element('settingsVoiceOutputStatus');
  const heygenConsent = element('voiceHeyGenConsent');
  const useLocal = element('voiceUseLocal');
  const consent = element('voiceProfileConsent');
  const status = element('voiceConversationStatus');
  const profileStatus = element('voiceProfileStatus');
  const draftStatus = element('voiceDraftStatus');
  const fileInput = element('voiceProfileFile');
  const start = element('voiceConversationStart');
  const stopButton = element('voiceConversationStop');
  const interrupt = element('voiceConversationInterrupt');
  const record = element('voiceProfileRecord');
  const finish = element('voiceProfileFinish');
  const cancelRecord = element('voiceProfileCancel');
  const importButton = element('voiceProfileImport');
  const uploadButton = element('voiceProfileUpload');
  const deleteProfile = element('voiceProfileDelete');
  const voiceTest = element('voiceTest');
  const voiceTestStop = element('voiceTestStop');
  const voiceTestStatus = element('voiceTestStatus');
  let service;
  let profile = false;
  let sttReady = true;
  let cloneReady = true;
  let heygenMode;
  let voiceProvider = 'local';
  let heygenApproved = false;
  let connection = 'companion';
  let cloudAccess;
  let cloudHealth;
  let cloudProbe;
  let cloudCheckedAt = 0;
  let cloudHealthError = '';
  let cloudQuotaExhausted = false;
  let cloudHeygenApproved = false;
  let cloudGroqApproved = false;
  let cloudTranscriptionScope = new AbortController();
  let session;
  let solo;
  let operation;
  let testingVoice;
  let draft;
  let draftPlayback;
  let draftRevision = 0;

  try {
    address.value = localStorage.getItem(SERVICE_KEY) || '';
    if (localStorage.getItem(CONNECTION_KEY) === 'cloudflare') connection = 'cloudflare';
  } catch { /* Optional connection preferences. */ }
  consent.checked = false;
  const directMode = () => connection === 'cloudflare';
  const currentHeygenMode = () => directMode() ? cloudHealth?.heygen.mode : heygenMode;
  const currentHeygenApproval = () => directMode() ? cloudHeygenApproved : heygenApproved;
  const CHAT_ACCESS_REQUIRED = 'Richte zuerst den Chat-Zugang unter Einstellungen & Modelle ein.';

  function writeStatus(target, text, error = false) {
    if (target.textContent !== text) target.textContent = text;
    target.classList.toggle('error', error);
  }

  function initialStatus() {
    if (directMode()) {
      if (!cloudAccess) return CHAT_ACCESS_REQUIRED;
      if (cloudHealthError) return cloudHealthError;
      if (!cloudHealth) return 'Prüfe die direkte Sprachverbindung am Chat-Worker.';
      if (cloudQuotaExhausted) return 'Das Turbo-Free-Kontingent für HeyGen – Hotte ist ausgeschöpft.';
      if (!cloudHealth.heygen.ready) return cloudHealth.heygen.message || 'Richte HeyGen am Chat-Worker ein.';
      if (!cloudHeygenApproved) return 'Gib deine HeyGen-Stimme für diese Sitzung frei.';
      if (!cloudHealth.transcription.ready) return cloudHealth.transcription.message || 'Richte Groq für die Spracherkennung ein.';
      if (!cloudGroqApproved) return 'Gib die kostenlose Groq-Spracherkennung für diese Sitzung frei.';
      return 'Bereit für dein Sprachgespräch über den Chat-Worker.';
    }
    if (!service) return 'Verbinde deinen Sprachdienst.';
    if (voiceProvider === 'heygen') {
      if (!heygenApproved) return 'Gib deine HeyGen-Stimme für diese Sitzung frei.';
      return sttReady ? 'Bereit für dein Sprachgespräch mit deiner HeyGen-Stimme.'
        : 'Deine HeyGen-Stimme ist bereit. Für Sprachgespräche richte die Spracherkennung ein.';
    }
    if (!sttReady || !cloneReady) return 'Der Sprachdienst meldet, dass Modelle noch eingerichtet werden müssen.';
    return profile ? 'Bereit für dein Sprachgespräch.' : 'Hinterlege eine Stimmprobe für Antworten mit deiner Stimme.';
  }

  function outputReady() {
    if (directMode()) return Boolean(cloudAccess && !cloudProbe && !cloudQuotaExhausted && cloudHealth?.heygen.ready && cloudHeygenApproved);
    return Boolean(service && (voiceProvider === 'heygen' ? heygenMode && heygenApproved : profile && cloneReady));
  }

  function transcriptionReady() {
    if (directMode()) return Boolean(cloudAccess && !cloudProbe && cloudHealth?.transcription.ready && cloudGroqApproved);
    return Boolean(service && sttReady);
  }

  function directTranscriptionStatus() {
    if (!cloudAccess) return CHAT_ACCESS_REQUIRED;
    if (!cloudHealth) return 'Prüfe die direkte Sprachverbindung am Chat-Worker.';
    return cloudHealth.transcription.ready
      ? 'Gib die kostenlose Groq-Spracherkennung für diese Sitzung frei.'
      : cloudHealth.transcription.message || 'Richte Groq für die direkte Spracherkennung ein.';
  }

  function resetCloudApprovals() {
    cloudHealth = undefined;
    revokeCloudApprovals();
  }

  function revokeCloudApprovals() {
    cloudHeygenApproved = false;
    revokeCloudTranscription();
  }

  function revokeCloudTranscription() {
    cloudGroqApproved = false;
    cloudTranscriptionScope.abort(new DOMException('Die Freigabe für die Spracherkennung wurde beendet.', 'AbortError'));
    cloudTranscriptionScope = new AbortController();
  }

  function cancelCloudProbe() {
    const pending = cloudProbe;
    cloudProbe = undefined;
    pending?.abort();
  }

  function refreshCloudAccess({recheck = false} = {}) {
    let next;
    try {
      const current = getCloudVoiceAccess();
      if (current?.origin && typeof current.token === 'string' && current.token) {
        next = {origin: voiceOrigin(current.origin), token: current.token};
      }
    } catch { /* Existing Chat Worker access is required. */ }
    if (next?.origin === cloudAccess?.origin && next?.token === cloudAccess?.token) {
      if (recheck && cloudAccess) void verifyCloudConnection();
      return;
    }
    cloudAccess = next;
    cancelCloudProbe();
    resetCloudApprovals();
    cloudCheckedAt = 0;
    cloudHealthError = '';
    cloudQuotaExhausted = false;
    if (directMode()) {
      testingVoice?.abort();
      stopSolo();
      if (session?.kind === 'conversation') endSession(session, 'Der Chat-Zugang wurde geändert.');
      writeStatus(cloudStatus, next ? 'Prüfe deinen aktuellen Chat-Worker.' : CHAT_ACCESS_REQUIRED);
      writeStatus(status, initialStatus());
    }
    refreshControls();
    if (cloudAccess) void verifyCloudConnection();
  }

  function hotteAvailability() {
    if (!cloudAccess) return 'HeyGen – Hotte verwendet den Zugang deines Chat-Workers.';
    if (cloudProbe) return 'HeyGen – Hotte wird geprüft …';
    if (cloudQuotaExhausted) return 'HeyGen – Hotte · Turbo-Free-Kontingent ausgeschöpft.';
    if (cloudHealthError) return cloudHealthError;
    const heygen = cloudHealth?.heygen;
    if (!heygen?.ready) return heygen?.message || 'Die Einrichtung von HeyGen – Hotte wird am Chat-Worker geprüft.';
    const mode = heygen.mode === 'paid' ? 'Kostenpflichtig' : 'Turbo Free';
    const remaining = heygen.remaining == null ? 'Restkontingent unbekannt (HeyGen meldet den Reststand nicht über die API)'
      : 'Restkontingent ' + new Intl.NumberFormat('de-DE').format(heygen.remaining);
    return 'HeyGen – Hotte eingerichtet · ' + mode + ' · ' + remaining + '.';
  }

  function refreshOutputControls(busy) {
    const direct = directMode();
    const heygen = direct || voiceProvider === 'heygen';
    const mode = currentHeygenMode();
    const approved = currentHeygenApproval();
    const paid = mode === 'paid';
    const label = paid ? 'HeyGen (kostenpflichtig)' : 'HeyGen Turbo Free';
    for (const select of [providerSelect, settingsProvider]) {
      select.value = direct ? 'cloudflare' : voiceProvider;
      select.disabled = busy;
      select.options[1].disabled = !heygenMode;
      select.options[2].disabled = !cloudAccess;
    }
    const availability = hotteAvailability();
    writeStatus(settingsVoiceStatus, availability);
    element('voiceHeyGenConsentRow').hidden = !heygen || (direct && !cloudHealth?.heygen.ready);
    heygenConsent.checked = approved;
    heygenConsent.disabled = busy || !mode || (direct && (Boolean(cloudProbe) || cloudQuotaExhausted));
    element('voiceHeyGenConsentText').textContent = paid
      ? 'Ich erlaube für diese Sitzung kostenpflichtige Sprachausgabe mit meiner eigenen HeyGen-Stimme und die Übermittlung der Antworttexte an HeyGen.'
      : 'Ich erlaube für diese Sitzung, Antworttexte an HeyGen Turbo Free zu senden und meine dort hinterlegte eigene Stimme zu verwenden.';
    const approval = approved ? ' Für diese Sitzung freigegeben.' : ' Bestätige die Freigabe für diese Sitzung.';
    element('voiceHeyGenStatus').textContent = direct
      ? availability + (mode && !cloudProbe && !cloudQuotaExhausted ? approval : '')
      : heygen && mode ? label + ' am privaten Sprachdienst.' + approval : availability;
    useLocal.hidden = !heygen || direct;
    useLocal.disabled = Boolean(operation);
    voiceTest.disabled = !outputReady() || busy;
    voiceTestStop.hidden = !testingVoice;
  }

  function refreshControls() {
    const talking = session?.kind === 'conversation';
    const recording = session?.kind === 'profile';
    const busy = Boolean(session || operation || testingVoice || draftPlayback);
    const submit = serviceForm.querySelector('button[type="submit"]');
    const direct = directMode();
    serviceMode.value = connection;
    serviceMode.disabled = busy;
    serviceForm.hidden = direct;
    element('voiceCloudSettings').hidden = !direct;
    cloudCheck.disabled = busy || !cloudAccess || Boolean(cloudProbe);
    const speechRecognition = cloudHealth?.transcription;
    element('voiceCloudGroqStatus').hidden = !speechRecognition;
    element('voiceCloudGroqStatus').textContent = speechRecognition?.message || '';
    element('voiceCloudGroqConsentRow').hidden = !speechRecognition?.ready;
    groqConsent.checked = cloudGroqApproved;
    groqConsent.disabled = busy || !speechRecognition?.ready || Boolean(cloudProbe);
    address.readOnly = Boolean(service || busy);
    token.disabled = Boolean(service || busy);
    submit.hidden = Boolean(service);
    submit.disabled = busy;
    element('voiceServiceDisconnect').hidden = !service;
    element('voiceServiceDisconnect').disabled = Boolean(operation);
    start.hidden = talking;
    start.disabled = !outputReady() || !transcriptionReady() || busy;
    stopButton.hidden = !talking;
    interrupt.hidden = !talking;
    interrupt.disabled = !session?.turn;
    element('voiceConversationHint').hidden = !talking;
    consent.disabled = busy;
    record.hidden = recording;
    record.disabled = busy || !consent.checked;
    finish.hidden = cancelRecord.hidden = !recording;
    finish.disabled = !recording || session.framesLength === 0;
    importButton.disabled = fileInput.disabled = busy;
    element('voiceCompanionProfile').hidden = direct;
    uploadButton.hidden = !service;
    uploadButton.disabled = busy || !draft || !consent.checked;
    uploadButton.textContent = profile ? 'Stimmprofil ersetzen' : 'Stimmprofil erstellen';
    deleteProfile.hidden = !profile;
    deleteProfile.disabled = busy;
    element('voiceDraftActions').hidden = !draft;
    element('voiceDraftListen').disabled = busy;
    element('voiceDraftStop').hidden = !draftPlayback;
    element('voiceDraftDelete').disabled = busy;
    refreshOutputControls(busy);
  }

  function idleProfileStatus() {
    return profile ? 'Dein Stimmprofil ist gespeichert.' : service ? 'Übertrage deine eigene Stimmprobe ausdrücklich, um ein Stimmprofil zu erstellen.'
      : 'Verbinde deinen privaten Sprachdienst, um ein Stimmprofil einzurichten.';
  }

  async function runOperation(channel, action) {
    if (operation || session || testingVoice || draftPlayback) return;
    const control = new AbortController();
    operation = control;
    refreshControls();
    try { await action(control.signal); }
    catch (error) { if (!control.signal.aborted) writeStatus(channel, error.message, true); }
    finally {
      if (operation === control) operation = undefined;
      refreshControls();
    }
  }

  async function transcribe(file, {signal} = {}) {
    if (!(file instanceof Blob) || !file.size) throw Error('Wähle eine Audiodatei mit Inhalt.');
    if (file.size > MAX_AUDIO_BYTES) throw Error('Für die Spracherkennung sind maximal 6 MiB pro Aufnahme möglich.');
    const direct = directMode();
    if (direct) refreshCloudAccess();
    if (direct && !transcriptionReady()) throw Error(directTranscriptionStatus());
    const access = direct ? cloudAccess : service;
    if (direct) {
      const approval = cloudTranscriptionScope.signal;
      signal = signal ? AbortSignal.any([signal, approval]) : approval;
    }
    const body = direct ? await prepareCloudRecording(file, signal) : file;
    if (direct) {
      refreshCloudAccess();
      signal?.throwIfAborted();
      if (access !== cloudAccess || !directMode() || !transcriptionReady()) throw Error(directTranscriptionStatus());
    }
    const result = await callService(access, direct ? '/voice/transcribe' : '/transcribe', {
      method: 'POST', body, type: direct ? 'audio/wav' : file.type || 'application/octet-stream',
      consent: direct ? 'groq-free' : undefined, signal, timeout: 145000
    });
    if (typeof result.text !== 'string') throw Error('Der Sprachdienst hat kein Transkript geliefert.');
    return result.text.trim();
  }

  async function transcribeTurn(file, signal) {
    if (directMode()) return transcribe(file, {signal});
    for (let attempt = 0; ; attempt++) {
      try { return await transcribe(file, {signal}); }
      catch (error) {
        const delay = SERVICE_BUSY_DELAYS[attempt];
        if (error.status !== 429 || delay === undefined) throw error;
        writeStatus(status, 'Sprachdienst beschäftigt. Die Spracherkennung startet erneut …');
        await retryDelay(delay, signal);
      }
    }
  }

  async function speakThrough(context, text, signal, onStart, onEnd) {
    const spoken = formatSpeech(text).trim();
    const direct = directMode();
    if (direct) refreshCloudAccess();
    signal.throwIfAborted();
    if (direct || voiceProvider === 'heygen') {
      if (!spoken) throw Error('Kein Text zum Vorlesen.');
      if (Array.from(spoken).length > HEYGEN_TEXT_LIMIT) {
        throw Error('Diese Antwort überschreitet das HeyGen-Limit von 10.000 Zeichen. Wähle die lokale Stimme oder bitte um eine kürzere Antwort.');
      }
      const mode = currentHeygenMode();
      if (!mode || !currentHeygenApproval()) throw Error('Gib deine HeyGen-Stimme für diese Sitzung frei.');
      try {
        await callService(direct ? cloudAccess : service, direct ? '/voice/synthesize' : '/synthesize/heygen', {
          method: 'POST', body: JSON.stringify({text: spoken}), type: 'application/json',
          consent: 'heygen-' + mode, signal,
          consume: (response, active) => playHeyGenStream(context, response, active, onStart, onEnd)
        });
      } catch (error) {
        if (direct && mode === 'free' && currentHeygenMode() === 'free' && error.status === 402 && error.code === 'quota') {
          cloudQuotaExhausted = true;
          cloudHeygenApproved = false;
          refreshControls();
        }
        throw error;
      }
      return;
    }
    const parts = speechSegments(spoken, 400);
    if (!parts.length) throw Error('Kein Text zum Vorlesen.');
    const synthesize = part => callService(service, '/synthesize', {
        method: 'POST', body: JSON.stringify({text: part}), type: 'application/json', signal, timeout: 260000
      }).then(wav => ({wav}), error => ({error}));
    // Keep the shared speech engine free for barge-in during microphone conversations.
    const standalone = !onStart;
    let next = synthesize(parts[0]);
    for (const [index] of parts.entries()) {
      const {wav, error} = await next;
      signal.throwIfAborted();
      if (error) throw error;
      const audio = await context.decodeAudioData(wav);
      signal.throwIfAborted();
      if (standalone && index + 1 < parts.length) next = synthesize(parts[index + 1]);
      await playback(context, audio, signal, onStart, onEnd);
      if (!standalone && index + 1 < parts.length) next = synthesize(parts[index + 1]);
    }
  }

  function stopSolo() {
    if (!solo) return;
    solo.controller.abort();
    closeAudio(solo.context);
  }

  async function speak(text, {signal} = {}) {
    if (directMode()) refreshCloudAccess();
    if (!outputReady()) throw Error(initialStatus());
    if (session) throw Error('Beende zuerst die laufende Mikrofonaufnahme.');
    signal?.throwIfAborted();
    stopSolo();
    const context = audioContext();
    const controller = new AbortController();
    const current = {context, controller};
    solo = current;
    const cancel = () => controller.abort(signal.reason);
    signal?.addEventListener('abort', cancel, {once: true});
    try {
      await context.resume();
      await speakThrough(context, text, controller.signal);
    } catch (error) {
      controller.signal.throwIfAborted();
      controller.abort();
      throw error;
    } finally {
      if (solo === current) solo = undefined;
      signal?.removeEventListener('abort', cancel);
      closeAudio(context);
    }
  }

  function stopTurn(current) {
    const active = current.turn;
    current.turn = undefined;
    active?.abort();
    refreshControls();
  }

  function endSession(current, text, error = false) {
    if (!current || session !== current) return;
    session = undefined;
    current.controller.abort();
    current.turn?.abort();
    detachMicrophone(current);
    writeStatus(current.kind === 'profile' ? draftStatus : status, text, error);
    refreshControls();
  }

  function stop() {
    testingVoice?.abort();
    stopDraftPlayback();
    stopSolo();
    endSession(session, session?.kind === 'profile' ? 'Aufnahme verworfen.' : 'Sprachgespräch beendet.');
  }

  async function handleUtterance(current, frames) {
    if (session !== current) return;
    const turn = new AbortController();
    current.turn = turn;
    const {signal} = turn;
    refreshControls();
    writeStatus(status, 'Sprache wird erkannt …');
    try {
      const text = await transcribeTurn(wavRecord(frames, current.context.sampleRate), signal);
      signal.throwIfAborted();
      if (!text) { writeStatus(status, LISTENING); return; }
      element('voiceConversationTranscript').hidden = false;
      element('voiceConversationReplyRow').hidden = true;
      element('voiceConversationHeard').textContent = text;
      writeStatus(status, 'HotteAI arbeitet an der Antwort …');
      const answer = await onTurn(text, {signal});
      signal.throwIfAborted();
      if (typeof answer !== 'string' || !answer.trim()) throw Error('HotteAI hat keine Antwort zum Vorlesen geliefert.');
      element('voiceConversationReplyRow').hidden = false;
      element('voiceConversationReply').textContent = answer;
      writeStatus(status, 'Antwort wird für deine Stimme vorbereitet …');
      await speakThrough(current.context, answer, signal,
        () => {
          current.playing = true;
          writeStatus(status, 'HotteAI spricht mit deiner Stimme …');
        },
        () => {
          current.playing = false;
          current.echoTail = performance.now() + ECHO_TAIL_MS;
        });
      signal.throwIfAborted();
      writeStatus(status, LISTENING);
    } catch (error) {
      if (!signal.aborted) {
        if (error.temporary) {
          writeStatus(status, error.message + ' Das Mikrofon bleibt bereit.', true);
        } else endSession(current, error.message, true);
      }
    } finally {
      if (current.turn === turn) current.turn = undefined;
      refreshControls();
    }
  }

  function registerFrame(current, frame) {
    if (session !== current || !(frame instanceof Float32Array) || !frame.length) return;
    if (current.kind === 'conversation') {
      current.gate.feed(frame, current.playing || performance.now() < current.echoTail, current.echoSafe);
      return;
    }
    const rate = current.context.sampleRate;
    const remaining = MAX_PROFILE_SECONDS * rate - current.framesLength;
    if (remaining <= 0) return;
    const samples = frame.length > remaining ? frame.slice(0, remaining) : frame;
    current.frames.push(samples);
    current.framesLength += samples.length;
    const elapsed = Math.floor(current.framesLength / rate);
    if (elapsed !== current.elapsed) {
      current.elapsed = elapsed;
      writeStatus(draftStatus, 'Aufnahme · ' + elapsed + ' von ' + MAX_PROFILE_SECONDS + ' Sekunden');
      refreshControls();
    }
    if (current.framesLength >= MAX_PROFILE_SECONDS * rate) {
      detachMicrophone(current);
      writeStatus(draftStatus, 'Die Aufnahme ist bereit. Speichere sie auf diesem Gerät oder verwirf sie.');
    }
  }

  async function startCapture(kind) {
    const channel = kind === 'profile' ? draftStatus : status;
    if (operation || session || testingVoice || draftPlayback) return;
    if (kind === 'conversation' && directMode()) refreshCloudAccess();
    if (kind === 'profile' ? !consent.checked : !(outputReady() && transcriptionReady())) return;
    let current;
    try {
      stopSolo();
      stopExistingSpeech();
      const context = audioContext();
      current = {kind, context, controller: new AbortController(), frames: [], framesLength: 0, elapsed: -1, echoTail: 0};
      session = current;
      if (kind === 'conversation') {
        current.gate = new SpeechGate(context.sampleRate,
          () => {
            stopTurn(current);
            writeStatus(status, 'Ich höre dich …');
          }, frames => { void handleUtterance(current, frames); });
      }
      refreshControls();
      writeStatus(channel, 'Mikrofon wird geöffnet …');
      const resume = context.resume();
      await Promise.all([resume, attachMicrophone(current, frame => registerFrame(current, frame),
        () => endSession(current, 'Die Mikrofonverbindung wurde beendet.', true))]);
      if (session !== current) return;
      if (kind === 'conversation') {
        element('voiceConversationHint').textContent = current.echoSafe
          ? 'Sprich einfach los. Eine kurze Pause schickt deinen Satz ab. Du kannst eine Antwort durch Sprechen unterbrechen.'
          : 'Sprich einfach los. Nutze während der Audioausgabe „Antwort unterbrechen“, um weiterzusprechen.';
        writeStatus(status, LISTENING);
      } else writeStatus(draftStatus, 'Sprich jetzt in deiner natürlichen Stimme.');
    } catch (error) {
      if (current) endSession(current, error.message, true);
      else writeStatus(channel, error.message, true);
    }
  }

  function uploadProfile(file) {
    if (directMode() || !service || !consent.checked || !file) return;
    if (profile && !confirm('Gespeichertes Stimmprofil durch diese eigene Stimmprobe ersetzen?')) return;
    stopSolo();
    void runOperation(profileStatus, async signal => {
      if (!file.size || file.size > MAX_PROFILE_BYTES) throw Error('Die Stimmprobe muss eine Audiodatei mit bis zu 20 MiB sein.');
      writeStatus(profileStatus, 'Deine Stimmprobe wird gespeichert …');
      const result = await callService(service, '/profile', {
        method: 'PUT', body: file, type: file.type || 'application/octet-stream', consent: 'own-voice', signal
      });
      if (result.ok !== true || result.profile !== true) throw Error('Der Sprachdienst hat das Stimmprofil nicht bestätigt.');
      profile = true;
      consent.checked = false;
      writeStatus(profileStatus, idleProfileStatus());
      writeStatus(status, initialStatus());
    });
  }

  async function restoreDraft() {
    const revision = draftRevision;
    try {
      const saved = await loadVoiceDraft();
      if (revision !== draftRevision || !saved) return;
      draft = saved;
      writeStatus(draftStatus, 'Stimmprobe „' + draft.name + '“ lokal gespeichert.');
      refreshControls();
    } catch (error) {
      if (revision === draftRevision) writeStatus(draftStatus, error.message, true);
    }
  }

  function saveLocalDraft(blob, name, fromRecording = false) {
    void runOperation(draftStatus, async () => {
      ++draftRevision;
      if (!fromRecording) consent.checked = false;
      writeStatus(draftStatus, 'Stimmprobe wird auf diesem Gerät gespeichert …');
      try {
        draft = await storeVoiceDraft({blob, name});
        writeStatus(draftStatus, 'Stimmprobe „' + draft.name + '“ lokal gespeichert.');
      } catch (error) {
        if (error?.draft) {
          draft = {...error.draft, ephemeral: true};
          writeStatus(draftStatus, error.message + ' Die Stimmprobe bleibt für diese Sitzung verfügbar.', true);
        } else throw error;
      }
    });
  }

  function stopDraftPlayback(message = '', error = false) {
    if (!draftPlayback) return;
    const {audio, url} = draftPlayback;
    draftPlayback = undefined;
    audio.onended = audio.onerror = null;
    audio.pause();
    audio.removeAttribute('src');
    URL.revokeObjectURL(url);
    if (message) writeStatus(draftStatus, message, error);
    refreshControls();
  }

  function listenToDraft() {
    if (!draft || session || operation || testingVoice || draftPlayback) return;
    stopExistingSpeech();
    stopSolo();
    const url = URL.createObjectURL(draft.blob);
    const audio = new Audio(url);
    const playback = {audio, url};
    draftPlayback = playback;
    const failed = () => {
      if (draftPlayback === playback) {
        stopDraftPlayback('Diese Stimmprobe kann in diesem Browser nicht abgespielt werden. Probiere WAV, MP3 oder M4A.', true);
      }
    };
    audio.onerror = failed;
    audio.onended = () => {
      if (draftPlayback === playback) stopDraftPlayback('Stimmprobe abgespielt.');
    };
    refreshControls();
    writeStatus(draftStatus, 'Lokale Stimmprobe wird abgespielt …');
    void audio.play().catch(failed);
  }

  function open() {
    if (dialog.open) return;
    beforeOpen();
    refreshCloudAccess({recheck: true});
    dialog.showModal();
    if (directMode() && !cloudAccess) {
      writeStatus(cloudStatus, CHAT_ACCESS_REQUIRED);
      writeStatus(status, initialStatus());
    }
    refreshControls();
  }

  function selectProvider(provider) {
    if (provider === 'cloudflare') {
      refreshCloudAccess();
      if (cloudAccess) switchConnection('cloudflare');
      else refreshControls();
      return;
    }
    if (directMode()) switchConnection('companion');
    if (provider === 'heygen' && !heygenMode) provider = 'local';
    if (voiceProvider !== provider) {
      stop();
      voiceProvider = provider;
      heygenApproved = false;
      refreshCloudAccess({recheck: true});
      writeStatus(status, initialStatus());
    }
    refreshControls();
  }

  function switchConnection(next) {
    if (next === connection) return;
    stop();
    revokeCloudApprovals();
    connection = next;
    try { localStorage.setItem(CONNECTION_KEY, next); } catch { /* Optional connection preference. */ }
    voiceTestStatus.hidden = true;
    refreshCloudAccess({recheck: true});
    if (directMode()) {
      if (!cloudAccess) writeStatus(cloudStatus, CHAT_ACCESS_REQUIRED);
      element('voiceOutputSettings').open = true;
    }
    writeStatus(status, initialStatus());
    refreshControls();
  }

  function readCloudHealth(result) {
    if (typeof result?.heygen?.ready !== 'boolean' || typeof result?.transcription?.ready !== 'boolean') {
      throw Error('Aktualisiere den Chat-Worker auf eine Version mit direkter Sprachverbindung.');
    }
    const mode = result.heygen.ready && ['free', 'paid'].includes(result.heygen.mode) ? result.heygen.mode : undefined;
    if (cloudHealth?.heygen.mode !== mode) cloudHeygenApproved = false;
    if (mode === 'paid') cloudQuotaExhausted = false;
    if (!result.transcription.ready) revokeCloudTranscription();
    const remaining = result.heygen.remaining;
    cloudHealth = {
      heygen: {
        ready: Boolean(mode), mode,
        message: typeof result.heygen.message === 'string' ? result.heygen.message : '',
        remaining: Number.isSafeInteger(remaining) && remaining >= 0 ? remaining : null
      },
      transcription: {
        ready: result.transcription.ready,
        message: typeof result.transcription.message === 'string' ? result.transcription.message : ''
      }
    };
  }

  async function verifyCloudConnection({force = false} = {}) {
    const access = cloudAccess;
    if (!access || cloudProbe || (!force && Date.now() - cloudCheckedAt < CLOUD_PROBE_CACHE_MS)) return;
    const controller = new AbortController();
    const {signal} = controller;
    cloudProbe = controller;
    writeStatus(cloudStatus, 'Direkte Sprachverbindung wird geprüft …');
    refreshControls();
    try {
      const result = await callService(access, '/voice/health', {signal, timeout: 15000});
      refreshCloudAccess();
      signal.throwIfAborted();
      if (access !== cloudAccess) return;
      readCloudHealth(result);
      cloudCheckedAt = Date.now();
      cloudHealthError = '';
      writeStatus(cloudStatus, 'Direkte Sprachverbindung geprüft.');
      if (directMode() && !session) writeStatus(status, initialStatus());
    } catch (error) {
      if (!signal.aborted) {
        resetCloudApprovals();
        cloudCheckedAt = Date.now();
        cloudHealthError = error.message;
        writeStatus(cloudStatus, error.message, true);
        if (directMode() && !session) writeStatus(status, initialStatus(), true);
      }
    } finally {
      if (cloudProbe === controller) cloudProbe = undefined;
      refreshControls();
    }
  }

  element('voiceConversationOpen').onclick = open;
  element('voiceOutputOpenFromSettings').onclick = () => {
    element('settings').close();
    element('voiceOutputSettings').open = true;
    open();
  };
  serviceMode.onchange = () => switchConnection(serviceMode.value === 'cloudflare' ? 'cloudflare' : 'companion');
  cloudCheck.onclick = () => {
    refreshCloudAccess();
    void verifyCloudConnection({force: true});
  };
  groqConsent.onchange = () => {
    const checked = groqConsent.checked;
    refreshCloudAccess();
    if (directMode() && cloudHealth?.transcription.ready && checked) cloudGroqApproved = true;
    else revokeCloudTranscription();
    writeStatus(status, initialStatus());
    refreshControls();
  };
  providerSelect.onchange = () => selectProvider(providerSelect.value);
  settingsProvider.onchange = () => selectProvider(settingsProvider.value);
  useLocal.onclick = () => selectProvider('local');
  heygenConsent.onchange = () => {
    const checked = heygenConsent.checked;
    if (directMode()) {
      refreshCloudAccess();
      cloudHeygenApproved = Boolean(cloudHealth?.heygen.ready && !cloudProbe && !cloudQuotaExhausted && checked);
    } else heygenApproved = Boolean(voiceProvider === 'heygen' && heygenMode && checked);
    if (!currentHeygenApproval()) stopSolo();
    writeStatus(status, initialStatus());
    refreshControls();
  };
  voiceTest.onclick = () => {
    refreshCloudAccess();
    if (!outputReady() || session || operation || testingVoice) return;
    stopExistingSpeech();
    const controller = new AbortController();
    testingVoice = controller;
    voiceTestStatus.hidden = false;
    writeStatus(voiceTestStatus, 'Hörprobe wird erzeugt …');
    refreshControls();
    void speak(VOICE_TEST_TEXT, {signal: controller.signal}).then(
      () => writeStatus(voiceTestStatus, 'Hörprobe abgespielt.'),
      error => writeStatus(voiceTestStatus, controller.signal.aborted ? 'Hörprobe beendet.' : error.message, !controller.signal.aborted)
    ).finally(() => {
      if (testingVoice === controller) testingVoice = undefined;
      refreshControls();
    });
  };
  voiceTestStop.onclick = () => testingVoice?.abort();
  serviceForm.onsubmit = event => {
    event.preventDefault();
    if (service || directMode()) return;
    void runOperation(status, async signal => {
      const candidate = {origin: voiceOrigin(address.value.trim()), token: token.value.trim()};
      if (!candidate.token) throw Error('Gib den Zugangscode des Sprachdienstes ein.');
      writeStatus(status, 'Sprachdienst wird verbunden …');
      const result = await callService(candidate, '/health', {signal, timeout: 15000});
      if (result.ok !== true || typeof result.profile !== 'boolean') throw Error('Diese Adresse liefert keine HotteAI-Sprachdienst-Statusdaten.');
      service = candidate;
      profile = result.profile;
      sttReady = result.sttReady !== false;
      cloneReady = result.cloneReady !== false;
      heygenMode = ['free', 'paid'].includes(result.heygen?.mode) ? result.heygen.mode : undefined;
      voiceProvider = 'local';
      heygenApproved = false;
      token.value = '';
      address.value = candidate.origin;
      try { localStorage.setItem(SERVICE_KEY, candidate.origin); } catch { /* Optional host preference. */ }
      element('voiceServiceSettings').open = false;
      if (heygenMode) element('voiceOutputSettings').open = true;
      if (!profile) element('voiceProfileSettings').open = true;
      writeStatus(profileStatus, idleProfileStatus());
      writeStatus(status, initialStatus());
    });
  };
  element('voiceServiceDisconnect').onclick = () => {
    stop();
    service = undefined;
    profile = false;
    heygenMode = undefined;
    voiceProvider = 'local';
    heygenApproved = false;
    consent.checked = false;
    token.value = '';
    writeStatus(profileStatus, idleProfileStatus());
    writeStatus(status, initialStatus());
    refreshControls();
  };
  start.onclick = () => void startCapture('conversation');
  stopButton.onclick = stop;
  interrupt.onclick = () => {
    if (!session?.turn) return;
    stopTurn(session);
    writeStatus(status, LISTENING);
  };
  consent.onchange = refreshControls;
  record.onclick = () => void startCapture('profile');
  finish.onclick = () => {
    if (!session || session.kind !== 'profile' || finish.disabled) return;
    const wav = wavRecord(session.frames, session.context.sampleRate);
    endSession(session, 'Aufnahme abgeschlossen.');
    saveLocalDraft(wav, 'Stimmprobe.wav', true);
  };
  cancelRecord.onclick = stop;
  importButton.onclick = () => fileInput.click();
  fileInput.onchange = () => {
    const file = fileInput.files[0];
    fileInput.value = '';
    if (file) saveLocalDraft(file, file.name);
  };
  element('voiceDraftListen').onclick = listenToDraft;
  element('voiceDraftStop').onclick = () => stopDraftPlayback('Wiedergabe beendet.');
  element('voiceDraftDelete').onclick = () => {
    if (!draft || !confirm('Lokal gespeicherte Stimmprobe aus diesem Browser löschen?')) return;
    void runOperation(draftStatus, async () => {
      ++draftRevision;
      let storageError;
      try { await clearVoiceDraft(); }
      catch (error) {
        if (!draft.ephemeral) throw error;
        storageError = error;
      }
      draft = undefined;
      consent.checked = false;
      writeStatus(draftStatus, storageError ? 'Stimmprobe dieser Sitzung gelöscht. ' + storageError.message
        : 'Lokale Stimmprobe gelöscht.', Boolean(storageError));
    });
  };
  uploadButton.onclick = () => uploadProfile(draft?.blob);
  deleteProfile.onclick = () => {
    if (directMode() || !service || !profile || !confirm('Gespeichertes Stimmprofil von diesem Sprachdienst löschen?')) return;
    stopSolo();
    void runOperation(profileStatus, async signal => {
      const result = await callService(service, '/profile', {method: 'DELETE', signal});
      if (result.ok !== true || result.profile !== false) throw Error('Der Sprachdienst hat das Löschen des Stimmprofils nicht bestätigt.');
      profile = false;
      consent.checked = false;
      writeStatus(profileStatus, 'Das Stimmprofil wurde gelöscht.');
      writeStatus(status, initialStatus());
    });
  };
  dialog.addEventListener('close', () => {
    endSession(session, session?.kind === 'profile' ? 'Aufnahme verworfen.' : 'Sprachgespräch beendet.');
    operation?.abort();
    cancelCloudProbe();
    testingVoice?.abort();
    stopDraftPlayback();
    token.value = '';
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && session) endSession(session, session.kind === 'profile' ? 'Aufnahme verworfen.' : 'Sprachgespräch pausiert.');
  });
  window.addEventListener('pagehide', () => { stop(); operation?.abort(); cancelCloudProbe(); });
  refreshControls();
  void restoreDraft();
  return {open, start: () => startCapture('conversation'), stop, speak, transcribe, refreshCloudAccess,
    ready: () => { refreshCloudAccess(); return outputReady(); },
    connected: () => { refreshCloudAccess(); return Boolean(directMode() ? cloudHealth : service); },
    transcriptionReady: () => { refreshCloudAccess(); return transcriptionReady(); },
    listening: () => session?.kind === 'conversation'};
}
