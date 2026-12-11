
import test from 'node:test';
import assert from 'node:assert/strict';
import { askCodingModel } from '../dev/models.js';

const request = {
  system: 'Antworte als JSON.',
  input: 'Berechne 2+3.'
};

function environment(run) {
  return {
    DEV_CODING_PROVIDERS: 'cloudflare',
    CLOUDFLARE_FREE_ONLY: 'true',
    AI: {run}
  };
}

test('Cloudflare liefert gueltiges JSON', async () => {
  const env = environment(async (model, payload) => {
    assert.equal(model, '@cf/openai/gpt-oss-120b');
    assert.equal(payload.messages, undefined);
    assert.equal(payload.response_format, undefined);
    assert.equal(payload.max_output_tokens, 4096);
    assert.equal(payload.input[0].role, 'system');
    assert.equal(payload.input[1].content, request.input);
    assert.equal(payload.stream, false);
    assert.equal(payload.reasoning.effort, 'low');
    return {status:'completed',output:[{type:'reasoning',summary:[{text:'Nicht als Ergebnis verwenden'}]},
      {type:'message',role:'assistant',content:[{type:'output_text',text:'{"result":5}'}]}]};
  });
  assert.deepEqual(await askCodingModel(env, request), {result: 5});
});

test('Cloudflare ohne Gratisfreigabe gesperrt', async () => {
  const env = environment(() => assert.fail('API-Aufruf verboten'));
  env.CLOUDFLARE_FREE_ONLY = 'false';
  await assert.rejects(askCodingModel(env, request), {
    kind: 'configuration'
  });
});

test('Cloudflare erkennt ungueltiges JSON', async () => {
  const env = environment(async () => ({
    choices: [{message: {content: 'Kein JSON'}}]
  }));
  await assert.rejects(askCodingModel(env, request), {
    kind: 'invalid_output'
  });
});

test('Cloudflare erkennt erschoepftes Tageskontingent', async () => {
  const env = environment(async () => {
    throw Object.assign(new Error('Quota exhausted'), {
      code: 3036
    });
  });
  await assert.rejects(askCodingModel(env, request), {
    kind: 'quota',
    retryable: false
  });
});


test('Cloudflare alternate messages mode is explicit and still validates JSON', async () => {
  const env = environment(async (_model,payload) => {
    assert.equal(payload.input,undefined);
    assert.equal(payload.max_tokens,4096);
    assert.equal(payload.messages[1].content,request.input);
    return {response:'{"result":5}'};
  });
  env.DEV_CLOUDFLARE_API_STYLE='messages';
  assert.deepEqual(await askCodingModel(env,request),{result:5});
});

test('Cloudflare rejects incomplete Responses even with parseable partial output', async () => {
  const env=environment(async()=>({status:'incomplete',incomplete_details:{reason:'max_output_tokens'},output_text:'{}'}));
  await assert.rejects(askCodingModel(env,request),{kind:'invalid_output',diagnostic:{state:'truncated',httpStatus:null}});
});

test('Cloudflare refusal never reaches a fallback', async () => {
  const env=environment(async()=>({status:'completed',output:[{type:'message',role:'assistant',content:[{type:'refusal',refusal:'no'}]}]}));
  await assert.rejects(askCodingModel(env,request),{kind:'refused'});
});

test('Cloudflare binding errors are classified without exposing raw errors', async () => {
  const env=environment(async()=>{throw Object.assign(Error('3003 private prompt'),{code:3003})});
  await assert.rejects(askCodingModel(env,request),error=>{
    assert.equal(error.kind,'configuration');
    assert.equal(error.diagnostic.httpStatus,400);
    assert.equal(error.diagnostic.providerCode,3003);
    assert.doesNotMatch(error.message,/private prompt/);
    return true;
  });
});

test('Cloudflare capacity failures skip the same binding during cooldown', async () => {
  let calls=0;
  const env=environment(async()=>{calls++;throw Object.assign(Error('capacity'),{code:3040})});
  await assert.rejects(askCodingModel(env,request),{kind:'quota',retryAfter:60});
  await assert.rejects(askCodingModel(env,request),{kind:'quota',diagnostic:{state:'cooldown',httpStatus:null}});
  assert.equal(calls,1);
});

test('Cloudflare known configuration failure allows a configured fallback',async t=>{
  const env=environment(async()=>{throw Object.assign(Error('schema rejected'),{code:3003})});
  Object.assign(env,{DEV_CODING_PROVIDERS:'cloudflare,cerebras',DEV_ENABLE_PROVIDER_FALLBACK:'true',CEREBRAS_FREE_ONLY:'true',CEREBRAS_API_KEY:'fixture-cerebras-valid-key'});
  t.mock.method(globalThis,'fetch',async()=>Response.json({choices:[{message:{content:'{"result":5}'},finish_reason:'stop'}]}));
  assert.deepEqual(await askCodingModel(env,request),{result:5});
});
