const API = 'https://api.github.com';
const WORKFLOW = 'hotteai-dev-tests.yml';
const WORKFLOW_PATH = `.github/workflows/${WORKFLOW}`;
const TEST_STATUS = 'hotteai/isolated-tests';
const CHECK_STEPS = [
  ['build', 'Anwendungs-Build'], ['node', 'Node-Regressionstests'], ['browser', 'Browser-Regressionstests']
];
const CHECK_STATUS = new Map([['success', 'passed'], ['failure', 'failed'], ['timed_out', 'failed'], ['skipped', 'skipped']]);
const DEV_BRANCH = /^hotteai-dev\/[a-z\d][a-z\d-]{0,79}$/i;
const SHA = /^[a-f\d]{40}$/;
const NONCE = /^[a-f\d-]{16,64}$/;
const REGULAR_MODE = /^100(?:644|755)$/;
const decoder = new TextDecoder('utf-8', { fatal: true });

export class GitHubError extends Error {
  constructor(message, status = 400, { retryAt = null, transient = false } = {}) {
    super(message);
    this.name = 'GitHubError';
    this.status = status;
    this.retryAt = retryAt;
    this.transient = transient;
  }
}

/** GitHub storage and execution control files require a separate administrator-reviewed change. */
export function canEditPath(path) {
  if (typeof path !== 'string' || path.length > 500) return false;
  const parts = path.split('/');
  if (parts.some(part => !part || part === '.' || part === '..' || /[\\:\p{C}]/u.test(part))) return false;
  const name = parts[0].toLowerCase();
  if (['.github', 'dev', 'dev-worker.js', 'test-service'].includes(name) || /^wrangler(?:[.-]|$)/.test(name) ||
      path.toLowerCase() === 'scripts/release.py') return false;
  return parts.every(part => !/^(?:\.git|\.gitattributes|\.gitmodules|\.dev\.vars(?:\..*)?|\.env(?:\..*)?|\.npmrc|\.yarnrc(?:\.yml)?|package(?:-lock)?\.json|npm-shrinkwrap\.json|pnpm-(?:lock|workspace)\.yaml|yarn\.lock|bun\.lockb?|.*\.(?:pem|p12|pfx|key))$/i.test(part));
}

function assertSha(value) {
  if (typeof value !== 'string' || !SHA.test(value)) throw new GitHubError('Ungültige Git-Revision.');
  return value;
}

function assertCandidate(branch) {
  if (typeof branch !== 'string' || !DEV_BRANCH.test(branch)) throw new GitHubError('Ungültiger Entwicklungsbranch.');
  return branch;
}

function assertTest({ sha, branch, nonce, base }) {
  assertSha(sha);
  assertSha(base?.sha);
  assertCandidate(branch);
  if (typeof nonce !== 'string' || !NONCE.test(nonce)) throw new GitHubError('Ungültige Test-ID.');
}

function escapeRef(ref) {
  return ref.split('/').map(encodeURIComponent).join('/');
}

function retryTime(response) {
  const delay = response.headers.get('Retry-After');
  if (delay) {
    const epoch = /^\d+$/.test(delay) ? Date.now() + Number(delay) * 1000 : Date.parse(delay);
    if (Number.isFinite(epoch)) return epoch;
  }
  if (response.headers.get('X-RateLimit-Remaining') === '0') {
    return Number(response.headers.get('X-RateLimit-Reset')) * 1000 || null;
  }
  return null;
}

async function boundedBody(response, limit) {
  if (Number(response.headers.get('Content-Length')) > limit) {
    await response.body?.cancel();
    throw new GitHubError('GitHub-Datei überschreitet das Größenlimit.', 413);
  }
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const parts = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) {
        await reader.cancel();
        throw new GitHubError('GitHub-Datei überschreitet das Größenlimit.', 413);
      }
      parts.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const output = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.byteLength;
  }
  return output;
}

function externalRedirect(response, hostnameAllowed) {
  const location = response.headers.get('Location');
  let url;
  try { url = new URL(location); } catch { throw new GitHubError('Ungültige Weiterleitung von GitHub.', 502); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !hostnameAllowed(url.hostname)) {
    throw new GitHubError('Ungültiges Weiterleitungsziel von GitHub.', 502);
  }
  return url;
}

async function externalFetch(url) {
  try {
    return await fetch(url.href, { redirect: 'error', signal: AbortSignal.timeout(20000) });
  } catch {
    throw new GitHubError('GitHub-Download konnte nicht erreicht werden.', 503, { transient: true });
  }
}

export class GitHub {
  constructor(env) {
    this.repo = env.DEV_GITHUB_REPO || 'tonikausbrbannerh-ops/Hottttte';
    this.baseBranch = env.DEV_BASE_BRANCH || 'main';
    this.token = typeof env.DEV_GITHUB_TOKEN === 'string' ? env.DEV_GITHUB_TOKEN.trim() : '';
    this.freeActions = env.DEV_ACTIONS_FREE_ONLY === 'true';
    if (!/^[\w.-]+\/[\w.-]+$/.test(this.repo) || this.repo.split('/').some(part => /^\.{1,2}$/.test(part)) ||
        !/^[\w.-]+(?:\/[\w.-]+)*$/.test(this.baseBranch) || this.baseBranch.split('/').some(part => /^\.{1,2}$/.test(part)) ||
        this.baseBranch.startsWith('hotteai-dev/')) {
      throw new GitHubError('GitHub-Repository oder Basisbranch ist ungültig konfiguriert.', 503);
    }
  }

  repository() {
    return { name: this.repo, url: `https://github.com/${this.repo}`, branch: this.baseBranch, configured: Boolean(this.token) };
  }

  async verifyRepository() {
    let sha;
    try {
      sha = await this.ref(`heads/${this.baseBranch}`);
    } catch (error) {
      if (error.status === 401) {
        throw new GitHubError('GitHub hat den Worker-Schlüssel abgelehnt. Prüfe DEV_GITHUB_TOKEN in Cloudflare.', 502);
      }
      if (error.status === 403 && !error.transient) {
        throw new GitHubError('GitHub hat den Lesezugriff verweigert. Prüfe die Repository-Freigabe und die Berechtigungen des Worker-Schlüssels.', 502);
      }
      if (error.status === 429 || (error.status === 403 && error.transient)) {
        throw new GitHubError('GitHub hat das Anfragelimit erreicht. Versuche es später erneut.', 503);
      }
      throw error;
    }
    if (!sha) {
      throw new GitHubError('GitHub-Repository oder Basisbranch konnte nicht gelesen werden. Prüfe die Adresse, den Branch und die Repository-Freigabe.', 502);
    }
    if (typeof sha !== 'string' || !SHA.test(sha)) {
      throw new GitHubError('GitHub lieferte eine ungültige Revision für den Basisbranch.', 502);
    }
    return { ...this.repository(), sha };
  }

  async diagnostics() {
    const repository = this.repository();
    const github = {
      read: 'unconfigured', freeActions: this.freeActions, workflow: 'unverified',
      branch: 'unverified', requiredTestStatus: 'unverified'
    };
    if (!repository.configured) return { repository, github };

    const branchName = encodeURIComponent(this.baseBranch);
    const [head, branchResult, rulesResult, workflowResult] = await Promise.allSettled([
      this.verifyRepository(),
      this.request(`/branches/${branchName}`),
      this.request(`/rules/branches/${branchName}`),
      this.request(`/actions/workflows/${WORKFLOW}`)
    ]);
    if (head.status === 'rejected') {
      github.read = 'error';
      github.error = head.reason instanceof GitHubError ? head.reason.message : 'GitHub konnte nicht geprüft werden.';
      return { repository, github };
    }
    github.read = 'readable';
    const branch = branchResult.value;
    if (typeof branch?.protected === 'boolean') github.branch = branch.protected ? 'protected' : 'unprotected';
    const classic = branch?.protection?.required_status_checks;
    const contexts = Array.isArray(classic?.contexts) ? classic.contexts : [];
    const checks = Array.isArray(classic?.checks) ? classic.checks : [];
    const classicKnown = branch?.protected === false || Array.isArray(classic?.contexts) || Array.isArray(classic?.checks);
    const rules = Array.isArray(rulesResult.value) ? rulesResult.value : null;
    const ruleChecks = rules?.filter(rule => rule?.type === 'required_status_checks')
      .flatMap(rule => rule.parameters?.required_status_checks ?? []) ?? [];
    if (contexts.includes(TEST_STATUS) || [...checks, ...ruleChecks].some(check => check?.context === TEST_STATUS)) {
      github.requiredTestStatus = 'required';
    } else if (classicKnown && rules) {
      github.requiredTestStatus = 'missing';
    }
    const workflow = workflowResult.value;
    if (workflow?.path === WORKFLOW_PATH && typeof workflow.state === 'string') {
      github.workflow = workflow.state === 'active' ? 'active' : 'inactive';
    }
    return { repository: head.value, github };
  }

  async request(path, { method = 'GET', body, allow = [], accept = 'application/vnd.github+json', raw = false, redirect = 'error', fresh = false } = {}) {
    if (!this.token) throw new GitHubError('GitHub-Zugang ist im Entwicklungs-Worker nicht eingerichtet.', 503);
    let response;
    try {
      response = await fetch(`${API}/repos/${this.repo}${path}`, {
        method, redirect,
        ...(fresh && method === 'GET' && { cache: 'no-store' }),
        signal: AbortSignal.timeout(20000),
        headers: {
          Accept: accept,
          Authorization: `Bearer ${this.token}`,
          'X-GitHub-Api-Version': '2026-03-10',
          'User-Agent': 'HotteAI-Development',
          ...(body !== undefined && { 'Content-Type': 'application/json' })
        },
        ...(body !== undefined && { body: JSON.stringify(body) })
      });
    } catch {
      throw new GitHubError('GitHub konnte nicht erreicht werden.', 503, { transient: true });
    }
    if (allow.includes(response.status)) return raw ? response : null;
    if (!response.ok) {
      const retryAt = retryTime(response);
      const transient = response.status === 429 || response.status >= 500 || (response.status === 403 && retryAt !== null);
      await response.body?.cancel();
      throw new GitHubError(`GitHub-Anfrage fehlgeschlagen (HTTP ${response.status}).`, response.status, { retryAt, transient });
    }
    if (raw) return response;
    if (response.status === 204) return null;
    try { return await response.json(); } catch {
      throw new GitHubError('GitHub lieferte eine ungültige Antwort.', 502, { transient: true });
    }
  }

  async ref(name) {
    return (await this.request(`/git/ref/${escapeRef(name)}`, { allow: [404] }))?.object?.sha ?? null;
  }

  async ensureRef(name, sha) {
    let current = await this.ref(name);
    if (current) return current;
    try {
      const result = await this.request('/git/refs', { method: 'POST', body: { ref: `refs/${name}`, sha } });
      return assertSha(result.object?.sha);
    } catch (error) {
      if (![409, 422].includes(error.status)) throw error;
      current = await this.ref(name);
      if (!current) throw error;
      return current;
    }
  }

  async readBlob(sha) {
    const response = await this.request(`/git/blobs/${assertSha(sha)}`, {
      accept: 'application/vnd.github.raw+json', raw: true
    });
    return boundedBody(response, 8 * 1024 * 1024);
  }

  async readFile(sha) {
    let text;
    const bytes = await this.readBlob(sha);
    try { text = decoder.decode(bytes); } catch {
      throw new GitHubError('Datei enthält keinen UTF-8-Quelltext.', 415);
    }
    if (text.includes('\0')) throw new GitHubError('Binärdatei kann im Editor nicht geöffnet werden.', 415);
    return text;
  }

  async readArchive(sha) {
    const response = await this.request(`/tarball/${assertSha(sha)}`, {
      raw: true, redirect: 'manual', allow: [301, 302, 307, 308]
    });
    if (response.ok) return response;
    const url = externalRedirect(response, name => name === 'codeload.github.com');
    await response.body?.cancel();
    const archive = await externalFetch(url);
    if (!archive.ok) {
      await archive.body?.cancel();
      throw new GitHubError(`GitHub-Archiv nicht verfügbar (HTTP ${archive.status}).`, archive.status);
    }
    return archive;
  }

  async gitCommit(sha) {
    return this.request(`/git/commits/${assertSha(sha)}`);
  }

  async files(treeSha) {
    const result = await this.request(`/git/trees/${assertSha(treeSha)}?recursive=1`);
    if (result.truncated) throw new GitHubError('GitHub hat den Dateibaum gekürzt. Der Auftrag wurde mit vollständigem Quellstand nicht gestartet.', 413);
    return result.tree.filter(file => file.type !== 'tree').map(({ path, sha, size, mode, type }) => ({ path, sha, size, mode, type }));
  }

  async snapshot(ref = this.baseBranch) {
    if (typeof ref !== 'string' || (ref !== this.baseBranch && !DEV_BRANCH.test(ref) && !SHA.test(ref))) {
      throw new GitHubError('Ungültige Referenz für den Quellstand.');
    }
    const sha = SHA.test(ref) ? ref : await this.ref(`heads/${ref}`);
    if (!sha) throw new GitHubError('Der GitHub-Branch existiert nicht.', 404);
    const commit = await this.gitCommit(sha);
    const treeSha = assertSha(commit.tree?.sha);
    const files = await this.files(treeSha);
    const versionFile = files.find(item => item.path === 'math.js' && item.type === 'blob' && REGULAR_MODE.test(item.mode));
    const source = versionFile ? await this.readFile(versionFile.sha) : '';
    const version = source.match(/\bVERSION\s*=\s*['"]([\w.+-]{1,60})['"]/u)?.[1] ?? null;
    return { sha, treeSha, branch: SHA.test(ref) ? this.baseBranch : ref, version, files };
  }

  async backup(sha) {
    const label = `hotteai-backup/${assertSha(sha)}`;
    if (await this.ensureRef(`tags/${label}`, sha) !== sha) {
      throw new GitHubError('Das GitHub-Backup verweist auf eine andere Revision.', 409);
    }
    return label;
  }

  async verifyTree(targetTree, base) {
    const files = await this.files(targetTree);
    if (files.some(file => file.type !== 'blob' || !REGULAR_MODE.test(file.mode))) {
      throw new GitHubError('Entwicklungsstand enthält symbolische Links oder Git-Submodule.', 409);
    }
    const protectedFiles = list => new Map(list.filter(file => !canEditPath(file.path)).map(file => [file.path, `${file.mode}:${file.sha}`]));
    const original = protectedFiles(base.files);
    const restored = protectedFiles(files);
    if (restored.size !== original.size || [...original].some(([path, value]) => restored.get(path) !== value)) {
      throw new GitHubError('Entwicklungsstand würde geschützte Dateien ändern.', 409);
    }
    return targetTree;
  }

  async commit({ id, base, changes, message, parent, targetTree, fromBase = false }) {
    const branch = assertCandidate(`hotteai-dev/${id}`);
    const previous = assertSha(parent ?? base?.sha);
    const baseTree = assertSha(base?.treeSha);
    if (!Array.isArray(changes) || changes.length > 100 || typeof message !== 'string' || !message.trim() || message.length > 2048 ||
        (targetTree && changes.length)) throw new GitHubError('Ungültige Änderungen für einen GitHub-Commit.');
    const paths = new Set();
    for (const { path, content } of changes) {
      if (!canEditPath(path) || paths.has(path) || (content !== null && (typeof content !== 'string' || content.includes('\0')))) {
        throw new GitHubError('Änderung enthält geschützte, doppelte oder ungültige Quelldateien.');
      }
      paths.add(path);
    }
    const baseSha = assertSha(base.sha);
    await this.backup(baseSha);
    const name = `heads/${branch}`;
    const head = await this.ensureRef(name, baseSha);
    const previousCommit = previous === baseSha ? null : await this.gitCommit(previous);
    const originalTree = fromBase || !previousCommit ? baseTree : assertSha(previousCommit.tree?.sha);
    const originals = originalTree === baseTree ? base.files : await this.files(originalTree);
    const byPath = new Map(originals.map(file => [file.path, file]));
    const tree = [];
    for (const { path, content } of changes) {
      const original = byPath.get(path);
      if (original && (original.type !== 'blob' || !REGULAR_MODE.test(original.mode))) {
        throw new GitHubError('Symbolische Links und Git-Submodule sind vor Änderungen geschützt.');
      }
      if (content === null && !original) continue;
      tree.push({ path, mode: original?.mode ?? '100644', type: 'blob', ...(content === null ? { sha: null } : { content }) });
    }
    let treeSha = originalTree;
    if (targetTree) treeSha = assertSha(targetTree);
    else if (tree.length) {
      const updated = await this.request('/git/trees', { method: 'POST', body: { base_tree: originalTree, tree } });
      treeSha = assertSha(updated.sha);
    }
    await this.verifyTree(treeSha, base);
    if (head !== previous) {
      const existing = await this.gitCommit(head);
      if (existing.tree?.sha === treeSha && existing.message === message && existing.parents?.length === 1 && existing.parents[0].sha === previous) {
        return { branch, sha: head, treeSha };
      }
      throw new GitHubError('Der Entwicklungsbranch wurde seit dem letzten Arbeitsschritt geändert.', 409);
    }
    const created = await this.request('/git/commits', { method: 'POST', body: { message, tree: treeSha, parents: [previous] } });
    const sha = assertSha(created.sha);
    await this.request(`/git/refs/${escapeRef(name)}`, { method: 'PATCH', body: { sha, force: false } });
    return { branch, sha, treeSha };
  }

  runMatches(run, { sha, nonce, base }) {
    return run?.event === 'workflow_dispatch' && run.head_sha === base.sha &&
      run.path === WORKFLOW_PATH && run.display_title === `HotteAI dev ${nonce} ${sha}`;
  }

  async findRun(test) {
    const result = await this.request(`/actions/workflows/${WORKFLOW}/runs?event=workflow_dispatch&head_sha=${test.base.sha}&per_page=100`);
    return result.workflow_runs.find(run => this.runMatches(run, test));
  }

  async startTests(test) {
    assertTest(test);
    if (!this.freeActions) throw new GitHubError('GitHub Actions ist für den kostenfreien Betrieb nicht freigegeben.', 503);
    if (!test.base.files.some(file => file.path === WORKFLOW_PATH && file.type === 'blob' && REGULAR_MODE.test(file.mode))) {
      throw new GitHubError('Der vertrauenswürdige Testworkflow fehlt im Basiscommit.', 412);
    }
    const previous = await this.findRun(test);
    if (previous) return previous.id;
    if (await this.ref(`heads/${test.branch}`) !== test.sha) throw new GitHubError('Der getestete Entwicklungsbranch wurde verschoben.', 409);
    const ref = await this.backup(test.base.sha);
    const result = await this.request(`/actions/workflows/${WORKFLOW}/dispatches`, {
      method: 'POST', body: { ref, inputs: { candidate: test.branch, sha: test.sha, nonce: test.nonce } }
    });
    return Number.isSafeInteger(result?.workflow_run_id) ? result.workflow_run_id : null;
  }

  async testLog(jobId) {
    const response = await this.request(`/actions/jobs/${jobId}/logs`, {
      raw: true, redirect: 'manual', allow: [302, 404, 410]
    });
    if (response.status === 404 || response.status === 410) return '';
    const download = response.ok ? response : await externalFetch(externalRedirect(response, name =>
      name === 'actions.githubusercontent.com' || name.endsWith('.actions.githubusercontent.com') || name.endsWith('.blob.core.windows.net')
    ));
    if (!download.ok) return '';
    const raw = await boundedBody(download, 1024 * 1024);
    const log = new TextDecoder().decode(raw).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
    return log.slice(-14000);
  }

  async pollTests(test) {
    assertTest(test);
    const run = Number.isSafeInteger(test.runId) && test.runId > 0
      ? await this.request(`/actions/runs/${test.runId}`, { allow: [404] }) : await this.findRun(test);
    if (!run) return { status: 'pending' };
    if (!this.runMatches(run, test)) throw new GitHubError('GitHub-Testlauf stimmt nicht mit der gespeicherten Testanforderung überein.', 409);
    const url = `https://github.com/${this.repo}/actions/runs/${run.id}`;
    if (run.status !== 'completed') return { status: 'pending', runId: run.id, url };
    const result = await this.request(`/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`);
    const job = result.jobs.find(item => item.name === 'Isolierte HotteAI-Tests');
    const checks = CHECK_STEPS.flatMap(([name, label]) => {
      const step = job?.steps?.find(item => item.name === label);
      return step ? [{name, status: CHECK_STATUS.get(step.conclusion) ?? 'unknown'}] : [];
    });
    const build = checks.find(check => check.name === 'build');
    const passed = run.conclusion === 'success' && job?.conclusion === 'success' &&
      (!build || build.status === 'passed') &&
      ['node', 'browser'].every(name => checks.some(check => check.name === name && check.status === 'passed'));
    const state = job?.steps?.map(step => `${step.name}: ${step.conclusion ?? step.status}`).join('\n') ?? '';
    let log = '';
    if (Number.isSafeInteger(job?.id)) {
      try { log = await this.testLog(job.id); } catch { /* The trusted GitHub result remains available without the optional log. */ }
    }
    return { status: passed ? 'passed' : 'failed', runId: run.id, url, checks, log: [`GitHub Actions: ${run.conclusion}`, state, log].filter(Boolean).join('\n') };
  }

  async writeTestStatus({ sha, status, url }) {
    assertSha(sha);
    if (status === 'pending') return;
    if (!['success', 'failure'].includes(status)) {
      throw new GitHubError('Ungültiger Teststatus.');
    }

    // GitHub Actions alone publishes the trusted status. Never write it from this worker.
    // The run can finish before its commit status becomes visible. Use a fresh GET and
    // let the existing bounded job retry scheduler recheck a temporarily missing status.
    const current = await this.request(`/commits/${sha}/statuses?per_page=100`, { fresh: true });
    const missing = (reason, transient = false) => new GitHubError(
      'Unabhängige GitHub-Testbestätigung fehlt. '+reason,
      409, { transient }
    );
    if (!Array.isArray(current)) {
      throw missing('Ungültiges Antwortformat der Statusliste.', true);
    }
    // GitHub returns statuses in reverse chronological order. Do not accept an older
    // matching entry when a newer one for the same context has superseded it.
    const verified = current.find(item => item?.context === TEST_STATUS);
    if (!verified) {
      throw missing('Statuskontext hotteai/isolated-tests noch nicht vorhanden.', true);
    }
    // Do not log untrusted creator names, URLs or response bodies.
    const reasons = [];
    if (verified.state !== status) reasons.push('Ergebnis stimmt nicht überein.');
    if (verified.creator?.login !== 'github-actions[bot]') reasons.push('Vertrauenswürdiger Aussteller nicht bestätigt.');
    if (typeof url !== 'string' || !url || verified.target_url !== url) reasons.push('Testlauf-URL stimmt nicht überein.');
    if (reasons.length) {
      const pending = reasons.length === 1 && verified.state === 'pending' && verified.state !== status;
      throw missing(reasons.join(' '), pending);
    }
  }

  async pullRequest({ branch, title, body, sha }) {
    assertCandidate(branch);
    assertSha(sha);
    const verifyHead = async () => {
      if (await this.ref(`heads/${branch}`) !== sha) throw new GitHubError('Freigegebene Revision ist nicht mehr Branch-Spitze.', 409);
    };
    const existing = async () => {
      const head = encodeURIComponent(`${this.repo.split('/')[0]}:${branch}`);
      const base = encodeURIComponent(this.baseBranch);
      const pulls = await this.request(`/pulls?state=open&head=${head}&base=${base}`);
      return pulls.find(pull => pull.head?.sha === sha);
    };
    await verifyHead();
    let result = await existing();
    if (!result) {
      try {
        result = await this.request('/pulls', { method: 'POST', body: { head: branch, base: this.baseBranch, title, body } });
      } catch (error) {
        if (![409, 422].includes(error.status)) throw error;
        result = await existing();
        if (!result) throw error;
      }
    }
    await verifyHead();
    if (result.head?.sha !== sha || !Number.isSafeInteger(result.number)) throw new GitHubError('Pull Request enthält nicht die freigegebene Revision.', 409);
    return { number: result.number, url: `https://github.com/${this.repo}/pull/${result.number}` };
  }
}
