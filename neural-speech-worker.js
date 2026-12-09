/* Classic worker. The pinned CPU runtime and phonemizer expose globals through importScripts. */
let runtime;
let current;
let sequence = Promise.resolve();
const assets = import('./neural-speech.js');

async function loadScript(response) {
  const url = URL.createObjectURL(await response.blob());
  try { importScripts(url); }
  finally { URL.revokeObjectURL(url); }
}

async function loadRuntime(source) {
  await loadScript(await source.runtime('ort'));
  await loadScript(await source.runtime('piper'));
  const [ortWasm, piperWasm, piperData] = await Promise.all([
    source.runtime('ortWasm').then(response => response.blob()),
    source.runtime('piperWasm').then(response => response.arrayBuffer()),
    source.runtime('piperData').then(response => response.arrayBuffer())
  ]);
  const wasmUrl = URL.createObjectURL(ortWasm);
  self.ort.env.wasm.numThreads = 1;
  self.ort.env.wasm.proxy = false;
  self.ort.env.wasm.wasmPaths = {'ort-wasm-simd.wasm': wasmUrl};
  let output;
  const phonemizer = await self.createPiperPhonemize({
    noInitialRun: true,
    wasmBinary: new Uint8Array(piperWasm),
    getPreloadedPackage: () => piperData,
    print: value => output.push(value),
    printErr: () => {}
  });
  return {
    revokeWasm() { URL.revokeObjectURL(wasmUrl); },
    phonemize(text, language) {
      output = [];
      phonemizer.callMain(['-l', language, '--input', JSON.stringify([{text}]), '--espeak_data', '/espeak-ng-data']);
      const utterances = [];
      for (const line of output) {
        try {
          const ids = JSON.parse(line).phoneme_ids;
          if (Array.isArray(ids) && ids.length) utterances.push(ids);
        } catch { /* The phonemizer may also emit diagnostic lines. */ }
      }
      if (!utterances.length) throw Error('Aus diesem Abschnitt konnte keine Aussprache erzeugt werden.');
      return utterances;
    }
  };
}

async function loadVoice(id) {
  if (current?.id === id) return current;
  if (current) await current.session.release();
  const {readVoiceAssets} = await assets;
  const source = await readVoiceAssets(id);
  const initialized = Boolean(runtime);
  if (!runtime) runtime = await loadRuntime(source);
  const config = await source.config().then(response => response.json());
  const model = await source.model().then(response => response.arrayBuffer());
  const session = await self.ort.InferenceSession.create(model, {executionProviders: ['wasm']});
  if (!initialized) runtime.revokeWasm();
  const speaker = config.speaker_id_map?.[source.speakerKey];
  if (config.num_speakers > 1 && !Number.isInteger(speaker)) throw Error('Die Stimme enthält keine gültige Sprecherkennzeichnung.');
  current = {id, config, session, speaker};
  return current;
}

function limit(value, min, max) {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : 1;
}

function int64(values, dimensions) {
  return new self.ort.Tensor('int64', BigInt64Array.from(values, value => BigInt(value)), dimensions);
}

async function synthesize({id, text, rate, pitch}) {
  const {config, session, speaker} = await loadVoice(id);
  const utterances = runtime.phonemize(text.trim(), config.espeak.voice);
  const playbackRate = limit(pitch, 0.60, 1.40);
  const speed = limit(rate, 0.6, 1.6);
  const sampleRate = config.audio.sample_rate;
  const scales = new self.ort.Tensor('float32', Float32Array.of(
    config.inference.noise_scale,
    config.inference.length_scale * playbackRate / speed,
    config.inference.noise_w
  ));
  const pause = Math.round(sampleRate * 0.09);
  const chunks = [];
  let length = 0;
  for (const ids of utterances) {
    const feeds = {input: int64(ids, [1, ids.length]), input_lengths: int64([ids.length]), scales};
    if (Number.isInteger(speaker)) feeds.sid = int64([speaker]);
    const result = await session.run(feeds);
    const samples = result.output?.data;
    if (!(samples instanceof Float32Array) || samples.length === 0) throw Error('Das Sprachmodell hat kein Audiosignal zurückgegeben.');
    if (chunks.length) length += pause;
    chunks.push(samples);
    length += samples.length;
  }
  const audio = new Float32Array(length);
  let offset = 0;
  for (const samples of chunks) {
    audio.set(samples, offset);
    offset += samples.length + pause;
  }
  return {audio: audio.buffer, sampleRate, playbackRate};
}

self.onmessage = ({data}) => {
  sequence = sequence.then(async () => {
    try {
      const result = await synthesize(data);
      self.postMessage({requestId: data.requestId, ...result}, [result.audio]);
    } catch (error) {
      const prefix = 'Neuronales Vorlesen fehlgeschlagen.';
      const message = error instanceof Error && error.message ? prefix + ' ' + error.message.slice(0, 220) : prefix;
      self.postMessage({requestId: data.requestId, error: message});
    }
  });
};
