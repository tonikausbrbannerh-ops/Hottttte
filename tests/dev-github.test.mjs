import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GitHub, GitHubError, canEditPath } from '../dev/github.js';

const base = {
  sha: 'a'.repeat(40), treeSha: 'b'.repeat(40), branch: 'main',
  files: [{ path: '.github/workflows/hotteai-dev-tests.yml', mode: '100644', type: 'blob' }]
};
const candidate = {
  sha: 'c'.repeat(40), branch: 'hotteai-dev/test-1', nonce: '01234abcdeffedcba', base
};
const workflow = '/actions/workflows/hotteai-dev-tests.yml';
const git = new GitHub({ DEV_GITHUB_TOKEN: 'test-token', DEV_ACTIONS_FREE_ONLY: 'true' });
const apiPath = path => path.replace(/^\/repos\/[^/]+\/[^/]+/, '');

function requests(mock, routes) {
  mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input);
    assert.equal(url.origin, 'https://api.github.com');
    const route = routes.shift();
    assert.ok(route, `Unexpected GitHub request ${options.method} ${url.pathname}`);
    assert.equal(options.method, route.method ?? 'GET');
    assert.equal(apiPath(url.pathname), route.path);
    if (route.body) assert.deepEqual(JSON.parse(options.body), route.body);
    if (route.cache) assert.equal(options.cache, route.cache);
    assert.equal(new Headers(options.headers).get('Authorization'), 'Bearer test-token');
    return route.status ? new Response(null, { status: route.status }) : Response.json(route.response);
  });
  return () => assert.equal(routes.length, 0, 'All GitHub requests were sent');
}

const run = {
  id: 8, run_attempt: 1, event: 'workflow_dispatch', path: '.github/workflows/hotteai-dev-tests.yml',
  display_title: `HotteAI dev ${candidate.nonce} ${candidate.sha}`, head_sha: base.sha,
  status: 'completed', conclusion: 'success'
};

test('GitHub dispatch pins the trusted backup tag and exact candidate revision', async ({ mock }) => {
  const done = requests(mock, [
    { path: `${workflow}/runs`, response: { workflow_runs: [] } },
    { path: `/git/ref/heads/${candidate.branch}`, response: { object: { sha: candidate.sha } } },
    { path: `/git/ref/tags/hotteai-backup/${base.sha}`, response: { object: { sha: base.sha } } },
    {
      method: 'POST', path: `${workflow}/dispatches`, response: { workflow_run_id: 8 },
      body: { ref: `hotteai-backup/${base.sha}`, inputs: { candidate: candidate.branch, sha: candidate.sha, nonce: candidate.nonce } }
    }
  ]);
  assert.equal(await git.startTests(candidate), 8);
  done();
});

test('GitHub run recovery uses exact metadata and does not dispatch twice', async ({ mock }) => {
  const done = requests(mock, [
    { path: `${workflow}/runs`, response: { workflow_runs: [{ ...run, id: 3, head_sha: 'd'.repeat(40) }, run] } }
  ]);
  assert.equal(await git.startTests(candidate), 8);
  done();
});

test('GitHub passing status requires the correlated run and both executed check steps', async ({ mock }) => {
  const step = name => ({ name, conclusion: 'success' });
  const node = step('Node-Regressionstests');
  const browser = step('Browser-Regressionstests');
  const build = step('Anwendungs-Build');
  const result = steps => ({ jobs: [{ name: 'Isolierte HotteAI-Tests', conclusion: 'success', steps }] });
  const done = requests(mock, [
    { path: '/actions/runs/8', response: { ...run, head_sha: 'd'.repeat(40) } },
    { path: '/actions/runs/8', response: run },
    { path: '/actions/runs/8/attempts/1/jobs', response: result([node, { ...browser, conclusion: 'skipped' }]) },
    { path: '/actions/runs/8', response: run },
    { path: '/actions/runs/8/attempts/1/jobs', response: result([node, browser]) },
    { path: '/actions/runs/8', response: run },
    { path: '/actions/runs/8/attempts/1/jobs', response: result([{ ...build, conclusion: 'timed_out' }, node, browser]) },
    { path: '/actions/runs/8', response: run },
    { path: '/actions/runs/8/attempts/1/jobs', response: result([build, node, browser]) }
  ]);
  const test = { ...candidate, runId: 8 };
  await assert.rejects(() => git.pollTests(test), { name: 'GitHubError', status: 409 });
  const skipped = await git.pollTests(test);
  assert.equal(skipped.status, 'failed');
  assert.deepEqual(skipped.checks, [{name: 'node', status: 'passed'}, {name: 'browser', status: 'skipped'}]);
  const legacy = await git.pollTests(test);
  assert.equal(legacy.status, 'passed');
  assert.deepEqual(legacy.checks, [{name: 'node', status: 'passed'}, {name: 'browser', status: 'passed'}]);
  const rejected = await git.pollTests(test);
  assert.equal(rejected.status, 'failed');
  assert.deepEqual(rejected.checks[0], {name: 'build', status: 'failed'});
  const current = await git.pollTests(test);
  assert.equal(current.status, 'passed');
  assert.deepEqual(current.checks[0], {name: 'build', status: 'passed'});
  done();
});

test('GitHub verifies the approved candidate branch again after creating its user-approved pull request', async ({ mock }) => {
  const pull = { branch: candidate.branch, sha: candidate.sha, title: 'Update', body: 'Tested revision' };
  const done = requests(mock, [
    { path: `/git/ref/heads/${candidate.branch}`, response: { object: { sha: candidate.sha } } },
    { path: '/pulls', response: [] },
    {
      method: 'POST', path: '/pulls', response: { number: 12, head: { sha: candidate.sha } },
      body: { head: candidate.branch, base: 'main', title: pull.title, body: pull.body }
    },
    { path: `/git/ref/heads/${candidate.branch}`, response: { object: { sha: 'd'.repeat(40) } } }
  ]);
  await assert.rejects(() => git.pullRequest(pull), { name: 'GitHubError', status: 409 });
  done();
});

test('GitHub writes reject protected paths and stop before sending an unapproved test invocation', async ({ mock }) => {
  const done = requests(mock, []);
  for (const path of ['dev-worker.js', 'dev/jobs.js', '.github/workflows/a.yml', 'test-service/server.py', 'scripts/release.py',
    '.gitattributes', 'wrangler.dev.json', 'package.json', 'x/package-lock.json', '.env.local', 'a/../b']) {
    assert.equal(canEditPath(path), false, path);
    await assert.rejects(() => git.commit({ id: 'test-1', base, changes: [{ path, content: 'blocked' }], message: 'Test' }), GitHubError);
  }
  for (const path of ['src/feature.js', 'index.html', 'worker.js', 'sw.js', 'tests/browser.py']) assert.equal(canEditPath(path), true, path);
  const disabled = new GitHub({ DEV_GITHUB_TOKEN: 'test-token' });
  await assert.rejects(() => disabled.startTests(candidate), { name: 'GitHubError', status: 503 });
  done();
});


const statusUrl = 'https://github.com/tonikausbrbannerh-ops/Hottttte/actions/runs/8';
const statusPath = `/commits/${candidate.sha}/statuses`;
const trustedStatus = {
  context: 'hotteai/isolated-tests', state: 'success',
  creator: { login: 'github-actions[bot]' }, target_url: statusUrl
};
const verifyStatus = (status = 'success', url = statusUrl) => git.writeTestStatus({ sha: candidate.sha, status, url });
const statusRoute = response => ({ path: statusPath, cache: 'no-store', response });

test('GitHub status verification reads fresh and accepts only the expected independently published status', async ({ mock }) => {
  const done = requests(mock, [
    statusRoute([{ context: 'unrelated', state: 'failure' }, trustedStatus]),
    statusRoute([{ ...trustedStatus, state: 'failure' }])
  ]);
  await verifyStatus('pending'); // no status publication by the development worker
  await verifyStatus();
  await verifyStatus('failure');
  done();
});

test('a temporarily missing independent status is retryable, but not accepted until visible', async ({ mock }) => {
  const done = requests(mock, [statusRoute([]), statusRoute([trustedStatus])]);
  await assert.rejects(verifyStatus, { name: 'GitHubError', status: 409, transient: true, message: /Statuskontext/ });
  await verifyStatus();
  done();
});

test('a matching pending status is retryable, while invalid response shapes fail closed', async ({ mock }) => {
  const done = requests(mock, [statusRoute([{ ...trustedStatus, state: 'pending' }]), statusRoute({ statuses: [trustedStatus] })]);
  await assert.rejects(verifyStatus, { name: 'GitHubError', status: 409, transient: true, message: /Ergebnis stimmt/ });
  await assert.rejects(verifyStatus, { name: 'GitHubError', status: 409, transient: true, message: /Antwortformat/ });
  done();
});

test('a forged, stale or mismatched status cannot satisfy the independent test gate', async ({ mock }) => {
  const done = requests(mock, [
    statusRoute([{ ...trustedStatus, creator: { login: 'another-user' } }, trustedStatus]),
    statusRoute([{ ...trustedStatus, target_url: statusUrl + '9' }, trustedStatus]),
    statusRoute([{ ...trustedStatus, state: 'failure' }, trustedStatus]),
    statusRoute([{ ...trustedStatus, creator: null }]),
    statusRoute([trustedStatus]),
    statusRoute([{ ...trustedStatus, state: 'pending', creator: { login: 'not-the-bot' } }])
  ]);
  await assert.rejects(verifyStatus, { status: 409, transient: false, message: /Aussteller/ });
  await assert.rejects(verifyStatus, { status: 409, transient: false, message: /Testlauf-URL/ });
  await assert.rejects(verifyStatus, { status: 409, transient: false, message: /Ergebnis stimmt/ });
  await assert.rejects(verifyStatus, { status: 409, transient: false, message: /Aussteller/ });
  await assert.rejects(() => verifyStatus('success', ''), { status: 409, transient: false, message: /Testlauf-URL/ });
  await assert.rejects(verifyStatus, { status: 409, transient: false, message: /Aussteller/ });
  done();
});
