import test from 'node:test';
import assert from 'node:assert/strict';
import {chatCheckpoint} from '../checkpoint.js';
import {calculate,directAnswer,auditEquations} from '../math.js';

const secret='server-side test signing key';
const body={
  model:'openai/gpt-oss-20b',
  messages:[{role:'system',content:'Antworte auf Deutsch'},{role:'user',content:'Berechne die Beträge 💶'}],
  temperature:0.6
};
const results={calculations:[{expression:'1/3',result:'1/3 (≈ 0.33333333333333333333)'}],
  sources:[{title:'Köln',url:'https://de.wikipedia.org/wiki/Köln'}]};

test('a saved result can be resumed with current cost and fallback settings', async () => {
  const saved=await chatCheckpoint(secret,body).write(results);
  const updated={...body,allowPaidUsage:true,allowProviderFallback:true,checkpoint:saved};
  assert.deepEqual(await chatCheckpoint(secret,updated).read(saved),results);
});

test('rejects altered, cross-turn and expired checkpoints', async t => {
  t.mock.method(Date,'now',()=>1000);
  const checkpoint=chatCheckpoint(secret,body);
  const saved=await checkpoint.write(results);
  const [payload,signature]=saved.split('.');
  assert.equal(await checkpoint.read((payload[0]==='A'?'B':'A')+payload.slice(1)+'.'+signature),null);
  assert.equal(await chatCheckpoint('other-secret',body).read(saved),null);
  assert.equal(await chatCheckpoint(secret,{...body,deep:true}).read(saved),null);
  assert.equal(await chatCheckpoint(secret,{...body,messages:[...body.messages,{role:'user',content:'andere Frage'}]}).read(saved),null);
  Date.now.mock.mockImplementation(()=>1000+86400001);
  assert.equal(await checkpoint.read(saved),null);
});

test('shared arithmetic keeps exact fractions, bounded roots and finance', () => {
  assert.equal(calculate('1/3'),'1/3 (≈ 0.33333333333333333333)');
  assert.equal(calculate('√(2)'), '≈ 1.41421356237309504880');
  assert.equal(calculate('2^10'), '1024');
  assert.throws(()=>calculate('1/0'),/Division durch null/);
  const answer=directAnswer('!finanz 4;40;18;20;75;45;2100;900;52');
  assert.match(answer.text,/Jahresumsatz netto \| 280\.800,00 €/);
  assert.equal(answer.totalTokens,0);
  assert.equal(directAnswer('Guten Morgen'),null);
  assert.equal(auditEquations('2 + 3 = 6')[0]?.result,'5');
});
