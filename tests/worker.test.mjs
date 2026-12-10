import assert from 'node:assert/strict';
import {setImmediate as flush} from 'node:timers/promises';
import {test} from 'node:test';
import worker, {calculate} from '../worker.js';
import {chatCompletion, providerFailure, providerJson, retryDelay, waitForRetry} from '../provider.js';

const origin = 'https://tonikausbrbannerh-ops.github.io';
const workerUrl = 'https://test.workers.dev';
const appToken = 'test-app-token-deliberately-fake';
const small = 'openai/gpt-oss-20b';
const large = 'openai/gpt-oss-120b';
const groq = 'api.groq.com';
const cerebras = 'api.cerebras.ai';
const gemini = 'generativelanguage.googleapis.com';
const now = Date.parse('2026-12-09T12:00:00Z');
const realSetTimeout = globalThis.setTimeout;
const draft = {model:small, messages:[
  {role:'system',content:'Antworte auf Deutsch.'},
  {role:'user',content:'Beschreibe, wie ein Garten geplant wird.'}
]};
const fallbackEnv = {
  ENABLE_PROVIDER_FALLBACK:'true', CEREBRAS_API_KEY:'fake-cerebras-key',
  CEREBRAS_FREE_ONLY:'true', CEREBRAS_MODEL:'configured-model'
};

function config(t, overrides = {}) {
  return {
    APP_TOKEN:appToken, GROQ_API_KEY:`fake-groq-key-${Buffer.from(t.name).toString('base64url')}`,
    GROQ_FREE_ONLY:'true', ...overrides
  };
}

async function request(env, path, body, options = {}) {
  const headers = {Origin:origin, Authorization:`Bearer ${appToken}`, ...options.headers};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return worker.fetch(new Request(workerUrl + path, {
    method:options.method || (body === undefined ? 'GET' : 'POST'),
    headers, body:body === undefined ? undefined : JSON.stringify(body), signal:options.signal
  }), env);
}

function mockProviders(t, handler) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    const target = new URL(url);
    const call = {
      host:target.hostname, path:target.pathname, query:target.searchParams,
      payload:options.body === undefined ? undefined : JSON.parse(options.body),
      headers:new Headers(options.headers), signal:options.signal, at:Date.now()
    };
    calls.push(call);
    return handler(call, calls.length);
  });
  return calls;
}

function completion(text = 'Plane zuerst den Standort.', headers = {}) {
  return Response.json({choices:[{message:{content:text},finish_reason:'stop'}],usage:{total_tokens:25}}, {headers});
}

function toolCompletion(expression = '7*13') {
  return Response.json({choices:[{finish_reason:'tool_calls',message:{content:null,tool_calls:[{
    id:'test-calc', type:'function', function:{name:'calculate',arguments:JSON.stringify({expressions:[expression]})}
  }]}}],usage:{total_tokens:10}});
}

function http(status, headers = {}) {
  return Response.json({error:{message:'do not expose provider details or fake-upstream-secret'}}, {status, headers});
}

test('local coding checks app auth, source consent and free provider eligibility before sending excerpts', async t => {
  const calls=mockProviders(t,()=>completion('{"steps":["Projekt prüfen"]}'));
  const body={stage:'planning',system:'Plane die Aufgabe.',input:{paths:['app.js']},maxTokens:900};
  assert.equal((await request(config(t),'/code',body,{headers:{Authorization:'Bearer invalid'}})).status,401);
  assert.equal((await request(config(t),'/code',body)).status,403);
  assert.equal((await request(config(t,{GROQ_FREE_ONLY:'false',ENABLE_PAID_USAGE:'true'}),'/code',
    {...body,consent:true,allowPaidUsage:true})).status,503);
  assert.equal(calls.length,0);
  const response=await request(config(t),'/code',{...body,consent:true});
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{result:{steps:['Projekt prüfen']}});
  assert.equal(calls.length,1);
  assert.equal(calls[0].host,groq);
  assert.equal(calls[0].payload.response_format.type,'json_object');
  assert.match(calls[0].payload.messages[1].content,/app\.js/);
  assert.doesNotMatch(JSON.stringify(calls[0].payload),new RegExp(appToken));
});

test('local coding uses the free alternate provider only after client and Worker release', async t => {
  const calls=mockProviders(t,call=>call.host===groq?
    Response.json({error:{code:'insufficient_quota'}},{status:429}):
    completion('{"steps":["Alternative geprüft"]}'));
  const env=config(t,fallbackEnv);
  const body={stage:'planning',system:'Plane die Aufgabe.',input:{paths:['app.js']},maxTokens:900,consent:true};
  assert.equal((await request(env,'/code',body)).status,429);
  assert.deepEqual(calls.map(call=>call.host),[groq]);
  const fallback=await request(env,'/code',{...body,allowProviderFallback:true});
  assert.equal(fallback.status,200);
  assert.deepEqual(await fallback.json(),{result:{steps:['Alternative geprüft']}});
  assert.equal(calls.at(-1).host,cerebras);
});

function disconnectedBody() {
  return new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"choices":'));
      controller.error(new TypeError('Connection closed while delivering body'));
    }
  }));
}

function disconnectDuringFetch() {
  throw new TypeError('mock socket failure with fake-upstream-secret');
}

function clock(t) {
  t.mock.timers.enable({apis:['Date','setTimeout'], now});
}

async function settle(t, promise) {
  let done = false;
  promise.then(() => { done = true; }, () => { done = true; });
  for (let step = 0; step < 100 && !done; step++) {
    // Let Web Crypto and stream reads finish before advancing the provider clock.
    await new Promise(resolve => realSetTimeout(resolve, 2));
    if (!done) t.mock.timers.tick(1000);
  }
  assert.ok(done, 'request must settle within virtual time');
  return promise;
}

async function until(predicate, description) {
  for (let step = 0; step < 100 && !predicate(); step++) await new Promise(resolve => realSetTimeout(resolve, 2));
  assert.ok(predicate(), description);
}

function mockTimeout(t) {
  const timeouts = [];
  t.mock.method(AbortSignal, 'timeout', () => {
    const controller = new AbortController();
    timeouts.push(controller);
    return controller.signal;
  });
  return timeouts;
}

function abortableUpstream({signal}) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) reject(signal.reason);
    else signal.addEventListener('abort', () => reject(signal.reason), {once:true});
  });
}

test('exakter Rechner bewahrt rationale, irrationale und ungültige Ausdrücke', () => {
  assert.equal(calculate('1/3'), '1/3 (≈ 0.33333333333333333333)');
  assert.equal(calculate('sqrt(2)'), '≈ 1.41421356237309504880');
  assert.equal(calculate('2^10'), '1024');
  assert.equal(calculate('-2^2'), '-4');
  assert.throws(() => calculate('1/0'), /Division durch null/);
});

test('Origin, Authentifizierung und Eingabegrenzen gelten vor einem Provider-Aufruf', async t => {
  const calls = mockProviders(t, disconnectDuringFetch);
  const env = config(t);
  assert.equal((await request(env, '/chat', draft, {headers:{Origin:'https://other.invalid'}})).status, 403);
  assert.equal((await request(env, '/chat', draft, {headers:{Authorization:'Bearer wrong'}})).status, 401);
  assert.equal((await request({...env,APP_TOKEN:'short'}, '/chat', draft)).status, 503);
  assert.equal((await request(env, '/chat', {...draft,model:'paid-unapproved'})).status, 400);
  assert.equal((await request(env, '/chat', {...draft,messages:[{role:'user',content:'x'.repeat(25001)}]})).status, 400);
  assert.equal((await request(env, '/chat', {...draft,messages:[{role:'tool',content:'fake result'}]})).status, 400);
  const preflight = await request(env, '/chat', undefined, {method:'OPTIONS'});
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
  assert.deepEqual(calls, []);
});

test('Rechen- und Finanzbefehle brauchen weder Modellschlüssel noch Kostenfreigabe', async t => {
  const calls = mockProviders(t, disconnectDuringFetch);
  const env = config(t, {GROQ_API_KEY:undefined,GROQ_FREE_ONLY:undefined});
  const math = await request(env, '/chat', {...draft,messages:[{role:'user',content:'!rechnen 1/3; sqrt(2); 2^10'}]});
  assert.equal(math.status, 200);
  const answer = await math.json();
  assert.equal(answer.totalTokens, 0);
  assert.deepEqual(answer.calculations.map(entry => entry.result), [calculate('1/3'),calculate('sqrt(2)'),'1024']);
  const finance = await request(env, '/chat', {...draft,messages:[{role:'user',content:'!finanz 4;40;22;25;75;65;3000;600;52'}]});
  assert.equal(finance.status, 200);
  assert.match((await finance.json()).text, /Jahresumsatz/);
  assert.deepEqual(calls, []);
});

test('Provider meldet Verbindung, unterbrochenen Body, ungültiges JSON und Antwortschema getrennt', async t => {
  const backend = {name:'Groq', base:`https://${groq}/openai/v1`, model:small, key:'fake-provider-key'};
  const signal = new AbortController().signal;
  const stubs = [disconnectDuringFetch, disconnectedBody, () => new Response('<html>broken</html>'), () => Response.json({choices:[]})];
  const kinds = ['network','network','invalid_json','invalid_response'];
  const calls = mockProviders(t, (call, index) => stubs[index - 1]());
  for (const kind of kinds) {
    await assert.rejects(chatCompletion(backend, {model:small}, signal), error => {
      const failure = providerFailure(error);
      assert.equal(failure.kind, kind);
      assert.equal(failure.provider, 'Groq');
      assert.doesNotMatch(JSON.stringify(failure), /fake-upstream-secret|socket failure|Connection closed|<html>/);
      return true;
    });
  }
  assert.equal(calls.length, 4);
});

test('Provider meldet Zeitüberschreitung und expliziten Abbruch getrennt', async t => {
  const backend = {name:'Groq', base:`https://${groq}/openai/v1`, model:small, key:'fake-provider-key'};
  const calls = mockProviders(t, abortableUpstream);
  for (const [kind, name] of [['timeout','TimeoutError'],['aborted','AbortError']]) {
    const controller = new AbortController();
    const entered = calls.length + 1;
    const promise = providerJson(backend, backend.base + '/models', {signal:controller.signal});
    const rejects = assert.rejects(promise, error => {
      const failure = providerFailure(error);
      assert.equal(failure.kind, kind);
      assert.doesNotMatch(JSON.stringify(failure), /private internal reason/);
      return true;
    });
    await until(() => calls.length >= entered, 'request must enter upstream fetch before abort');
    controller.abort(new DOMException('private internal reason', name));
    await rejects;
  }
  assert.equal(calls.length, 2);
});

test('HTTP-Fehler behält Status und sendet weder Antworttext noch Secrets zurück', async t => {
  const backend = {name:'Groq', base:`https://${groq}/openai/v1`, model:small, key:'fake-provider-key'};
  mockProviders(t, () => http(401));
  await assert.rejects(providerJson(backend, backend.base + '/models', {signal:new AbortController().signal}), error => {
    const failure = providerFailure(error);
    assert.equal(failure.kind, 'http');
    assert.equal(failure.httpStatus, 401);
    assert.doesNotMatch(JSON.stringify(failure), /fake-upstream-secret|fake-provider-key/);
    assert.equal(retryDelay(error, 0, now, () => 0), null);
    return true;
  });
});

test('Retry-After akzeptiert Sekunden und HTTP-Datum, ausstehendes Warten ist abbrechbar', async t => {
  clock(t);
  const backend = {name:'Groq', base:`https://${groq}/openai/v1`, model:small, key:'fake-provider-key'};
  const waits = [2000,4000];
  mockProviders(t, (call,index) => http(429, {'retry-after':index === 1 ? '2' : new Date(now + waits[1]).toUTCString()}));
  for (const delay of waits) {
    await assert.rejects(providerJson({...backend,key:backend.key + delay}, backend.base + '/models', {signal:new AbortController().signal}), error => {
      const failure = providerFailure(error);
      assert.equal(failure.state, 'rate_limited');
      assert.equal(failure.httpStatus, 429);
      assert.equal(new Date(failure.retryAt).getTime(), now + delay);
      assert.equal(retryDelay(error, 0, now, () => 0), delay);
      return true;
    });
  }
  const controller = new AbortController();
  const waiting = waitForRetry(2000, controller.signal);
  controller.abort();
  await assert.rejects(waiting);
});

test('Worker wiederholt temporäre Netzwerkfehler und sendet begrenzte Modellparameter', async t => {
  clock(t);
  const calls = mockProviders(t, (call,index) => index === 1 ? disconnectDuringFetch() : completion());
  const response = await settle(t, request(config(t), '/chat', draft));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).provider, 'Groq');
  assert.equal(calls.length, 2);
  assert.ok(calls[1].at > calls[0].at);
  assert.equal(calls[0].payload.model, small);
  assert.deepEqual(calls[0].payload, calls[1].payload);
  assert.ok(calls[0].payload.max_completion_tokens > 0 && calls[0].payload.max_completion_tokens < 5000);
  assert.equal(calls[0].payload.stream, false);
});

test('Netzausfall und Serverfehler enden mit einer begrenzten Anzahl an Versuchen', async t => {
  clock(t);
  const calls = mockProviders(t, (call,index) => index === 1 ? http(503) : disconnectedBody());
  const response = await settle(t, request(config(t), '/chat', draft));
  assert.equal(response.status, 502);
  const data = await response.json();
  assert.equal(data.providerError.kind, 'network');
  assert.ok(calls.length > 1 && calls.length <= 4);
  assert.doesNotMatch(JSON.stringify(data), /fake-upstream-secret|fake-groq-key|Connection closed/);
});

test('Worker veröffentlicht Zeitüberschreitung mit HTTP 504', async t => {
  clock(t);
  const timeouts = mockTimeout(t);
  const calls = mockProviders(t, call => {
    queueMicrotask(() => timeouts.at(-1).abort(new DOMException('timeout', 'TimeoutError')));
    return abortableUpstream(call);
  });
  const response = await settle(t, request(config(t), '/chat', draft));
  assert.equal(response.status, 504);
  assert.equal((await response.json()).providerError.kind, 'timeout');
  assert.ok(calls.length > 0 && calls.length <= 4);
});

test('API-Kontingent wird gemeldet und vor erneutem Netzverkehr eingehalten', async t => {
  clock(t);
  const calls = mockProviders(t, () => http(429, {
    'retry-after':'180', 'x-ratelimit-limit-requests':'1000', 'x-ratelimit-remaining-requests':'0',
    'x-ratelimit-reset-requests':'3m', 'x-ratelimit-limit-tokens':'12000', 'x-ratelimit-remaining-tokens':'6000'
  }));
  const env = config(t);
  const first = await settle(t, request(env, '/chat', draft));
  assert.equal(first.status, 429);
  const data = await first.json();
  assert.equal(data.providerError.kind, 'http');
  assert.equal(data.providerError.httpStatus, 429);
  assert.equal(data.providerError.quota.requests.remaining, 0);
  assert.equal(data.providerError.quota.tokens.remaining, 6000);
  assert.equal(data.providerError.retryAt, data.providerError.quota.requests.resetAt);
  assert.ok(data.providerError.retryAt >= calls[0].at + 180000);
  const another = await settle(t, request(env, '/chat', draft));
  assert.equal(another.status, 429);
  const blocked = await another.json();
  assert.equal(blocked.providerError.state, 'cooldown');
  assert.equal(blocked.providerError.retryAt, data.providerError.retryAt);
  assert.equal(calls.length, 1);
});

test('Erfolgreiche Antwort mit leerem Tokenkontingent verhindert sofortigen Folgeverbrauch', async t => {
  clock(t);
  const calls = mockProviders(t, () => completion('Antwort', {
    'x-ratelimit-limit-tokens-minute':'2000', 'x-ratelimit-remaining-tokens-minute':'0',
    'x-ratelimit-reset-tokens-minute':'1m0.5s'
  }));
  const env = config(t);
  const initial = await request(env, '/chat', draft);
  assert.equal(initial.status, 200);
  const status = (await initial.json()).providers.find(entry => entry.provider === 'Groq');
  assert.deepEqual(status.quota.tokensMinute, {limit:2000,remaining:0,resetAt:now + 60500});
  const following = await request(env, '/chat', draft);
  assert.equal(following.status, 429);
  assert.equal((await following.json()).providerError.httpStatus, null);
  assert.equal(calls.length, 1);
});

test('Worker wartet vor einer Wiederholung mindestens die von Groq vorgegebenen Sekunden', async t => {
  clock(t);
  const calls = mockProviders(t, (call,index) => index === 1 ? http(429, {'retry-after':'2'}) : completion());
  const pending = request(config(t), '/chat', draft);
  await until(() => calls.length > 0, 'first request must reach Groq');
  await flush();
  t.mock.timers.tick(1999);
  await flush();
  assert.equal(calls.length, 1);
  t.mock.timers.tick(1);
  const response = await settle(t, pending);
  assert.equal(response.status, 200);
  assert.equal(calls.length, 2);
  assert.ok(calls[1].at - calls[0].at >= 2000);
});

test('Harte Kontingenterschöpfung wird ohne Wiederholung mit Ersatzanbieter fortgesetzt', async t => {
  clock(t);
  const calls = mockProviders(t, call => call.host === groq
    ? Response.json({error:{code:'insufficient_quota',message:'private billing data'}},{status:429})
    : completion());
  const response = await settle(t, request(config(t,fallbackEnv), '/chat', {...draft,allowProviderFallback:true}));
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.providers.find(status => status.provider === 'Groq').state, 'quota_exhausted');
  assert.deepEqual(calls.map(call => call.host), [groq,cerebras]);
  assert.doesNotMatch(JSON.stringify(data), /private billing data/);
});

test('Modellspezifische Kontingentsperre lässt ausdrücklich freigegebenes Ersatzmodell zu', async t => {
  clock(t);
  const calls = mockProviders(t, call => call.payload.model === small
    ? http(429, {'retry-after':'60','x-ratelimit-scope':'model'})
    : completion());
  const response = await settle(t, request(config(t,{GROQ_FALLBACK_MODELS:large}), '/chat', draft));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).model, large);
  assert.deepEqual(calls.map(call => call.payload.model), [small,large]);
});

test('Nicht freigegebene bezahlte Modelle und fehlende Schlüssel lösen keinen Provider-Aufruf aus', async t => {
  const calls = mockProviders(t, disconnectDuringFetch);
  const env = config(t,{GROQ_FREE_ONLY:undefined});
  for (const [settings,input] of [
    [env, draft],
    [{...env,ENABLE_PAID_USAGE:'true'}, draft],
    [env, {...draft,allowPaidUsage:true}],
    [{...env,GROQ_API_KEY:undefined}, {...draft,allowPaidUsage:true}]
  ]) {
    const response = await request(settings, '/chat', input);
    assert.ok(response.status >= 400);
    assert.doesNotMatch(await response.text(), /fake-groq-key/);
  }
  assert.deepEqual(calls, []);
});

test('Bezahltes Modell benötigt Freigabe am Worker und in der Anfrage', async t => {
  const calls = mockProviders(t, () => completion());
  const response = await request(config(t,{GROQ_FREE_ONLY:undefined,ENABLE_PAID_USAGE:'true'}), '/chat', {...draft,allowPaidUsage:true});
  assert.equal(response.status, 200);
  assert.deepEqual(calls.map(call => call.host), [groq]);
});

test('Mehrdeutige Netzwerkfehler lösen keine automatische Verdopplung eines bezahlten Aufrufs aus', async t => {
  clock(t);
  const calls = mockProviders(t, disconnectDuringFetch);
  const response = await settle(t, request(config(t,{GROQ_FREE_ONLY:undefined,ENABLE_PAID_USAGE:'true'}), '/chat', {...draft,allowPaidUsage:true}));
  assert.equal(response.status, 502);
  assert.equal((await response.json()).providerError.kind, 'network');
  assert.equal(calls.length, 1);
});

test('Unklarer bezahlter Aufruf sperrt bezahlte Ersatzanbieter und lässt kostenlose zu', async t => {
  const calls = mockProviders(t, call => call.host === groq ? disconnectedBody() : completion());
  const env = config(t, {...fallbackEnv,GROQ_FREE_ONLY:undefined,CEREBRAS_FREE_ONLY:undefined,ENABLE_PAID_USAGE:'true'});
  const body = {...draft,allowPaidUsage:true,allowProviderFallback:true};
  const blocked = await request(env, '/chat', body);
  assert.equal(blocked.status, 502);
  assert.equal((await blocked.json()).providerError.kind, 'network');
  assert.deepEqual(calls.map(call => call.host), [groq]);

  const allowed = await request({...env,GEMINI_API_KEY:'fake-gemini-key',GEMINI_MODEL:'free-gemini',GEMINI_FREE_ONLY:'true'}, '/chat', body);
  assert.equal(allowed.status, 200);
  assert.equal((await allowed.json()).provider, 'Gemini');
  assert.deepEqual(calls.map(call => call.host), [groq,groq,gemini]);
});

test('Kontextlimit des Providers führt zu verkürztem Kontext mit erhaltener letzter Frage', async t => {
  const calls = mockProviders(t, (call,index) => index === 1
    ? Response.json({error:{code:'context_length_exceeded'}},{status:400})
    : completion());
  const user = 'AKTUELLE-FRAGE ' + 'ä'.repeat(5400) + ' ENDE-FRAGE';
  const messages = [
    {role:'system',content:'Persönlichkeit ' + 'a'.repeat(1850)},
    {role:'user',content:'ALTER-KONTEXT ' + 'b'.repeat(4500)},
    {role:'assistant',content:'c'.repeat(4000)},
    {role:'user',content:user}
  ];
  const response = await request(config(t), '/chat', {...draft,messages});
  assert.equal(response.status, 200);
  assert.equal(calls.length, 2);
  const [original,compact] = calls.map(call => call.payload.messages);
  assert.ok(Buffer.byteLength(JSON.stringify(compact)) < Buffer.byteLength(JSON.stringify(original)));
  assert.equal(compact.at(-1).role, 'user');
  assert.match(compact.at(-1).content, /^AKTUELLE-FRAGE .* ENDE-FRAGE$/s);
  assert.doesNotMatch(JSON.stringify(compact), /ALTER-KONTEXT/);
  assert.ok(!compact.some(message => /[\ud800-\udfff]/u.test(message.content)));
});

test('Worker wechselt nach Modellfehler nur zu ausdrücklich freigegebenem Groq-Modell', async t => {
  clock(t);
  const calls = mockProviders(t, call => call.payload.model === small ? http(404) : completion());
  const noApproval = await settle(t, request(config(t), '/chat', draft));
  assert.equal(noApproval.status, 502);
  assert.deepEqual(calls.map(call => call.payload.model), [small]);
  const response = await settle(t, request(config(t,{GROQ_FALLBACK_MODELS:`unapproved,${large}`}), '/chat', draft));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).model, large);
  assert.deepEqual(calls.slice(1).map(call => call.payload.model), [small,large]);
});

test('Server- und Chatfreigabe müssen für den Anbieterwechsel vorliegen', async t => {
  clock(t);
  const calls = mockProviders(t, call => call.host === groq ? http(401) : completion('Antwort vom Ersatzanbieter.'));
  const on = {...draft,allowProviderFallback:true};
  assert.equal((await settle(t, request(config(t,fallbackEnv), '/chat', draft))).status, 502);
  assert.equal((await settle(t, request(config(t,{...fallbackEnv,ENABLE_PROVIDER_FALLBACK:undefined}), '/chat', on))).status, 502);
  assert.equal((await settle(t, request(config(t,{...fallbackEnv,CEREBRAS_FREE_ONLY:undefined}), '/chat', on))).status, 502);
  assert.deepEqual(calls.map(call => call.host), [groq,groq,groq]);
  const response = await settle(t, request(config(t,fallbackEnv), '/chat', on));
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.provider, 'Cerebras');
  assert.ok(data.providers.some(status => status.provider === 'Groq' && status.httpStatus === 401));
  assert.equal(calls.at(-1).payload.model, 'configured-model');
  assert.equal(calls.at(-1).headers.get('authorization'), 'Bearer fake-cerebras-key');
});

test('Groq-Kontingent: sofortige Ausweichroute zu Cerebras, mit Kontingent beider Anbieter', async t => {
  clock(t);
  const calls = mockProviders(t, call => call.host === groq
    ? http(429,{'retry-after':'150','x-ratelimit-remaining-requests':'0'})
    : completion('Ersatzantwort',{'x-ratelimit-remaining-requests':'42'}));
  const env = config(t,{...fallbackEnv,GROQ_FALLBACK_MODELS:large});
  const response = await settle(t, request(env, '/chat', {...draft,allowProviderFallback:true}));
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.provider, 'Cerebras');
  assert.deepEqual(calls.map(call => call.host), [groq,cerebras]);
  assert.ok(calls[1].at - calls[0].at < 150000);
  assert.equal(data.providers.find(status => status.provider === 'Groq').quota.requests.remaining, 0);
  assert.equal(data.providers.find(status => status.provider === 'Cerebras').quota.requests.remaining, 42);
});

test('Gesundheitsprüfung prüft Modellliste ohne eine Chat-Anfrage oder Secrets in der Antwort', async t => {
  const calls = mockProviders(t, call => Response.json({data:[{id:call.host === groq ? small : 'configured-model'},{id:'unsupported'}]}, {
    headers:{'x-ratelimit-remaining-requests':'38'}
  }));
  const response = await request(config(t, fallbackEnv), '/health');
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.primaryReady, true);
  assert.deepEqual(data.primary.models, [small]);
  assert.equal(data.primary.quota.requests.remaining, 38);
  assert.ok(data.fallbackProviders.includes('Cerebras'));
  assert.deepEqual(calls.map(call => [call.host,call.path]).sort(), [[cerebras,'/v1/models'],[groq,'/openai/v1/models']]);
  assert.doesNotMatch(JSON.stringify(data), /fake-cerebras-key|fake-groq-key|test-app-token/);
});

test('Gesundheitsprüfung meldet fehlende Zugangsdaten ohne ausgehende Anfrage', async t => {
  const calls = mockProviders(t, disconnectDuringFetch);
  const response = await request(config(t,{GROQ_API_KEY:undefined}), '/health');
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.primaryReady, false);
  assert.equal(data.primary.state, 'not_configured');
  assert.deepEqual(calls, []);
});

test('Gültiger HotteAI-Zugang weist beim Health-Check auf abgelehnten Groq-Schlüssel hin', async t => {
  const calls = mockProviders(t, () => http(401));
  const response = await request(config(t), '/health');
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.primaryReady, false);
  assert.equal(data.primary.state, 'invalid_key');
  assert.equal(data.primary.httpStatus, 401);
  assert.deepEqual(calls.map(call => call.path), ['/openai/v1/models']);
});

test('Freigabefehler der Web-Suche fällt auf Wikipedia zurück und behält Quellen', async t => {
  const url = 'https://de.wikipedia.org/wiki/Garten';
  const calls = mockProviders(t, call => call.host === 'de.wikipedia.org'
    ? Response.json({query:{pages:[{title:'Garten',fullurl:url,extract:'Wikipedia-Text'}]}})
    : completion());
  const response = await request(config(t, {ENABLE_WEB:'true'}), '/chat', {...draft,research:true,query:'Garten'});
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.deepEqual(data.sources, [{title:'Garten',url}]);
  assert.deepEqual(calls.map(call => call.host), ['de.wikipedia.org',groq]);
  assert.match(calls[1].payload.messages[0].content, /Wikipedia-Text/);
  assert.ok(calls[1].payload.tools.every(tool => tool.type !== 'browser_search'));
});

test('Groq-Webfehler wechselt ohne Ersatzanbieter zu Wikipedia und regulärem Modellaufruf', async t => {
  clock(t);
  const url = 'https://de.wikipedia.org/wiki/Garten';
  const calls = mockProviders(t, (call,index) => {
    if (call.host === 'de.wikipedia.org') return Response.json({query:{pages:[{title:'Garten',fullurl:url,extract:'Wikipedia-Text'}]}});
    if (call.payload.tools?.some(tool => tool.type === 'browser_search')) {
      return index === 1 ? http(500) : new Response('{broken JSON');
    }
    return completion('Rechercheantwort aus Wikipedia.');
  });
  const env = config(t,{ENABLE_WEB:'true',WEB_FREE_ONLY:'true'});
  const response = await settle(t, request(env, '/chat', {...draft,research:true,query:'Garten'}));
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.text, 'Rechercheantwort aus Wikipedia.');
  assert.deepEqual(data.sources, [{title:'Garten',url}]);
  assert.deepEqual(calls.map(call => call.host), [groq,groq,'de.wikipedia.org',groq]);
  assert.match(calls.at(-1).payload.messages[0].content, /Wikipedia-Text/);
});

test('Nur eine freigegebene Groq-Webanfrage nutzt browser_search', async t => {
  const url = 'https://example.org/garten';
  const calls = mockProviders(t, () => Response.json({choices:[{finish_reason:'stop',message:{
    content:'Antwort mit Recherche.', annotations:[{url_citation:{url,title:'Quelle'}}]
  }}]}));
  const response = await request(config(t,{ENABLE_WEB:'true',WEB_FREE_ONLY:'true'}), '/chat', {...draft,research:true});
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).sources, [{url,title:'Quelle'}]);
  assert.deepEqual(calls.map(call => call.host), [groq]);
  assert.deepEqual(calls[0].payload.tools, [{type:'browser_search'}]);
});

test('Nur freigegebene Bildanalyse sendet verkleinertes Bild und Frage über Gemini', async t => {
  const jpeg = Buffer.from([255,216,255,1,2,3,4,255,217]).toString('base64');
  const vision = {ENABLE_IMAGE_ANALYSIS:'true',GEMINI_API_KEY:'fake-vision-key',GEMINI_VISION_MODEL:'vision-test'};
  const calls = mockProviders(t, () => Response.json({candidates:[{finishReason:'STOP',content:{parts:[
    {text:'internal reasoning',thought:true},{text:'Ein Garten.'}
  ]}}],usageMetadata:{totalTokenCount:15}}));
  const body = {query:'Was ist das?',image:jpeg};
  assert.ok((await request(config(t,vision), '/vision', body)).status >= 400);
  assert.equal((await request(config(t,{...vision,VISION_FREE_ONLY:'true'}), '/vision', {...body,image:'no jpeg'})).status, 400);
  assert.deepEqual(calls, []);
  const response = await request(config(t,{...vision,VISION_FREE_ONLY:'true'}), '/vision', body);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.text, 'Ein Garten.');
  assert.equal(data.totalTokens, 15);
  assert.deepEqual(calls.map(call => call.host), [gemini]);
  assert.equal(calls[0].headers.get('x-goog-api-key'), 'fake-vision-key');
  assert.deepEqual(calls[0].payload.contents[0].parts.map(part => Object.keys(part)[0]), ['text','inlineData']);
});

test('Antwortprüfung verweigert rechnerisch falsche Gleichungen wie zuvor', async t => {
  mockProviders(t, () => completion('2 + 2 = 5'));
  const response = await request(config(t), '/chat', draft);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.match(data.text, /Widerspruch entdeckt/);
  assert.match(data.text, /\| 2 \+ 2 = 5 \| 4,00 \|/);
});

test('Berechnungen überleben Providerwechsel und verlassen Groq ohne dessen interne Tool-ID', async t => {
  clock(t);
  const calls = mockProviders(t, (call,index) => {
    if (index === 1) return toolCompletion();
    if (call.host === groq) return disconnectedBody();
    return completion('Ergebnis des Ersatzanbieters.');
  });
  const response = await settle(t, request(config(t,fallbackEnv), '/chat', {...draft,allowProviderFallback:true}));
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.provider, 'Cerebras');
  assert.deepEqual(data.calculations, [{expression:'7*13',result:'91'}]);
  assert.ok(calls.slice(1,-1).every(call => call.payload.messages.some(message => message.role === 'tool')));
  const forwarded = calls.at(-1).payload.messages;
  assert.ok(forwarded.every(message => message.role !== 'tool' && !message.tool_calls));
  assert.match(JSON.stringify(forwarded), /91/);
  assert.doesNotMatch(JSON.stringify(forwarded), /test-calc/);
});

test('Teilresultat bleibt nach vollständigem Netzausfall nutzbar und ist an die ursprüngliche Anfrage gebunden', async t => {
  clock(t);
  let resumed = false, resumedCalls = 0;
  const calls = mockProviders(t, (call,index) => {
    if (index === 1) return toolCompletion();
    if (!resumed) return disconnectedBody();
    if (++resumedCalls === 1) return toolCompletion();
    return completion('Das vorliegende Ergebnis ist 91.');
  });
  const env = config(t);
  const response = await settle(t, request(env, '/chat', draft));
  assert.equal(response.status, 502);
  const data = await response.json();
  const {checkpoint,calculations} = data.partial;
  assert.ok(checkpoint);
  assert.deepEqual(calculations, [{expression:'7*13',result:'91'}]);
  assert.doesNotMatch(JSON.stringify(data), /test-app-token|fake-groq-key/);

  const before = calls.length;
  const changed = await request(env, '/chat', {...draft,checkpoint,messages:[{role:'user',content:'Geänderte Frage'}]});
  assert.equal(changed.status, 400);
  assert.equal(calls.length, before);

  resumed = true;
  const success = await settle(t, request(env, '/chat', {...draft,checkpoint}));
  assert.equal(success.status, 200);
  // A repeated tool request reuses the saved exact result and yields one protocol entry.
  assert.deepEqual((await success.json()).calculations, calculations);
  assert.equal(calls.length, before + 2);
  assert.match(JSON.stringify(calls[before].payload.messages), /91/);
});

test('NDJSON liefert einen Rechner-Zwischenstand bevor eine Teilnehmerverbindung getrennt wird', {timeout:3000}, async t => {
  const caller = new AbortController();
  const calls = mockProviders(t, (call,index) => index === 1 ? toolCompletion() : abortableUpstream(call));
  const env = config(t);
  const response = await request(env, '/chat', draft, {
    headers:{Accept:'application/x-ndjson'}, signal:caller.signal
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /application\/x-ndjson/);
  const reader = response.body.getReader();
  let buffer = '';
  let packet;
  while (packet?.type !== 'checkpoint') {
    const piece = await reader.read();
    assert.equal(piece.done, false);
    buffer += new TextDecoder().decode(piece.value);
    let newline = buffer.indexOf('\n');
    while (newline !== -1 && packet?.type !== 'checkpoint') {
      packet = JSON.parse(buffer.slice(0,newline));
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf('\n');
    }
  }
  assert.deepEqual(packet.data.calculations, [{expression:'7*13',result:'91'}]);
  assert.ok(packet.data.checkpoint);
  caller.abort();
  await reader.cancel();
  await flush();
  assert.ok(calls.length <= 2);
});

test('NDJSON endet nach Upstream-Abbruch mit typisiertem Fehler und wiederverwendbarem Zwischenstand', async t => {
  clock(t);
  mockProviders(t, (call,index) => index === 1 ? toolCompletion() : disconnectedBody());
  const response = await request(config(t), '/chat', draft, {headers:{Accept:'application/x-ndjson'}});
  assert.equal(response.status, 200);
  const events = (await settle(t, response.text())).trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(events.map(event => event.type), ['start','checkpoint','error']);
  assert.equal(events.at(-1).status, 502);
  assert.equal(events.at(-1).data.providerError.kind, 'network');
  assert.equal(events.at(-1).data.partial.checkpoint, events[1].data.checkpoint);
});

test('Fortsetzen einer unterbrochenen Recherche verwendet Quellen ohne zweite Wikipedia-Anfrage', async t => {
  const url = 'https://de.wikipedia.org/wiki/Garten';
  let resumed = false;
  const calls = mockProviders(t, call => {
    if (call.host === 'de.wikipedia.org') return Response.json({query:{pages:[{title:'Garten',fullurl:url,extract:'Lokale Quellenkopie'}]}});
    return resumed ? completion() : http(401);
  });
  const env = config(t);
  const query = {...draft,query:'Garten',research:true};
  const initial = await request(env, '/chat', query);
  assert.equal(initial.status, 502);
  const {partial} = await initial.json();
  assert.deepEqual(partial.sources, [{title:'Garten',url}]);
  resumed = true;
  const response = await request(env, '/chat', {...query,checkpoint:partial.checkpoint});
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).sources, partial.sources);
  assert.deepEqual(calls.map(call => call.host), ['de.wikipedia.org',groq,groq]);
  assert.match(calls.at(-1).payload.messages[0].content, /Lokale Quellenkopie/);
});
