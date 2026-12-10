import * as agent from './local-agent.js';
import * as projectStore from './local-project.js';

const PHASE = {
  queued: 'Auftrag gespeichert', planning: 'Projekt analysieren und planen', coding: 'Dateien bearbeiten',
  verifying: 'Änderungen prüfen', repairing: 'Fehler korrigieren', review: 'Änderungen zur Freigabe bereit',
  clarification: 'Rückfrage wartet auf Antwort', paused: 'Auftrag angehalten', blocked: 'Auftrag unterbrochen',
  applied: 'Änderungen übernommen', rolledBack: 'Vorheriger Stand wiederhergestellt', failed: 'Auftrag fehlgeschlagen'
};
const CLOSED = new Set(['review', 'clarification', 'applied', 'rolledBack', 'failed']);
const REPLACE = new Set(['queued', 'planning', 'coding', 'verifying', 'repairing', 'review', 'paused', 'blocked']);
const TEST_STATUS = {passed: 'Bestanden', failed: 'Fehlgeschlagen', unavailable: 'Nicht verfügbar', skipped: 'Übersprungen'};
const ROLES = {user: 'Du', assistant: 'Programmieragent', tool: 'Arbeitsschritt'};
const DICTATION_BYTES = 6 * 1024 * 1024;
const DICTATION_MS = 60_000;

function testEndpoint(raw) {
  const endpoint = new URL(raw);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname);
  if ((endpoint.protocol !== 'https:' && !(local && endpoint.protocol === 'http:')) ||
      endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== '/') {
    throw Error('Verwende die HTTPS-Adresse des Testdienstes oder HTTP auf localhost, jeweils ohne Zusatzpfad.');
  }
  return endpoint.origin;
}

function questionText(question) {
  return typeof question === 'string' ? question : question?.text || question?.question || '';
}

function messagesFor(task) {
  if (!task) return [];
  const transcript = task.transcript?.length ? task.transcript : [{role: 'user', text: task.task, at: task.createdAt}];
  const steps = (task.log || []).map(entry => typeof entry === 'string' ? {role: 'tool', text: entry} :
    {role: 'tool', text: entry.message, at: entry.at, level: entry.level});
  const question = task.phase === 'clarification' ? questionText(task.question) : '';
  const messages = [...transcript, ...steps];
  if (question && !transcript.some(entry => entry.role === 'assistant' && entry.text === question)) {
    messages.push({role: 'assistant', text: question, at: task.updatedAt});
  }
  return messages.filter(entry => typeof entry.text === 'string' && entry.text)
    .sort((a, b) => (a.at || task.createdAt || 0) - (b.at || task.createdAt || 0));
}

function messageElement(message) {
  const item = document.createElement('article');
  const role = Object.hasOwn(ROLES, message.role) ? message.role : 'tool';
  item.className = 'dev-coding-message';
  item.dataset.role = role;
  if (message.level === 'error' || message.level === 'warning') item.dataset.level = message.level;
  const speaker = document.createElement('strong');
  speaker.textContent = ROLES[role];
  const text = document.createElement('p');
  text.textContent = message.text;
  item.append(speaker, text);
  return item;
}

function describeContext({paths = [], sourcePaths = [], contextNotes = []}) {
  const sources = new Set(sourcePaths);
  const files = [...new Set(paths.map(path => typeof path === 'string' ? path : path?.path).filter(Boolean))];
  return [...contextNotes.filter(note => typeof note === 'string'),
    ...files.map(path => path + (sources.has(path) ? ' · Quelltextauszug' : ' · Dateipfad'))].join('\n') || 'Auftrag und Projektübersicht';
}

function recordAudio(session, stream) {
  const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm'].find(type => window.MediaRecorder.isTypeSupported?.(type));
  const recorder = new window.MediaRecorder(stream, mimeType ? {mimeType} : undefined);
  session.recorder = recorder;
  const chunks = [];
  let length = 0;
  const {signal} = session.controller;
  return new Promise((resolve, reject) => {
    let timer;
    function cleanup() {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      recorder.ondataavailable = recorder.onstop = recorder.onerror = null;
    }
    function abort() {
      cleanup();
      reject(signal.reason ?? new DOMException('Abgebrochen', 'AbortError'));
    }
    recorder.ondataavailable = event => {
      length += event.data.size;
      if (length > DICTATION_BYTES) {
        session.controller.abort(Error('Das Diktat überschreitet das Audiodateilimit.'));
      } else if (event.data.size) chunks.push(event.data);
    };
    recorder.onerror = () => {
      cleanup();
      reject(Error('Die Mikrofonaufnahme konnte nicht abgeschlossen werden.'));
    };
    recorder.onstop = () => {
      cleanup();
      if (!length) {
        reject(Error('Die Aufnahme enthält kein Audio.'));
        return;
      }
      const type = recorder.mimeType || chunks[0]?.type || 'application/octet-stream';
      const extension = type.includes('mp4') ? 'm4a' : type.includes('webm') ? 'webm' : 'audio';
      resolve(new File(chunks, 'programmierauftrag.' + extension, {type}));
    };
    signal.addEventListener('abort', abort, {once: true});
    try {
      recorder.start(500);
      timer = setTimeout(() => { if (recorder.state === 'recording') recorder.stop(); }, DICTATION_MS);
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

export function initLocalAgentPanel({ask, beforeChange, afterChange, saveReport, saveZip, transcribe, transcriptionReady}) {
  const get = id => document.getElementById('devAgent' + id);
  const composer = get('Task');
  const submit = get('Submit') || get('Create').querySelector('[type=submit]');
  const drafts = new Map();
  let projectId = '', task = null, backup = null, running = null, action = false, dictation = null, dictationStatus = '';
  let readId = 0, diffId = 0, diffKey = '', messageKey = '', zipController;
  let approval = '', pendingApproval, sharing = '', allowedRunner = '';

  function setDraft(value) {
    composer.value = value;
    composer.dispatchEvent(new Event('input', {bubbles: true}));
  }

  function updateTranscript() {
    const transcript = get('Transcript');
    if (!transcript) return;
    const key = [projectId, task?.id, task?.sequence, task?.updatedAt, task?.phase].join(':');
    if (key === messageKey) return;
    const viewport = transcript.closest('.dev-coding-content') || transcript;
    const stick = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 120 || !messageKey;
    messageKey = key;
    transcript.replaceChildren(...messagesFor(task).map(messageElement));
    if (stick) viewport.scrollTop = viewport.scrollHeight;
  }

  function updateScope() {
    const scope = get('Scope');
    const sharingNode = get('Sharing');
    if (scope) scope.hidden = !sharing;
    sharingNode.textContent = sharing;
    sharingNode.hidden = !sharing;
    for (const id of ['ScopeAllow', 'ScopeDeny']) {
      const button = get(id);
      if (button) button.hidden = !pendingApproval;
    }
    const details = get('ScopeDetails');
    if (details) details.textContent = pendingApproval
      ? 'Auftrag, relevante Dateipfade und begrenzte Quelltextauszüge dieses Projekts an das freigegebene Programmiermodell senden?'
      : 'Projektkontext für diesen Auftrag freigegeben · Auswahl des letzten Modellaufrufs';
  }

  function updateDictation() {
    submit.disabled = composer.disabled || Boolean(dictation);
    const button = get('Dictate');
    if (!button) return;
    const supported = typeof transcribe === 'function' && typeof window.MediaRecorder === 'function' &&
      Boolean(navigator.mediaDevices?.getUserMedia);
    const ready = supported && (typeof transcriptionReady !== 'function' || transcriptionReady());
    button.hidden = !supported;
    button.disabled = !dictation && (!projectId || running || action || !ready);
    button.textContent = dictation?.phase === 'recording' ? 'Aufnahme beenden' : dictation ? 'Diktat abbrechen' : 'Diktieren';
    button.title = supported && !ready ? 'Verbinde den privaten Sprachdienst mit installierter Spracherkennung.' : '';
    const status = get('DictationStatus');
    if (status) {
      status.hidden = !dictationStatus;
      status.textContent = dictationStatus;
    }
  }

  function show(message = '') {
    const activePath = task?.phase === 'coding' ? task.work?.[task.cursor]?.path : '';
    get('Status').textContent = message || [PHASE[task?.phase], activePath, task?.error].filter(Boolean).join(' · ');
    composer.disabled = Boolean(!projectId || running || action);
    submit.textContent = task?.phase === 'clarification' ? 'Rückfrage beantworten' : task ? 'Folgeauftrag senden' : 'Auftrag senden';
    composer.placeholder = task?.phase === 'clarification' ? 'Antworte auf die Rückfrage' : 'Beschreibe die gewünschte Änderung';
    composer.maxLength = task?.phase === 'clarification' ? 2500 : 6500;
    get('Pause').hidden = running?.id !== projectId;
    get('Resume').hidden = Boolean(!task || running || CLOSED.has(task.phase));
    get('Apply').hidden = task?.phase !== 'review';
    const checkpointKnown = typeof projectStore.readLocalProjectBackup === 'function';
    get('Rollback').hidden = !['applied', 'rolledBack'].includes(task?.phase) || (checkpointKnown && !backup);
    const backupStatus = get('Backup');
    if (backupStatus) {
      const count = backup?.remaining || 0;
      backupStatus.textContent = count ? count + (count === 1 ? ' Sicherungspunkt verfügbar.' : ' Sicherungspunkte verfügbar.') : '';
      backupStatus.hidden = !count;
    }
    get('Report').hidden = !task?.report;
    for (const id of ['Apply', 'Rollback', 'Resume']) get(id).disabled = Boolean(running || action);
    const zip = get('Zip');
    if (zip) {
      zip.hidden = task?.phase !== 'review' || !task?.changes?.length;
      zip.disabled = Boolean(running || action);
    }
    const plan = (task?.plan || []).map(step => {
      const item = document.createElement('li');
      item.textContent = typeof step === 'string' ? step : step.title || step.text || '';
      return item;
    });
    get('Plan').replaceChildren(...plan);
    get('Plan').hidden = !plan.length;
    const checks = (task?.checks || []).map(check =>
      [check.name, TEST_STATUS[check.status] || check.status, check.detail || check.log].filter(Boolean).join(' · '));
    get('Checks').textContent = checks.join('\n');
    get('ChecksWrap').hidden = !checks.length;
    get('Summary').textContent = task?.summary || '';
    get('Summary').hidden = !task?.summary;
    updateTranscript();
    updateScope();
    updateDictation();
    const showDiff = Boolean(task?.changes?.length && task.phase === 'review');
    get('DiffWrap').hidden = !showDiff;
    if (!showDiff) { diffKey = ''; diffId++; return; }
    const key = [projectId, task.id, task.sequence, task.updatedAt].join(':');
    if (key === diffKey) return;
    diffKey = key;
    const sequence = ++diffId;
    get('Diff').textContent = 'Vergleich wird erstellt …';
    void agent.diffLocalAgentTask(projectId).then(
      patch => { if (sequence === diffId) get('Diff').textContent = patch || 'Keine Änderungen.'; },
      error => { if (sequence === diffId) get('Diff').textContent = error.message; }
    );
  }

  function settleApproval(allow) {
    const request = pendingApproval;
    if (!request) return;
    pendingApproval = undefined;
    request.signal?.removeEventListener('abort', request.abort);
    if (allow) approval = request.key;
    else sharing = '';
    request.resolve(allow);
    updateScope();
  }

  function confirmContext(context) {
    const {projectId: id, taskId, signal} = context;
    if (id !== projectId || taskId !== task?.id || signal?.aborted) return false;
    const key = [id, taskId, task.baseRevision].join(':');
    sharing = describeContext(context);
    if (approval === key) {
      updateScope();
      return true;
    }
    if (!get('ScopeAllow') || !get('ScopeDeny')) {
      const allowed = confirm('Für diesen Auftrag relevante Dateipfade und begrenzte Quelltextauszüge des Projekts für das Programmiermodell freigeben?');
      if (allowed) approval = key;
      else sharing = '';
      updateScope();
      return allowed;
    }
    return new Promise(resolve => {
      const abort = () => settleApproval(false);
      pendingApproval = {key, signal, resolve, abort};
      signal?.addEventListener('abort', abort, {once: true});
      if (signal?.aborted) abort();
      else {
        updateScope();
        const button = get('ScopeAllow');
        button.focus({preventScroll: true});
        button.scrollIntoView({block: 'nearest'});
      }
    });
  }

  function stopDictation() {
    if (!dictation) return;
    const session = dictation;
    dictation = null;
    session.controller.abort();
    if (session.recorder?.state === 'recording') session.recorder.stop();
    session.stream?.getTracks().forEach(track => track.stop());
    dictationStatus = '';
    updateDictation();
  }

  async function dictate() {
    if (dictation) {
      if (dictation.phase === 'recording') {
        dictation.phase = 'decoding';
        dictation.recorder.stop();
        dictationStatus = 'Diktat wird erkannt …';
        updateDictation();
      } else stopDictation();
      return;
    }
    if (!projectId || running || action || typeof transcribe !== 'function') return;
    if (typeof transcriptionReady === 'function' && !transcriptionReady()) return;
    const session = {controller: new AbortController(), phase: 'asking'};
    const {signal} = session.controller;
    dictation = session;
    dictationStatus = 'Mikrofon wird geöffnet …';
    updateDictation();
    try {
      session.stream = await navigator.mediaDevices.getUserMedia({audio: {echoCancellation: true, noiseSuppression: true}, video: false});
      signal.throwIfAborted();
      session.phase = 'recording';
      dictationStatus = 'Aufnahme läuft. Tippe auf „Aufnahme beenden“, um das Diktat einzufügen.';
      const recorded = recordAudio(session, session.stream);
      updateDictation();
      const audio = await recorded;
      session.stream.getTracks().forEach(track => track.stop());
      signal.throwIfAborted();
      session.phase = 'decoding';
      dictationStatus = 'Diktat wird erkannt …';
      updateDictation();
      const result = await transcribe(audio, {signal});
      signal.throwIfAborted();
      if (dictation !== session) return;
      const text = typeof result === 'string' ? result.trim() : '';
      if (!text) throw Error('Im Diktat wurde keine Sprache erkannt.');
      const value = [composer.value.trimEnd(), text].filter(Boolean).join(' ');
      if (composer.maxLength > 0 && value.length > composer.maxLength) throw Error('Der fertige Auftrag überschreitet die Zeichengrenze.');
      setDraft(value);
      dictationStatus = 'Diktat eingefügt.';
      composer.focus();
    } catch (error) {
      if (dictation === session) dictationStatus = error.name === 'AbortError' ? '' : error.message;
    } finally {
      if (session.recorder?.state === 'recording') session.recorder.stop();
      session.stream?.getTracks().forEach(track => track.stop());
      if (dictation === session) {
        dictation = null;
        updateDictation();
      }
    }
  }

  async function reload(id = projectId) {
    const sequence = ++readId;
    if (!id) { show(); return; }
    try {
      const [latest, checkpoint] = await Promise.all([
        agent.getLocalAgentTask(id), projectStore.readLocalProjectBackup?.(id)
      ]);
      if (sequence === readId && id === projectId) {
        task = latest;
        backup = checkpoint || null;
        show();
      }
    } catch (error) {
      if (sequence === readId && id === projectId) show(error.message);
    }
  }

  async function setProject(id) {
    if ((id || '') === projectId) {
      if (projectId && !running && !action) await reload();
      return;
    }
    if (projectId) drafts.set(projectId, composer.value);
    running?.controller.abort();
    zipController?.abort();
    stopDictation();
    settleApproval(false);
    projectId = id || '';
    task = backup = null;
    approval = sharing = allowedRunner = dictationStatus = messageKey = '';
    setDraft(drafts.get(projectId) || '');
    show();
    await reload();
  }

  async function runTests({projectId: id, changes, signal, expectedRevision}) {
    const url = get('TestUrl').value.trim(), token = get('TestToken').value.trim();
    if (!url || !token) return {status: 'unavailable', log: 'Kein isolierter Testdienst verbunden.'};
    try {
      const endpoint = testEndpoint(url);
      if (allowedRunner !== endpoint) {
        if (!confirm('Die ausgewählten Kandidatendateien als ZIP an deinen isolierten Testdienst senden?\n\n' + endpoint)) {
          return {status: 'unavailable', log: 'Der ZIP-Transfer zum Testdienst wurde abgelehnt.'};
        }
        allowedRunner = endpoint;
      }
      const zip = await agent.exportLocalAgentCandidate(id, changes, {signal, expectedRevision});
      const deadline = AbortSignal.timeout(210_000);
      const response = await fetch(endpoint + '/test', {
        method: 'POST', headers: {Authorization: 'Bearer ' + token, 'Content-Type': 'application/zip'},
        body: zip, signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
        credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer'
      });
      const data = await response.json();
      if (!response.ok || !['passed', 'failed', 'unavailable'].includes(data?.status)) {
        return {status: 'unavailable', log: data?.error || 'Der Testdienst hat keinen gültigen Testlauf gemeldet.'};
      }
      return data;
    } catch (error) {
      signal?.throwIfAborted();
      return {status: 'unavailable', log: error instanceof TypeError ? 'Der isolierte Testdienst ist nicht erreichbar.' : error.message};
    }
  }

  async function run() {
    if (!projectId || !task || running || action) return;
    const id = projectId, controller = new AbortController();
    const session = {id, controller};
    running = session;
    show();
    let failure = '';
    try {
      const result = await agent.runLocalAgentTask(id, {
        ask, confirmContext, runTests, signal: controller.signal,
        onUpdate: update => { if (projectId === id && running === session) { task = update; show(); } }
      });
      if (projectId === id && result) task = result;
    } catch (error) {
      if (projectId === id && !controller.signal.aborted) failure = error.message;
    } finally {
      if (running === session) running = null;
      if (projectId === id) {
        await reload(id);
        if (projectId === id && failure) show(failure);
      } else show();
    }
  }

  get('Create').onsubmit = async event => {
    event.preventDefault();
    if (!projectId || running || action || dictation) return;
    const id = projectId, text = composer.value.trim();
    if (!text) return;
    const answering = task?.phase === 'clarification';
    const replace = !answering && REPLACE.has(task?.phase);
    if (replace && !confirm('Den laufenden Auftrag und seinen Entwurf durch einen Folgeauftrag ersetzen? Der Gesprächsverlauf bleibt erhalten.')) return;
    action = true;
    show();
    let failure = '';
    try {
      const next = answering ? await agent.answerLocalAgentQuestion(id, text) : await agent.createLocalAgentTask(id, text, {replace});
      if (projectId !== id) return;
      task = next;
      setDraft('');
      drafts.delete(id);
      dictationStatus = '';
      if (!answering) approval = sharing = allowedRunner = '';
    } catch (error) { failure = error.message; }
    finally { action = false; if (projectId === id) show(failure); }
    if (!failure && projectId === id) void run();
  };
  if (get('ScopeAllow')) get('ScopeAllow').onclick = () => settleApproval(true);
  if (get('ScopeDeny')) get('ScopeDeny').onclick = () => settleApproval(false);
  if (get('Dictate')) get('Dictate').onclick = () => void dictate();
  get('Pause').onclick = () => {
    if (!running || running.id !== projectId) return;
    const id = running.id;
    running.controller.abort();
    void agent.stopLocalAgentTask(id).then(update => { if (projectId === id && update) { task = update; show(); } },
      error => { if (projectId === id) show(error.message); });
  };
  get('Resume').onclick = () => void run();

  async function commit(change, message) {
    if (!projectId || running || action || !beforeChange() || !confirm(message)) return;
    const id = projectId;
    action = true;
    show();
    let failure = '';
    try {
      const updated = await change(id);
      if (projectId === id) { task = updated; await afterChange(); await reload(id); }
    } catch (error) { failure = error.message; }
    finally { action = false; if (projectId === id) show(failure); }
  }

  get('Apply').onclick = () => void commit(agent.applyLocalAgentTask,
    'Die Vorschläge in die lokale Projektkopie übernehmen?' +
    (task?.checks?.some(check => check.status === 'skipped') ? ' Übersprungene Ausführungstests stehen im Prüfprotokoll.' : ''));
  get('Rollback').onclick = () => void commit(agent.rollbackLocalAgentTask, 'Den Projektstand vor der letzten KI-Übernahme wiederherstellen?');
  get('Report').onclick = () => { if (task?.report) saveReport(task.report); };
  if (get('Zip')) get('Zip').onclick = async () => {
    if (!projectId || task?.phase !== 'review' || !task.changes?.length || running || action) return;
    const id = projectId;
    const snapshot = task;
    const controller = new AbortController();
    zipController = controller;
    action = true;
    show('Kandidaten-ZIP wird lokal erstellt …');
    let failure = '';
    try {
      const blob = await projectStore.exportLocalProjectCandidate(id, snapshot.changes, {
        expectedRevision: snapshot.baseRevision, signal: controller.signal
      });
      if (projectId !== id || controller.signal.aborted) return;
      if (typeof saveZip === 'function') saveZip(blob, 'HotteAI-Kandidat.zip');
      else {
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = 'HotteAI-Kandidat.zip';
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
      }
    } catch (error) { if (!controller.signal.aborted) failure = error.message; }
    finally {
      if (zipController === controller) zipController = undefined;
      action = false;
      if (projectId === id) show(failure);
    }
  };

  return {setProject, refresh: () => { updateDictation(); if (!running && !action) void reload(); },
    close: () => { stopDictation(); settleApproval(false); }};
}
