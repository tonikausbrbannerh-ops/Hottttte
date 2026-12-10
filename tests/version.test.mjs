import assert from 'node:assert/strict';
import {test} from 'node:test';
import {VERSION} from '../math.js';
import {CHAT_WORKER_CAPABILITIES, compareVersions, workerCompatibility} from '../version.js';
import chatWorker from '../worker.js';
import devWorker from '../dev-worker.js';

const origin = 'https://tonikausbrbannerh-ops.github.io';
const token = 'hotteai-test-access-431-only';
const headers = {Origin: origin, Authorization: 'Bearer ' + token};
const health = version => ({ok: true, calculator: true, version});

test('HotteAI compares semantic releases numerically and rejects malformed versions', () => {
  assert.equal(compareVersions('3.10.0', '3.9.9'), 1);
  assert.equal(compareVersions('4.3.1-rc.2', '4.3.1-rc.10'), -1);
  assert.equal(compareVersions('4.3.1-rc.1', '4.3.1'), -1);
  assert.equal(compareVersions('4.3.1+front', '4.3.1+chat'), 0);
  assert.equal(compareVersions('4.3', '4.3.1'), null);
  assert.equal(compareVersions('4.3.01', '4.3.1'), null);
  assert.equal(compareVersions('4.3.1-rc.01', '4.3.1'), null);
});

test('worker version fallbacks preserve legacy chat and explicit capabilities gate coding separately', () => {
  assert.equal(workerCompatibility(health('3.1.9')).chat, false);
  assert.equal(workerCompatibility(health('3.2.0')).chat, true);
  assert.equal(workerCompatibility(health('4.2.9')).localCoding, false);
  assert.equal(workerCompatibility(health('4.3.0')).localCoding, true);
  assert.equal(workerCompatibility(health('5.0.0')).chat, false);
  assert.equal(workerCompatibility({...health('5.0.0'), capabilities: CHAT_WORKER_CAPABILITIES}).chat, true);
  assert.equal(workerCompatibility({...health('4.3.9'), capabilities: {...CHAT_WORKER_CAPABILITIES, localCoding: false}}).localCoding, false);
  assert.equal(workerCompatibility({...health('4.3.9'), capabilities: {...CHAT_WORKER_CAPABILITIES, costControl: false}}).chat, false);
  assert.equal(workerCompatibility({...health('4.3.9'), capabilities: {...CHAT_WORKER_CAPABILITIES, chatProtocol: 2}}).chat, false);
  assert.equal(workerCompatibility({...health('4.3.9'), calculator: false}).chat, false);
});

test('chat and development workers report the same release through their own health and API responses', async () => {
  const chat = await chatWorker.fetch(new Request('https://chat.example/health', {headers}), {APP_TOKEN: token});
  assert.equal(chat.status, 200);
  const body = await chat.json();
  assert.equal(body.version, VERSION);
  assert.deepEqual(body.capabilities, CHAT_WORKER_CAPABILITIES);
  assert.equal(workerCompatibility(body).localCoding, true);
  const dev = await devWorker.fetch(new Request('https://development.example/api/dev', {headers}), {
    DEV_ACCESS_TOKEN: token, DEV_FRONTEND_ORIGIN: origin + '/',
    DEV_JOBS: {idFromName: name => name, get: () => ({fetch: async () => Response.json({jobs: []})})}
  });
  assert.equal(dev.status, 200);
  assert.equal(dev.headers.get('X-HotteAI-Version'), VERSION);
  assert.match(dev.headers.get('Access-Control-Expose-Headers'), /X-HotteAI-Version/);
  assert.deepEqual(await dev.json(), {jobs: []});
});
