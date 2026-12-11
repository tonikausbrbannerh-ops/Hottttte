export const MODELS = new Set(['openai/gpt-oss-20b', 'openai/gpt-oss-120b']);
export const GROQ = {name: 'Groq', base: 'https://api.groq.com/openai/v1'};

const FALLBACKS = [
  {name: 'Cerebras', base: 'https://api.cerebras.ai/v1', envPrefix: 'CEREBRAS'},
  {name: 'Gemini', base: 'https://generativelanguage.googleapis.com/v1beta/openai', envPrefix: 'GEMINI'}
];
const modelPattern = /^[\w./:-]{1,120}$/;
const hardQuotaCodes = new Set([
  'insufficient_quota', 'billing_hard_limit_reached', 'billing_not_active', 'credit_balance_exhausted',
  'insufficient_credits', 'payment_required', 'quota_exhausted'
]);
const missingModelCodes = new Set(['model_decommissioned', 'model_not_found', 'model_unavailable', 'unsupported_model']);
const contextLimitCodes = new Set(['context_length_exceeded', 'max_tokens_exceeded', 'prompt_too_long']);
const transientStatuses = new Set([408, 425, 429, 500, 502, 503, 504, 529]);
const cooldowns = new Map();
const maxCooldowns = 128;

export function cloudCost(env, prefix) {
  if (env[prefix + '_FREE_ONLY'] === 'true') return 'free';
  return env.ENABLE_PAID_USAGE === 'true' ? 'paid' : 'blocked';
}

function allowedCost(cost, body) {
  return cost === 'free' || cost === 'paid' && body.allowPaidUsage === true;
}

export function cloudFeatureAllowed(env, body, feature) {
  return env['ENABLE_' + (feature === 'VISION' ? 'IMAGE_ANALYSIS' : feature)] === 'true'
    && allowedCost(cloudCost(env, feature), body);
}

export function getFallbacks(env) {
  if (env.ENABLE_PROVIDER_FALLBACK !== 'true') return [];
  return FALLBACKS.flatMap(({name, base, envPrefix}) => {
    const key = env[envPrefix + '_API_KEY'];
    const model = String(env[envPrefix + '_MODEL'] || '').trim();
    if (!key || !modelPattern.test(model)) return [];
    return [{name, base, key, model, cost: cloudCost(env, envPrefix)}];
  });
}

export function getBackends(env, body, fallbacks = getFallbacks(env)) {
  const cost = cloudCost(env, 'GROQ');
  const configuredModels = String(env.GROQ_FALLBACK_MODELS || '').trim();
  let groqFallbacks = [];
  if (cost === 'free') {
    if (configuredModels) groqFallbacks = configuredModels.split(',').map(model => model.trim());
    else if (body.allowModelFallback === true) groqFallbacks = [...MODELS];
  }
  const groqModels = [body.model, ...groqFallbacks];
  const [first, ...replacements] = env.GROQ_API_KEY && allowedCost(cost, body)
    ? [...new Set(groqModels)].filter(model => MODELS.has(model)).map(model => ({...GROQ, key: env.GROQ_API_KEY, model, cost}))
    : [];
  if (body.allowProviderFallback === true) replacements.push(...fallbacks.filter(backend => allowedCost(backend.cost, body)));
  // Keep the selected route first. Among replacements, exhaust eligible free routes before paid ones.
  replacements.sort((a, b) => Number(a.cost === 'paid') - Number(b.cost === 'paid'));
  return first ? [first, ...replacements] : replacements;
}

export function requestHeaders(key) {
  return {Authorization: 'Bearer ' + key.trim(), 'Content-Type': 'application/json'};
}

export function providerError(status, message, metadata = {}) {
  return Object.assign(Error(message), {status}, metadata);
}

function numberHeader(value) {
  if (!value || !/^\d{1,15}$/.test(value)) return undefined;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : undefined;
}

function parseRetryAfter(value, now) {
  if (!value) return undefined;
  if (/^\d{1,8}$/.test(value)) return now + 1000 * Number(value);
  // Retry-After also permits an HTTP date.
  const date = /^[a-z]{3,9},? /i.test(value) ? Date.parse(value) : NaN;
  return Number.isFinite(date) ? Math.max(now, date) : undefined;
}

function parseReset(value, now) {
  if (!value || value.length > 50) return undefined;
  if (/^\d{1,13}(?:\.\d{1,4})?$/.test(value)) {
    const number = Number(value);
    if (number >= 1e12) return Math.max(now, number);
    if (number >= 1e9) return Math.max(now, number * 1000);
    return now + Math.ceil(number * 1000);
  }
  const scale = {ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000};
  if (/^(?:\d+(?:\.\d+)?(?:ms|s|m|h|d))+$/.test(value)) {
    const duration = [...value.matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h|d)/g)]
      .reduce((sum, [, number, unit]) => sum + Number(number) * scale[unit], 0);
    return Number.isSafeInteger(Math.ceil(duration)) ? now + Math.ceil(duration) : undefined;
  }
  return parseRetryAfter(value, now);
}

function rateLimits(headers, now) {
  const standard = headers.get('ratelimit')?.match(/\br\s*=\s*(\d+)\s*;\s*t\s*=\s*(\d+)/i);
  const buckets = {};
  for (const resource of ['requests', 'tokens']) {
    for (const window of ['', 'minute', 'day']) {
      const suffix = resource + (window ? '-' + window : '');
      const limit = numberHeader(headers.get('x-ratelimit-limit-' + suffix));
      const remaining = numberHeader(headers.get('x-ratelimit-remaining-' + suffix));
      const resetAt = parseReset(headers.get('x-ratelimit-reset-' + suffix), now);
      if (limit === undefined && remaining === undefined && resetAt === undefined) continue;
      const name = window ? resource + window[0].toUpperCase() + window.slice(1) : resource;
      buckets[name] = {...(limit !== undefined && {limit}), ...(remaining !== undefined && {remaining}),
        ...(resetAt !== undefined && {resetAt})};
    }
  }
  if (!buckets.requests) {
    const limit = numberHeader(headers.get('ratelimit-limit') || headers.get('x-ratelimit-limit'));
    const remaining = numberHeader(standard?.[1] || headers.get('ratelimit-remaining') || headers.get('x-ratelimit-remaining'));
    const resetAt = parseReset(standard?.[2] || headers.get('ratelimit-reset') || headers.get('x-ratelimit-reset'), now);
    if (limit !== undefined || remaining !== undefined || resetAt !== undefined) {
      buckets.requests = {...(limit !== undefined && {limit}), ...(remaining !== undefined && {remaining}),
        ...(resetAt !== undefined && {resetAt})};
    }
  }
  return Object.keys(buckets).length ? buckets : undefined;
}

function responseStatus(backend, response, now) {
  const quota = rateLimits(response.headers, now);
  const buckets = Object.values(quota || {});
  const knownReset = buckets.filter(bucket => bucket.remaining === 0 && bucket.resetAt > now).map(bucket => bucket.resetAt);
  const retryMs = numberHeader(response.headers.get('retry-after-ms') || response.headers.get('x-ms-retry-after-ms'));
  const singleReset = response.status === 429 && buckets.length === 1 && buckets[0].remaining == null ? buckets[0].resetAt : undefined;
  const retryAt = Math.max(parseRetryAfter(response.headers.get('retry-after'), now) || 0,
    retryMs === undefined ? 0 : now + retryMs, singleReset || 0, ...knownReset);
  const exhausted = exhaustedResources(quota);
  return {
    provider: backend.name, ...(backend.model && {model: backend.model}),
    state: 'ready', httpStatus: response.status, checkedAt: now,
    ...(quota && {quota}), ...(retryAt && {retryAt,retryScope:quotaScope(backend,response)}),
    ...(exhausted.size===1 && {limitResource:[...exhausted][0]}),
    message: backend.name + ' erreichbar.'
  };
}

function quotaScope(backend, response) {
  return backend.model && response.headers.get('x-ratelimit-scope')?.toLowerCase() === 'model'
    ? 'model' : 'credential';
}

function exhaustedResources(quota) {
  return new Set(Object.entries(quota || {}).filter(([, bucket]) => bucket.remaining === 0)
    .map(([name]) => name.startsWith('tokens') ? 'tokens' : 'requests'));
}

function groqLimit(data, quota, providedWait, completionTokenBudget, exhausted) {
  const message = typeof data?.error?.message === 'string' ? data.error.message.slice(0, 1000) : '';
  const stated = message.match(/\b(tokens|requests) per (minute|day)\b/i);
  if (stated) {
    const resource = stated[1].toLowerCase();
    const window = stated[2].toLowerCase();
    // Groq's unsuffixed token headers refer to TPM and its request headers to RPD.
    const resetAt = resource === 'tokens'
      ? (window === 'day' ? quota?.tokensDay?.resetAt : quota?.tokens?.resetAt ?? quota?.tokensMinute?.resetAt)
      : (window === 'minute' ? quota?.requestsMinute?.resetAt : quota?.requests?.resetAt ?? quota?.requestsDay?.resetAt);
    return {resource, resetAt};
  }
  // An unqualified Retry-After can cover a different limit (for example RPM).
  // Only infer a missing wait from an insufficient token budget with no known request exhaustion.
  const tokens = quota?.tokens || quota?.tokensMinute;
  if (!providedWait && tokens?.remaining > 0 && tokens.remaining < completionTokenBudget
    && tokens.resetAt && !exhausted.has('requests')) {
    return {resource:'tokens', resetAt:tokens.resetAt};
  }
  return {};
}

function rateLimitStatus(backend, response, status, data, now, completionTokenBudget) {
  const bodyWait = bodyRetryAt(backend,data,now);
  const limits = exhaustedResources(status.quota);
  const groq = backend.name === GROQ.name
    ? groqLimit(data,status.quota,Math.max(bodyWait,status.retryAt || 0),completionTokenBudget,limits) : {};
  if (groq.resource) limits.add(groq.resource);
  status.limitResource = limits.size === 1 ? [...limits][0] : 'unknown';
  const retryAt = Math.max(status.retryAt || 0, bodyWait, groq.resetAt || 0);
  if (retryAt) {
    status.retryAt = retryAt;
    status.retryScope = quotaScope(backend,response);
  }
}

function bodyRetryAt(backend, data, now) {
  const details = data?.error?.details;
  if (backend.name === 'Gemini' && Array.isArray(details)) {
    const waits = details.filter(detail => detail?.['@type'] === 'type.googleapis.com/google.rpc.RetryInfo'
      && typeof detail.retryDelay === 'string').map(detail => parseReset(detail.retryDelay, now) || 0);
    return waits.reduce((largest, time) => Math.max(largest, time), 0);
  }
  const message = data?.error?.message;
  if (backend.name === 'Groq' && typeof message === 'string') {
    const wait = message.slice(0, 1000).match(/\btry again in ((?:\d+(?:\.\d+)?(?:ms|s|m|h|d))+)(?:\.|\s|$)/i);
    return parseReset(wait?.[1].toLowerCase(), now) || 0;
  }
  return 0;
}

function publicStatus(backend, kind, message, status, extra = {}) {
  return {
    provider: backend.name, ...(backend.model && {model: backend.model}),
    httpStatus: null, checkedAt: Date.now(), ...status, kind, state: kind, message, ...extra
  };
}

function transportError(backend, signal, status) {
  if (signal?.aborted) {
    const kind = signal.reason?.name === 'TimeoutError' ? 'timeout' : 'aborted';
    const message = kind === 'timeout' ? 'Zeitlimit bei ' + backend.name + ' erreicht.' : 'Anfrage abgebrochen.';
    return providerError(408, message, {kind, providerStatus: publicStatus(backend, kind, message, status)});
  }
  const message = 'Netzwerkverbindung zu ' + backend.name + ' fehlgeschlagen.';
  return providerError(502, message, {kind: 'network', providerStatus: publicStatus(backend, 'network', message, status)});
}

export function invalidProviderResponse(backend, status, kind = 'invalid_response') {
  const message = kind === 'invalid_json' ? backend.name + ' hat ungültiges JSON geliefert.'
    : backend.name + ' hat keine gültige Antwortstruktur geliefert.';
  return providerError(502, message, {kind, providerStatus: publicStatus(backend, kind, message, status)});
}

function httpError(backend, status, data) {
  const code = [data?.error?.code, data?.error?.type].find(value => typeof value === 'string'
    && (hardQuotaCodes.has(value) || missingModelCodes.has(value) || contextLimitCodes.has(value)));
  const httpStatus = status.httpStatus;
  let state = 'http_error';
  let message = backend.name + '-Anfrage fehlgeschlagen (HTTP ' + httpStatus + ').';
  if (httpStatus >= 300 && httpStatus < 400) {
    state = 'unexpected_redirect';
    message = backend.name + ' hat eine unerwartete Weiterleitung gesendet (HTTP ' + httpStatus + ').';
  } else if (httpStatus === 402 || hardQuotaCodes.has(code)) {
    state = 'quota_exhausted';
    message = backend.name + ': Kontingent oder Guthaben erschöpft (HTTP ' + httpStatus + ').';
  } else if (httpStatus === 429) {
    state = 'rate_limited';
    message = backend.name + ': Anfragelimit erreicht (HTTP 429).';
  } else if (httpStatus === 401 || httpStatus === 403) {
    state = httpStatus === 401 ? 'invalid_key' : 'forbidden';
    message = backend.name + ' hat den Zugang oder das Modell abgelehnt (HTTP ' + httpStatus + ').';
  } else if (httpStatus === 404 || missingModelCodes.has(code)) {
    state = 'model_unavailable';
    message = backend.name + ': Modell nicht verfügbar (HTTP ' + httpStatus + ').';
  } else if (httpStatus === 413 || contextLimitCodes.has(code)) {
    state = 'context_limit';
    message = backend.name + ': Kontextgröße überschritten (HTTP ' + httpStatus + ').';
  } else if (httpStatus >= 500) state = 'provider_error';
  return providerError(httpStatus, message, {
    kind: 'http', providerStatus: publicStatus(backend, 'http', message, status, {
      state, ...(state === 'quota_exhausted' && {retryScope:'credential'})
    })
  });
}

export function providerFailure(error) {
  return error?.providerStatus;
}

export function failoverStatus(error) {
  const status = typeof error === 'number' ? error : error?.status;
  const state = providerFailure(error)?.state;
  return error?.kind !== 'aborted' && (['quota_exhausted', 'model_unavailable', 'context_limit'].includes(state)
    || [401, 402, 403, 404, 408, 413, 425, 429].includes(status) || status >= 500);
}

export function retryDelay(error, retryIndex, now = Date.now(), random = Math.random) {
  const status = providerFailure(error);
  if (status?.state === 'quota_exhausted' || error?.kind === 'aborted') return null;
  if (!['network', 'timeout', 'invalid_json', 'invalid_response'].includes(error?.kind)
    && !transientStatuses.has(error?.status)) return null;
  const backoff = Math.min(3000, 300 * 2 ** Math.min(retryIndex, 4)) + Math.floor(random() * 200);
  return Math.max(backoff, (status?.retryAt || 0) - now);
}

export function waitForRetry(delay, signal) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, delay);
    function abort() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal?.addEventListener('abort', abort, {once: true});
  });
}

async function cooldownKey(backend) {
  if (!backend.key) return null;
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(backend.key.trim())));
  return backend.name + ':' + Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
}

function recordCooldown(key, backend, status, response, now) {
  if (!key) return;
  const hardQuota = status.state === 'quota_exhausted';
  const advertised = status.retryAt > now ? status.retryAt : hardQuota ? now + 60000 : 0;
  if (!advertised) return;
  const modelScoped = !hardQuota && quotaScope(backend,response) === 'model';
  const scope = modelScoped ? key + ':' + backend.model : key;
  const existing = cooldowns.get(scope);
  if (existing?.until > now && !hardQuota && (existing.until > advertised
    || existing.until === advertised && (!status.kind || existing.status.kind))) return;
  const until = Math.max(advertised, existing?.until || 0);
  if (cooldowns.size >= maxCooldowns) {
    for (const [entry, value] of cooldowns) if (value.until <= now) cooldowns.delete(entry);
    if (cooldowns.size >= maxCooldowns && !cooldowns.has(scope)) cooldowns.delete(cooldowns.keys().next().value);
  }
  cooldowns.set(scope, {until, status, responseStatus: response.ok ? 429 : response.status});
}

function checkCooldown(key, backend, now) {
  if (!key) return null;
  const match = [key, key + ':' + backend.model].reduce((latest, scope) => {
    const entry = cooldowns.get(scope);
    if (entry?.until <= now) cooldowns.delete(scope);
    return entry?.until > now && (!latest || entry.until > latest.until) ? entry : latest;
  }, null);
  if (!match) return null;
  const hardQuota = match.status.state === 'quota_exhausted';
  const message = hardQuota ? match.status.message : backend.name + ': Wartezeit laut Anbieter läuft.';
  const status = publicStatus(backend, 'http', message, match.status, {
    model: backend.model, state: hardQuota ? 'quota_exhausted' : 'cooldown', retryAt: hardQuota ? match.status.retryAt : match.until, httpStatus: null
  });
  return providerError(match.responseStatus, message, {kind: 'http', providerStatus: status});
}

export async function providerCooldown(backend, now = Date.now()) {
  return checkCooldown(await cooldownKey(backend), backend, now);
}

export async function providerJson(backend, url, options, {recordSuccessfulQuota = true, completionTokenBudget, defaultRateLimitMs = 0} = {}) {
  if (options.signal?.aborted) throw transportError(backend, options.signal);
  const credential = backend.key?.trim();
  if (backend.key && (!/^[\x21-\x7e]+$/.test(credential) || /['"]/.test(credential))) {
    const message = backend.name + ': API-Schlüssel hat ein ungültiges Format. Hinterlege den Schlüssel allein, in einer Zeile und ohne Anführungszeichen.';
    throw providerError(401, message, {
      kind: 'configuration', providerStatus: publicStatus(backend, 'configuration', message, null, {state: 'invalid_key_format'})
    });
  }
  const key = await cooldownKey(backend);
  const cooldown = checkCooldown(key, backend, Date.now());
  if (cooldown) throw cooldown;
  let response;
  try {
    response = await fetch(url, {...options, redirect: 'manual'});
  } catch {
    throw transportError(backend, options.signal);
  }
  const now = Date.now();
  const status = responseStatus(backend, response, now);
  if (!response.ok) {
    if (transientStatuses.has(response.status)) recordCooldown(key, backend, status, response, now);
    // Error metadata only drives a fixed set of policy decisions; upstream text stays private.
    let data;
    if ([400, 402, 403, 404, 413, 429].includes(response.status)) {
      try { data = await response.json(); } catch { /* The real HTTP status and headers still apply. */ }
    } else void response.body?.cancel().catch(() => {});
    if (response.status === 429) rateLimitStatus(backend,response,status,data,now,completionTokenBudget);
    const error = httpError(backend, status, data);
    // Only an actual rate-limit response gets the fallback delay. Do not turn
    // exhausted credit or a hard quota into a fictional minute-based reset.
    if (error.providerStatus.state === 'rate_limited' && !(status.retryAt > now) && defaultRateLimitMs > 0) {
      error.providerStatus.retryAt = now + Math.min(defaultRateLimitMs, 300_000);
      error.providerStatus.retryScope = quotaScope(backend,response);
    }
    // Publish Retry-After across subrequests only when the restriction can apply beyond this request.
    if (transientStatuses.has(response.status) || error.providerStatus.state === 'quota_exhausted') {
      recordCooldown(key, backend, error.providerStatus, response, now);
    }
    throw error;
  }
  if (recordSuccessfulQuota) recordCooldown(key, backend, status, response, now);
  try {
    return {data: await response.json(), status};
  } catch (error) {
    if (error instanceof SyntaxError && !options.signal?.aborted) throw invalidProviderResponse(backend, status, 'invalid_json');
    throw transportError(backend, options.signal, status);
  }
}

export async function chatCompletion(backend, payload, signal) {
  const {data: result, status} = await providerJson(backend, backend.base + '/chat/completions', {
    method: 'POST', headers: requestHeaders(backend.key), body: JSON.stringify(payload), signal
  },{completionTokenBudget:payload.max_completion_tokens || payload.max_tokens});
  const choice = result?.choices?.[0];
  if (choice?.finish_reason === 'content_filter' || choice?.message?.refusal) {
    const message = backend.name + ' hat diese Anfrage zurückgewiesen.';
    throw Object.assign(Error(message), {requestStatus: 422, providerStatus: publicStatus(backend, 'refusal', message, status)});
  }
  const hasText = typeof choice?.message?.content === 'string' && choice.message.content.trim();
  const hasTools = Array.isArray(choice?.message?.tool_calls) && choice.message.tool_calls.length;
  if (!hasText && !hasTools) throw invalidProviderResponse(backend, status);
  return {result, status};
}
