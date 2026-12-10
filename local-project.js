import { createProjectArchive, projectPath, PROJECT_ARCHIVE_LIMITS } from './project-archive.js';

const DB_NAME = 'hotteai-local-projects:' + new URL('.', import.meta.url).pathname;
const PROJECTS = 'projects';
const ENTRIES = 'entries';
const CONTENTS = 'contents';
const STORES = [PROJECTS, ENTRIES, CONTENTS];
const TASKS = 'agent-tasks';
const SNAPSHOTS = 'agent-snapshots';
const SNAPSHOT_HISTORY = 'agent-snapshot-history';
const ALL_STORES = [...STORES, TASKS, SNAPSHOTS, SNAPSHOT_HISTORY];
const MAX_SNAPSHOTS = 5;
const MAX_EDIT_BYTES = 1024 * 1024;
const MAX_BATCH_FILES = 24;
const MAX_BATCH_BYTES = 768 * 1024;
const SEARCH_BYTES = 20 * 1024 * 1024;
const BATCH_BYTES = 8 * 1024 * 1024;
const MAX_DIFF_LENGTH = 300_000;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const collator = new Intl.Collator('de');
let connection;
const locks = new Map();

export class LocalProjectError extends Error {
  constructor(message, status = 400, options) {
    super(message, options);
    this.name = 'LocalProjectError';
    this.status = status;
  }
}

function storageError(error) {
  if (error instanceof LocalProjectError) return error;
  if (error?.name === 'QuotaExceededError') return new LocalProjectError('Der lokale Projektspeicher ist voll.', 507, { cause: error });
  return new LocalProjectError('Der lokale Projektspeicher ist nicht verfügbar.', 503, { cause: error });
}

function database() {
  if (!connection) {
    connection = new Promise((resolve, reject) => {
      const request = globalThis.indexedDB.open(DB_NAME, 3);
      let blocked = false;
      request.onupgradeneeded = event => {
        const db = request.result;
        if (event.oldVersion === 0) {
          db.createObjectStore(PROJECTS, { keyPath: 'id' });
          db.createObjectStore(ENTRIES, { keyPath: ['projectId', 'path'] });
          db.createObjectStore(CONTENTS, { keyPath: ['projectId', 'path', 'version'] });
        }
        if (event.oldVersion < 2) {
          db.createObjectStore(TASKS, { keyPath: 'projectId' });
          db.createObjectStore(SNAPSHOTS, { keyPath: 'projectId' });
        }
        db.createObjectStore(SNAPSHOT_HISTORY, { keyPath: ['projectId', 'taskId'] });
      };
      request.onblocked = () => {
        blocked = true;
        reject(new LocalProjectError('Schließe andere HotteAI-Tabs, um den Projektspeicher zu öffnen.', 409));
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        if (blocked) {
          db.close();
          return;
        }
        db.onversionchange = () => { connection = undefined; db.close(); };
        db.onclose = () => { connection = undefined; };
        resolve(db);
      };
    }).catch(error => {
      connection = undefined;
      throw storageError(error);
    });
  }
  return connection;
}

async function transact(names, mode, action) {
  const db = await database();
  return new Promise((resolve, reject) => {
    let tx;
    let result;
    let error;
    try {
      tx = db.transaction(names, mode);
      tx.oncomplete = () => resolve(result);
      tx.onerror = event => { error ||= event.target?.error; };
      tx.onabort = () => reject(storageError(error || tx.error));
      action(tx, value => { result = value; }, failure => {
        error = failure;
        try { tx.abort(); } catch { reject(storageError(failure)); }
      });
    } catch (failure) {
      try { tx?.abort(); } catch { /* The transaction may have already aborted. */ }
      reject(storageError(failure));
    }
  });
}

function get(name, key, all = false) {
  return transact(name, 'readonly', (tx, set) => {
    const store = tx.objectStore(name);
    const request = all ? store.getAll(key) : store.get(key);
    request.onsuccess = () => set(request.result);
  });
}

function projectRange(id) {
  return IDBKeyRange.bound([id], [id, []], false, true);
}

function locked(id, work) {
  const scope = globalThis.navigator?.locks;
  if (scope?.request) return scope.request(DB_NAME + ':' + id, work);
  const previous = locks.get(id) || Promise.resolve();
  const next = previous.catch(() => {}).then(work);
  locks.set(id, next);
  return next.finally(() => { if (locks.get(id) === next) locks.delete(id); });
}

function abortIfNeeded(signal) {
  if (signal?.aborted) throw signal.reason ?? new DOMException('Abgebrochen', 'AbortError');
}

function publicProject({ id, name, createdAt, updatedAt, fileCount, directoryCount, bytes, revision = 0 }) {
  return { id, name, createdAt, updatedAt, fileCount, directoryCount, bytes, revision };
}

function publicEntry({ path, kind, size, status, mode }) {
  return { path, kind, size, status, ...(mode !== undefined && { mode }) };
}

function ordered(rows) {
  return rows.sort((a, b) => collator.compare(a.path, b.path) || (a.path === b.path ? 0 : a.path < b.path ? -1 : 1));
}

async function requireProject(id) {
  if (typeof id !== 'string' || !id) throw new LocalProjectError('Ungültiges Projekt.', 404);
  const project = await get(PROJECTS, id);
  if (project?.state !== 'ready') throw new LocalProjectError('Lokales Projekt nicht gefunden.', 404);
  return project;
}

function cleanName(value) {
  return String(value || '').replace(/[\\/\p{C}]/gu, ' ').trim().slice(0, 150) || 'Softwareprojekt';
}

function ensureAncestors(entries, path, status) {
  const parts = path.split('/');
  parts.pop();
  const added = [];
  for (let depth = 1; depth <= parts.length; depth += 1) {
    const parent = parts.slice(0, depth).join('/');
    const current = entries.get(parent);
    if (current?.kind === 'file') throw new LocalProjectError('Ein Pfad ist gleichzeitig Datei und Ordner: ' + parent, 409);
    if (!current) {
      const directory = { path: parent, kind: 'directory', size: 0, status };
      entries.set(parent, directory);
      added.push(directory);
    }
  }
  return added;
}

function totals(entries) {
  let fileCount = 0;
  let directoryCount = 0;
  let bytes = 0;
  for (const entry of entries.values()) {
    if (entry.status === 'deleted') continue;
    if (entry.kind === 'directory') directoryCount += 1;
    else {
      fileCount += 1;
      bytes += entry.size;
    }
  }
  if (entries.size > PROJECT_ARCHIVE_LIMITS.entries || bytes > PROJECT_ARCHIVE_LIMITS.bytes) {
    throw new LocalProjectError('Das Projekt überschreitet die Grenzen für Dateizahl oder Speicherumfang.', 413);
  }
  return { fileCount, directoryCount, bytes };
}

function importEntries(source) {
  if (!Array.isArray(source) || source.length === 0) throw new LocalProjectError('Das Projekt ist leer.');
  if (source.length > PROJECT_ARCHIVE_LIMITS.entries) throw new LocalProjectError('Das Projekt enthält zu viele Einträge.', 413);
  const entries = new Map();
  for (const entry of source) {
    const path = projectPath(entry?.path);
    const { kind, size, read, mode } = entry;
    if (entries.has(path)) throw new LocalProjectError('Doppelter Pfad: ' + path, 409);
    if (kind === 'file' && Number.isSafeInteger(size) && size >= 0 && size <= PROJECT_ARCHIVE_LIMITS.fileBytes && typeof read === 'function') {
      entries.set(path, { path, kind, size, read, mode: mode === 0o100755 ? mode : 0o100644 });
    } else if (kind === 'directory' && size === 0) {
      entries.set(path, { path, kind, size });
    } else {
      throw new LocalProjectError('Ungültiger Projekt-Eintrag oder Datei oberhalb des Größenlimits: ' + path);
    }
  }
  for (const path of [...entries.keys()]) ensureAncestors(entries, path);
  return entries;
}

function arrayBuffer(bytes) {
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && bytes.buffer instanceof ArrayBuffer) return bytes.buffer;
  return new Uint8Array(bytes).buffer;
}

function purge(id) {
  return transact(ALL_STORES, 'readwrite', tx => {
    tx.objectStore(PROJECTS).delete(id);
    tx.objectStore(ENTRIES).delete(projectRange(id));
    tx.objectStore(CONTENTS).delete(projectRange(id));
    tx.objectStore(TASKS).delete(id);
    tx.objectStore(SNAPSHOTS).delete(id);
    tx.objectStore(SNAPSHOT_HISTORY).delete(projectRange(id));
  });
}

export async function listLocalProjects() {
  const projects = await get(PROJECTS, undefined, true);
  const stale = projects.filter(project => project.state === 'importing' && Date.now() - project.updatedAt > 24 * 60 * 60_000);
  for (const project of stale) {
    void locked(project.id, async () => {
      if ((await get(PROJECTS, project.id))?.state === 'importing') await purge(project.id);
    }).catch(() => {});
  }
  return projects.filter(project => project.state === 'ready').map(publicProject).sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function importLocalProject({ name, entries: source }, { signal, onProgress } = {}) {
  abortIfNeeded(signal);
  const entries = importEntries(source);
  const stats = totals(entries);
  const timestamp = Date.now();
  const project = {
    id: crypto.randomUUID(), name: cleanName(name), createdAt: timestamp, updatedAt: timestamp,
    ...stats, state: 'importing'
  };
  const projectId = project.id;
  return locked(projectId, async () => {
    let batch = [];
    let batchBytes = 0;
    let written = 0;
    let writtenBytes = 0;
    const saveProject = value => transact(PROJECTS, 'readwrite', tx => tx.objectStore(PROJECTS).put(value));
    async function flush() {
      if (!batch.length) return;
      abortIfNeeded(signal);
      await transact([ENTRIES, CONTENTS], 'readwrite', tx => {
        for (const { path, kind, size, bytes, mode } of batch) {
          tx.objectStore(ENTRIES).put({ projectId, path, kind, size, originalSize: size, mode });
          if (kind === 'file') tx.objectStore(CONTENTS).put({ projectId, path, version: 'original', bytes });
        }
      });
      written += batch.length;
      writtenBytes += batchBytes;
      onProgress?.({ completed: written, total: entries.size, path: batch.at(-1).path, bytes: writtenBytes });
      batch = [];
      batchBytes = 0;
    }
    await saveProject(project);
    try {
      for (const { path, kind, size, read, mode } of entries.values()) {
        abortIfNeeded(signal);
        if (batch.length >= 32 || batchBytes + size > BATCH_BYTES) await flush();
        const bytes = kind === 'file' ? await read({ signal }) : null;
        abortIfNeeded(signal);
        if (kind === 'file' && (!(bytes instanceof Uint8Array) || bytes.byteLength !== size)) {
          throw new LocalProjectError('Die gelesene Datei hat eine andere Größe: ' + path, 422);
        }
        batch.push({ path, kind, size, bytes: bytes && arrayBuffer(bytes), mode });
        batchBytes += size;
      }
      await flush();
      abortIfNeeded(signal);
      const complete = { ...project, state: 'ready', updatedAt: Date.now() };
      await saveProject(complete);
      return publicProject(complete);
    } catch (error) {
      await purge(projectId).catch(() => {});
      throw error;
    }
  });
}

export async function readLocalProject(id) {
  return locked(id, async () => {
    const project = await requireProject(id);
    const entries = await get(ENTRIES, projectRange(id), true);
    return { ...publicProject(project), entries: ordered(entries).map(publicEntry) };
  });
}

export async function readLocalProjectRevision(id) {
  return (await requireProject(id)).revision ?? 0;
}

function currentVersion(entry) {
  return entry.status === 'added' || entry.status === 'modified' ? 'draft' : 'original';
}

async function readBytes(projectId, entry, version = currentVersion(entry)) {
  const result = await get(CONTENTS, [projectId, entry.path, version]);
  if (!(result?.bytes instanceof ArrayBuffer)) throw new LocalProjectError('Die gespeicherten Dateidaten fehlen: ' + entry.path, 404);
  return new Uint8Array(result.bytes);
}

function readText(bytes) {
  if (bytes.byteLength > MAX_EDIT_BYTES) return null;
  try {
    const text = decoder.decode(bytes);
    return text.includes('\0') ? null : text;
  } catch {
    return null;
  }
}

export async function readLocalProjectFile(id, path, { includeBytes = true } = {}) {
  path = projectPath(path);
  return locked(id, async () => {
    await requireProject(id);
    const entry = await get(ENTRIES, [id, path]);
    if (!entry || entry.kind !== 'file' || entry.status === 'deleted') throw new LocalProjectError('Datei nicht gefunden.', 404);
    if (!includeBytes && entry.size > MAX_EDIT_BYTES) return { ...publicEntry(entry), text: null };
    const bytes = await readBytes(id, entry);
    return { ...publicEntry(entry), text: readText(bytes), ...(includeBytes && { bytes }) };
  });
}

function sameBytes(left, right) {
  return left.byteLength === right.byteLength && left.every((value, index) => value === right[index]);
}

function writeEntry(project, entries, entry, parents, bytes) {
  const projectId = project.id;
  return changeProject(STORES, project, tx => {
    const store = tx.objectStore(ENTRIES);
    const contents = tx.objectStore(CONTENTS);
    if (entries.has(entry.path)) store.put({ ...entry, projectId });
    else store.delete([projectId, entry.path]);
    for (const parent of parents) store.put({ ...parent, projectId });
    if (bytes) contents.put({ projectId, path: entry.path, version: 'draft', bytes: arrayBuffer(bytes) });
    else contents.delete([projectId, entry.path, 'draft']);
    updateRevision(tx, project, totals(entries));
  });
}

function updateRevision(tx, project, stats) {
  const revision = (project.revision ?? 0) + 1;
  tx.objectStore(PROJECTS).put({ ...project, ...stats, updatedAt: Date.now(), revision });
  return revision;
}

function changeProject(stores, project, action) {
  return transact(stores, 'readwrite', (tx, set, fail) => {
    const request = tx.objectStore(PROJECTS).get(project.id);
    request.onsuccess = () => {
      try {
        const current = request.result;
        if (current?.state !== 'ready') throw new LocalProjectError('Lokales Projekt nicht gefunden.', 404);
        if ((current.revision ?? 0) !== (project.revision ?? 0)) throw changedProject();
        action(tx, set, fail);
      } catch (error) {
        fail(error);
      }
    };
  });
}

function changedProject() {
  return new LocalProjectError('Das Projekt wurde seit dem Ausgangsstand geändert. Starte den Auftrag mit dem aktuellen Stand.', 409);
}

export async function editLocalProject(id, { path, content }) {
  path = projectPath(path);
  if (content !== null && (typeof content !== 'string' || content.includes('\0'))) throw new LocalProjectError('Erwartet wird Textinhalt.');
  const bytes = content === null ? null : encoder.encode(content);
  if (bytes && bytes.byteLength > MAX_EDIT_BYTES) throw new LocalProjectError('Im Editor sind Dateien bis 1 MiB bearbeitbar.', 413);
  return locked(id, async () => {
    const project = await requireProject(id);
    const entries = new Map((await get(ENTRIES, projectRange(id), true)).map(entry => [entry.path, entry]));
    const previous = entries.get(path);
    if (previous?.kind === 'directory') throw new LocalProjectError('Dieser Pfad ist ein Ordner.', 409);
    if (bytes === null && (!previous || previous.status === 'deleted')) throw new LocalProjectError('Datei nicht gefunden.', 404);
    const parents = bytes === null ? [] : ensureAncestors(entries, path, 'added');
    const originalSize = previous?.originalSize;
    let hasChange = bytes !== null;
    if (bytes && originalSize !== undefined) {
      if (originalSize > MAX_EDIT_BYTES) throw new LocalProjectError('Im Editor sind Dateien bis 1 MiB bearbeitbar.', 413);
      const original = await readBytes(id, previous, 'original');
      if (readText(original) === null) throw new LocalProjectError('Binärdateien lassen sich herunterladen oder löschen.', 415);
      hasChange = !sameBytes(bytes, original);
    }
    const entry = {
      path, kind: 'file', size: bytes?.byteLength ?? originalSize ?? 0, originalSize, mode: previous?.mode ?? 0o100644,
      status: bytes === null ? 'deleted' : originalSize === undefined ? 'added' : hasChange ? 'modified' : undefined
    };
    if (bytes === null && originalSize === undefined) entries.delete(path);
    else entries.set(path, entry);
    await writeEntry(project, entries, entry, parents, hasChange ? bytes : null);
    return entries.has(path) ? publicEntry(entry) : null;
  });
}

export async function restoreLocalProjectEntry(id, path) {
  path = projectPath(path);
  return locked(id, async () => {
    const project = await requireProject(id);
    const entries = new Map((await get(ENTRIES, projectRange(id), true)).map(entry => [entry.path, entry]));
    const previous = entries.get(path);
    if (!previous || previous.kind !== 'file') throw new LocalProjectError('Datei nicht gefunden.', 404);
    const entry = { ...previous, size: previous.originalSize, status: undefined };
    if (previous.originalSize === undefined) entries.delete(path);
    else entries.set(path, entry);
    await writeEntry(project, entries, entry, [], null);
    return entries.has(path) ? publicEntry(entry) : null;
  });
}

export async function removeLocalProject(id) {
  await locked(id, async () => {
    await requireProject(id);
    await purge(id);
  });
}

const TEXT_PATH = /(?:\.(?:[cm]?js|jsx|[cm]?ts|tsx|css|scss|less|html?|jsonc?|ya?ml|xml|mdx?|txt|toml|py|rb|sh|ps1|c|cpp|h|hpp|rs|go|java|kt|php|sql|vue|svelte|svg|ini|cfg|conf|csv|webmanifest)|(?:^|\/)(?:README|LICENSE|Makefile|Dockerfile|\.gitignore))$/iu;

export async function searchLocalProject(id, query, { signal, pathPrefix, include, includeText } = {}) {
  const needle = typeof query === 'string' ? query.trim().toLowerCase() : '';
  if (!needle || needle.length > 160) throw new LocalProjectError('Der Suchbegriff muss 1 bis 160 Zeichen enthalten.');
  const prefix = pathPrefix ? projectPath(pathPrefix) : '';
  return locked(id, async () => {
    abortIfNeeded(signal);
    await requireProject(id);
    const entries = ordered(await get(ENTRIES, projectRange(id), true)).filter(entry =>
      entry.status !== 'deleted' && (!prefix || entry.path === prefix || entry.path.startsWith(prefix + '/')) &&
      (!include || include(publicEntry(entry))));
    const matches = entries.filter(entry => entry.path.toLowerCase().includes(needle)).map(({ path }) => ({ path }));
    let bytes = 0;
    let files = 0;
    let truncated = matches.length > 100;
    for (const entry of entries) {
      abortIfNeeded(signal);
      if (entry.kind !== 'file' || !TEXT_PATH.test(entry.path)) continue;
      if (matches.length >= 100 || files >= 400) { truncated = true; break; }
      if (entry.size > MAX_EDIT_BYTES || bytes + entry.size > SEARCH_BYTES) { truncated = true; continue; }
      bytes += entry.size;
      files += 1;
      const text = readText(await readBytes(id, entry));
      if (text === null || (includeText && !includeText(publicEntry(entry), text))) continue;
      const lines = text.split(/\r?\n/u);
      for (let index = 0; index < lines.length; index += 1) {
        if (matches.length >= 100) { truncated = true; break; }
        const position = lines[index].toLowerCase().indexOf(needle);
        if (position >= 0) matches.push({ path: entry.path, line: index + 1, text: lines[index].slice(Math.max(0, position - 60), position + 150).trim() });
      }
    }
    return { matches: matches.slice(0, 100), truncated };
  });
}

function compactDiff(entry, before, after) {
  const path = entry.path;
  const header = '--- ' + (entry.status === 'added' ? '/dev/null' : 'a/' + path) + '\n+++ ' + (entry.status === 'deleted' ? '/dev/null' : 'b/' + path);
  if (before === null || after === null || before.length + after.length > MAX_DIFF_LENGTH) {
    return header + '\nBinärdatei oder große Datei\n';
  }
  const oldLines = before ? before.split('\n') : [];
  const newLines = after ? after.split('\n') : [];
  let prefix = 0;
  while (prefix < oldLines.length && oldLines[prefix] === newLines[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < oldLines.length - prefix && suffix < newLines.length - prefix && oldLines.at(-1 - suffix) === newLines.at(-1 - suffix)) suffix += 1;
  const start = Math.max(0, prefix - 3);
  const oldEnd = oldLines.length - suffix;
  const newEnd = newLines.length - suffix;
  const context = Math.min(3, suffix);
  return [header,
    '@@ -' + (oldLines.length ? start + 1 : 0) + ',' + (oldEnd + context - start) + ' +' + (newLines.length ? start + 1 : 0) + ',' + (newEnd + context - start) + ' @@',
    ...oldLines.slice(start, prefix).map(line => ' ' + line),
    ...oldLines.slice(prefix, oldEnd).map(line => '-' + line),
    ...newLines.slice(prefix, newEnd).map(line => '+' + line),
    ...oldLines.slice(oldEnd, oldEnd + context).map(line => ' ' + line), ''
  ].join('\n');
}

export async function diffLocalProject(id) {
  return locked(id, async () => {
    await requireProject(id);
    const entries = ordered(await get(ENTRIES, projectRange(id), true));
    let diff = '';
    for (const entry of entries) {
      if (entry.kind !== 'file' || !entry.status) continue;
      const before = entry.status === 'added' ? '' : entry.originalSize > MAX_EDIT_BYTES ? null : readText(await readBytes(id, entry, 'original'));
      const after = entry.status === 'deleted' ? '' : readText(await readBytes(id, entry));
      const patch = compactDiff(entry, before, after);
      if (diff.length + patch.length > MAX_DIFF_LENGTH) return diff + 'Weitere Änderungen stehen im Dateibaum.\n';
      diff += patch;
    }
    return diff;
  });
}

export async function exportLocalProject(id, { signal, onProgress } = {}) {
  return locked(id, async () => {
    abortIfNeeded(signal);
    await requireProject(id);
    const entries = ordered(await get(ENTRIES, projectRange(id), true)).filter(entry => entry.status !== 'deleted');
    return createProjectArchive(entries.map(entry => ({
      ...publicEntry(entry), read: async () => entry.kind === 'directory' ? new Uint8Array() : readBytes(id, entry)
    })), { signal, onProgress });
  });
}

export async function readLocalAgentCheckpoint(id) {
  return (await get(TASKS, id)) ?? null;
}

function checkTask(tx, id, expected, finish, fail) {
  const request = tx.objectStore(TASKS).get(id);
  request.onsuccess = () => {
    try {
      const current = request.result;
      if (expected ? current?.id !== expected.id || current.sequence !== expected.sequence : current !== undefined) {
        throw new LocalProjectError('Der Entwicklungsauftrag wurde bereits in einem anderen Tab geändert.', 409);
      }
      finish();
    } catch (error) {
      fail(error);
    }
  };
}

export async function writeLocalAgentCheckpoint(id, next, expected = null) {
  return transact([PROJECTS, TASKS], 'readwrite', (tx, set, fail) => {
    const request = tx.objectStore(PROJECTS).get(id);
    request.onsuccess = () => {
      if (request.result?.state !== 'ready') {
        fail(new LocalProjectError('Lokales Projekt nicht gefunden.', 404));
        return;
      }
      checkTask(tx, id, expected, () => {
        tx.objectStore(TASKS).put(next);
        set(next);
      }, fail);
    };
  });
}

function projectChanges(changes) {
  if (!Array.isArray(changes) || changes.length === 0 || changes.length > MAX_BATCH_FILES) {
    throw new LocalProjectError('Ungültige Anzahl von Projektänderungen.');
  }
  const paths = new Set();
  let bytes = 0;
  const replacements = changes.map(change => {
    const path = projectPath(change?.path);
    if (paths.has(path)) throw new LocalProjectError('Datei kommt mehrfach im Entwurf vor: ' + path, 409);
    paths.add(path);
    if (change.content === null) return { path, content: null, bytes: null };
    if (typeof change.content !== 'string' || change.content.includes('\0')) throw new LocalProjectError('Erwartet wird Textinhalt.');
    const data = encoder.encode(change.content);
    if (data.length > MAX_EDIT_BYTES) throw new LocalProjectError('Dateiänderung überschreitet 1 MiB: ' + path, 413);
    bytes += data.length;
    return { path, content: change.content, bytes: data };
  });
  if (bytes > MAX_BATCH_BYTES) throw new LocalProjectError('Der Entwurf überschreitet 768 KiB.', 413);
  return replacements;
}

async function draftFor(id, changes, expectedRevision) {
  const project = await requireProject(id);
  if (expectedRevision !== undefined && (project.revision ?? 0) !== expectedRevision) throw changedProject();
  const before = new Map((await get(ENTRIES, projectRange(id), true)).map(entry => [entry.path, entry]));
  const after = new Map(before);
  const updates = new Map();
  const backups = new Map();
  for (const { path, content, bytes } of projectChanges(changes)) {
    const original = before.get(path);
    if (after.get(path)?.kind === 'directory') throw new LocalProjectError('Der Änderungspfad ist ein Ordner: ' + path, 409);
    const exists = original && original.status !== 'deleted';
    if (!exists && bytes === null) throw new LocalProjectError('Zu löschende Datei fehlt: ' + path, 404);
    const currentBytes = exists ? await readSmallBytes(id, original) : null;
    if (exists && readText(currentBytes) === null) throw new LocalProjectError('Der Entwicklungsentwurf kann keine Binärdatei bearbeiten: ' + path, 415);
    if (bytes && currentBytes && sameBytes(bytes, currentBytes)) continue;
    const fromImport = original?.originalSize !== undefined;
    const originalBytes = bytes && fromImport
      ? original.status === undefined ? currentBytes : await readSmallBytes(id, original, 'original', original.originalSize)
      : null;
    if (bytes && fromImport && readText(originalBytes) === null) {
      throw new LocalProjectError('Der Entwicklungsentwurf kann keine Binärdatei bearbeiten: ' + path, 415);
    }
    let assigned = null;
    if (bytes !== null || fromImport) {
      const status = bytes === null ? 'deleted' : !fromImport ? 'added' : sameBytes(bytes, originalBytes) ? undefined : 'modified';
      assigned = { ...original, projectId: id, path, kind: 'file', status,
        size: bytes?.length ?? original.originalSize, mode: original?.mode ?? 0o100644 };
    }
    if (bytes) {
      for (const parent of ensureAncestors(after, path, 'added')) {
        updates.set(parent.path, { entry: { ...parent, projectId: id } });
        backups.set(parent.path, { path: parent.path });
      }
    }
    if (assigned) after.set(path, assigned);
    else after.delete(path);
    const draft = assigned && (assigned.status === 'added' || assigned.status === 'modified') ? arrayBuffer(bytes) : null;
    const oldDraft = exists && currentVersion(original) === 'draft' ? arrayBuffer(currentBytes) : null;
    updates.set(path, { entry: assigned, draft, bytes, existed: Boolean(exists),
      before: currentBytes === null ? '' : readText(currentBytes), content });
    backups.set(path, { path, entry: original, draft: oldDraft });
  }
  return { project, after, updates, backups: [...backups.values()], stats: totals(after) };
}

function readSmallBytes(id, entry, version = currentVersion(entry), size = entry.size) {
  if (size > MAX_EDIT_BYTES) throw new LocalProjectError('Der Entwicklungsentwurf unterstützt Dateien bis 1 MiB: ' + entry.path, 413);
  return readBytes(id, entry, version);
}

function writeDraftRow(tx, id, path, { entry, draft }) {
  const rows = tx.objectStore(ENTRIES);
  const contents = tx.objectStore(CONTENTS);
  if (entry) rows.put(entry);
  else rows.delete([id, path]);
  if (draft) contents.put({ projectId: id, path, version: 'draft', bytes: draft });
  else contents.delete([id, path, 'draft']);
}

export async function applyLocalProjectBatch(id, task, next) {
  return locked(id, async () => {
    const { project, updates, backups, stats } = await draftFor(id, task.changes, task.baseRevision);
    if (updates.size === 0) throw new LocalProjectError('Der Entwurf enthält keine wirksamen Änderungen.', 409);
    return changeProject(ALL_STORES, project, (tx, set, fail) => {
      checkTask(tx, id, task, () => {
        const snapshots = tx.objectStore(SNAPSHOTS);
        const previous = snapshots.get(id);
        previous.onsuccess = () => {
          try {
            const head = previous.result;
            const history = tx.objectStore(SNAPSHOT_HISTORY);
            const intact = head && head.appliedRevision === (project.revision ?? 0);
            const ancestors = intact ? [head.taskId, ...(head.ancestors ?? [])].slice(0, MAX_SNAPSHOTS - 1) : [];
            if (intact) history.put(head);
            for (const oldId of head?.ancestors ?? []) {
              if (!ancestors.includes(oldId)) history.delete([id, oldId]);
            }
            for (const [path, row] of updates) writeDraftRow(tx, id, path, row);
            const appliedRevision = updateRevision(tx, project, stats);
            const result = { ...next, appliedRevision };
            tx.objectStore(TASKS).put(result);
            snapshots.put({ projectId: id, taskId: task.id, appliedRevision, backups, ancestors, createdAt: Date.now(),
              stats: { fileCount: project.fileCount, directoryCount: project.directoryCount, bytes: project.bytes } });
            set(result);
          } catch (error) { fail(error); }
        };
      }, fail);
    });
  });
}

export async function readLocalProjectBackup(id) {
  return transact([PROJECTS, SNAPSHOTS], 'readonly', (tx, set) => {
    const project = tx.objectStore(PROJECTS).get(id);
    const snapshot = tx.objectStore(SNAPSHOTS).get(id);
    snapshot.onsuccess = () => {
      const row = snapshot.result;
      set(row && project.result?.state === 'ready' && row.appliedRevision === (project.result.revision ?? 0)
        ? { taskId: row.taskId, createdAt: row.createdAt ?? null, remaining: 1 + (row.ancestors?.length ?? 0) }
        : null);
    };
  });
}

export async function rollbackLocalProjectBatch(id, task, next) {
  return locked(id, async () => {
    const project = await requireProject(id);
    const snapshot = await get(SNAPSHOTS, id);
    if (!snapshot) throw new LocalProjectError('Für das Projekt ist kein Sicherungspunkt vorhanden.', 404);
    if ((project.revision ?? 0) !== snapshot.appliedRevision) {
      throw new LocalProjectError('Seit der Übernahme wurde das Projekt weiter bearbeitet. Der Sicherungspunkt kann diese Änderungen nicht automatisch überschreiben.', 409);
    }
    return changeProject(ALL_STORES, project, (tx, set, fail) => {
      checkTask(tx, id, task, () => {
        const snapshots = tx.objectStore(SNAPSHOTS);
        const history = tx.objectStore(SNAPSHOT_HISTORY);
        const [parentId, ...ancestors] = snapshot.ancestors ?? [];
        const restore = parent => {
          try {
            for (const row of snapshot.backups) writeDraftRow(tx, id, row.path, row);
            const rolledBackRevision = updateRevision(tx, project, snapshot.stats);
            const result = { ...next, rolledBackRevision };
            tx.objectStore(TASKS).put(result);
            if (parent) {
              snapshots.put({ ...parent, ancestors, appliedRevision: rolledBackRevision });
              history.delete([id, parentId]);
            } else snapshots.delete(id);
            set(result);
          } catch (error) { fail(error); }
        };
        if (!parentId) { restore(null); return; }
        const parent = history.get([id, parentId]);
        parent.onsuccess = () => {
          if (parent.result) restore(parent.result);
          else fail(new LocalProjectError('Die Sicherungskette ist unvollständig.', 409));
        };
      }, fail);
    });
  });
}

export async function diffLocalProjectDraft(id, changes, { expectedRevision } = {}) {
  if (!changes.length) return '';
  return locked(id, async () => {
    const { updates } = await draftFor(id, changes, expectedRevision);
    let diff = '';
    for (const [path, row] of updates) {
      if (!Object.hasOwn(row, 'content')) continue;
      const status = row.content === null ? 'deleted' : row.existed ? 'modified' : 'added';
      const patch = compactDiff({ path, status }, row.before, row.content ?? '');
      if (diff.length + patch.length > MAX_DIFF_LENGTH) return diff + 'Weitere Änderungen stehen im Entwurf.\n';
      diff += patch;
    }
    return diff;
  });
}

export async function exportLocalProjectCandidate(id, changes, { signal, onProgress, expectedRevision, include } = {}) {
  return locked(id, async () => {
    abortIfNeeded(signal);
    const { after, updates } = await draftFor(id, changes, expectedRevision);
    const entries = [];
    for (const entry of ordered([...after.values()])) {
      abortIfNeeded(signal);
      if (entry.status === 'deleted' || (include && !include(publicEntry(entry)))) continue;
      entries.push({ ...publicEntry(entry), read: async () => {
        if (entry.kind === 'directory') return new Uint8Array();
        return updates.get(entry.path)?.bytes ?? await readBytes(id, entry);
      } });
    }
    return createProjectArchive(entries, { signal, onProgress });
  });
}
