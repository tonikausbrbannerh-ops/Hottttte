import {pathToFileURL} from 'node:url';

const workflow = '.github/workflows/hotteai-dev-tests.yml';
const context = 'hotteai/isolated-tests';
const shaPattern = /^[a-f\d]{40}$/;
const branchPattern = /^hotteai-dev\/[a-z\d][a-z\d-]{0,79}$/i;
const noncePattern = /^[a-f\d-]{16,64}$/;
const jobName = 'Isolierte HotteAI-Tests';
const requiredSteps = [
  'Testanforderung validieren', 'Freigegebenen Teststand auschecken',
  'Kandidaten als Daten auschecken', 'Exakten Quellstand ohne Git-Metadaten vorbereiten',
  'Gepinnte Testumgebung bauen', 'Node-Regressionstests', 'Browser-Regressionstests'
];

async function readGitHub(repository, path) {
  const url = new URL(`https://api.github.com/repos/${repository}${path}`);
  url.searchParams.set('hotteai-evidence', crypto.randomUUID());
  const response = await fetch(url, {
    method: 'GET', redirect: 'error', signal: AbortSignal.timeout(20000),
    headers: {'Accept': 'application/vnd.github+json', 'X-GitHub-Api-Version': '2026-03-10',
      'Cache-Control': 'no-cache', 'User-Agent': 'HotteAI-Release-Evidence'}
  });
  if (!response.ok) throw Error(`GitHub-Leseanfrage fehlgeschlagen (HTTP ${response.status}).`);
  return response.json();
}

export async function verifyReleaseEvidence({runId, candidate, sha, nonce, repository, baseBranch}, read = readGitHub) {
  if (!/^[1-9]\d{0,15}$/.test(runId) || !Number.isSafeInteger(Number(runId)) ||
      !branchPattern.test(candidate) || !shaPattern.test(sha) || !noncePattern.test(nonce) ||
      !/^[\w.-]+\/[\w.-]+$/.test(repository) || !/^[\w.-]+(?:\/[\w.-]+)*$/.test(baseBranch) ||
      [repository, baseBranch].some(value => value.split('/').some(part => /^\.{1,2}$/.test(part))) ||
      baseBranch.toLowerCase().startsWith('hotteai-dev/')) {
    throw Error('Ungültige Test-ID, Commit-SHA oder GitHub-Referenz.');
  }
  const get = path => read(repository, path);
  const branch = () => get(`/git/ref/heads/${candidate}`);
  const baseRef = () => get(`/branches/${encodeURIComponent(baseBranch)}`);
  const runInfo = () => get(`/actions/runs/${runId}`);
  const [head, base, run] = await Promise.all([branch(), baseRef(), runInfo()]);
  if (head?.object?.sha !== sha || head?.object?.type !== 'commit') {
    throw Error('Der Entwicklungsbranch zeigt nicht auf den angegebenen Kandidaten.');
  }
  const baseSha = base?.commit?.sha;
  if (base?.protected !== true || !shaPattern.test(baseSha) || baseSha === sha) {
    throw Error('Der aktuelle geschützte Basisbranch konnte nicht bestätigt werden.');
  }
  if (run?.id !== Number(runId) || run.event !== 'workflow_dispatch' || run.path !== workflow ||
      run.head_sha !== baseSha || run.display_title !== `HotteAI dev ${nonce} ${sha}` ||
      run.status !== 'completed' || run.conclusion !== 'success' || !Number.isSafeInteger(run.run_attempt) || run.run_attempt < 1) {
    throw Error('Kein erfolgreicher Testlauf für diesen Kandidaten und den aktuellen vertrauenswürdigen Basiscommit.');
  }
  const [backup, comparison, results] = await Promise.all([
    get(`/git/ref/tags/hotteai-backup/${baseSha}`),
    get(`/compare/${baseSha}...${sha}`),
    get(`/actions/runs/${runId}/attempts/${run.run_attempt}/jobs?per_page=100`)
  ]);
  if (backup?.object?.type !== 'commit' || backup.object.sha !== baseSha) {
    throw Error('Das Backup-Tag zeigt nicht auf den vertrauenswürdigen Basiscommit.');
  }
  if (comparison?.status !== 'ahead' || comparison.merge_base_commit?.sha !== baseSha) {
    throw Error('Der Kandidat baut nicht auf dem aktuellen geschützten Basiscommit auf.');
  }
  const jobs = results?.jobs?.filter(job => job.name === jobName) ?? [];
  const build = jobs[0]?.steps?.find(step => step.name === 'Anwendungs-Build');
  if (jobs.length !== 1 || jobs[0].conclusion !== 'success' ||
      (build && build.conclusion !== 'success') ||
      !requiredSteps.every(name => jobs[0].steps?.some(step => step.name === name && step.conclusion === 'success'))) {
    throw Error('Der isolierte Workflow hat nicht alle verpflichtenden Schritte erfolgreich ausgeführt.');
  }
  const [current, baseCurrent, runCurrent] = await Promise.all([branch(), baseRef(), runInfo()]);
  if (current?.object?.sha !== sha || baseCurrent?.protected !== true || baseCurrent.commit?.sha !== baseSha ||
      runCurrent?.run_attempt !== run.run_attempt || runCurrent.status !== 'completed' || runCurrent.conclusion !== 'success') {
    throw Error('Branch, Basis oder Testlauf hat sich während der Prüfung geändert.');
  }
  return {repository, candidate, sha, baseBranch, baseSha, runId: run.id,
    runUrl: `https://github.com/${repository}/actions/runs/${run.id}`, requiredContext: context, verified: true};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [runId, candidate, sha, nonce, repository = 'tonikausbrbannerh-ops/Hottttte', baseBranch = 'main'] = process.argv.slice(2);
  try {
    const evidence = await verifyReleaseEvidence({runId, candidate, sha, nonce, repository, baseBranch});
    console.log(JSON.stringify(evidence, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
