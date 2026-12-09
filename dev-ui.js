const PHASES = {
  queued: ['Wartet auf Start', 0], indexing: ['Quellcode wird erfasst', 1],
  planning: ['Entwicklungsplan entsteht', 2], coding: ['Code wird bearbeitet', 3],
  committing: ['Änderungen werden gesichert', 4], testing: ['Automatisierte Tests laufen', 5],
  repairing: ['Testergebnis wird ausgewertet', 6], packaging: ['Release wird vorbereitet', 7],
  review: ['Bereit für deine Freigabe', 8], publishing: ['Pull Request wird erstellt', 8],
  approved: ['Pull Request erstellt', 9], restoring: ['Getesteter Stand wird wiederhergestellt', 4],
  paused: ['Angehalten'], blocked: ['Unterbrochen'], failed: ['Fehlgeschlagen']
};
const TESTS = {pending: 'Testlauf ausstehend oder aktiv', passed: 'Bestanden', failed: 'Fehlgeschlagen'};
const FILE_STATES = {added: 'Neu', modified: 'Geändert', deleted: 'Entfernt'};
const INACTIVE = new Set(['review', 'approved', 'paused', 'blocked', 'failed']);
const EDITABLE = new Set(['review', 'paused', 'blocked', 'failed']);
const REPO = 'https://github.com/tonikausbrbannerh-ops/Hottttte';
const MAX_EDIT_BYTES = 512 * 1024;

function readPreference(key) {
  try { return localStorage.getItem('hotteai-dev:' + key) || ''; } catch { return ''; }
}

function setPreference(key, value) {
  try { localStorage.setItem('hotteai-dev:' + key, value); } catch { /* Optional preference. */ }
}

function workerOrigin(value) {
  let url;
  try { url = new URL(value); } catch { throw Error('Gib die vollständige Adresse des Entwicklungs-Workers ein.'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
      url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw Error('Verwende eine HTTPS-Adresse ohne Zusatzpfad. Für lokale Tests ist HTTP auf localhost möglich.');
  }
  return url.origin;
}

function button(label, type = 'flat') {
  const control = document.createElement('button');
  control.type = 'button';
  control.className = type;
  control.textContent = label;
  return control;
}

function option(value, label) {
  return new Option(label, value);
}

function githubLink(element, value) {
  let url;
  try { url = new URL(value); } catch { /* A missing link stays hidden. */ }
  if (url?.origin !== 'https://github.com' || url.username || url.password) {
    element.removeAttribute('href');
    element.hidden = true;
    return;
  }
  element.href = url.href;
  element.hidden = false;
}

function dateLabel(value) {
  const time = new Date(value);
  return value && Number.isFinite(time.getTime()) ? time.toLocaleString('de-DE') : '';
}

function setText(node, value) {
  const text = value == null ? '' : String(value);
  if (node.textContent !== text) node.textContent = text;
}

function highlightCode(node, source, path) {
  if (source.length > 150_000) {
    node.textContent = source + '\n';
    return;
  }
  const markup = /\.(?:html?|xml|svg)$/i.test(path);
  const hashComments = /\.(?:py|sh|ya?ml|toml)$/i.test(path);
  const tokens = /<!--[^]*?-->|\/\*[^]*?\*\/|\/\/[^\n]*|#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|<\/?[A-Za-z][\w:-]*|\b(?:async|await|break|case|catch|class|const|continue|def|delete|else|except|export|extends|false|finally|for|from|function|if|import|in|let|new|None|null|raise|return|switch|throw|true|try|undefined|var|while|with|yield)\b|\b(?:0x[\da-fA-F]+|\d+(?:\.\d+)?)\b/g;
  const content = document.createDocumentFragment();
  let offset = 0;
  for (const match of source.matchAll(tokens)) {
    const value = match[0];
    if ((value.startsWith('#') && !hashComments) || (value.startsWith('<') && !markup)) continue;
    content.append(source.slice(offset, match.index));
    const token = document.createElement('span');
    const kind = value.startsWith('<!--') || value.startsWith('/') || value.startsWith('#') ? 'comment'
      : /^["'`]/.test(value) ? 'string' : /^\d/.test(value) ? 'number' : 'keyword';
    token.className = 'dev-token-' + kind;
    token.textContent = value;
    content.append(token);
    offset = match.index + value.length;
  }
  content.append(source.slice(offset) + '\n');
  node.replaceChildren(content);
}

function makeTree(files, select, currentPath, previouslyOpen) {
  const root = document.createDocumentFragment();
  const folders = new Map([['', root]]);
  const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path, 'de', {numeric: true}));
  for (const file of sorted) {
    const parts = file.path.split('/');
    const name = parts.pop();
    let folderPath = '';
    for (const part of parts) {
      const parent = folders.get(folderPath);
      folderPath = folderPath ? folderPath + '/' + part : part;
      if (folders.has(folderPath)) continue;
      const folder = document.createElement('details');
      folder.dataset.folder = folderPath;
      folder.open = previouslyOpen.has(folderPath) || currentPath?.startsWith(folderPath + '/');
      const label = document.createElement('summary');
      label.textContent = part;
      folder.append(label);
      parent.append(folder);
      folders.set(folderPath, folder);
    }
    const entry = button(name);
    entry.dataset.path = file.path;
    entry.title = file.path;
    if (file.path === currentPath) entry.setAttribute('aria-current', 'true');
    if (FILE_STATES[file.status]) {
      const status = document.createElement('span');
      status.className = 'dev-file-status';
      status.textContent = FILE_STATES[file.status];
      entry.append(status);
    }
    entry.disabled = file.status === 'deleted' || file.type === 'commit' || file.binary === true;
    entry.onclick = () => select(file.path);
    folders.get(folderPath).append(entry);
  }
  return root;
}

function renderDiff(node, patch) {
  const content = document.createDocumentFragment();
  const lines = patch.replace(/\n$/, '').split('\n');
  for (const line of lines) {
    const row = document.createElement('span');
    row.textContent = line || ' ';
    if (line.startsWith('+') && !line.startsWith('+++ ')) row.className = 'dev-diff-add';
    else if (line.startsWith('-') && !line.startsWith('--- ')) row.className = 'dev-diff-remove';
    else if (line.startsWith('@@')) row.className = 'dev-diff-hunk';
    content.append(row);
  }
  node.replaceChildren(content);
}

export function initDevWorkspace({beforeOpen}) {
  const elem = id => document.getElementById('dev' + id);
  const dialog = elem('Dialog');
  const code = elem('Code');
  const highlight = elem('Highlight');
  const paneIds = {overview: 'Overview', editor: 'Editor', diff: 'Diff', tests: 'Tests', history: 'History'};
  let origin = '';
  let token = '';
  let activeId = '';
  let job = null;
  let pane = 'overview';
  let file = null;
  let timer;
  let locked = false;
  let treeKey = '';
  let diffKey = '';
  let listKey = '';
  let revisionsKey = '';
  let generation = 0;
  let fileRequest = 0;
  let jobRequest = 0;
  let listRequest = 0;
  let diffRequest = 0;
  let searchRequest = 0;
  let highlightFrame;

  function notice(message = '', error = false) {
    const node = elem('Notice');
    setText(node, message);
    node.classList.toggle('error', error);
    node.hidden = !message;
  }

  function setLocked(value) {
    locked = value;
    for (const id of ['Connect', 'Create', 'NewFile', 'Rollback']) {
      elem(id).querySelector('button').disabled = value;
    }
    elem('Refresh').disabled = value;
    elem('Disconnect').disabled = value;
  }

  async function request(path = '', {method = 'GET', body} = {}) {
    const headers = {Authorization: 'Bearer ' + token};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 35000);
    try {
      const response = await fetch(origin + '/api/dev' + path, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body),
        credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
        signal: controller.signal
      });
      if (response.ok) {
        if (path.endsWith('/zip')) return await response.blob();
        if (path.endsWith('/diff') && !response.headers.get('content-type')?.includes('application/json')) return await response.text();
        return await response.json();
      }
      const result = await response.json().catch(() => ({}));
      if (response.status === 401 || response.status === 403) throw Error('Entwicklungszugang abgelehnt. Prüfe Adresse und Zugangscode.');
      if (response.status === 404 && path === '') throw Error('Auf diesem Worker ist die Entwicklungs-API nicht eingerichtet.');
      throw Error(typeof result.error === 'string' ? result.error : result.message || 'Anfrage fehlgeschlagen (HTTP ' + response.status + ').');
    } catch (error) {
      if (error.name === 'AbortError') throw Error('Der Entwicklungs-Worker hat nicht rechtzeitig geantwortet.');
      if (error instanceof TypeError) throw Error('Der Entwicklungs-Worker ist nicht erreichbar.');
      throw error;
    } finally { clearTimeout(timeout); }
  }

  const jobPath = (suffix = '') => '/jobs/' + encodeURIComponent(activeId) + suffix;
  const canEdit = () => Boolean(job?.baseSha && EDITABLE.has(job.phase) && !job.busy);
  const isDirty = () => Boolean(file && (file.isNew || code.value !== file.content));

  function discardChanges() {
    if (!isDirty()) return true;
    if (!confirm('Ungespeicherte Änderung im Editor verwerfen?')) return false;
    showFile(file.isNew ? null : file);
    return true;
  }

  function refreshHighlight() {
    cancelAnimationFrame(highlightFrame);
    highlightFrame = requestAnimationFrame(() => {
      highlightCode(highlight, code.value, file?.path || '');
      highlight.scrollTop = code.scrollTop;
      highlight.scrollLeft = code.scrollLeft;
    });
  }

  function showFile(next, line) {
    file = next;
    elem('Source').hidden = !file;
    elem('EditorEmpty').hidden = Boolean(file);
    setText(elem('EditorEmpty'), 'Wähle eine Textdatei im Dateibaum.');
    code.value = file?.content || '';
    setText(elem('Path'), file?.path);
    for (const entry of elem('Tree').querySelectorAll('button[data-path]')) {
      if (entry.dataset.path === file?.path) {
        entry.setAttribute('aria-current', 'true');
        for (let folder = entry.closest('details'); folder; folder = folder.parentElement.closest('details')) folder.open = true;
      } else entry.removeAttribute('aria-current');
    }
    updateControls();
    if (line > 0) {
      const start = code.value.split('\n').slice(0, line - 1).reduce((count, row) => count + row.length + 1, 0);
      code.focus({preventScroll: true});
      code.setSelectionRange(start, start);
      code.scrollTop = (line - 1) * Number.parseFloat(getComputedStyle(code).lineHeight);
    } else code.scrollTop = code.scrollLeft = 0;
    refreshHighlight();
  }

  async function openFile(path, line, refresh = false) {
    if ((!refresh && !discardChanges()) || !activeId) return;
    const sequence = ++fileRequest;
    const id = activeId;
    if (!refresh) {
      showFile(null);
      showPane('editor');
      setText(elem('EditorEmpty'), 'Datei wird geladen …');
    }
    try {
      const result = await request(jobPath('/file?path=' + encodeURIComponent(path)));
      if (sequence !== fileRequest || id !== activeId || (refresh && isDirty())) return;
      if (typeof result.content !== 'string') throw Error('Für diese Datei ist keine Textansicht verfügbar.');
      showFile({path, content: result.content, isNew: false, readOnly: result.editable === false}, line);
      if (!refresh && matchMedia('(max-width: 700px)').matches) elem('Editor').scrollIntoView({block: 'nearest'});
    } catch (error) {
      if (sequence === fileRequest && id === activeId) {
        setText(elem('EditorEmpty'), 'Wähle eine Textdatei im Dateibaum.');
        notice(error.message, true);
      }
    }
  }

  async function loadDiff() {
    const node = elem('DiffCode');
    if (!job?.sha && !job?.files?.some(file => file.status)) {
      diffRequest++;
      setText(node, 'Der Vergleich erscheint mit der ersten Änderung.');
      return;
    }
    const key = activeId + ':' + job.sha + ':' + (INACTIVE.has(job.phase) ? '' : job.updatedAt);
    if (diffKey === key) return;
    const sequence = ++diffRequest;
    diffKey = key;
    setText(node, 'Änderungen werden geladen …');
    try {
      const result = await request(jobPath('/diff'));
      if (sequence !== diffRequest) return;
      const patch = typeof result === 'string' ? result : result.diff;
      if (patch?.trim()) renderDiff(node, patch);
      else setText(node, 'Keine Änderungen gegenüber der Ausgangsversion.');
    } catch (error) {
      if (sequence === diffRequest) {
        diffKey = '';
        setText(node, error.message);
      }
    }
  }

  function showPane(next) {
    pane = next;
    for (const [name, id] of Object.entries(paneIds)) elem(id).hidden = pane !== name;
    for (const control of elem('Panels').querySelectorAll('button')) {
      control.setAttribute('aria-pressed', String(control.dataset.devPane === pane));
    }
    if (pane === 'diff') void loadDiff();
    if (pane === 'editor') refreshHighlight();
  }

  function updateControls() {
    const editable = canEdit();
    const editableFile = editable && file && !file.readOnly && job.files?.find(entry => entry.path === file.path)?.editable !== false;
    const releaseReady = job && ['review', 'publishing', 'approved'].includes(job.phase) && job.test?.status === 'passed';
    const canResume = job && ['paused', 'blocked'].includes(job.phase);
    elem('Stop').hidden = !job || INACTIVE.has(job.phase) || job.phase === 'publishing';
    elem('Resume').hidden = !canResume;
    elem('Approve').hidden = !releaseReady || job.phase !== 'review' || Boolean(job.pr);
    elem('Zip').hidden = !releaseReady;
    elem('NewFile').hidden = !editable;
    elem('Save').hidden = !editableFile;
    elem('Save').disabled = !isDirty() || locked;
    elem('Delete').hidden = !editableFile || file.isNew;
    elem('Delete').disabled = locked;
    code.readOnly = !editableFile || locked;
    for (const id of ['Approve', 'Resume', 'Zip']) elem(id).disabled = locked || Boolean(job?.busy);
    elem('Stop').disabled = locked;
    elem('Rollback').hidden = !editable || elem('RollbackSha').options.length < 2;
  }

  function renderHistory(data) {
    const backup = data.backupRef || data.backupSha || data.baseSha;
    setText(elem('Backup'), backup ? 'Gesicherte Ausgangsversion · ' + backup : 'Ausgangsversion wird erfasst.');
    const revisions = data.history || [];
    const key = JSON.stringify([data.sha, revisions]);
    if (key === revisionsKey) return;
    revisionsKey = key;
    const list = document.createDocumentFragment();
    const tested = new Map();
    for (const revision of [...revisions].reverse()) {
      if (!revision.sha) continue;
      const hash = document.createElement('code');
      hash.textContent = revision.sha.slice(0, 12);
      const item = document.createElement('li');
      item.append(hash, ' · ' + (TESTS[revision.testStatus] || 'Ohne abgeschlossenes Testergebnis'));
      if (dateLabel(revision.at)) item.append(' · ' + dateLabel(revision.at));
      if (revision.sha === data.sha) item.append(' · Aktueller Stand');
      if (revision.testStatus === 'passed' && revision.sha !== data.sha) tested.set(revision.sha, hash.textContent);
      list.append(item);
    }
    elem('Revisions').replaceChildren(list);
    elem('RollbackSha').replaceChildren(option('', 'Commit auswählen'), ...Array.from(tested, ([sha, label]) => option(sha, label)));
  }

  function renderJob(data) {
    const oldJob = job;
    job = data;
    elem('Job').hidden = !data;
    elem('Empty').hidden = Boolean(data);
    elem('Files').hidden = !data?.baseSha;
    if (!data) {
      updateControls();
      return;
    }
    const [label, progress] = PHASES[data.phase] || [data.phase];
    const attempt = data.attempt ? ' · Versuch ' + data.attempt : '';
    setText(elem('JobTitle'), data.task);
    setText(elem('ProgressLabel'), label + attempt);
    elem('Progress').value = progress ?? PHASES[data.resumePhase]?.[1] ?? (oldJob ? elem('Progress').value : 0);
    setText(elem('Version'), [data.version && 'Ausgangsversion ' + data.version, data.branch,
      data.sha && 'Commit ' + data.sha.slice(0, 12)].filter(Boolean).join(' · '));
    const repo = data.repoUrl || REPO;
    githubLink(elem('GitHub'), data.branch ? repo + '/tree/' + data.branch.split('/').map(encodeURIComponent).join('/') : '');
    githubLink(elem('PR'), data.pr?.url);
    const plan = data.plan || [];
    const items = plan.map(step => {
      const item = document.createElement('li');
      item.textContent = step;
      return item;
    });
    elem('Plan').replaceChildren(...items);
    elem('PlanEmpty').hidden = Boolean(plan.length);
    setText(elem('Summary'), data.summary);
    elem('SummaryWrap').hidden = !data.summary;
    githubLink(elem('TestUrl'), data.test?.url);
    setText(elem('TestStatus'), TESTS[data.test?.status] || 'Für diesen Stand liegt kein abgeschlossenes Testergebnis vor.');
    setText(elem('TestLog'), data.test?.log);
    elem('TestLog').hidden = !data.test?.log;
    const logs = (data.logs || []).map(log => [dateLabel(log.at), log.level?.toUpperCase(), log.message].filter(Boolean).join(' · '));
    if (data.error && !logs.some(log => log.includes(data.error))) logs.push('FEHLER · ' + data.error);
    setText(elem('Logs'), logs.join('\n') || 'Das Protokoll erscheint mit dem ersten Arbeitsschritt.');
    renderHistory(data);
    const files = data.files || [];
    const key = JSON.stringify(files);
    const treeChanged = treeKey !== key;
    if (treeChanged) {
      const tree = elem('Tree');
      const opened = new Set(Array.from(tree.querySelectorAll('details[open]'), node => node.dataset.folder));
      tree.replaceChildren(makeTree(files, openFile, file?.path, opened));
      treeKey = key;
    }
    updateControls();
    if (pane === 'diff') void loadDiff();
    if (oldJob?.id === data.id && (oldJob.sha !== data.sha || treeChanged) && file && !isDirty()) {
      if (files.some(entry => entry.path === file.path && entry.status !== 'deleted')) void openFile(file.path, undefined, true);
      else showFile(null);
    }
  }

  function renderList(jobs) {
    const key = JSON.stringify(jobs.map(entry => [entry.id, entry.task, entry.phase]));
    if (listKey !== key) {
      const options = jobs.map(entry => {
        const task = String(entry.task || entry.id);
        const title = task.length > 58 ? task.slice(0, 55) + ' …' : task;
        return option(entry.id, title + ' · ' + (PHASES[entry.phase]?.[0] || entry.phase));
      });
      elem('Jobs').replaceChildren(option('', jobs.length ? 'Auftrag auswählen' : 'Keine Aufträge vorhanden'), ...options);
      listKey = key;
    }
    elem('Jobs').value = activeId;
  }

  async function loadJob() {
    if (!activeId) return;
    const sequence = ++jobRequest;
    const id = activeId;
    const result = await request(jobPath());
    if (sequence === jobRequest && id === activeId) renderJob(result.job);
  }

  function selectJob(id, remember = true) {
    if (activeId === id) return;
    activeId = id;
    if (remember) setPreference('selected:' + origin, id);
    elem('Jobs').value = id;
    jobRequest++;
    fileRequest++;
    diffRequest++;
    searchRequest++;
    treeKey = diffKey = revisionsKey = '';
    elem('SearchResults').hidden = true;
    elem('Query').value = '';
    elem('Tree').replaceChildren();
    elem('Progress').value = 0;
    showFile(null);
    showPane('overview');
    renderJob(null);
  }

  async function loadList(reopen = false) {
    const sequence = ++listRequest;
    const {jobs} = await request();
    if (sequence !== listRequest) return;
    if (reopen) {
      const selected = readPreference('selected:' + origin);
      selectJob(jobs.some(entry => entry.id === selected) ? selected : jobs[0]?.id || '');
    } else if (activeId && !jobs.some(entry => entry.id === activeId) && !isDirty()) selectJob('');
    renderList(jobs);
    await loadJob();
  }

  function schedulePoll() {
    clearTimeout(timer);
    if (!token || !dialog.open) return;
    const delay = job && !INACTIVE.has(job.phase) ? 3000 : 12000;
    timer = setTimeout(async () => {
      if (locked || !dialog.open || !token) { schedulePoll(); return; }
      const sequence = generation;
      try { await loadList(); }
      catch (error) { if (sequence === generation) notice(error.message, true); }
      finally { schedulePoll(); }
    }, delay);
  }

  async function run(action, success = '') {
    if (locked) return;
    clearTimeout(timer);
    listRequest++;
    jobRequest++;
    setLocked(true);
    updateControls();
    notice();
    try {
      await action();
      if (success) notice(success);
    } catch (error) { notice(error.message, true); }
    finally {
      setLocked(false);
      updateControls();
      schedulePoll();
    }
  }

  async function command(name, body) {
    const result = await request(jobPath('/' + name), {method: 'POST', body});
    if (result.job) renderJob(result.job);
    await loadList();
  }

  function disconnect() {
    generation++;
    listRequest++;
    clearTimeout(timer);
    selectJob('', false);
    listKey = '';
    origin = token = '';
    elem('Token').value = '';
    elem('Connect').hidden = false;
    elem('Workspace').hidden = true;
    notice();
  }

  elem('Open').onclick = () => {
    beforeOpen();
    if (!token) {
      elem('WorkerUrl').value = readPreference('worker');
    }
    dialog.showModal();
    if (token) void run(() => loadList());
  };
  dialog.addEventListener('close', () => clearTimeout(timer));
  elem('Connect').onsubmit = event => {
    event.preventDefault();
    void run(async () => {
      origin = workerOrigin(elem('WorkerUrl').value.trim());
      token = elem('Token').value.trim();
      if (!token) throw Error('Gib den Entwicklungs-Zugangscode ein.');
      try { await loadList(true); }
      catch (error) { disconnect(); throw error; }
      setPreference('worker', elem('WorkerUrl').value.trim());
      elem('Token').value = '';
      elem('Connect').hidden = true;
      elem('Workspace').hidden = false;
      elem('Task').focus();
    });
  };
  elem('Disconnect').onclick = () => {
    if (!discardChanges()) return;
    disconnect();
    elem('Token').focus();
  };
  elem('Refresh').onclick = () => void run(() => loadList());
  elem('Create').onsubmit = event => {
    event.preventDefault();
    const task = elem('Task').value.trim();
    if (!task || !discardChanges()) return;
    void run(async () => {
      const {job: created} = await request('', {method: 'POST', body: {task}});
      elem('Task').value = '';
      selectJob(created.id);
      renderJob(created);
      await loadList();
    });
  };
  elem('Jobs').onchange = event => {
    if (locked || !discardChanges()) { elem('Jobs').value = activeId; return; }
    selectJob(event.target.value);
    void run(loadJob);
  };
  elem('Panels').onclick = event => {
    const panel = event.target.closest('button[data-dev-pane]');
    if (panel) showPane(panel.dataset.devPane);
  };
  elem('Stop').onclick = () => void run(() => command('stop'));
  elem('Resume').onclick = () => void run(() => command('resume'));
  elem('Approve').onclick = () => {
    if (!discardChanges()) return;
    if (!confirm('Den getesteten Commit zur Erstellung eines Pull Requests freigeben? Die Veröffentlichung erfolgt anschließend über GitHub.')) return;
    void run(() => command('approve'));
  };
  elem('Zip').onclick = () => void run(async () => {
    const zip = await request(jobPath('/zip'));
    const url = URL.createObjectURL(zip);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'HotteAI-' + (job.sha || job.id).slice(0, 12) + '.zip';
    dialog.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  });
  elem('Search').onsubmit = event => {
    event.preventDefault();
    const query = elem('Query').value.trim();
    const sequence = ++searchRequest;
    const area = elem('SearchResults');
    if (!query || !activeId) return;
    setText(area, 'Suche läuft …');
    area.hidden = false;
    void (async () => {
      try {
        const {matches} = await request(jobPath('/search?q=' + encodeURIComponent(query)));
        if (sequence !== searchRequest) return;
        const results = matches.map(match => {
          const label = match.path + (match.line ? ':' + match.line : '');
          const entry = button(label + (match.text ? ' · ' + match.text : ''));
          entry.title = label;
          entry.onclick = () => openFile(match.path, match.line);
          return entry;
        });
        area.replaceChildren(...results);
        if (!results.length) setText(area, 'Keine Treffer.');
      } catch (error) { if (sequence === searchRequest) setText(area, error.message); }
    })();
  };
  elem('Query').oninput = () => {
    if (!elem('Query').value) {
      searchRequest++;
      elem('SearchResults').hidden = true;
    }
  };
  elem('NewFile').onsubmit = event => {
    event.preventDefault();
    const path = elem('NewPath').value.trim();
    if (!path || !canEdit() || !discardChanges()) return;
    if (job.files?.some(entry => entry.path === path && entry.status !== 'deleted')) {
      void openFile(path);
      return;
    }
    if (path.split('/').some(part => !part || part === '.' || part === '..') || /[\\\x00-\x1f]/.test(path)) {
      notice('Verwende einen relativen Pfad innerhalb des Projekts.', true);
      return;
    }
    fileRequest++;
    elem('NewPath').value = '';
    showFile({path, content: '', isNew: true});
    code.focus();
  };
  code.oninput = () => { refreshHighlight(); updateControls(); };
  code.onscroll = () => {
    highlight.scrollTop = code.scrollTop;
    highlight.scrollLeft = code.scrollLeft;
  };
  elem('Save').onclick = () => {
    if (!canEdit() || !isDirty()) return;
    const path = file.path;
    const content = code.value;
    if (new TextEncoder().encode(content).length > MAX_EDIT_BYTES) { notice('Diese Datei überschreitet das Bearbeitungslimit von 512 KiB.', true); return; }
    void run(async () => {
      const {job: updated} = await request(jobPath('/edit'), {method: 'POST', body: {path, content}});
      showFile({path, content, isNew: false});
      if (updated) renderJob(updated);
      await loadList();
    }, 'Änderung gespeichert. Der neue Stand durchläuft die Tests.');
  };
  elem('Delete').onclick = () => {
    if (!canEdit() || !file || !confirm('Datei „' + file.path + '“ aus dem Entwicklungsstand entfernen?')) return;
    const path = file.path;
    void run(async () => {
      const {job: updated} = await request(jobPath('/edit'), {method: 'POST', body: {path, content: null}});
      showFile(null);
      if (updated) renderJob(updated);
      await loadList();
    }, 'Datei zum Entfernen vorgemerkt. Der neue Stand durchläuft die Tests.');
  };
  elem('Rollback').onsubmit = event => {
    event.preventDefault();
    const sha = elem('RollbackSha').value;
    if (!sha || !canEdit() || !discardChanges() || !confirm('Den gewählten Entwicklungsstand wiederherstellen und erneut testen?')) return;
    void run(() => command('rollback', {sha}));
  };
}
