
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
    assert.equal(payload.response_format.type, 'json_object');
    return {choices: [{message: {content: '{"result":5}'}}]};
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

test('Cloudflare gets a longer bounded timeout and total provider time is limited', async t => {
  const original=AbortSignal.timeout;
  const budgets=[];
  t.mock.method(AbortSignal,'timeout',ms=>{budgets.push(ms);return original(ms);});
  const env=environment(async()=>({response:{ok:true}}));
  assert.deepEqual(await askCodingModel(env,request),{ok:true});
  assert.deepEqual(budgets,[90000,60000]);
});

test('aborted Cloudflare result cannot be accepted or start a fallback', async () => {
  const controller=new AbortController();
  const env=environment(async()=>{controller.abort();return {response:{ok:true}};});
  await assert.rejects(askCodingModel(env,{...request,signal:controller.signal}),{name:'AbortError'});
});
