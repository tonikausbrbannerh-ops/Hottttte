import assert from 'node:assert/strict';
import {test} from 'node:test';
import worker from '../dev-worker.js';
import {DevelopmentJobs} from '../dev/jobs.js';
import {CodingModelError} from '../dev/models.js';

const origin = 'https://hotteai-test.example';
const endpoint = 'https://hotteai-development.example';
const token = 'development-test-authenticator';
const githubToken = 'github_pat_test-never-an-actual-secret';
const pathname = 'math.js';
const baseline = "export const VERSION='3.2.6';\nexport const answer = 0;\n";
const root = '/api/dev';
const sha = number => number.toString(16).padStart(40, '0');

function request(path, {body, method, from = origin, accessToken = token} = {}) {
  const headers = {};
  if (from !== null) headers.Origin = from;
  if (accessToken !== null) headers.Authorization = `Bearer ${accessToken}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return new Request(endpoint + path, {
    headers, method: method || (body === undefined ? 'GET' : 'POST'),
    body: body === undefined ? undefined : JSON.stringify(body)
  });
}

class MemoryStorage {
  values = new Map();
  alarmAt = null;

  async get(key) {
    if (Array.isArray(key)) {
      return new Map(key.filter(name => this.values.has(name)).map(name => [name, structuredClone(this.values.get(name))]));
    }
    return structuredClone(this.values.get(key));
  }

  async put(key, value) {
    if (typeof key === 'object') {
      for (const [name, entry] of Object.entries(key)) this.values.set(name, structuredClone(entry));
    } else {
      this.values.set(key, structuredClone(value));
    }
  }

  async delete(key) {
    if (Array.isArray(key)) return key.filter(name => this.values.delete(name)).length;
    return this.values.delete(key);
  }

  async list({prefix = '', start, end, reverse, limit} = {}) {
    const keys = [...this.values.keys()].sort().filter(key =>
      key.startsWith(prefix) && (start === undefined || key >= start) && (end === undefined || key < end));
    if (reverse) keys.reverse();
    return new Map(keys.slice(0, limit ?? keys.length).map(key => [key, structuredClone(this.values.get(key))]));
  }

  async setAlarm(at) {
    this.alarmAt = Number(at);
  }

  async getAlarm() {
    return this.alarmAt;
  }

  async deleteAlarm() {
    this.alarmAt = null;
  }
}

function fixture({outcomes = ['passed'], quotaOnce = false, skipFile = false} = {}) {
  const storage = new MemoryStorage();
  const branches = new Map();
  const snapshots = new Map();
  const blobs = new Map();
  const events = [];
  let revision = 0;
  let clock = Date.parse('2026-12-09T12:00:00Z');
  let jobs;
  let currentText = baseline;
  let quotaAvailable = !quotaOnce;

  function snapshot(branch, content) {
    const number = ++revision;
    const tree = {branch, sha: sha(number), treeSha: sha(100 + number), version: '3.2.6', files: []};
    if (content !== null) {
      const blob = sha(200 + number);
      blobs.set(blob, content);
      tree.files.push({path: pathname, sha: blob, size: Buffer.byteLength(content), mode: '100644', type: 'blob'});
    }
    branches.set(branch, tree.sha);
    snapshots.set(tree.sha, tree);
    return structuredClone(tree);
  }

  const base = snapshot('main', baseline);
  const testRuns = new Map();
  class GitHubClass {
    repo = 'test/repo';

    repository() {
      return {name: this.repo, url: 'https://github.com/test/repo', branch: base.branch, configured: true};
    }

    async snapshot(ref) {
      const result = snapshots.get(branches.get(ref || 'main') || ref);
      assert.ok(result, `unknown GitHub fixture revision ${ref}`);
      events.push({type: 'snapshot', ref, sha: result.sha});
      return structuredClone(result);
    }

    async readFile(blobSha) {
      assert.ok(blobs.has(blobSha), `unknown GitHub fixture blob ${blobSha}`);
      return blobs.get(blobSha);
    }

    async readBlob(blobSha) {
      return new TextEncoder().encode(await this.readFile(blobSha));
    }

    async commit({id, base: requestedBase, changes, parent, targetTree}) {
      assert.equal(requestedBase.sha, base.sha);
      const branch = `hotteai-dev/${id}`;
      if (parent) assert.equal(branches.get(branch), parent);
      let content = changes.find(change => change.path === pathname)?.content;
      if (targetTree) {
        const original = [...snapshots.values()].find(item => item.treeSha === targetTree);
        assert.ok(original, 'rollback must target a recorded Git tree');
        content = original.files.length ? blobs.get(original.files[0].sha) : null;
      }
      const result = snapshot(branch, content === undefined ? baseline : content);
      events.push({type: 'commit', sha: result.sha, branch, parent, targetTree});
      return result;
    }

    async startTests({sha: candidateSha, branch, nonce}) {
      assert.equal(branches.get(branch), candidateSha);
      assert.ok(nonce);
      const runId = testRuns.size + 1;
      testRuns.set(candidateSha, {runId, nonce, status: outcomes[runId - 1] || 'failed', read: false});
      events.push({type: 'dispatch', sha: candidateSha, nonce, runId});
      return runId;
    }

    async pollTests({sha: candidateSha, nonce, runId}) {
      const run = testRuns.get(candidateSha);
      assert.ok(run, 'candidate must have a dispatched GitHub test');
      assert.equal(nonce, run.nonce);
      if (runId != null) assert.equal(runId, run.runId);
      const result = {status: run.read ? run.status : 'pending', runId: run.runId,
        url: `https://github.com/test/repo/actions/runs/${run.runId}`};
      if (result.status !== 'pending') {
        result.log = result.status === 'passed' ? 'Node: 8 bestanden.' : 'AssertionError: expected 42';
      }
      run.read = true;
      events.push({type: 'poll', sha: candidateSha, status: result.status});
      return result;
    }

    async writeTestStatus({sha: candidateSha, status}) {
      events.push({type: 'commit-status', sha: candidateSha, status});
    }

    async pullRequest({branch, sha: candidateSha}) {
      assert.equal(candidateSha, branches.get(branch));
      events.push({type: 'pr', sha: branches.get(branch)});
      return {number: 7, url: 'https://github.com/test/repo/pull/7'};
    }
  }

  async function askModel(_env, {input}) {
    const {stage} = input;
    assert.equal(JSON.stringify(input).includes(githubToken), false, 'GitHub token in model input');
    events.push({type: 'model', stage, input: structuredClone(input)});
    if (!quotaAvailable) {
      quotaAvailable = true;
      events.push({type: 'quota'});
      throw new CodingModelError('Kostenloses Kontingent erschöpft.', {kind: 'quota', retryable: true, retryAfter: 120});
    }
    if (stage === 'planning' || stage === 'repairing') {
      const files = [{path: pathname, instruction: 'Konstante ändern'}];
      if (skipFile) files.unshift({path: 'README.md', instruction: 'Prüfe, ob die Dokumentation aktualisiert werden muss'});
      return {steps: ['Konstante ändern', 'Tests prüfen'], files};
    }
    assert.equal(stage, 'coding');
    if (input.item.path === 'README.md') return {actions: []};
    const next = currentText.replace(/answer = (\d+)/, (_, number) => `answer = ${Number(number) + 1}`);
    const result = {actions: [{path: pathname, operation: 'replace', oldText: currentText, newText: next}],
      summary: 'Konstante geändert'};
    currentText = next;
    return result;
  }

  const context = {
    storage,
    blockConcurrencyWhile: async callback => callback(),
    waitUntil: promise => promise
  };
  const env = {
    DEV_ACCESS_TOKEN: token, DEV_GITHUB_TOKEN: githubToken, DEV_FRONTEND_ORIGIN: origin,
    DEV_JOBS: {idFromName: name => name, get: () => ({fetch: input => jobs.fetch(input)})}
  };

  function reboot() {
    jobs = new DevelopmentJobs(context, env, {GitHubClass, askModel, now: () => clock});
  }
  reboot();

  async function call(path, options) {
    return worker.fetch(request(path, options), env);
  }

  async function getJob(id) {
    const response = await call(`${root}/jobs/${id}`);
    assert.equal(response.status, 200);
    return (await response.json()).job;
  }

  async function create() {
    const response = await call(root, {body: {task: 'Ändere die Konstante in math.js und prüfe das Projekt.'}});
    assert.ok(response.ok, `create returned ${response.status}: ${response.ok ? '' : await response.text()}`);
    const {job} = await response.json();
    assert.ok(job.id);
    return job.id;
  }

  async function tick() {
    assert.ok(storage.alarmAt !== null, 'nonterminal job needs an alarm');
    clock = Math.max(clock, storage.alarmAt) + 1;
    storage.alarmAt = null;
    await jobs.alarm();
  }

  async function until(id, predicate) {
    for (let count = 0; count <= 45; count++) {
      const job = await getJob(id);
      if (predicate(job)) return job;
      if (storage.alarmAt === null) assert.fail(`job stopped in ${job.phase}: ${job.error || JSON.stringify(job.logs)}`);
      await tick();
    }
    assert.fail(`job did not reach expected phase: ${JSON.stringify(await getJob(id))}`);
  }

  return {call, create, events, getJob, reboot, snapshot, tick, until};
}

test('development API enforces a separate bearer and exact origin before reaching persisted jobs', async () => {
  let forwarded = 0;
  const env = {DEV_ACCESS_TOKEN: token, DEV_FRONTEND_ORIGIN: origin,
    DEV_JOBS: {idFromName: name => name, get: () => ({fetch: async () => {
      forwarded++;
      return Response.json({jobs: []});
    }})}};
  const withoutToken = await worker.fetch(request(root, {accessToken: null}), env);
  assert.equal(withoutToken.status, 401);
  assert.equal((await worker.fetch(request(root, {accessToken: 'chat-test-token'}), env)).status, 401);
  for (const from of ['https://unrelated.example', `${origin}.attacker.example`]) {
    const response = await worker.fetch(request(root, {from}), env);
    assert.equal(response.status, 403);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), null);
  }
  const preflight = await worker.fetch(request(root, {method: 'OPTIONS', accessToken: null}), env);
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), origin);
  assert.equal(forwarded, 0);
  const response = await worker.fetch(request(root), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), origin);
  assert.match(response.headers.get('Cache-Control') || '', /no-store/);
  assert.equal(forwarded, 1);
});

test('developer CORS accepts a canonical browser origin when the configured URL has a trailing slash', async () => {
  const pages = 'https://tonikausbrbannerh-ops.github.io';
  const preflight = from => request(root, {method: 'OPTIONS', accessToken: null, from});
  for (const value of [undefined, pages, ` ${pages}/ `]) {
    const response = await worker.fetch(preflight(pages), {DEV_FRONTEND_ORIGIN: value});
    assert.equal(response.status, 204);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), pages);
  }
  for (const from of [pages + '/', `${pages}.example`, 'null', null]) {
    const response = await worker.fetch(preflight(from), {DEV_FRONTEND_ORIGIN: pages + '/'});
    assert.equal(response.status, 403);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), null);
  }
  const local = 'http://localhost:3000';
  assert.equal((await worker.fetch(preflight(local), {DEV_FRONTEND_ORIGIN: local + '/'})).status, 204);
  assert.equal((await worker.fetch(preflight(pages), {DEV_FRONTEND_ORIGIN: local})).status, 403);
});

test('developer CORS fails closed on malformed configuration and reports missing bindings after authorization', async () => {
  const preflight = request(root, {method: 'OPTIONS', accessToken: null});
  for (const value of ['*', 'http://public.example', origin + '/Hottttte/', origin + '/.', origin + '?', origin + '#', 'https://account:secret@hotteai-test.example', origin + ', https://elsewhere.example']) {
    const response = await worker.fetch(preflight, {DEV_FRONTEND_ORIGIN: value});
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), null);
    assert.match((await response.json()).error, /DEV_FRONTEND_ORIGIN/);
  }
  const info = await worker.fetch(request(root), {DEV_FRONTEND_ORIGIN: origin});
  assert.equal(info.status, 503);
  assert.equal(info.headers.get('Access-Control-Allow-Origin'), origin);
  assert.match((await info.json()).error, /DEV_ACCESS_TOKEN/);
  const env = {DEV_FRONTEND_ORIGIN: origin, DEV_ACCESS_TOKEN: token};
  assert.equal((await worker.fetch(request(root, {accessToken: null}), env)).status, 401);
  const missing = await worker.fetch(request(root), env);
  assert.equal(missing.status, 503);
  assert.match((await missing.json()).error, /DEV_JOBS/);
});

test('repository metadata is offline and explicit verification only reads the configured GitHub ref', async ({mock}) => {
  const repository = {name: 'account/project', url: 'https://github.com/account/project', branch: 'release/stable', configured: true};
  const head = sha(123);
  const upstream = mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://api.github.com/repos/account/project/git/ref/heads/release/stable');
    assert.equal(options.method, 'GET');
    assert.equal(options.headers.Authorization, `Bearer ${githubToken}`);
    return Response.json({object: {type: 'commit', sha: head}, privateField: githubToken});
  });
  const storage = new MemoryStorage();
  const env = {
    DEV_ACCESS_TOKEN: token, DEV_GITHUB_TOKEN: githubToken, DEV_FRONTEND_ORIGIN: origin,
    DEV_GITHUB_REPO: repository.name, DEV_BASE_BRANCH: repository.branch,
    DEV_JOBS: {idFromName: name => name, get: () => jobs}
  };
  const jobs = new DevelopmentJobs({storage}, env);
  const metadata = await worker.fetch(request(root), env);
  assert.deepEqual(await metadata.json(), {jobs: [], repository});
  assert.equal((await worker.fetch(request(root + '/repository', {accessToken: null}), env)).status, 401);
  assert.equal((await worker.fetch(request(root + '/repository', {from: 'https://another.example'}), env)).status, 403);
  assert.equal((await worker.fetch(request(root + '/repository', {body: {}}), env)).status, 405);
  assert.equal(upstream.mock.callCount(), 0);

  const verified = await worker.fetch(request(root + '/repository?repo=other/project&branch=unexpected'), env);
  assert.equal(verified.status, 200);
  assert.deepEqual(await verified.json(), {repository: {...repository, sha: head}});
  assert.equal(upstream.mock.callCount(), 1);
  assert.equal(storage.values.size, 0);
  assert.equal(storage.alarmAt, null);
});

test('repository verification distinguishes a missing secret from a GitHub refusal without exposing either credential', async ({mock}) => {
  let upstreamStatus = 401;
  const upstream = mock.method(globalThis, 'fetch', async () => Response.json({message: githubToken}, {status: upstreamStatus}));
  const env = {
    DEV_ACCESS_TOKEN: token, DEV_FRONTEND_ORIGIN: origin,
    DEV_JOBS: {idFromName: name => name, get: () => jobs}
  };
  const context = {storage: new MemoryStorage()};
  let jobs = new DevelopmentJobs(context, env);
  assert.equal((await (await worker.fetch(request(root), env)).json()).repository.configured, false);
  const missing = await worker.fetch(request(root + '/repository'), env);
  assert.equal(missing.status, 503);
  assert.match((await missing.json()).error, /GitHub-Zugang.*nicht eingerichtet/);
  assert.equal(upstream.mock.callCount(), 0);

  env.DEV_GITHUB_TOKEN = githubToken;
  jobs = new DevelopmentJobs(context, env);
  for (const [status, message] of [[401, /GitHub hat den Worker-Schlüssel abgelehnt/], [403, /GitHub hat den Lesezugriff verweigert/], [404, /Basisbranch konnte nicht gelesen werden/]]) {
    upstreamStatus = status;
    const denied = await worker.fetch(request(root + '/repository'), env);
    assert.equal(denied.status, 502);
    const {error} = await denied.json();
    assert.match(error, message);
    assert.equal(error.includes(githubToken), false);
    assert.equal(error.includes(token), false);
  }
  assert.equal(upstream.mock.callCount(), 3);
});

test('authorized setup diagnostics distinguish branch protection from a required isolation check without writes', async ({mock}) => {
  const repository = {name: 'account/project', url: 'https://github.com/account/project', branch: 'main', configured: true, sha: sha(123)};
  const paths = [];
  let rules = [];
  let canReadRules = true;
  mock.method(globalThis, 'fetch', async (url, options) => {
    const path = new URL(url).pathname.replace('/repos/account/project', '');
    paths.push(path);
    assert.equal(options.method, 'GET');
    assert.equal(options.headers.Authorization, `Bearer ${githubToken}`);
    if (path === '/git/ref/heads/main') return Response.json({object: {sha: repository.sha}});
    if (path === '/branches/main') return Response.json({protected: true, protection: {required_status_checks: {contexts: [], checks: []}}});
    if (path === '/rules/branches/main') return canReadRules ? Response.json(rules) : Response.json({error: githubToken}, {status: 403});
    if (path === '/actions/workflows/hotteai-dev-tests.yml') return Response.json({path: '.github/workflows/hotteai-dev-tests.yml', state: 'active'});
    assert.fail(`Unexpected GitHub request: ${path}`);
  });
  const storage = new MemoryStorage();
  const env = {
    DEV_ACCESS_TOKEN: token, DEV_GITHUB_TOKEN: githubToken, DEV_FRONTEND_ORIGIN: origin,
    DEV_GITHUB_REPO: repository.name, DEV_ACTIONS_FREE_ONLY: 'true',
    DEV_JOBS: {idFromName: name => name, get: () => jobs}
  };
  const jobs = new DevelopmentJobs({storage}, env);
  const path = root + '/diagnostics';
  assert.equal((await worker.fetch(request(path, {accessToken: null}), env)).status, 401);
  assert.equal((await worker.fetch(request(path, {body: {}}), env)).status, 405);
  assert.deepEqual(paths, []);

  const missing = await worker.fetch(request(path), env);
  assert.equal(missing.status, 200);
  assert.deepEqual(await missing.json(), {worker: {access: 'verified', persistence: 'ready'}, repository, github: {
    read: 'readable', freeActions: true, workflow: 'active', branch: 'protected', requiredTestStatus: 'missing'
  }});
  assert.equal(paths.length, 4);
  rules = [{type: 'required_status_checks', parameters: {required_status_checks: [{context: 'hotteai/isolated-tests'}]}}];
  const required = await worker.fetch(request(path), env);
  assert.equal((await required.json()).github.requiredTestStatus, 'required');
  canReadRules = false;
  const unavailable = await worker.fetch(request(path), env);
  assert.equal((await unavailable.json()).github.requiredTestStatus, 'unverified');
  assert.equal(storage.values.size, 0);
  assert.equal(storage.alarmAt, null);
});

test('a stopped job persists across object restart and can only open a PR after the candidate passes', async () => {
  const dev = fixture();
  const id = await dev.create();
  const jobPath = `${root}/jobs/${id}`;
  const premature = await dev.call(`${jobPath}/approve`, {body: {}});
  assert.ok([409, 422].includes(premature.status));
  assert.equal(dev.events.some(event => event.type === 'pr'), false);

  await dev.tick();
  const stopped = await dev.call(`${jobPath}/stop`, {body: {}});
  assert.ok(stopped.ok);
  dev.reboot();
  assert.equal((await dev.getJob(id)).phase, 'paused');
  assert.ok((await (await dev.call(root)).json()).jobs.some(job => job.id === id));
  assert.ok((await dev.call(`${jobPath}/resume`, {body: {}})).ok);

  const waiting = await dev.until(id, () => dev.events.some(event => event.type === 'poll' && event.status === 'pending'));
  assert.equal(waiting.phase, 'testing');
  assert.notEqual(waiting.test?.status, 'passed');
  assert.equal(dev.events.some(event => event.type === 'commit-status' && event.status === 'success'), false);

  const review = await dev.until(id, job => job.phase === 'review');
  assert.equal(review.test.status, 'passed');
  assert.equal(dev.events.some(event => event.type === 'pr'), false);
  assert.ok(dev.events.some(event => event.type === 'poll' && event.status === 'passed' && event.sha === review.sha));
  assert.ok(dev.events.some(event => event.type === 'commit-status' && event.status === 'success' && event.sha === review.sha));

  const archive = await dev.call(`${jobPath}/zip`);
  assert.equal(archive.status, 200);
  assert.match(archive.headers.get('Content-Type'), /application\/zip/);
  const zip = Buffer.from(await archive.arrayBuffer());
  assert.equal(zip.subarray(0, 4).readUInt32LE(), 0x04034b50);
  assert.ok(zip.includes(Buffer.from(pathname)));
  assert.ok(zip.includes(Buffer.from('HOTTEAI-ENTWICKLUNGSBERICHT.md')));

  const approved = await dev.call(`${jobPath}/approve`, {body: {}});
  assert.ok(approved.ok);
  const published = await dev.until(id, job => job.phase === 'approved');
  assert.equal(published.pr.number, 7);
  assert.deepEqual(dev.events.filter(event => event.type === 'pr'), [{type: 'pr', sha: review.sha}]);
});

test('manual approval rejects a branch that has moved since the successful test', async () => {
  const dev = fixture();
  const id = await dev.create();
  const review = await dev.until(id, job => job.phase === 'review');
  dev.snapshot(review.branch, baseline + '// write outside HotteAI\n');
  const response = await dev.call(`${root}/jobs/${id}/approve`, {body: {}});
  if (response.ok) {
    await dev.until(id, job => ['blocked', 'failed'].includes(job.phase));
  } else {
    assert.ok([409, 422].includes(response.status));
  }
  assert.equal(dev.events.some(event => event.type === 'pr'), false);
});

test('a provider quota interruption keeps the indexed revision and resumes the same job', async () => {
  const dev = fixture({quotaOnce: true});
  const id = await dev.create();
  const waiting = await dev.until(id, () => dev.events.some(event => event.type === 'quota'));
  assert.ok(waiting.baseSha);
  assert.equal(dev.events.some(event => event.type === 'commit'), false);

  dev.reboot();
  if ((await dev.getJob(id)).phase === 'blocked') {
    assert.ok((await dev.call(`${root}/jobs/${id}/resume`, {body: {}})).ok);
  }
  const review = await dev.until(id, job => job.phase === 'review');
  assert.equal(review.baseSha, waiting.baseSha);
  assert.equal(dev.events.filter(event => event.type === 'model' && event.stage === 'planning').length, 2);
  assert.equal(dev.events.filter(event => event.type === 'commit').length, 1);
});

test('a planned file with no necessary edit does not prevent the remaining work', async () => {
  const dev = fixture({skipFile: true});
  const id = await dev.create();
  const review = await dev.until(id, job => job.phase === 'review');
  assert.equal(review.files.some(file => file.path === 'README.md'), false);
  assert.deepEqual(dev.events.filter(event => event.stage === 'coding').map(event => event.input.item.path),
    ['README.md', pathname]);
});

test('a failed GitHub test sends diagnostics to a bounded repair loop and never opens a PR', async () => {
  const dev = fixture({outcomes: ['failed', 'failed', 'failed']});
  const id = await dev.create();
  const failed = await dev.until(id, job => job.phase === 'failed');
  assert.equal(failed.test.status, 'failed');
  const attempts = dev.events.filter(event => event.type === 'dispatch');
  assert.equal(attempts.length, 3);
  assert.equal(new Set(attempts.map(event => event.sha)).size, 3);
  assert.equal(new Set(attempts.map(event => event.nonce)).size, 3);
  const repairs = dev.events.filter(event => event.type === 'model' && event.stage === 'repairing');
  assert.equal(repairs.length, 2);
  for (const repair of repairs) assert.match(JSON.stringify(repair.input), /AssertionError: expected 42/);
  assert.equal(dev.events.some(event => event.type === 'commit-status' && event.status === 'success'), false);
  assert.equal(dev.events.some(event => event.type === 'pr'), false);
});

test('editing and restoring an earlier tested tree each require a new GitHub test', async () => {
  const dev = fixture({outcomes: ['passed', 'passed', 'passed']});
  const id = await dev.create();
  const jobPath = `${root}/jobs/${id}`;
  const original = await dev.until(id, job => job.phase === 'review');
  const file = await dev.call(`${jobPath}/file?path=${pathname}`);
  assert.equal(file.status, 200);
  const {content: testedContent} = await file.json();
  const manual = testedContent + '// manuell geändert\n';

  const edit = await dev.call(`${jobPath}/edit`, {body: {path: pathname, content: manual}});
  assert.ok(edit.ok);
  const earlyApproval = await dev.call(`${jobPath}/approve`, {body: {}});
  assert.ok([409, 422].includes(earlyApproval.status));
  const changed = await dev.until(id, job => job.phase === 'review' && job.sha !== original.sha);
  assert.equal((await (await dev.call(`${jobPath}/file?path=${pathname}`)).json()).content, manual);

  const rollback = await dev.call(`${jobPath}/rollback`, {body: {sha: original.sha}});
  assert.ok(rollback.ok, `restore result ${rollback.status}: ${rollback.ok ? '' : await rollback.text()}`);
  const restored = await dev.until(id, job => job.phase === 'review' && job.sha !== changed.sha);
  assert.notEqual(restored.sha, original.sha);
  assert.equal((await (await dev.call(`${jobPath}/file?path=${pathname}`)).json()).content, testedContent);
  assert.deepEqual(dev.events.filter(event => event.type === 'poll' && event.status === 'passed').map(event => event.sha),
    [original.sha, changed.sha, restored.sha]);
  assert.equal(dev.events.some(event => event.type === 'pr'), false);
});
