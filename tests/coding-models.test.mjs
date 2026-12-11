import assert from 'node:assert/strict';
import {test} from 'node:test';
import {askCodingModel, CodingModelError} from '../dev/models.js';

const request = {system: 'Plane eine Codeänderung.', input: {task: 'Dokumentation pflegen'}};

function config(t, overrides = {}) {
  return {
    GROQ_API_KEY: 'test-groq-' + t.name.replace(/\s/g, '-'), GROQ_FREE_ONLY: 'true',
    GEMINI_API_KEY: 'test-gemini-' + t.name.replace(/\s/g, '-'), GEMINI_FREE_ONLY: 'true',
    DEV_GITHUB_TOKEN: 'test-github-protected-value',
    DEV_CODING_PROVIDERS: 'groq,gemini',
    ...overrides
  };
}

function mockProviders(t, respond) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const call = {
      target: new URL(url), payload: JSON.parse(options.body),
      headers: new Headers(options.headers), redirect: options.redirect
    };
    calls.push(call);
    return respond(call);
  });
  return calls;
}

function chat(content = '{"steps":["Datei öffnen"]}', finish = 'stop') {
  return Response.json({choices: [{message: {content}, finish_reason: finish}]});
}

function gemini(parts) {
  return Response.json({candidates: [{content: {parts}, finishReason: 'STOP'}]});
}

test('Coding routes require a free-only confirmation and explicit fallback permission', async t => {
  const calls = mockProviders(t, () => chat());
  await assert.rejects(askCodingModel(config(t, {GROQ_FREE_ONLY: 'false', ENABLE_PAID_USAGE: 'true'}), request), {
    name: 'CodingModelError', kind: 'configuration', retryable: false
  });
  assert.equal(calls.length, 0);
});

test('Groq uses JSON mode on the fixed host and reserves output within the free token limit', async t => {
  const env = config(t);
  const calls = mockProviders(t, () => chat());
  assert.deepEqual(await askCodingModel(env, {...request, maxTokens: 8192}), {steps: ['Datei öffnen']});
  assert.equal(calls.length, 1);
  const [call] = calls;
  assert.equal(call.target.href, 'https://api.groq.com/openai/v1/chat/completions');
  assert.equal(call.redirect, 'manual');
  assert.equal(call.headers.get('authorization'), 'Bearer ' + env.GROQ_API_KEY);
  assert.equal(call.payload.model, 'openai/gpt-oss-120b');
  assert.equal(call.payload.response_format.type, 'json_object');
  assert.ok(call.payload.max_completion_tokens < 8000);
  assert.doesNotMatch(JSON.stringify(call.payload), /test-github-protected-value/);
});

test('Rate limits preserve their retry hint and can use a released Gemini route', async t => {
  const env = config(t);
  const calls = mockProviders(t, ({target}) => target.hostname === 'api.groq.com'
    ? Response.json({error: {message: 'secret upstream metadata'}}, {status: 429, headers: {'Retry-After': '75'}})
    : gemini([{thought: true, text: 'private reasoning'}, {text: '{"steps":'}, {text: '["Start"]}'}]));
  await assert.rejects(askCodingModel(env, request), error => {
    assert.ok(error instanceof CodingModelError);
    assert.equal(error.kind, 'quota');
    assert.equal(error.retryable, true);
    assert.ok(error.retryAfter >= 73 && error.retryAfter <= 75);
    assert.doesNotMatch(error.message, /secret upstream metadata/);
    return true;
  });
  assert.equal(calls.length, 1);
  assert.deepEqual(await askCodingModel({...env, DEV_ENABLE_PROVIDER_FALLBACK: 'true'}, request), {steps: ['Start']});
  assert.equal(calls.length, 2);
  assert.equal(calls[1].target.href, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent');
  assert.equal(calls[1].headers.get('x-goog-api-key'), env.GEMINI_API_KEY);
  assert.equal(calls[1].payload.generationConfig.responseMimeType, 'application/json');
});

test('Groq uses the next released provider for contexts above its estimate', async t => {
  const calls = mockProviders(t, () => gemini([{text: '{}'}]));
  const env = config(t, {DEV_ENABLE_PROVIDER_FALLBACK: 'true'});
  assert.deepEqual(await askCodingModel(env, {...request, input: {code: 'x'.repeat(24000)}}), {});
  assert.deepEqual(calls.map(call => call.target.hostname), ['generativelanguage.googleapis.com']);
});

test('Invalid and truncated replies do not pass as model output', async t => {
  const calls = mockProviders(t, () => calls.length === 1 ? chat('[1,2]') : chat('{"steps":[]}', 'length'));
  for (let attempt = 0; attempt < 2; attempt++) {
    await assert.rejects(askCodingModel(config(t), request), {
      kind: 'invalid_output', retryable: false
    });
  }
});

test('Protected credentials found in model data prevent the outbound request', async t => {
  const calls = mockProviders(t, () => chat());
  const env = config(t);
  await assert.rejects(askCodingModel(env, {...request, input: {file: env.DEV_GITHUB_TOKEN}}), {
    kind: 'configuration', retryable: false
  });
  assert.equal(calls.length, 0);
});

test('Cerebras uses the configured free routing and JSON completion endpoint', async t => {
  const env = config(t, {
    DEV_CODING_PROVIDERS: 'cerebras', CEREBRAS_FREE_ONLY: 'true', CEREBRAS_API_KEY: 'test-cerebras-key'
  });
  const calls = mockProviders(t, () => chat('{}'));
  assert.deepEqual(await askCodingModel(env, request), {});
  assert.equal(calls.length, 1);
  assert.equal(calls[0].target.href, 'https://api.cerebras.ai/v1/chat/completions');
  assert.equal(calls[0].payload.model, 'gpt-oss-120b');
  assert.equal(calls[0].payload.response_format.type, 'json_object');
  assert.equal(calls[0].headers.get('authorization'), 'Bearer ' + env.CEREBRAS_API_KEY);
});

test('Model refusals and requests above the byte ceiling never reach a fallback', async t => {
  const calls = mockProviders(t, () => chat('', 'content_filter'));
  const env = config(t, {DEV_ENABLE_PROVIDER_FALLBACK: 'true'});
  await assert.rejects(askCodingModel(env, {...request, input: '𐍈'.repeat(17000)}), {kind: 'context'});
  assert.equal(calls.length, 0);
  await assert.rejects(askCodingModel(env, request), {kind: 'refused'});
  assert.equal(calls.length, 1);
});


function cerebrasConfig(t,overrides={}) {
  return config(t,{DEV_CODING_PROVIDERS:'cerebras',CEREBRAS_FREE_ONLY:'true',CEREBRAS_API_KEY:'test-cerebras-'+t.name.replace(/\s/g,'-'),...overrides});
}

test('Cerebras reads final content parts and never treats private reasoning as the result',async t=>{
  const calls=mockProviders(t,()=>Response.json({choices:[{message:{reasoning:'{"bad":true}',content:[{type:'text',text:'{"steps":[]}' }]},finish_reason:'stop'}]}));
  assert.deepEqual(await askCodingModel(cerebrasConfig(t),request),{steps:[]});
  assert.equal(calls.length,1);
});

test('Reasoning without final content is not a quota failure or successful code',async t=>{
  mockProviders(t,()=>Response.json({choices:[{message:{reasoning_content:'{"private":"reasoning"}',content:null},finish_reason:'stop'}]}));
  await assert.rejects(askCodingModel(cerebrasConfig(t),request),error=>{
    assert.equal(error.kind,'invalid_output');
    assert.deepEqual(error.diagnostic,{state:'reasoning_only',httpStatus:200});
    assert.doesNotMatch(error.message,/private/);
    return true;
  });
});

test('Cerebras prompt-only JSON mode can be configured without changing the model',async t=>{
  const calls=mockProviders(t,()=>chat('```json\n{"ok":true}\n```'));
  assert.deepEqual(await askCodingModel(cerebrasConfig(t,{DEV_CEREBRAS_JSON_MODE:'prompt'}),request),{ok:true});
  assert.equal(calls[0].payload.response_format,undefined);
  assert.equal(calls[0].payload.stream,false);
});

test('Coding rate limit without reset headers gets a bounded default cooldown',async t=>{
  const env=config(t);
  const calls=mockProviders(t,()=>Response.json({error:{message:'not public'}},{status:429}));
  await assert.rejects(askCodingModel(env,request),error=>error.kind==='quota'&&error.retryAfter>=59&&error.retryAfter<=60&&/HTTP 429/.test(error.message));
  await assert.rejects(askCodingModel(env,request),error=>error.kind==='quota'&&error.diagnostic.state==='cooldown');
  assert.equal(calls.length,1);
});

test('Coding upstream 503 and its cooldown are not mislabeled as quota',async t=>{
  const env=config(t);
  const calls=mockProviders(t,()=>Response.json({error:{message:'internal'}},{status:503,headers:{'Retry-After':'60'}}));
  await assert.rejects(askCodingModel(env,request),error=>error.kind==='upstream'&&error.diagnostic.httpStatus===503);
  await assert.rejects(askCodingModel(env,request),error=>error.kind==='upstream'&&error.diagnostic.state==='cooldown');
  assert.equal(calls.length,1);
});

test('Provider HTTP 400, 401, 403, 404 and 422 are differentiated without upstream text',async t=>{
  const statuses=[400,401,403,404,422];
  mockProviders(t,()=>Response.json({error:{message:'secret provider content'}},{status:statuses.shift()}));
  for(const [status,label] of [[400,'Schema'],[401,'Zugang'],[403,'verweigert'],[404,'Modell nicht verfügbar'],[422,'Schema']]) {
    await assert.rejects(askCodingModel(config(t),request),error=>error.kind==='configuration'&&error.diagnostic.httpStatus===status&&error.message.includes(label)&&!error.message.includes('secret provider content'));
  }
});

test('Coding diagnostics are opt-in, structured and omit prompts and API keys',async t=>{
  const logs=[];
  t.mock.method(console,'info',message=>logs.push(JSON.parse(message)));
  mockProviders(t,()=>Response.json({choices:[{message:{content:'{}'},finish_reason:'stop'}],usage:{prompt_tokens:123,completion_tokens:45,total_tokens:168}}));
  const env=cerebrasConfig(t,{DEV_PROVIDER_DIAGNOSTICS:'true'});
  await askCodingModel(env,{...request,input:'private prompt content'});
  assert.equal(logs.length,1);
  assert.equal(logs[0].inputTokens,123);
  assert.equal(logs[0].totalTokens,168);
  assert.equal(logs[0].httpStatus,200);
  assert.doesNotMatch(JSON.stringify(logs),/private prompt content|test-cerebras/);
});

test('An invalid coding response may fall back but a refusal cannot',async t=>{
  const calls=mockProviders(t,({target})=>target.hostname==='api.cerebras.ai'?chat('', 'stop'):gemini([{text:'{"ok":true}'}]));
  const env=cerebrasConfig(t,{DEV_CODING_PROVIDERS:'cerebras,gemini',DEV_ENABLE_PROVIDER_FALLBACK:'true'});
  assert.deepEqual(await askCodingModel(env,request),{ok:true});
  assert.equal(calls.length,2);
});

test('hard quota without a reset does not invent an automatic retry time',async t=>{
  const env=config(t);
  const calls=mockProviders(t,()=>Response.json({error:{code:'insufficient_quota'}},{status:429}));
  for(let n=0;n<2;n++)await assert.rejects(askCodingModel(env,request),error=>error.kind==='quota'&&!error.retryable&&error.retryAfter===undefined);
  assert.equal(calls.length,1);
});

test('provider events can be shown in development logs without enabling Cloudflare observability',async t=>{
  const events=[];
  mockProviders(t,()=>chat('{}'));
  assert.deepEqual(await askCodingModel(config(t),{...request,onProviderEvent:event=>events.push(event)}),{});
  assert.equal(events.length,1);
  assert.equal(events[0].provider,'Groq');
  assert.equal(events[0].state,'success');
  assert.doesNotMatch(JSON.stringify(events),/Dokumentation pflegen|test-groq-/);
});

test('Gemini safety blocks and truncation remain distinct from quota errors',async t=>{
  const results=[{promptFeedback:{blockReason:'SAFETY'}},{candidates:[{finishReason:'MAX_TOKENS',content:{parts:[{text:'{}'}]}}]}];
  mockProviders(t,()=>Response.json(results.shift()));
  const env=config(t,{DEV_CODING_PROVIDERS:'gemini'});
  await assert.rejects(askCodingModel(env,request),{kind:'refused'});
  await assert.rejects(askCodingModel(env,request),{kind:'invalid_output'});
});
