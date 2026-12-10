import assert from 'node:assert/strict';
import {test} from 'node:test';
import {verifyReleaseEvidence} from '../.github/hotteai-test/verify-release.mjs';

const candidate = 'hotteai-dev/release-4-3-2';
const sha = 'a'.repeat(40), baseSha = 'b'.repeat(40), otherSha = 'c'.repeat(40);
const nonce = '01234567-abcd-efab-cdef-0123456789ab';
const repository = 'owner/project';
const args = {runId: '23', candidate, sha, nonce, repository, baseBranch: 'main'};
const headPath = '/git/ref/heads/' + candidate;
const basePath = '/branches/main';
const runPath = '/actions/runs/23';
const jobPath = '/actions/runs/23/attempts/1/jobs?per_page=100';
const backupPath = '/git/ref/tags/hotteai-backup/' + baseSha;
const comparisonPath = `/compare/${baseSha}...${sha}`;
const ref = commit => ({object: {type: 'commit', sha: commit}});
const steps = [
  'Testanforderung validieren', 'Freigegebenen Teststand auschecken',
  'Kandidaten als Daten auschecken', 'Exakten Quellstand ohne Git-Metadaten vorbereiten',
  'Gepinnte Testumgebung bauen', 'Node-Regressionstests', 'Browser-Regressionstests'
];

function fixtures() {
  return {
    [headPath]: ref(sha), [basePath]: {protected: true, commit: {sha: baseSha}},
    [runPath]: {id: 23, event: 'workflow_dispatch', path: '.github/workflows/hotteai-dev-tests.yml',
      head_sha: baseSha, display_title: `HotteAI dev ${nonce} ${sha}`, status: 'completed', conclusion: 'success', run_attempt: 1},
    [backupPath]: ref(baseSha), [comparisonPath]: {status: 'ahead', merge_base_commit: {sha: baseSha}},
    [jobPath]: {jobs: [{name: 'Isolierte HotteAI-Tests', conclusion: 'success', steps: steps.map(name => ({name, conclusion: 'success'}))}]}
  };
}

function fixtureReader(data) {
  return async (repo, path) => {
    assert.equal(repo, repository);
    assert.ok(Object.hasOwn(data, path), `Unexpected GitHub evidence path ${path}`);
    return structuredClone(data[path]);
  };
}

test('manual release verifier confirms only the protected base and exact candidate from a passing isolated run', async () => {
  const evidence = await verifyReleaseEvidence(args, fixtureReader(fixtures()));
  assert.deepEqual(evidence, {repository, candidate, sha, baseBranch: 'main', baseSha, runId: 23,
    runUrl: 'https://github.com/owner/project/actions/runs/23', requiredContext: 'hotteai/isolated-tests', verified: true});
});

test('manual release verifier rejects another test binding and a skipped browser step', async () => {
  const data = fixtures();
  data[runPath].display_title = `HotteAI dev ${nonce} ${otherSha}`;
  await assert.rejects(verifyReleaseEvidence(args, fixtureReader(data)), /Kein erfolgreicher Testlauf/);
  data[runPath].display_title = `HotteAI dev ${nonce} ${sha}`;
  data[jobPath].jobs[0].steps.at(-1).conclusion = 'skipped';
  await assert.rejects(verifyReleaseEvidence(args, fixtureReader(data)), /nicht alle verpflichtenden Schritte/);
  data[jobPath].jobs[0].steps.at(-1).conclusion = 'success';
  data[jobPath].jobs[0].steps.push({name: 'Anwendungs-Build', conclusion: 'skipped'});
  await assert.rejects(verifyReleaseEvidence(args, fixtureReader(data)), /nicht alle verpflichtenden Schritte/);
});

test('manual release verifier rejects a changed candidate tip, unlocked baseline, and mismatching backup tag', async () => {
  const data = fixtures();
  data[basePath].protected = false;
  await assert.rejects(verifyReleaseEvidence(args, fixtureReader(data)), /geschützte Basisbranch/);
  data[basePath].protected = true;
  data[backupPath] = ref(otherSha);
  await assert.rejects(verifyReleaseEvidence(args, fixtureReader(data)), /Backup-Tag/);
  data[backupPath] = ref(baseSha);
  const read = fixtureReader(data);
  let headReads = 0;
  await assert.rejects(verifyReleaseEvidence(args, (repo, path) => {
    if (path === headPath && ++headReads === 2) return ref(otherSha);
    return read(repo, path);
  }), /während der Prüfung geändert/);
});
