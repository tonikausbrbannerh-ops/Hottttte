import {
  GROQ, chatCompletion, providerFailure, providerJson, requestHeaders
} from '../provider.js';

const providers = {
  groq: {...GROQ, prefix: 'GROQ', model: 'openai/gpt-oss-120b'},
  gemini: {name: 'Gemini', prefix: 'GEMINI', model: 'gemini-3.6-flash'},
    cerebras: {name: 'Cerebras', base: 'https://api.cerebras.ai/v1', prefix: 'CEREBRAS', model: 'gpt-oss-120b'},
  cloudflare: {name: 'Cloudflare AI', prefix: 'CLOUDFLARE', model: '@cf/openai/gpt-oss-120b'}
};
const modelPattern = /^[\w./:-]{1,120}$/;
const maxContextBytes = 64 * 1024;
const maxOutputTokens = 8192;
const routeTimeoutMs = 25_000;
const cloudflareTimeoutMs = 60_000;
const totalTimeoutMs = 90_000; // Two model calls in a job step stay below the 4-minute lease.
// Groq's listed free GPT-OSS quota is 8,000 tokens per minute. Include a
// margin for message framing and estimate the input conservatively for code.
const groqTokenBudget = 7500;
const secrets = [
  'DEV_GITHUB_TOKEN', 'DEV_ACCESS_TOKEN', 'APP_TOKEN', 'CHECKPOINT_SECRET',
  'GROQ_API_KEY', 'GEMINI_API_KEY', 'CEREBRAS_API_KEY', 'HEYGEN_API_KEY', 'HOTTEAI_HEYGEN_VOICE_ID'
];

export class CodingModelError extends Error {
  constructor(message, {kind, retryable = false, retryAfter} = {}) {
    super(message);
    this.name = 'CodingModelError';
    this.kind = kind;
    this.retryable = retryable;
    if (retryAfter != null) this.retryAfter = retryAfter;
  }
}


function routes(env) {
  const names = [...new Set(String(env.DEV_CODING_PROVIDERS ?? 'groq').toLowerCase().split(',')
    .map(name => name.trim()).filter(Boolean))];

  if (!names.length || names.some(name => !Object.hasOwn(providers, name))) {
    throw new CodingModelError(
      'DEV_CODING_PROVIDERS muss eine Liste aus groq, gemini, cerebras und cloudflare sein.',
      {kind: 'configuration'}
    );
  }

  const selected = env.DEV_ENABLE_PROVIDER_FALLBACK === 'true'
    ? names : names.slice(0, 1);

  return selected.flatMap(name => {
    const provider = providers[name];
    const model = String(env['DEV_' + provider.prefix + '_CODING_MODEL'] ?? provider.model).trim();

    if (name === 'cloudflare') {
      if (env.CLOUDFLARE_FREE_ONLY !== 'true' ||
          typeof env.AI?.run !== 'function') return [];

      if (!['@cf/openai/gpt-oss-120b', '@cf/openai/gpt-oss-20b'].includes(model)) return [];

      return [{...provider, model, ai: env.AI, kind: name}];
    }

    const key = env[provider.prefix + '_API_KEY'];

    if (env[provider.prefix + '_FREE_ONLY'] !== 'true' ||
        typeof key !== 'string' || !key.trim()) return [];

    if (!modelPattern.test(model) ||
        (name === 'gemini' && !/^(?:models\/)?[\w.-]+$/.test(model))) return [];

    return [{...provider, model, key, kind: name}];
  });
}


function ensureNoSecrets(env, ...values) {
  if (secrets.some(name => typeof env[name] === 'string' && env[name].trim().length >= 8
      && values.some(value => value.includes(env[name].trim())))) {
    throw new CodingModelError('Der Modellkontext enthält einen geschützten Zugangswert.', {kind: 'configuration'});
  }
}

function invalidOutput(backend, reason) {
  return new CodingModelError(backend.name + ': ' + reason, {kind: 'invalid_output'});
}

function refusal(backend) {
  return new CodingModelError(backend.name + ' hat die Anfrage abgelehnt.', {kind: 'refused'});
}

async function geminiCompletion(backend, system, input, tokens, signal) {
  const model = backend.model.replace(/^models\//, '');
  const {data} = await providerJson(backend,
    'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent', {
      method: 'POST', signal,
      headers: {'Content-Type': 'application/json', 'x-goog-api-key': backend.key.trim()},
      body: JSON.stringify({
        systemInstruction: {parts: [{text: system}]},
        contents: [{role: 'user', parts: [{text: input}]}],
        generationConfig: {
          maxOutputTokens: tokens,
          responseMimeType: 'application/json',
          ...(model === 'gemini-3.6-flash' && {thinkingConfig: {thinkingLevel: 'LOW'}})
        }
      })
    }, {completionTokenBudget: tokens});
  const candidate = data?.candidates?.[0];
  if (data?.promptFeedback?.blockReason || /SAFETY|BLOCKLIST|PROHIBITED_CONTENT|SPII|RECITATION/.test(candidate?.finishReason ?? '')) {
    throw refusal(backend);
  }
  if (candidate?.finishReason === 'MAX_TOKENS') throw invalidOutput(backend, 'Antwort wurde am Ausgabelimit abgeschnitten.');
  const parts = candidate?.content?.parts;
  return Array.isArray(parts)
    ? parts.filter(part => part?.thought !== true && typeof part?.text === 'string').map(part => part.text).join('')
    : '';
}

async function openAICompletion(backend, system, input, tokens, signal) {
  const {result} = await chatCompletion(backend, {
    model: backend.model,
    messages: [{role: 'system', content: system}, {role: 'user', content: input}],
    max_completion_tokens: tokens,
    response_format: {type: 'json_object'},
    ...(backend.model.includes('gpt-oss-') && {reasoning_effort: 'low'})
  }, signal);
  const choice = result.choices[0];
  if (choice.finish_reason === 'length') throw invalidOutput(backend, 'Antwort wurde am Ausgabelimit abgeschnitten.');
  return choice.message.content;
}
  
async function cloudflareCompletion(backend, system, input, tokens, signal) {
  signal.throwIfAborted();
  let onAbort;

  try {
    const aborted = new Promise((_, reject) => {
      onAbort = () => reject(new CodingModelError(
        'Cloudflare AI: Zeitlimit erreicht.',
        {kind: 'upstream', retryable: true}
      ));
      signal.addEventListener('abort', onAbort, {once: true});
    });

    const data = await Promise.race([
      aborted,
      backend.ai.run(backend.model, {
        messages: [
          {role: 'system', content: system},
          {role: 'user', content: input}
        ],
        max_tokens: tokens,
        response_format: {type: 'json_object'},
        stream: false
      }, {rejectIfBusy: true})
    ]);

    const choice = data?.choices?.[0];

    if (choice?.message?.refusal ||
        choice?.finish_reason === 'content_filter') {
      throw refusal(backend);
    }

    if (choice?.finish_reason === 'length') {
      throw invalidOutput(backend, 'Antwort wurde abgeschnitten.');
    }

    const content = choice?.message?.content ?? data?.response;

    if (typeof content === 'string') return content;
    if (content && typeof content === 'object' && !Array.isArray(content)) {
      return JSON.stringify(content);
    }

    throw invalidOutput(backend, 'Keine gültige Antwort erhalten.');

  } catch (error) {
    if (error instanceof CodingModelError) throw error;

    const detail = String(error?.message ?? '');
    const code = String(error?.code ?? '');

    if (code === '3036' || /\b3036\b/.test(detail)) {
      throw new CodingModelError(
        'Cloudflare AI: Tageskontingent erschöpft.',
        {kind: 'quota', retryable: false}
      );
    }

    if (error?.status === 429 ||
        code === '3040' ||
        /\b(3040|429)\b/.test(detail)) {
      throw new CodingModelError(
        'Cloudflare AI: Kapazitätslimit erreicht.',
        {kind: 'quota', retryable: true, retryAfter: 60}
      );
    }

    throw error;
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}


  function normalizeFailure(backend, error) {
  if (error instanceof CodingModelError) return error;
  const status = providerFailure(error);
  if (error?.requestStatus === 422 || status?.state === 'refusal') return refusal(backend);
  const wait = status?.retryAt - Date.now();
  const retryAfter = wait > 0 ? Math.ceil(wait / 1000) : undefined;
  if (['rate_limited', 'quota_exhausted', 'cooldown'].includes(status?.state)) {
    return new CodingModelError(backend.name + ': Gratis-Kontingent vorübergehend nicht verfügbar.', {
      kind: 'quota', retryable: status.state !== 'quota_exhausted' || retryAfter != null, retryAfter
    });
  }
  if (status?.state === 'context_limit') {
    return new CodingModelError(backend.name + ': Kontextgröße überschritten.', {kind: 'context'});
  }
  if (['invalid_json', 'invalid_response'].includes(error?.kind)) {
    return invalidOutput(backend, 'keine gültige Antwort erhalten.');
  }
  if (['timeout', 'network'].includes(error?.kind) || error?.status >= 500 || [408, 425].includes(error?.status)) {
    return new CodingModelError(backend.name + ': Dienst vorübergehend nicht erreichbar.', {kind: 'upstream', retryable: true, retryAfter});
  }
  return new CodingModelError(backend.name + ': Zugang, Modell oder Anfragekonfiguration wurde abgelehnt.', {kind: 'configuration'});
}

function combineFailures(failures) {
  if (failures.length === 1) return failures[0];
  const retryable = failures.filter(error => error.retryable);
  const retryAfter = retryable.length && retryable.every(error => error.retryAfter != null)
    ? Math.min(...retryable.map(error => error.retryAfter)) : undefined;
  return new CodingModelError(failures.map(error => error.message).join(' '), {
    kind: (retryable[0] ?? failures[0]).kind, retryable: retryable.length > 0, retryAfter
  });
}

export async function askCodingModel(env, {system, input, maxTokens = 4096, signal}) {
  signal?.throwIfAborted();
  if (typeof system !== 'string' || !system.trim() || input === undefined || !Number.isInteger(maxTokens) || maxTokens < 1) {
    throw new CodingModelError('Ungültiger Modellauftrag.', {kind: 'configuration'});
  }
  let prompt;
  try { prompt = typeof input === 'string' ? input : JSON.stringify(input); }
  catch { throw new CodingModelError('Der Modellauftrag ist kein serialisierbares JSON.', {kind: 'configuration'}); }
  if (typeof prompt !== 'string' || !prompt.trim()) {
    throw new CodingModelError('Der Modellauftrag ist leer.', {kind: 'configuration'});
  }
  const instructions = system + '\nAntworte ausschließlich mit einem gültigen JSON-Objekt.';
  ensureNoSecrets(env, instructions, prompt);
  const bytes = new TextEncoder().encode(instructions + prompt).byteLength;
  if (bytes > maxContextBytes) {
    throw new CodingModelError('Der Modellkontext überschreitet 64 KiB.', {kind: 'context'});
  }
  const backends = routes(env);
  if (!backends.length) {
    throw new CodingModelError('Kein Programmiermodell mit freigegebenem Gratiszugang konfiguriert.', {kind: 'configuration'});
  }
  const failures = [];
  const totalDeadline = AbortSignal.timeout(totalTimeoutMs);
  for (const backend of backends) {
    signal?.throwIfAborted();
    if(totalDeadline.aborted){
      failures.push(new CodingModelError('Gesamtzeitlimit für Modellanfrage erreicht.',{kind:'upstream',retryable:true}));
      break;
    }
    const tokens = Math.min(maxTokens, maxOutputTokens,
      backend.kind === 'groq' ? groqTokenBudget - Math.ceil(bytes / 3) : maxOutputTokens);
    if (tokens < Math.min(maxTokens, 800)) {
      failures.push(new CodingModelError(backend.name + ': Kontext ist für das Gratis-Kontingent zu groß.', {kind: 'context'}));
      continue;
    }
    const timeout = AbortSignal.timeout(backend.kind === 'cloudflare' ? cloudflareTimeoutMs : routeTimeoutMs);
    const deadline = AbortSignal.any(signal ? [signal, timeout,totalDeadline] : [timeout,totalDeadline]);
    try {
    const completion = backend.kind === 'cloudflare'
  ? cloudflareCompletion
  : backend.kind === 'gemini'
    ? geminiCompletion
    : openAICompletion;
      const content = await completion(backend, instructions, prompt, tokens, deadline);
      signal?.throwIfAborted();
      if(deadline.aborted)throw new CodingModelError(backend.name+': Zeitlimit erreicht.',{kind:'upstream',retryable:true});
      ensureNoSecrets(env, content ?? '');
      let parsed;
      try { parsed = JSON.parse(content); } catch { /* handled below */ }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw invalidOutput(backend, 'Antwort war kein JSON-Objekt.');
      }
      return parsed;
    } catch (error) {
      signal?.throwIfAborted();
      const failure = normalizeFailure(backend, error);
      if (failure.kind === 'refused' || (error instanceof CodingModelError && failure.kind === 'configuration')) throw failure;
      failures.push(failure);
    }
  }
  throw combineFailures(failures);
}
