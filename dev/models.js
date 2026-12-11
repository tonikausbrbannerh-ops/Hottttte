import {
  GROQ, providerFailure, providerJson, requestHeaders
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
const routeTimeoutMs = 30_000;
const cloudCooldowns = new WeakMap();
// Groq's listed free GPT-OSS quota is 8,000 tokens per minute. Include a
// margin for message framing and estimate the input conservatively for code.
const groqTokenBudget = 7500;
const secrets = [
  'DEV_GITHUB_TOKEN', 'DEV_ACCESS_TOKEN', 'APP_TOKEN', 'CHECKPOINT_SECRET',
  'GROQ_API_KEY', 'GEMINI_API_KEY', 'CEREBRAS_API_KEY', 'HEYGEN_API_KEY', 'HOTTEAI_HEYGEN_VOICE_ID'
];

export class CodingModelError extends Error {
  constructor(message, {kind, retryable = false, retryAfter, diagnostic} = {}) {
    super(message);
    this.name = 'CodingModelError';
    this.kind = kind;
    this.retryable = retryable;
    if (retryAfter != null) this.retryAfter = retryAfter;
    if (diagnostic) this.diagnostic = diagnostic;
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

      const style = env.DEV_CLOUDFLARE_API_STYLE || 'responses';
      if (!['responses', 'messages'].includes(style)) return [];
      return [{...provider, model, ai: env.AI, kind: name, style}];
    }

    const key = env[provider.prefix + '_API_KEY'];

    if (env[provider.prefix + '_FREE_ONLY'] !== 'true' ||
        typeof key !== 'string' || !key.trim()) return [];

    if (!modelPattern.test(model) ||
        (name === 'gemini' && !/^(?:models\/)?[\w.-]+$/.test(model))) return [];

    return [{...provider, model, key, kind: name, jsonMode: name !== 'cerebras' || env.DEV_CEREBRAS_JSON_MODE !== 'prompt'}];
  });
}


function ensureNoSecrets(env, ...values) {
  if (secrets.some(name => typeof env[name] === 'string' && env[name].trim().length >= 8
      && values.some(value => value.includes(env[name].trim())))) {
    throw new CodingModelError('Der Modellkontext enthält einen geschützten Zugangswert.', {kind: 'configuration'});
  }
}

function invalidOutput(backend, reason, state = 'invalid_output', httpStatus = null) {
  return new CodingModelError(backend.name + ': ' + reason, {kind: 'invalid_output',
    diagnostic: {state, httpStatus}});
}

// Only final answer fields are accepted. Reasoning, tool calls and refusals
// are never interpreted as an edit or a JSON result.
function finalText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(part => ['text','output_text'].includes(part?.type) && part.thought !== true && typeof part.text === 'string')
    .map(part => part.text).join('');
}
function usageFields(usage) {
  const fields = {inputTokens: usage?.input_tokens ?? usage?.prompt_tokens ?? usage?.promptTokenCount,
    outputTokens: usage?.output_tokens ?? usage?.completion_tokens ?? usage?.candidatesTokenCount,
    totalTokens: usage?.total_tokens ?? usage?.totalTokenCount,
    reasoningTokens: usage?.output_tokens_details?.reasoning_tokens ?? usage?.completion_tokens_details?.reasoning_tokens ?? usage?.thoughtsTokenCount};
  return Object.fromEntries(Object.entries(fields).filter(([,n]) => Number.isSafeInteger(n) && n >= 0));
}
function parseResult(content) {
  if (typeof content !== 'string') return null;
  const trimmed = content.trim();
  // Accept one enclosing JSON fence, but not prose, partial JSON or multiple objects.
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n```$/i.exec(trimmed);
  try {
    const value = JSON.parse(fenced ? fenced[1] : trimmed);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch { return null; }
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
    }, {completionTokenBudget: tokens, defaultRateLimitMs: 60_000});
  const candidate = data?.candidates?.[0];
  if (data?.promptFeedback?.blockReason || /SAFETY|BLOCKLIST|PROHIBITED_CONTENT|SPII|RECITATION/.test(candidate?.finishReason ?? '')) {
    throw refusal(backend);
  }
  if (candidate?.finishReason === 'MAX_TOKENS') throw invalidOutput(backend, 'Antwort wurde am Ausgabelimit abgeschnitten.');
  const parts = candidate?.content?.parts;
  const text = Array.isArray(parts)
    ? parts.filter(part => part?.thought !== true && typeof part?.text === 'string').map(part => part.text).join('')
    : '';
  if (!text.trim()) throw invalidOutput(backend, 'Keine finale Textantwort erhalten (HTTP 200).', 'empty_content', 200);
  return {content:text, usage:usageFields(data?.usageMetadata), httpStatus:200};
}

async function openAICompletion(backend, system, input, tokens, signal) {
  const payload = {
    model: backend.model,
    messages: [{role: 'system', content: system}, {role: 'user', content: input}],
    max_completion_tokens: tokens,
    stream: false,
    ...(backend.jsonMode && {response_format: {type: 'json_object'}}),
    ...(backend.model.includes('gpt-oss-') && {reasoning_effort: 'low'})
  };
  const {data, status} = await providerJson(backend, backend.base + '/chat/completions', {
    method: 'POST', headers: requestHeaders(backend.key), body: JSON.stringify(payload), signal
  }, {completionTokenBudget: tokens, defaultRateLimitMs: 60_000});
  const choice = data?.choices?.[0];
  if (choice?.message?.refusal || choice?.finish_reason === 'content_filter' ||
      (Array.isArray(choice?.message?.content) && choice.message.content.some(part => part?.type === 'refusal'))) throw refusal(backend);
  if (choice?.finish_reason === 'length') throw invalidOutput(backend, 'Antwort wurde am Ausgabelimit abgeschnitten.', 'truncated', status.httpStatus);
  const content = finalText(choice?.message?.content);
  if (!content.trim()) {
    const reasoning = Boolean(choice?.message?.reasoning || choice?.message?.reasoning_content);
    throw invalidOutput(backend, reasoning ? 'Nur Reasoning, keine finale Antwort (HTTP 200).' :
      'Keine finale Textantwort erhalten (HTTP 200).', reasoning ? 'reasoning_only' : 'empty_content', status.httpStatus);
  }
  return {content, usage:usageFields(data?.usage), httpStatus:status.httpStatus};
}

function cloudflareText(backend, data) {
  const choice = data?.choices?.[0];
  const output = Array.isArray(data?.output) ? data.output : [];
  if (choice?.message?.refusal || choice?.finish_reason === 'content_filter' ||
      data?.incomplete_details?.reason === 'content_filter' || output.some(item => item?.type === 'message' &&
      Array.isArray(item.content) && item.content.some(part => part?.type === 'refusal'))) throw refusal(backend);
  if (choice?.finish_reason === 'length' || data?.status === 'incomplete') {
    throw invalidOutput(backend, 'Antwort wurde nicht vollständig erzeugt.', 'truncated');
  }
  if (data?.status && data.status !== 'completed') throw invalidOutput(backend, 'Responses-Auftrag nicht abgeschlossen.', 'response_status');
  const content = output.filter(item => item?.type === 'message' && item.role === 'assistant')
    .map(item => finalText(item.content)).join('');
  if (content.trim()) return content;
  if (typeof data?.output_text === 'string' && data.output_text.trim()) return data.output_text;
  const legacy = finalText(choice?.message?.content ?? data?.response);
  if (legacy.trim()) return legacy;
  if (data?.response && typeof data.response === 'object' && !Array.isArray(data.response)) return JSON.stringify(data.response);
  throw invalidOutput(backend, 'Keine finale Textantwort erhalten.', 'empty_content');
}

async function cloudflareCompletion(backend, system, input, tokens, signal) {
  signal.throwIfAborted();
  const now = Date.now();
  const cooldown = cloudCooldowns.get(backend.ai);
  if (cooldown > now) throw new CodingModelError('Cloudflare AI: Wartezeit nach Kapazitätslimit.', {
    kind:'quota', retryable:true, retryAfter:Math.ceil((cooldown-now)/1000), diagnostic:{state:'cooldown',httpStatus:null}
  });
  let onAbort;
  try {
    const aborted = new Promise((_, reject) => {
      onAbort = () => reject(new CodingModelError('Cloudflare AI: Zeitlimit erreicht.',
        {kind:'upstream',retryable:true,diagnostic:{state:'timeout',httpStatus:null}}));
      signal.addEventListener('abort', onAbort, {once:true});
    });
    const messages = [{role:'system',content:system},{role:'user',content:input}];
    const payload = backend.style === 'messages'
      ? {messages,max_tokens:tokens,stream:false}
      : {input:messages,max_output_tokens:tokens,reasoning:{effort:'low'},stream:false};
    // JSON is requested in the instructions; we validate the complete result locally.
    const data = await Promise.race([aborted, backend.ai.run(backend.model, payload)]);
    return {content:cloudflareText(backend, data),usage:usageFields(data?.usage),httpStatus:null};
  } catch (error) {
    if (error instanceof CodingModelError) throw error;
    const detail = String(error?.message ?? '');
    const code = String(error?.code ?? '');
    if (code === '3036' || /\b3036\b/.test(detail)) throw new CodingModelError(
      'Cloudflare AI: Tageskontingent erschöpft (3036).', {kind:'quota',diagnostic:{state:'quota_exhausted',providerCode:3036}});
    if (error?.status === 429 || code === '3040' || /\b(3040|429)\b/.test(detail)) {
      cloudCooldowns.set(backend.ai, Date.now()+60_000);
      throw new CodingModelError('Cloudflare AI: Kapazitätslimit erreicht (429/3040).',
        {kind:'quota',retryable:true,retryAfter:60,diagnostic:{state:'rate_limited',httpStatus:429}});
    }
    // Binding exceptions do not always expose an HTTP status. Map only documented numeric codes.
    const knownCodes = {5007:400,5004:400,3003:400,3039:400,5018:403,5016:403,3023:403,3041:403,5035:403,5019:405,5005:405,3042:404,3006:413,3007:408,3008:408};
    const known = Object.keys(knownCodes).find(value => code === value || new RegExp('(?:^|\\D)'+value+'(?:$|\\D)').test(detail));
    if (known) {
      const httpStatus = knownCodes[known];
      const kind = httpStatus === 413 ? 'context' : httpStatus === 408 ? 'upstream' : 'configuration';
      throw new CodingModelError('Cloudflare AI: Binding-Fehler '+known+' (HTTP '+httpStatus+').',
        {kind,retryable:httpStatus===408,retryAfter:httpStatus===408?30:undefined,
          diagnostic:{state:'binding_error',httpStatus,providerCode:Number(known)}});
    }
    throw error;
  } finally { if (onAbort) signal.removeEventListener('abort',onAbort); }
}

function normalizeFailure(backend, error) {
  if (error instanceof CodingModelError) return error;
  const status = providerFailure(error);
  const http = status?.httpStatus ?? (!status && Number.isInteger(error?.status) ? error.status : null);
  const state = status?.state || error?.kind || 'unknown';
  const wait = status?.retryAt - Date.now();
  const retryAfter = wait > 0 ? Math.ceil(wait / 1000) : undefined;
  const diagnostic = {state,httpStatus:http};
  const make = (message,kind,retryable=false,delay=retryAfter) => new CodingModelError(
    backend.name + ': ' + message + (http ? ' (HTTP '+http+')' : ''), {kind,retryable,retryAfter:delay,diagnostic});
  if (error?.requestStatus === 422 || state === 'refusal') return refusal(backend);
  if (state === 'quota_exhausted') return make('Kontingent oder Guthaben erschöpft.','quota',retryAfter != null);
  if (state === 'cooldown') return make('Anbieter-Wartezeit aktiv.',error.status===429?'quota':'upstream',true,retryAfter ?? 60);
  if (state === 'rate_limited' || http === 429) return make('Anfragelimit erreicht.','quota',true,retryAfter ?? 60);
  if (state === 'context_limit' || http === 413) return make('Kontextgröße überschritten.','context');
  if (['invalid_json','invalid_response'].includes(error?.kind)) return make('Ungültige Antwortstruktur.','invalid_output');
  if (['timeout','network'].includes(error?.kind) || http >= 500 || [408,425].includes(http)) return make('Dienst vorübergehend nicht erreichbar.','upstream',true,retryAfter ?? 30);
  if (http === 401 || state === 'invalid_key_format') return make('API-Zugang ungültig.','configuration');
  if (http === 403) return make('Zugriff oder Modellfreigabe verweigert.','configuration');
  if (http === 404 || state === 'model_unavailable') return make('Modell nicht verfügbar.','configuration');
  if ([400,422].includes(http)) return make('Anfrageparameter oder Schema abgelehnt.','configuration');
  return make('Anbieterfehler; genaue Ursache nicht verfügbar.','configuration');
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

export async function askCodingModel(env, {system, input, maxTokens = 4096, signal, onProviderEvent}) {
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
  function emit(backend, event) {
    const diagnostic = {event:'hotteai_coding_provider',provider:backend.name,model:backend.model,...event};
    // Diagnostics are metadata only; an observer must not break model execution.
    if (env.DEV_PROVIDER_DIAGNOSTICS === 'true') console.info(JSON.stringify(diagnostic));
    try { onProviderEvent?.(diagnostic); } catch { /* observer is not part of inference */ }
  }
  for (const backend of backends) {
    ensureNoSecrets(env, backend.model);
    const tokens = Math.min(maxTokens, maxOutputTokens,
      backend.kind === 'groq' ? groqTokenBudget - Math.ceil(bytes / 3) : maxOutputTokens);
    if (tokens < Math.min(maxTokens, 800)) {
      failures.push(new CodingModelError(backend.name + ': Kontext ist für das Gratis-Kontingent zu groß.', {kind: 'context'}));
      emit(backend,{state:'context_limit',kind:'context',inputBytes:bytes,skipped:true});
      continue;
    }
    const timeout = AbortSignal.timeout(routeTimeoutMs);
    const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      const completion = backend.kind === 'cloudflare' ? cloudflareCompletion
        : backend.kind === 'gemini' ? geminiCompletion : openAICompletion;
      const {content,usage,httpStatus} = await completion(backend, instructions, prompt, tokens, deadline);
      ensureNoSecrets(env, content ?? '');
      const parsed = parseResult(content);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw invalidOutput(backend, 'Antwort war kein vollständiges JSON-Objekt.', 'invalid_json',httpStatus);
      }
      ensureNoSecrets(env, JSON.stringify(parsed));
      emit(backend,{state:'success',httpStatus,inputBytes:bytes,outputTokenLimit:tokens,...usage});
      return parsed;
    } catch (error) {
      signal?.throwIfAborted();
      const failure = normalizeFailure(backend, error);
      emit(backend,{kind:failure.kind,state:failure.diagnostic?.state || failure.kind,httpStatus:failure.diagnostic?.httpStatus ?? null,
        providerCode:failure.diagnostic?.providerCode ?? null,retryAfter:failure.retryAfter ?? null,inputBytes:bytes,outputTokenLimit:tokens,
        skipped:failure.diagnostic?.state==='cooldown'||failure.diagnostic?.state==='invalid_key_format'});
      if (failure.kind === 'refused' || (error instanceof CodingModelError && failure.kind === 'configuration' && !failure.diagnostic)) throw failure;
      failures.push(failure);
    }
  }
  throw combineFailures(failures);
}
