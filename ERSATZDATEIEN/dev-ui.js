import {openProjectArchive, projectFolderInput} from './project-archive.js';
import {initLocalAgentPanel} from './local-agent-panel.js';
import {VERSION} from './math.js';
import {compareVersions} from './version.js';
import {
  diffLocalProject, editLocalProject, exportLocalProject, importLocalProject,
  listLocalProjects, readLocalProject, readLocalProjectFile, removeLocalProject, searchLocalProject
} from './local-project.js';

const PHASES = {
  queued: ['Wartet auf Start', 0], indexing: ['Quellcode wird erfasst', 1],
  planning: ['Entwicklungsplan entsteht', 2], coding: ['Code wird bearbeitet', 3],
  committing: ['Änderungen werden gesichert', 4], testing: ['Automatisierte Tests laufen', 5],
  repairing: ['Fehlerkorrektur wird geplant', 6], packaging: ['Release wird vorbereitet', 7],
  review: ['Bereit für deine Freigabe', 8], publishing: ['Pull Request wird erstellt', 8],
  approved: ['Pull Request erstellt', 9], restoring: ['Getesteter Stand wird wiederhergestellt', 4],
  paused: ['Angehalten'], blocked: ['Unterbrochen'], failed: ['Fehlgeschlagen']
};
const TESTS = {pending: 'Testlauf ausstehend oder aktiv', passed: 'Bestanden', failed: 'Fehlgeschlagen'};
const TEST_CHECKS = {node: 'Node-Regressionstests', browser: 'Browser-Regressionstests', build: 'Build und Release-Prüfung'};
const CHECK_RESULTS = {...TESTS, skipped: 'Übersprungen', unknown: 'Kein eindeutiges Ergebnis'};
const FILE_STATES = {added: 'Neu', modified: 'Geändert', deleted: 'Entfernt'};
const INACTIVE = new Set(['review', 'approved', 'paused', 'blocked', 'failed']);
const EDITABLE = new Set(['review', 'paused', 'blocked', 'failed']);
const REPO = 'https://github.com/tonikausbrbannerh-ops/Hottttte';
const MAX_EDIT_BYTES = 512 * 1024;
const STARTER_TASKS = [
  ['Funktion ergänzen', 'Ergänze in HotteAI [gewünschte Funktion]. Prüfe zuerst [betroffener Bereich] und behalte die vorhandene Bedienung bei. Das Ergebnis soll [erwartetes Verhalten] ermöglichen. Ergänze einen passenden Regressionstest.'],
  ['Fehler beheben', 'Behebe in HotteAI folgenden Fehler: [beobachtetes Verhalten]. Schritte: [Reproduktion]. Erwartetes Verhalten: [Ziel]. Prüfe die Ursache und ergänze einen Test für diesen Fall.'],
  ['Tests ergänzen', 'Ergänze automatisierte Tests für [Funktion oder Ablauf] in HotteAI. Decke [wichtige Randfälle] ab und halte die Testbefehle und Ergebnisse fest.']
];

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

function makeTree(files, select, currentPath, previouslyOpen, local) {
  const root = document.createDocumentFragment();
  const folders = new Map([['', root]]);
  const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path, 'de', {numeric: true}));
  for (const file of sorted) {
    const parts = file.path.split('/');
    const name = file.kind === 'directory' ? '' : parts.pop();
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
    if (!name) continue;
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
    entry.disabled = file.status === 'deleted' || (!local && (file.type === 'commit' || file.binary === true));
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

export function initDevWorkspace({beforeOpen, askLocalModel, transcribeAgentAudio, isAgentTranscriptionReady}) {
  const elem = id => document.getElementById('dev' + id);
  const dialog = elem('Dialog');
  const code = elem('Code');
  const highlight = elem('Highlight');
  const compact = matchMedia('(max-width: 1050px)');
  const paneIds = {overview: 'Overview', editor: 'Editor', diff: 'Diff', tests: 'Tests', history: 'History'};
  elem('SummaryWrap').insertAdjacentHTML('beforebegin', `
    <details id="devScope" open>
      <summary>Betroffene Dateien</summary>
      <p id="devScopeStatus" class="muted"></p>
      <ul id="devScopePaths" class="dev-scope-list"></ul>
    </details>`);
  elem('TestStatus').insertAdjacentHTML('afterend', `
    <ul id="devTestChecks" class="dev-scope-list" hidden></ul>
    <p id="devReleaseStatus" class="muted"></p>`);
  elem('RemoteChatTask').insertAdjacentHTML('beforebegin', `
    <p id="devRemoteProgress" class="dev-coding-status dev-remote-progress" role="status" hidden></p>
    <details id="devStarterTasks" class="dev-remote-card" open>
      <summary>Vorlagen für Entwicklungsaufträge</summary>
      <div id="devStarterOptions" class="row"></div>
    </details>`);
  elem('RemoteChatSummary').insertAdjacentHTML('afterend', `
    <form id="devFeedbackForm" class="dev-remote-card" hidden>
      <label class="field">Rückmeldung zu diesem Auftrag
        <textarea id="devFeedbackText" rows="2" maxlength="1200" aria-describedby="devFeedbackHint"></textarea>
      </label>
      <p id="devFeedbackHint" class="muted">Der Entwicklungs-Worker speichert die Rückmeldung als Kontext für spätere Aufträge. Ein leeres Feld entfernt die Rückmeldung.</p>
      <button id="devFeedbackSave" class="small" type="submit">Rückmeldung speichern</button>
    </form>
    <details id="devMemory" class="dev-remote-card">
      <summary>Programmiergedächtnis</summary>
      <p id="devMemoryStatus" class="muted" role="status"></p>
      <ul id="devMemoryEntries" class="dev-memory-list"></ul>
    </details>`);
  let mode = readPreference('mode') === 'github' ? 'github' : 'local';
  let origin = '';
  let token = '';
  let devWorkerVersion = null;
  let repository;
  let activeId = '';
  let job = null;
  let pane = 'overview';
  let surface = 'editor';
  let desktopFilesOpen = readPreference('files-open') !== 'no';
  let mobileFilesOpen = true;
  let file = null;
  let timer;
  let locked = false;
  let transfer;
  let treeKey = '';
  let diffKey = '';
  let listKey = '';
  let revisionsKey = '';
  let scopeKey = '';
  let checksKey = '';
  let memoryRequest = 0;
  let feedbackJobId;
  let savedFeedback = '';
  let generation = 0;
  let fileRequest = 0;
  let jobRequest = 0;
  let listRequest = 0;
  let diffRequest = 0;
  let searchRequest = 0;
  let searchAbort;
  let highlightFrame;
  const localMode = () => mode === 'local';
  const taskInput = elem('Task');
  const feedbackInput = elem('FeedbackText');
  for (const [label, template] of STARTER_TASKS) {
    const starter = button(label, 'small');
    starter.onclick = () => {
      if (locked || (taskInput.value.trim() && !confirm('Den vorhandenen Auftragsentwurf durch die Vorlage ersetzen?'))) return;
      taskInput.value = template;
      resizeCodingPrompt(taskInput);
      taskInput.focus({preventScroll: true});
      const start = template.indexOf('[');
      taskInput.setSelectionRange(start, template.indexOf(']', start) + 1);
    };
    elem('StarterOptions').append(starter);
  }
  const selectedPreference = () => localMode() ? 'local-project' : 'selected:' + origin;
  const localAgent=initLocalAgentPanel({
    ask:askLocalModel,
    transcribe:transcribeAgentAudio,
    transcriptionReady:isAgentTranscriptionReady,
    beforeChange:()=>localMode()&&!locked&&discardChanges(),
    afterChange:async()=>{showFile(null);await loadJob()},
    saveReport:text=>download(new Blob([text],{type:'text/markdown;charset=utf-8'}),'HotteAI-Entwicklungsbericht.md'),
    saveZip:(blob,name)=>download(blob,name || 'HotteAI-Kandidat.zip')
  });

  function renderLayout() {
    const workspace = elem('Workspace');
    const mobile = compact.matches;
    const showFiles = !workspace.hidden && (mobile ? mobileFilesOpen : desktopFilesOpen);
    const localCoding = localMode() && Boolean(job);
    const remoteCoding = !localMode() && Boolean(token);
    const hasCoding = localCoding || remoteCoding;
    const seeChat = hasCoding && (!mobile || surface === 'chat');
    const seeEditor = !mobile || surface === 'editor' || !hasCoding;

    workspace.dataset.sidebarOpen = String(showFiles);
    elem('WorkspaceSidebar').hidden = !showFiles;
    elem('FilesShade').hidden = !mobile || !showFiles;
    elem('Stage').inert = mobile && showFiles;
    elem('Stage').dataset.coding = String(hasCoding);
    elem('Main').hidden = !seeEditor;
    elem('CodingChat').hidden = !seeChat;
    setText(elem('CodingTitle'), localCoding ? job.name : 'Programmierchat');
    elem('AgentPanel').hidden = !localCoding;
    elem('RemoteComposer').hidden = !remoteCoding;
    elem('FilesToggle').hidden = workspace.hidden;
    elem('FilesToggle').setAttribute('aria-expanded', String(showFiles));
    elem('SurfaceTabs').hidden = workspace.hidden || !mobile || !hasCoding;
    elem('ViewEditor').setAttribute('aria-pressed', String(seeEditor));
    elem('ViewChat').setAttribute('aria-pressed', String(seeChat));
  }

  function renderWorkspaceVersion() {
    const worker = localMode() || !token ? '' : ' · Dev-Worker ' + (devWorkerVersion || 'ungeprüft');
    setText(elem('WorkspaceVersion'), 'Frontend ' + VERSION + worker);
  }

  function showFileTree(open, restoreFocus = false) {
    if (compact.matches) mobileFilesOpen = open;
    else {
      desktopFilesOpen = open;
      setPreference('files-open', open ? 'yes' : 'no');
    }
    renderLayout();
    if (restoreFocus) elem('FilesToggle').focus({preventScroll: true});
  }

  function showSurface(next) {
    surface = next;
    if (compact.matches) mobileFilesOpen = false;
    renderLayout();
    if (next === 'editor') refreshHighlight();
    else localAgent.refresh?.();
  }

  function resizeCodingPrompt(prompt) {
    if (!prompt.offsetWidth) return;
    const scroll = prompt.scrollTop;
    prompt.style.height = 'auto';
    const border = prompt.offsetHeight - prompt.clientHeight;
    prompt.style.height = prompt.scrollHeight + border + 'px';
    prompt.scrollTop = scroll;
  }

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
    elem('RepositoryVerify').disabled = value;
    elem('Diagnostics').disabled = value;
    elem('Files').inert = value;
    elem('Panels').inert = value;
    for (const starter of elem('StarterOptions').querySelectorAll('button')) starter.disabled = value;
    for (const id of ['ModeLocal', 'ModeGitHub', 'Projects', 'Jobs', 'ProjectZipOpen']) elem(id).disabled = value;
    elem('FolderOpen').disabled = value || !('webkitdirectory' in elem('FolderInput'));
  }

  async function request(path = '', {method = 'GET', body} = {}) {
    const worker = origin;
    const credential = token;
    const headers = {Authorization: 'Bearer ' + credential};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 35000);
    try {
      const response = await fetch(worker + '/api/dev' + path, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body),
        credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
        signal: controller.signal
      });
      if (response.ok) {
        if (worker === origin && credential === token) {
          const version = response.headers.get('X-HotteAI-Version');
          devWorkerVersion = compareVersions(version, VERSION) === null ? null : version;
          renderWorkspaceVersion();
        }
        if (path.endsWith('/zip')) return await response.blob();
        if (path.endsWith('/diff') && !response.headers.get('content-type')?.includes('application/json')) return await response.text();
        return await response.json();
      }
      const result = await response.json().catch(() => ({}));
      if (response.status === 401 || response.status === 403) throw Error('Entwicklungszugang abgelehnt. Prüfe Adresse und Zugangscode.');
      if (response.status === 404 && path === '') throw Error('Auf diesem Worker ist die Entwicklungs-API nicht eingerichtet.');
      if (response.status === 404 && path === '/memory') throw Error('Dieser Entwicklungs-Worker unterstützt das Programmiergedächtnis noch nicht.');
      throw Error(typeof result.error === 'string' ? result.error : result.message || 'Anfrage fehlgeschlagen (HTTP ' + response.status + ').');
    } catch (error) {
      if (error.name === 'AbortError') throw Error('Der Entwicklungs-Worker hat nicht rechtzeitig geantwortet.');
      if (error instanceof TypeError) throw Error('Der Entwicklungs-Worker ist nicht erreichbar. Prüfe Adresse und DEV_FRONTEND_ORIGIN in Cloudflare.');
      throw error;
    } finally { clearTimeout(timeout); }
  }

  const jobPath = (suffix = '') => '/jobs/' + encodeURIComponent(activeId) + suffix;
  const canEdit = () => Boolean(job && (localMode() || (job.baseSha && EDITABLE.has(job.phase) && !job.busy)));
  const isDirty = () => Boolean(file && (file.isNew || code.value !== file.displayedContent));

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
    setText(elem('EditorEmpty'), localMode() ? 'Wähle eine Datei im Dateibaum.' : 'Wähle eine Textdatei im Dateibaum.');
    elem('CodeWrap').hidden = Boolean(file?.binary);
    elem('Binary').hidden = !file?.binary;
    code.value = file?.content || '';
    if (file) file.displayedContent = code.value;
    setText(elem('Path'), file?.path);
    for (const entry of elem('Tree').querySelectorAll('button[data-path]')) {
      if (entry.dataset.path === file?.path) {
        entry.setAttribute('aria-current', 'true');
        for (let folder = entry.closest('details'); folder; folder = folder.parentElement.closest('details')) folder.open = true;
      } else entry.removeAttribute('aria-current');
    }
    updateControls();
    if (line > 0 && !file?.binary) {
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
      if (!elem('Notice').classList.contains('error')) notice();
      showFile(null);
      showPane('editor');
      setText(elem('EditorEmpty'), 'Datei wird geladen …');
    }
    try {
      const local = localMode();
      const result = local
        ? await readLocalProjectFile(id, path, {includeBytes: false})
        : await request(jobPath('/file?path=' + encodeURIComponent(path)));
      if (sequence !== fileRequest || id !== activeId || (refresh && isDirty())) return;
      if (!refresh) showSurface('editor');
      if (local) {
        const binary = typeof result.text !== 'string';
        showFile({path, content: result.text ?? '', isNew: false, binary}, line);
      } else {
        if (typeof result.content !== 'string') throw Error('Für diese Datei ist keine Textansicht verfügbar.');
        showFile({path, content: result.content, isNew: false, readOnly: result.editable === false}, line);
      }
      if (!refresh && compact.matches && !line) elem('Path').focus({preventScroll: true});
    } catch (error) {
      if (sequence === fileRequest && id === activeId) {
        setText(elem('EditorEmpty'), localMode() ? 'Wähle eine Datei im Dateibaum.' : 'Wähle eine Textdatei im Dateibaum.');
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
    const key = localMode() ? activeId + ':' + job.updatedAt
      : activeId + ':' + job.sha + ':' + (INACTIVE.has(job.phase) ? '' : job.updatedAt);
    if (diffKey === key) return;
    const sequence = ++diffRequest;
    diffKey = key;
    setText(node, 'Änderungen werden geladen …');
    try {
      const result = localMode() ? await diffLocalProject(activeId) : await request(jobPath('/diff'));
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
    elem('Save').hidden = !editableFile || Boolean(file?.binary);
    elem('Save').disabled = !isDirty() || locked;
    elem('Delete').hidden = !editableFile || file.isNew;
    elem('Delete').disabled = locked;
    elem('LocalFileDownload').hidden = !localMode() || !file || file.isNew;
    for (const id of ['LocalFileDownload', 'LocalZip', 'LocalRemove']) elem(id).disabled = locked;
    code.readOnly = !editableFile || locked;
    for (const id of ['Approve', 'Resume', 'Zip']) elem(id).disabled = locked || Boolean(job?.busy);
    elem('Stop').disabled = locked;
    elem('Rollback').hidden = !editable || elem('RollbackSha').options.length < 2;
    feedbackInput.disabled = locked || Boolean(job?.busy);
    elem('FeedbackSave').disabled = feedbackInput.disabled || feedbackInput.value.trim() === savedFeedback;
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

  function renderTree(files) {
    const key = JSON.stringify(files);
    if (treeKey === key) return false;
    const tree = elem('Tree');
    const opened = new Set(Array.from(tree.querySelectorAll('details[open]'), node => node.dataset.folder));
    tree.replaceChildren(makeTree(files, openFile, file?.path, opened, localMode()));
    treeKey = key;
    return true;
  }

  function renderLocalProject(data) {
    const changedProject = data && data.id !== job?.id;
    job = data ? {...data, files: data.entries} : null;
    void localAgent.setProject(data?.id);
    elem('Job').hidden = !data;
    elem('Empty').hidden = Boolean(data);
    elem('Files').hidden = !data;
    if (data) {
      setText(elem('JobTitle'), data.name);
      setText(elem('ProjectInfo'), data.fileCount + ' Dateien · ' + data.directoryCount + ' Ordner · Auf diesem Gerät gespeichert');
      renderTree(data.entries);
    }
    if (compact.matches && changedProject) {
      surface = 'chat';
      mobileFilesOpen = false;
    } else if (compact.matches && !data) mobileFilesOpen = true;
    renderLayout();
    updateControls();
    if (pane === 'diff') void loadDiff();
  }

  function renderRepository(metadata) {
    repository = metadata;
    elem('Repository').hidden = !metadata?.name;
    if (!metadata?.name) return;
    setText(elem('RepositoryLink'), metadata.name);
    githubLink(elem('RepositoryLink'), metadata.url);
    setText(elem('RepositoryBranch'), [elem('RepositoryLink').hidden && metadata.name,
      metadata.branch && 'Basisbranch ' + metadata.branch].filter(Boolean).join(' · '));
    elem('RepositoryVerify').hidden = metadata.configured !== true;
    elem('RepositorySetup').hidden = metadata.configured !== false;
  }

  function renderScope(data) {
    const changed = (data.files || []).filter(file => FILE_STATES[file.status]);
    const planned = data.scope?.paths || [];
    const completed = Math.min(Math.max(0, data.scope?.completed || 0), planned.length);
    const key = JSON.stringify([planned, completed, changed.map(file => [file.path, file.status])]);
    if (key === scopeKey) return;
    scopeKey = key;
    const status = [
      planned.length ? completed + ' von ' + planned.length + ' geplanten Dateien bearbeitet' : '',
      changed.length ? changed.length + (changed.length === 1 ? ' Datei mit Änderungen' : ' Dateien mit Änderungen') : ''
    ].filter(Boolean);
    setText(elem('ScopeStatus'), status.join(' · ') || 'Betroffene Dateien erscheinen nach der Planung.');
    const byPath = new Map(changed.map(file => [file.path, FILE_STATES[file.status]]));
    const paths = [...new Set([...planned, ...byPath.keys()])];
    elem('ScopePaths').replaceChildren(...paths.map((path, index) => {
      const item = document.createElement('li');
      const name = document.createElement('code');
      name.textContent = path;
      const label = byPath.get(path) || (index < completed ? 'Bearbeitung abgeschlossen' : 'Geplant');
      item.append(name, ' · ' + label);
      return item;
    }));
    elem('ScopePaths').hidden = paths.length === 0;
  }

  function renderChecks(data) {
    const test = data.test;
    const sameCommit = !test?.sha || test.sha === data.sha;
    let status = sameCommit ? TESTS[test?.status] : '';
    if (sameCommit && test?.status === 'pending') {
      status = {
        status: 'Testlauf wird vorbereitet.',
        dispatch: 'Testlauf wartet auf den Start in GitHub Actions.',
        poll: 'Testlauf in GitHub Actions gestartet.',
        record: 'Ergebnis des Testlaufs wird gespeichert.'
      }[test.stage] || status;
    }
    if (test?.status !== 'pending' && status && test.sha) status += ' · Commit ' + test.sha.slice(0, 12);
    setText(elem('TestStatus'), status || 'Für diesen Stand liegt kein abgeschlossenes Testergebnis vor.');
    const checks = sameCommit ? (test?.checks || []).filter(check => TEST_CHECKS[check.name] && CHECK_RESULTS[check.status]) : [];
    const key = JSON.stringify(checks);
    if (key !== checksKey) {
      checksKey = key;
      const list = elem('TestChecks');
      list.replaceChildren(...checks.map(check => {
        const item = document.createElement('li');
        item.textContent = TEST_CHECKS[check.name] + ' · ' + CHECK_RESULTS[check.status];
        return item;
      }));
      list.hidden = !checks.length;
    }
    const phase = data.phase;
    const release = phase === 'packaging' ? 'Release-Paket wird erstellt und mit dem getesteten Stand abgeglichen.'
      : sameCommit && test?.status === 'passed' && ['review', 'publishing', 'approved'].includes(phase)
        ? 'Release-Paket für den getesteten Stand verfügbar.'
        : 'Release-Paket wird nach erfolgreicher Prüfung erstellt.';
    setText(elem('ReleaseStatus'), release);
  }

  function renderFeedback(data) {
    const feedback = typeof data?.feedback === 'string' ? data.feedback : '';
    if (data?.id !== feedbackJobId || feedbackInput.value === savedFeedback) feedbackInput.value = feedback;
    feedbackJobId = data?.id;
    savedFeedback = feedback;
    elem('FeedbackForm').hidden = typeof data?.feedback !== 'string' || !(['passed', 'failed'].includes(data.test?.status) || data.phase === 'failed' && data.qualityStatus === 'failed');
  }

  function renderDevelopmentMemory(entries) {
    const records = entries.map(entry => {
      const item = document.createElement('li');
      const record = document.createElement('details');
      const heading = document.createElement('summary');
      heading.textContent = entry.task;
      record.append(heading);
      const info = document.createElement('p');
      info.className = 'muted';
      info.textContent = [entry.version && 'Version ' + entry.version, TESTS[entry.testStatus] || (entry.testStatus === 'not_run' ? 'Keine Regressionstests ausgeführt' : ''),
        entry.qualityStatus === 'failed' ? 'KI-Qualitätsprüfung fehlgeschlagen' : entry.qualityStatus === 'reviewed' ? 'KI-Qualitätsprüfung abgeschlossen' : '',
        dateLabel(entry.updated)].filter(Boolean).join(' · ');
      if (info.textContent) record.append(info);
      for (const [label, text] of [
        ['Entwicklungsplan', Array.isArray(entry.plan) ? entry.plan.join('\n') : ''],
        ['Ergebnis', entry.summary], ['Rückmeldung', entry.feedback],
        ['Betroffene Dateien', Array.isArray(entry.paths) ? entry.paths.join(', ') : ''],
        ['Testfehler', Array.isArray(entry.failures) ? entry.failures.join('\n') : ''],
        ['KI-Qualitätsbefunde', Array.isArray(entry.qualityFindings) ? entry.qualityFindings.join('\n') : '']
      ]) {
        if (!text) continue;
        const textBlock = document.createElement('p');
        const title = document.createElement('strong');
        title.textContent = label;
        textBlock.append(title, '\n' + text);
        record.append(textBlock);
      }
      item.append(record);
      return item;
    });
    elem('MemoryEntries').replaceChildren(...records);
    setText(elem('MemoryStatus'), entries.length ? '' : 'Für dieses Repository sind noch keine Erfahrungen gespeichert.');
  }

  async function loadDevelopmentMemory() {
    if (!token || localMode() || !dialog.open || !elem('Memory').open) return;
    const sequence = ++memoryRequest;
    if (!elem('MemoryEntries').childElementCount) setText(elem('MemoryStatus'), 'Programmiergedächtnis wird geladen …');
    try {
      const {entries} = await request('/memory');
      if (sequence === memoryRequest && !localMode()) renderDevelopmentMemory(entries);
    } catch (error) {
      if (sequence === memoryRequest && !localMode()) setText(elem('MemoryStatus'), error.message);
    }
  }

  function renderJob(data) {
    const oldJob = job;
    job = data;
    elem('Job').hidden = !data;
    elem('Empty').hidden = Boolean(data);
    elem('Files').hidden = !data?.baseSha;
    setText(elem('RemoteChatTask'), data?.task);
    elem('RemoteChatTask').hidden = !data?.task;
    setText(elem('RemoteChatSummary'), data?.summary);
    elem('RemoteChatSummary').hidden = !data?.summary;
    elem('RemoteProgress').hidden = !data;
    if (!data) elem('StarterTasks').open = true;
    else if (oldJob?.id !== data.id) elem('StarterTasks').open = false;
    renderFeedback(data);
    renderLayout();
    if (!data) {
      updateControls();
      return;
    }
    const [label, progress] = PHASES[data.phase] || [data.phase];
    const attempt = data.attempt ? ' · Versuch ' + data.attempt : '';
    setText(elem('JobTitle'), data.task);
    setText(elem('ProgressLabel'), label + attempt);
    setText(elem('RemoteProgress'), label + attempt);
    elem('Progress').value = progress ?? PHASES[data.resumePhase]?.[1] ?? (oldJob ? elem('Progress').value : 0);
    setText(elem('Version'), [data.version && 'Ausgangsversion ' + data.version, data.branch,
      data.sha && 'Commit ' + data.sha.slice(0, 12)].filter(Boolean).join(' · '));
    const repo = data.repoUrl || repository?.url || REPO;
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
    renderScope(data);
    setText(elem('Summary'), data.summary);
    elem('SummaryWrap').hidden = !data.summary;
    githubLink(elem('TestUrl'), data.test?.url);
    renderChecks(data);
    setText(elem('TestLog'), data.test?.log);
    elem('TestLog').hidden = !data.test?.log;
    const logs = (data.logs || []).map(log => [dateLabel(log.at), log.level?.toUpperCase(), log.message].filter(Boolean).join(' · '));
    if (data.error && !logs.some(log => log.includes(data.error))) logs.push('FEHLER · ' + data.error);
    setText(elem('Logs'), logs.join('\n') || 'Das Protokoll erscheint mit dem ersten Arbeitsschritt.');
    renderHistory(data);
    const files = data.files || [];
    const treeChanged = renderTree(files);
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
    const local = localMode();
    const result = local ? await readLocalProject(id) : await request(jobPath());
    if (sequence !== jobRequest || id !== activeId) return;
    if (local) renderLocalProject(result);
    else renderJob(result.job);
  }

  function resetSelection(id) {
    activeId = id;
    job = null;
    elem(localMode() ? 'Projects' : 'Jobs').value = id;
    jobRequest++;
    fileRequest++;
    diffRequest++;
    searchRequest++;
    searchAbort?.abort();
    treeKey = diffKey = revisionsKey = '';
    elem('SearchResults').hidden = true;
    elem('Query').value = '';
    elem('Tree').replaceChildren();
    elem('Progress').value = 0;
    showFile(null);
    showPane(localMode() ? 'editor' : 'overview');
    if (localMode()) renderLocalProject(null);
    else renderJob(null);
  }

  function selectJob(id, remember = true) {
    if (activeId === id) return;
    if (remember) setPreference(selectedPreference(), id);
    resetSelection(id);
  }

  async function loadLocalList(reopen = false) {
    const projects = await listLocalProjects();
    if (reopen) {
      const selected = readPreference(selectedPreference());
      selectJob(projects.some(entry => entry.id === selected) ? selected : projects[0]?.id || '');
    } else if (activeId && !projects.some(entry => entry.id === activeId) && !isDirty()) selectJob('');
    elem('Projects').replaceChildren(
      option('', projects.length ? 'Projekt auswählen' : 'Keine Projekte gespeichert'),
      ...projects.map(project => option(project.id, project.name))
    );
    elem('Projects').value = activeId;
    await loadJob();
  }

  async function loadList(reopen = false) {
    const sequence = ++listRequest;
    const {jobs, repository: metadata} = await request();
    if (sequence !== listRequest) return;
    renderRepository(metadata);
    if (reopen) {
      const selected = readPreference('selected:' + origin);
      selectJob(jobs.some(entry => entry.id === selected) ? selected : jobs[0]?.id || '');
    } else if (activeId && !jobs.some(entry => entry.id === activeId) && !isDirty()) selectJob('');
    renderList(jobs);
    await loadJob();
  }

  function schedulePoll() {
    clearTimeout(timer);
    if (localMode() || !token || !dialog.open) return;
    const delay = job && !INACTIVE.has(job.phase) ? 3000 : 12000;
    timer = setTimeout(async () => {
      if (localMode() || locked || !dialog.open || !token) { schedulePoll(); return; }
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

  function renderMode() {
    const local = localMode();
    if(!local)void localAgent.setProject(null);
    elem('ModeLocal').setAttribute('aria-pressed', String(local));
    elem('ModeGitHub').setAttribute('aria-pressed', String(!local));
    setText(elem('ViewEditor'), local ? 'Code-Editor' : 'Auftrag & Code');
    elem('Connect').hidden = local || Boolean(token);
    elem('Workspace').hidden = !local && !token;
    elem('LocalSidebar').hidden = elem('LocalDetails').hidden = !local;
    elem('RemoteSidebar').hidden = elem('RemoteDetails').hidden = local;
    for (const control of elem('Panels').querySelectorAll('button')) {
      control.hidden = local && !['editor', 'diff'].includes(control.dataset.devPane);
    }
    setText(elem('Empty'), local ? 'Öffne einen Projektordner oder eine ZIP-Datei.' : 'Wähle einen gespeicherten Auftrag oder starte einen neuen.');
    setText(elem('Save'), local ? 'Datei speichern' : 'Änderung testen');
    renderWorkspaceVersion();
    renderLayout();
  }

  function changeMode(next) {
    if (mode === next || locked || !discardChanges()) return;
    clearTimeout(timer);
    generation++;
    listRequest++;
    memoryRequest++;
    mode = next;
    surface = 'editor';
    mobileFilesOpen = true;
    setPreference('mode', next);
    renderMode();
    resetSelection('');
    notice();
    if (localMode()) void run(() => loadLocalList(true));
    else if (token) void run(async () => {
      await loadList(true);
      void loadDevelopmentMemory();
    });
  }

  function download(blob, name) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_');
    dialog.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  function transferLocal(kind, action) {
    const importing = kind === 'Import';
    void run(async () => {
      const controller = new AbortController();
      transfer = controller;
      const progress = elem('ImportProgress');
      const label = elem('ImportLabel');
      const cancel = elem('ImportCancel');
      const heading = importing ? 'Projekt wird importiert' : 'Projekt-ZIP wird erstellt';
      progress.removeAttribute('value');
      setText(label, heading + ' …');
      setText(cancel, kind + ' abbrechen');
      cancel.disabled = false;
      elem('ImportState').hidden = false;
      try {
        await action({
          signal: controller.signal,
          onProgress: ({completed, total, path}) => {
            if (total > 0) {
              progress.max = total;
              progress.value = completed;
            }
            setText(label, heading + ' · ' + completed + ' von ' + total + (path ? ' · ' + path : ''));
          }
        });
      } catch (error) {
        if (!controller.signal.aborted) throw error;
        notice(kind + ' abgebrochen.');
      } finally {
        transfer = undefined;
        elem('ImportState').hidden = true;
      }
    });
  }

  function importProject(input, folder) {
    const selection = Array.from(input.files);
    input.value = '';
    if (!localMode() || locked || !selection.length || !discardChanges()) return;
    transferLocal('Import', async options => {
      const prepared = folder ? projectFolderInput(selection) : await openProjectArchive(selection[0], options);
      const record = await importLocalProject(prepared, options);
      selectJob(record.id);
      await loadLocalList();
      notice('Projekt „' + record.name + '“ importiert.');
    });
  }

  function disconnect() {
    generation++;
    listRequest++;
    memoryRequest++;
    clearTimeout(timer);
    selectJob('', false);
    listKey = '';
    origin = token = '';
    devWorkerVersion = null;
    elem('Memory').open = false;
    elem('MemoryEntries').replaceChildren();
    setText(elem('MemoryStatus'), '');
    elem('Token').value = '';
    renderRepository(undefined);
    renderMode();
    notice();
  }

  elem('Open').onclick = () => {
    beforeOpen();
    if (!token) {
      elem('WorkerUrl').value = readPreference('worker');
    }
    dialog.showModal();
    renderLayout();
    localAgent.refresh?.();
    if (localMode()) void run(() => loadLocalList(!activeId));
    else if (token) void run(async () => {
      await loadList();
      void loadDevelopmentMemory();
    });
  };
  elem('ModeLocal').onclick = () => changeMode('local');
  elem('ModeGitHub').onclick = () => changeMode('github');
  elem('FilesToggle').onclick = () => showFileTree(!(compact.matches ? mobileFilesOpen : desktopFilesOpen));
  elem('FilesShade').onclick = () => showFileTree(false, true);
  elem('ViewEditor').onclick = () => showSurface('editor');
  elem('ViewChat').onclick = () => showSurface('chat');
  compact.addEventListener('change', () => { renderLayout(); refreshHighlight(); });
  const prompts = [elem('Task'), elem('AgentTask')];
  for (const prompt of prompts) prompt.addEventListener('input', () => resizeCodingPrompt(prompt));
  if (typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver(entries => {
      for (const entry of entries) {
        if (entry.target === dialog) dialog.toggleAttribute('data-short', entry.contentRect.height < 500);
      }
      prompts.forEach(resizeCodingPrompt);
    });
    observer.observe(dialog);
    observer.observe(elem('CodingChat'));
  }
  elem('FolderOpen').onclick = () => elem('FolderInput').click();
  elem('ProjectZipOpen').onclick = () => elem('ProjectZipInput').click();
  elem('FolderInput').onchange = event => importProject(event.currentTarget, true);
  elem('ProjectZipInput').onchange = event => importProject(event.currentTarget, false);
  elem('ImportCancel').onclick = () => {
    transfer?.abort();
    elem('ImportCancel').disabled = true;
  };
  elem('Projects').onchange = event => {
    if (locked || !discardChanges()) { elem('Projects').value = activeId; return; }
    selectJob(event.target.value);
    void run(loadJob);
  };
  renderMode();
  setLocked(false);
  dialog.addEventListener('cancel', event => {
    if (compact.matches && mobileFilesOpen && !elem('Workspace').hidden) {
      event.preventDefault();
      showFileTree(false, true);
    }
  });
  dialog.addEventListener('close', () => {
    clearTimeout(timer);
    memoryRequest++;
    localAgent.close?.();
  });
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
      renderMode();
      if (compact.matches) showSurface('chat');
      else elem('Task').focus();
    });
  };
  elem('Disconnect').onclick = () => {
    if (!discardChanges()) return;
    disconnect();
    elem('Token').focus();
  };
  elem('Refresh').onclick = () => void run(async () => {
    await loadList();
    void loadDevelopmentMemory();
  });
  elem('RepositoryVerify').onclick = () => void run(async () => {
    const {repository: metadata} = await request('/repository');
    renderRepository(metadata);
    if (metadata?.sha) notice('GitHub-Lesezugriff bestätigt · Basis-Commit ' + metadata.sha.slice(0, 12));
  });
  elem('Diagnostics').onclick=()=>void run(async()=>{
    const data=await request('/diagnostics');
    const github=data.github||{};
    const summary=[
      data.worker?.persistence==='ready'?'Auftragsspeicher erreichbar':'Auftragsspeicher ungeprüft',
      github.read==='readable'?'GitHub-Lesezugriff bestätigt':github.error||'GitHub-Lesezugriff ungeprüft',
      github.workflow==='active'?'Testworkflow aktiv':'Status des Testworkflows: '+(github.workflow==='inactive'?'inaktiv':'ungeprüft'),
      github.requiredTestStatus==='required'?'Pflichtcheck eingerichtet':
        github.requiredTestStatus==='missing'?'Pflichtcheck hotteai/isolated-tests fehlt':'Pflichtcheck ungeprüft',
      github.freeActions===true?'Kostenfreie Actions freigegeben':'Freigabe für kostenfreie Actions ausstehend'
    ];
    notice(summary.join(' · '),github.read!=='readable'||github.requiredTestStatus!=='required');
  });
  elem('Create').onsubmit = event => {
    event.preventDefault();
    const task = elem('Task').value.trim();
    if (!task || !discardChanges()) return;
    void run(async () => {
      const {job: created} = await request('', {method: 'POST', body: {task}});
      elem('Task').value = '';
      resizeCodingPrompt(elem('Task'));
      selectJob(created.id);
      renderJob(created);
      await loadList();
    });
  };
  elem('Memory').addEventListener('toggle', () => { void loadDevelopmentMemory(); });
  feedbackInput.oninput = updateControls;
  elem('FeedbackForm').onsubmit = event => {
    event.preventDefault();
    const text = feedbackInput.value.trim();
    if (locked || localMode() || job?.busy || elem('FeedbackForm').hidden || text === savedFeedback) return;
    void run(async () => {
      await command('feedback', {text});
      feedbackInput.value = savedFeedback;
      void loadDevelopmentMemory();
    }, text ? 'Rückmeldung gespeichert.' : 'Rückmeldung entfernt.');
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
    download(zip, 'HotteAI-' + (job.sha || job.id).slice(0, 12) + '.zip');
  });
  elem('LocalZip').onclick = () => {
    if (!localMode() || !job) return;
    if (isDirty()) { notice('Speichere zuerst die Änderung im Editor.', true); return; }
    transferLocal('Export', async options => {
      const blob = await exportLocalProject(activeId, options);
      download(blob, job.name + '.zip');
    });
  };
  elem('LocalRemove').onclick = () => {
    if (!localMode() || !job || !confirm('Das lokale Projekt „' + job.name + '“ aus diesem Browser entfernen?')) return;
    void run(async () => {
      await removeLocalProject(activeId);
      selectJob('');
      await loadLocalList(true);
    }, 'Lokales Projekt entfernt.');
  };
  elem('LocalFileDownload').onclick = () => {
    if (!localMode() || !file || file.isNew) return;
    if (isDirty()) { notice('Speichere zuerst die Änderung im Editor.', true); return; }
    const path = file.path;
    void run(async () => {
      const {bytes} = await readLocalProjectFile(activeId, path);
      download(new Blob([bytes], {type: 'application/octet-stream'}), path.split('/').at(-1));
    });
  };
  elem('Search').onsubmit = event => {
    event.preventDefault();
    const query = elem('Query').value.trim();
    const sequence = ++searchRequest;
    searchAbort?.abort();
    const controller = localMode() ? new AbortController() : null;
    searchAbort = controller;
    const area = elem('SearchResults');
    if (!query || !activeId) return;
    setText(area, 'Suche läuft …');
    area.hidden = false;
    void (async () => {
      try {
        const {matches, truncated} = localMode()
          ? await searchLocalProject(activeId, query, {signal: controller.signal})
          : await request(jobPath('/search?q=' + encodeURIComponent(query)));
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
        if (truncated) {
          const hint = document.createElement('p');
          hint.className = 'muted';
          hint.textContent = 'Grenze der Suche erreicht. Präzisiere den Suchbegriff für weitere Treffer.';
          area.append(hint);
        }
      } catch (error) { if (sequence === searchRequest) setText(area, error.message); }
      finally { if (searchAbort === controller) searchAbort = undefined; }
    })();
  };
  elem('Query').oninput = () => {
    if (!elem('Query').value) {
      searchRequest++;
      searchAbort?.abort();
      elem('SearchResults').hidden = true;
    }
  };
  elem('NewFile').onsubmit = event => {
    event.preventDefault();
    const path = elem('NewPath').value.trim();
    if (!path || !canEdit() || !discardChanges()) return;
    const existing = job.files?.find(entry => entry.path === path && entry.status !== 'deleted');
    if (existing?.kind === 'directory') { notice('Dieser Pfad gehört zu einem Ordner.', true); return; }
    if (existing) {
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
    const keepCrLf = localMode() && file.content.includes('\r\n') && !/[\r\n]/.test(file.content.replaceAll('\r\n', ''));
    const content = keepCrLf ? code.value.replaceAll('\n', '\r\n') : code.value;
    const limit = localMode() ? 1024 * 1024 : MAX_EDIT_BYTES;
    if (new TextEncoder().encode(content).length > limit) {
      notice('Diese Datei überschreitet das Bearbeitungslimit von ' + (localMode() ? '1 MiB.' : '512 KiB.'), true);
      return;
    }
    if (localMode()) {
      void run(async () => {
        await editLocalProject(activeId, {path, content});
        showFile({path, content, isNew: false});
        diffKey = '';
        await loadLocalList();
      }, 'Datei gespeichert.');
      return;
    }
    void run(async () => {
      const {job: updated} = await request(jobPath('/edit'), {method: 'POST', body: {path, content}});
      showFile({path, content, isNew: false});
      if (updated) renderJob(updated);
      await loadList();
    }, 'Änderung gespeichert. Der neue Stand durchläuft die Tests.');
  };
  elem('Delete').onclick = () => {
    if (!canEdit() || !file || !confirm('Datei „' + file.path + '“ ' + (localMode() ? 'aus dem lokalen Projekt' : 'aus dem Entwicklungsstand') + ' entfernen?')) return;
    const path = file.path;
    if (localMode()) {
      void run(async () => {
        await editLocalProject(activeId, {path, content: null});
        showFile(null);
        diffKey = '';
        await loadLocalList();
      }, 'Datei entfernt.');
      return;
    }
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
