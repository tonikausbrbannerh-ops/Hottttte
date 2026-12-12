import { canEditPath } from './github.js';
import { parse } from './vendor/acorn.js';

const KiB = 1024;
const MiB = KiB * KiB;
const MAX_FILE_BYTES = 512 * KiB;
const MAX_CHANGED_BYTES = 768 * KiB;
const MAX_CHANGES = 24;
// Keep each scan below the free Workers subrequest limit, including its frontend proxy.
const MAX_INDEX_READS = 44;
const MAX_SEARCH_READS = 44;
const MAX_SOURCE_SEARCH_READS = 8;
const MAX_SOURCE_LOOKUPS = 2;
export const SOURCE_PAGE_CHARS = 4800;
const SOURCE_LIST_PAGE = 24;
const MAX_ZIP_BLOB_READS = 38;
const MAX_ZIP_BYTES = 24 * MiB;
const MAX_ZIP_FILES = 4000;
const REPORT_PATH = 'HOTTEAI-ENTWICKLUNGSBERICHT.md';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export class ProjectError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'ProjectError';
    this.status = status;
  }
}

function isSafePath(path) {
  if (typeof path !== 'string' || path.length === 0 || path.length > 500) return false;
  return path.split('/').every(part =>
    part !== '' && part !== '.' && part !== '..' && part.toLowerCase() !== '.git' &&
    !/[\\:*?"<>|\u0000-\u001f\u007f]/u.test(part) &&
    !/[. ]$/u.test(part) && !/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/iu.test(part)
  );
}

function isPrivatePath(path) {
  return path.split('/').some(part =>
    /^(?:\.env(?:\..*)?|\.dev\.vars(?:\..*)?|\.npmrc|\.netrc|\.ssh|\.wrangler|\.git-credentials|id_(?:rsa|ed25519|ecdsa|dsa)(?:\.pub)?|(?:credentials|secrets)(?:\..*)?)$/iu.test(part) ||
    /\.(?:pem|p12|pfx|key)$/iu.test(part)
  );
}

export function isEditable(path) {
  return isSafePath(path) && canEditPath(path) && !isPrivatePath(path) && !backupSourcePath(path) &&
    path.toLowerCase() !== REPORT_PATH.toLowerCase();
}

export function redactForModel(text, { preserveLines = false } = {}) {
  return text
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/gu, '[GitHub-Zugang entfernt]')
    .replace(/-----BEGIN [^-\r\n]*PRIVATE KEY-----[\s\S]*?-----END [^-\r\n]*PRIVATE KEY-----/gu, key =>
      '[Privater Schlüssel entfernt]' + (preserveLines ? (key.match(/\r?\n/gu) || []).join('') : ''))
    .replace(/\bhttps?:\/\/[^\s/@:]+:[^\s/@]+@/gu, 'https://[Zugang entfernt]@');
}

function isRegular(file) {
  return (!file.type || file.type === 'blob') && (!file.mode || /^(?:100644|100755)$/u.test(file.mode));
}

function isTextPath(path) {
  return /(?:^|\/)(?:README|LICENSE|COPYING|CHANGELOG|NOTICE|Makefile|Dockerfile|\.gitignore|\.gitattributes)(?:\.[^/]*)?$/iu.test(path) ||
    /\.(?:[cm]?js|jsx|[cm]?ts|tsx|css|scss|less|html?|jsonc?|map|toml|ya?ml|xml|mdx?|txt|rst|webmanifest|svg|py|rb|php|sh|ps1|sql|go|rs|java|kt|c|cpp|h|hpp|vue|svelte|ini|cfg|conf|csv)$/iu.test(path);
}

function publicFiles(files) {
  return files.filter(file => isSafePath(file.path) && !isPrivatePath(file.path));
}

function readAsText(bytes) {
  const content = decoder.decode(bytes);
  if (content.includes('\0')) throw new TypeError('Binärinhalt');
  return content;
}

async function textBlob(git, file) {
  if (!isRegular(file)) throw new ProjectError('Dieser Eintrag ist keine reguläre Datei.', 415);
  if (file.size > MAX_FILE_BYTES) throw new ProjectError('Diese Datei ist größer als 512 KiB.', 413);
  if (typeof git.readBlob === 'function') {
    const bytes = await git.readBlob(file.sha);
    if (bytes.length > MAX_FILE_BYTES) throw new ProjectError('Diese Datei ist größer als 512 KiB.', 413);
    try {
      return readAsText(bytes);
    } catch {
      throw new ProjectError('Diese Datei enthält keine bearbeitbaren UTF-8-Daten.', 415);
    }
  }
  return git.readFile(file.sha);
}

function pendingFile(changes, path) {
  return changes.find(change => change.path === path);
}

export async function fileContent(git, base, changes, path) {
  if (!isSafePath(path) || isPrivatePath(path)) throw new ProjectError('Diese Datei ist nicht zugänglich.', 404);
  const pending = pendingFile(changes, path);
  if (pending?.content !== undefined && pending.content !== null) return pending.content;
  const file = base.files.find(item => item.path === path);
  if (!file || pending?.content === null) throw new ProjectError('Datei nicht gefunden.', 404);
  return textBlob(git, file);
}

async function batches(items, operation) {
  const results = [];
  for (let position = 0; position < items.length; position += 5) {
    const batch = await Promise.all(items.slice(position, position + 5).map(operation));
    results.push(...batch);
  }
  return results;
}

function relativePath(from, reference) {
  const parts = reference.startsWith('/') ? [] : from.split('/').slice(0, -1);
  for (const part of reference.split(/[?#]/u, 1)[0].split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (parts.length === 0) return null;
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  return parts.join('/');
}

function linkedFiles(path, text, paths) {
  const links = new Set();
  const references = [
    /['"`]((?:\.{1,2}\/|\/)[A-Za-z0-9_.\/@-]+)(?:[?#][^'"`\n]*)?['"`]/gu,
    /(?:src|href)\s*=\s*['"]([\w./-]+)(?:[?#][^'"\n]*)?['"]/giu,
    /\]\(([\w./-]+)(?:[?#][^\n)]*)?\)/gu,
    /url\(\s*['"]?([\w./-]+)(?:[?#][^\n)]*)?['"]?\s*\)/giu
  ];
  for (const expression of references) {
    for (const [, reference] of text.matchAll(expression)) {
      const location = relativePath(path, reference);
      if (location === null) continue;
      const resolved = [location, location + '.js', location + '.ts', location + '/index.js'].find(candidate => paths.has(candidate));
      if (resolved && resolved !== path) links.add(resolved);
    }
  }
  return [...links].sort().slice(0, 40);
}

function summaryFor(path, text) {
  const symbols = new Set();
  for (const [, symbol, arrow] of text.matchAll(/\b(?:function\s*\*?\s*|class\s+|def\s+|interface\s+|type\s+)([$\p{ID_Start}][$\p{ID_Continue}]*)|\b(?:const|let|var)\s+([$\p{ID_Start}][$\p{ID_Continue}]*)\s*=\s*(?:async\s+)?(?:\([^=\n]*\)|[$\p{ID_Start}][$\p{ID_Continue}]*)\s*=>/gu)) {
    symbols.add(symbol || arrow);
    if (symbols.size >= 24) break;
  }
  if (/\.mdx?$/iu.test(path)) {
    return [...text.matchAll(/^#{1,4}\s+(.+)$/gmu)].slice(0, 8).map(([, heading]) => heading.trim().slice(0, 100)).join(' · ');
  }
  if (path.endsWith('package.json')) {
    try {
      const { dependencies, devDependencies, scripts } = JSON.parse(text);
      return [
        ...Object.keys({ ...dependencies, ...devDependencies }),
        ...Object.keys(scripts || {}).map(name => 'Skript ' + name)
      ].slice(0, 24).join(', ');
    } catch { /* Index also supports worktrees with incomplete JSON. */ }
  }
  return [...symbols].join(', ');
}

// These directories hold historical copies, not the active application. Keep them
// discoverable by explicit path or prefix, but prefer active files in broad searches.
export function backupSourcePath(path) {
  return /^(?:BASIS|ERSATZDATEIEN|OPTIONALE-BASIS[^/]*|NEU|dev-2|PRUEFPROTOKOLLE)(?:\/|$)/iu.test(path) || /^dev\/vendor\//iu.test(path) || /^(?:agent\.js|github\.js|jobs\.js|models\.js|project\.js|worker\.test\.mjs|checkpoint\.test\.mjs|local-model\.test\.mjs|browser\.py|update\.py|HotteAI-Version-5\.patch|SHA256\.json)$/iu.test(path);
}

function filePriority(path) {
  if (backupSourcePath(path)) return 10;
  if (/^(?:README|package\.json|index\.html|sw\.js|worker\.js|math\.js|wrangler\.json)/u.test(path)) return 0;
  if (/^(?:dev\/|\.github\/|tests\/)|(?:\.test\.|-lock\.)/u.test(path)) return 2;
  return 1;
}

export async function projectIndex(git, base) {
  const files = publicFiles(base.files);
  const paths = new Set(files.map(file => file.path));
  const readable = files.filter(file =>
    isRegular(file) && isTextPath(file.path) && file.size <= MAX_FILE_BYTES
  ).sort((a, b) => filePriority(a.path) - filePriority(b.path));
  const inspected = await batches(readable.slice(0, MAX_INDEX_READS), async file => {
    try {
      const content = redactForModel(await textBlob(git, file));
      return [file.path, {
        summary: summaryFor(file.path, content).slice(0, 600),
        links: linkedFiles(file.path, content, paths)
      }];
    } catch (error) {
      if (error instanceof ProjectError && error.status === 415) return [file.path, { summary: '' }];
      throw error;
    }
  });
  const metadata = new Map(inspected);
  return {
    version: base.version,
    truncated: readable.length > MAX_INDEX_READS || files.some(file => isTextPath(file.path) && file.size > MAX_FILE_BYTES),
    files: files.map(file => ({
      path: file.path,
      size: file.size || 0,
      summary: '',
      editable: isRegular(file) && isEditable(file.path),
      ...metadata.get(file.path)
    }))
  };
}

function workingFiles(base, changes) {
  const files = new Map(publicFiles(base.files).map(file => [file.path, file]));
  for (const change of changes) {
    if (change.content === null) {
      files.delete(change.path);
    } else if (isEditable(change.path)) {
      files.set(change.path, { path: change.path, size: encoder.encode(change.content).length, changed: true });
    }
  }
  return files;
}

function searchLiteral(query) {
  if (typeof query !== 'string' || !query.trim() || query.length > 160) {
    throw new ProjectError('Der Suchbegriff muss 1 bis 160 Zeichen enthalten.');
  }
  return query.trim();
}

function readableSource(file) {
  return isRegular(file) && file.size <= MAX_FILE_BYTES && (file.changed || isTextPath(file.path));
}

async function findInFiles(files, search, read, { maxReads, maxMatches, perFile, pathsFirst = true, index = new Map() }) {
  const matchingPaths = files.map(file => file.path).filter(path => path.toLowerCase().includes(search))
    .sort((a,b) => Number(backupSourcePath(a)) - Number(backupSourcePath(b)));
  const paths = matchingPaths.slice(0, maxMatches).map(path => ({ path }));
  const relevance = file => file.path.toLowerCase().includes(search) ? 2 : Number(index.get(file.path)?.includes(search) || false);
  const readable = files.filter(readableSource).sort((a, b) =>
    Number(backupSourcePath(a.path)) - Number(backupSourcePath(b.path)) || relevance(b) - relevance(a));
  const results = await batches(readable.slice(0, maxReads), async ({ path }) => {
    try {
      const lines = (await read(path)).split(/\r?\n/u);
      const found = [];
      for (let number = 0; number < lines.length && found.length < perFile; number += 1) {
        const index = lines[number].toLowerCase().indexOf(search);
        if (index >= 0) {
          found.push({ path, line: number + 1, text: lines[number].slice(Math.max(0, index - 60), index + 160).trim() });
        }
      }
      return found;
    } catch (error) {
      if (error instanceof ProjectError && error.status === 415) return [];
      throw error;
    }
  });
  const lines = results.flat();
  const matches = pathsFirst ? [...paths, ...lines] : [...lines, ...paths];
  return {
    matches: matches.slice(0, maxMatches),
    truncated: readable.length > maxReads || results.some(result => result.length === perFile) ||
      matches.length > maxMatches || matchingPaths.length > maxMatches
  };
}

export async function searchProject(git, base, changes, query) {
  const search = searchLiteral(query).toLowerCase();
  const read = async path => redactForModel(await fileContent(git, base, changes, path), { preserveLines: true });
  return findInFiles([...workingFiles(base, changes).values()], search, read, {
    maxReads: MAX_SEARCH_READS, maxMatches: 100, perFile: 20
  });
}

function sourceLookup(request) {
  if (request?.operation === 'read') {
    const { path, start, end, startColumn = 1 } = request;
    if (!isSafePath(path) || isPrivatePath(path)) {
      throw new ProjectError('Der Dateipfad oder Zeilenbereich ist für den Quellcodezugriff ungültig. path muss ein sicherer, zugänglicher relativer Pfad sein. Nutze list oder search zur Orientierung.');
    }
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start || end - start >= 150 || end > 300_000) {
      throw new ProjectError('Der Dateipfad oder Zeilenbereich ist für den Quellcodezugriff ungültig. start und end müssen ganze JSON-Zahlen sein, 1 <= start <= end <= 300000, höchstens 150 Zeilen inklusive.');
    }
    if (!Number.isSafeInteger(startColumn) || startColumn < 1 || startColumn > MAX_FILE_BYTES + 1) {
      throw new ProjectError('Der Dateipfad oder Zeilenbereich ist für den Quellcodezugriff ungültig. startColumn muss eine positive ganze JSON-Zahl im erlaubten Bereich sein.');
    }
    return { operation: 'read', path, start, end, ...(startColumn !== 1 && { startColumn }) };
  }
  if (request?.operation !== 'search' && request?.operation !== 'list') {
    throw new ProjectError('Unbekanntes Quellcodewerkzeug.');
  }
  const prefix = request.prefix === undefined ? '' : request.prefix;
  const directory = typeof prefix === 'string' ? prefix.replace(/\/$/u, '') : null;
  if (directory === null || (prefix && (!isSafePath(directory) || isPrivatePath(directory)))) {
    throw new ProjectError('Der Verzeichnispfad ist für den Quellcodezugriff ungültig.');
  }
  if (request.operation === 'search') {
    const query = searchLiteral(request.query);
    if (/[\u0000-\u001f\u007f]/u.test(query)) throw new ProjectError('Die Quellcodesuche erwartet einen Suchbegriff in einer Zeile.');
    return { operation: 'search', prefix: directory, query };
  }
  const offset = request.offset === undefined ? 0 : request.offset;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100_000) {
    throw new ProjectError('Der Seitenbeginn der Dateiliste ist ungültig.');
  }
  return { operation: 'list', prefix: directory, offset };
}

export function validateSourceLookups(requests) {
  if (!Array.isArray(requests) || !requests.length || requests.length > MAX_SOURCE_LOOKUPS) {
    throw new ProjectError('Erwartet werden ein oder zwei Quellcodeabfragen.');
  }
  return requests.map(sourceLookup);
}

// Character columns are one-based UTF-16 offsets; endColumn is exclusive.
// A normal page ends at a complete line. Very long lines can be paged without
// silently dropping their remainder or splitting a surrogate pair.
export function sourcePage(content, start, end, startColumn = 1, limit = SOURCE_PAGE_CHARS) {
  const lines = content.split('\n');
  const lineCount = lines.length;
  if (start > lineCount || startColumn > lines[start - 1].length + 1) return { lineCount, unavailable: true };
  const last = Math.min(end, lineCount);
  const parts = [];
  let length = 0;
  let actualEnd = start;
  const continuation = (nextStart, nextColumn = 1, endColumn) => ({
    start, end: actualEnd, lineCount, text: parts.join('\n'), truncated: true,
    requestedEnd: end, nextStart, ...(startColumn !== 1 && { startColumn }),
    ...(nextColumn !== 1 && { nextColumn }), ...(endColumn !== undefined && { endColumn })
  });
  for (let n = start; n <= last; n++) {
    const offset = n === start ? startColumn - 1 : 0;
    const line = lines[n - 1].slice(offset);
    const separator = parts.length ? 1 : 0;
    if (length + separator + line.length > limit) {
      if (parts.length) return continuation(n);
      let cut = limit;
      if (/[\uD800-\uDBFF]/u.test(line[cut - 1] || '') && /[\uDC00-\uDFFF]/u.test(line[cut] || '')) cut--;
      parts.push(line.slice(0, cut));
      return continuation(n, offset + cut + 1, offset + cut + 1);
    }
    parts.push(line);
    length += separator + line.length;
    actualEnd = n;
  }
  return { start, end: last, lineCount, text: parts.join('\n'), truncated: false,
    ...(startColumn !== 1 && { startColumn }) };
}

export async function lookupProjectSource(git, base, changes, requests, { index = [], redact } = {}) {
  const calls = validateSourceLookups(requests);
  const files = workingFiles(base, changes);
  const summaries = new Map(index.map(file => [file.path, (file.summary || '').toLowerCase()]));
  const cache = new Map();
  const sanitize = redact || (text => redactForModel(text, { preserveLines: true }));
  const read = path => {
    if (!cache.has(path)) cache.set(path, fileContent(git, base, changes, path).then(sanitize));
    return cache.get(path);
  };
  const lookup = async ({ operation, path, start, end, startColumn, prefix, query, offset }) => {
    if (operation === 'read') {
      const file = files.get(path);
      if (!file || !readableSource(file)) return { operation, path, unavailable: true };
      try {
        return { operation, path, ...sourcePage(await read(path), start, end, startColumn) };
      } catch (error) {
        if (error instanceof ProjectError && [404, 413, 415].includes(error.status)) return { operation, path, unavailable: true };
        throw error;
      }
    }
    const scoped = [...files.values()].filter(file => !prefix || file.path === prefix || file.path.startsWith(prefix + '/'));
    if (operation === 'list') {
      const entries = scoped.slice(offset, offset + SOURCE_LIST_PAGE).map(file => ({
        path: file.path, editable: isRegular(file) && isEditable(file.path)
      }));
      const next = offset + entries.length;
      return { operation, prefix, offset, total: scoped.length, files: entries,
        nextOffset: next < scoped.length ? next : null, truncated: next < scoped.length
      };
    }
    const results = await findInFiles(scoped, query.toLowerCase(), read, {
      maxReads: MAX_SOURCE_SEARCH_READS, maxMatches: 12, perFile: 4, pathsFirst: false, index: summaries
    });
    return { operation, prefix, query, ...results };
  };
  const results = [];
  for (const call of calls) results.push(await lookup(call));
  return results;
}

function verifyContent(path, value) {
  if (typeof value !== 'string' || value.includes('\0')) {
    throw new ProjectError('Textinhalt erwartet für ' + path + '.');
  }
  if (encoder.encode(value).length > MAX_FILE_BYTES) throw new ProjectError('Datei größer als 512 KiB: ' + path, 413);
  if (redactForModel(value) !== value) throw new ProjectError('Mögliche Zugangsdaten in der Änderung: ' + path, 422);
}

// Parse JavaScript as data; never evaluate candidate code. Classic .js scripts
// remain supported; .mjs/.cjs have an explicit language mode.
export function verifyJavaScriptSyntax(path, text) {
  if (!/\.[cm]?js$/iu.test(path) || text === null) return;
  const modes = /\.mjs$/iu.test(path) ? ['module'] : /\.cjs$/iu.test(path) ? ['script'] : ['module','script'];
  let first;
  for (const sourceType of modes) {
    try { parse(text, {ecmaVersion:'latest',sourceType,allowHashBang:true}); return; }
    catch (error) { first ??= error; }
  }
  throw new ProjectError('JavaScript-Syntaxfehler in ' + path + ':' + (first.loc?.line || '?') + ':' + ((first.loc?.column ?? 0)+1) + ': ' + first.message, 422);
}

export async function applyActions(git, base, changes, actions, { allowedPaths, checkSyntax = false } = {}) {
  if (!Array.isArray(actions) || actions.length === 0 || actions.length > MAX_CHANGES) {
    throw new ProjectError('Erwartet werden 1 bis ' + MAX_CHANGES + ' Dateioperationen.');
  }
  const allow = allowedPaths == null ? null : new Set(allowedPaths);
  const pending = new Map(changes.map(({ path, content }) => [path, content]));
  const originals = new Map(base.files.map(file => [file.path, file]));
  const originalContent = new Map();
  const touched = new Set();
  for (const action of actions) {
    const { path, operation, oldText, newText, content, startLine } = action || {};
    if (!isEditable(path) || (allow && !allow.has(path))) throw new ProjectError('Dateipfad ist für diese Änderung gesperrt.', 403);
    touched.add(path);
    const original = originals.get(path);
    if (original && !isRegular(original)) throw new ProjectError('Der Dateityp kann nicht bearbeitet werden.', 415);
    if (operation === 'delete') {
      if (pending.has(path) ? pending.get(path) === null : !original) {
        throw new ProjectError('Datei zum Entfernen fehlt: ' + path, 404);
      }
      if (original) pending.set(path, null);
      else pending.delete(path);
      continue;
    }
    if (original && !originalContent.has(path)) originalContent.set(path, await textBlob(git, original));
    const previous = pending.has(path) ? pending.get(path) : originalContent.get(path);
    let updated = content;
    if (operation === 'replace') {
      if (previous == null) throw new ProjectError('Datei zum Ersetzen fehlt: ' + path, 404);
      if (typeof oldText !== 'string' || oldText.length === 0 || typeof newText !== 'string') {
        throw new ProjectError('Die Ersetzung benötigt eindeutigen alten und neuen Text.');
      }
      // Optional line anchor resolves repeated identical snippets without fuzzy matching.
      // It refers to the current staged file, not its original base revision.
      if (startLine !== undefined && (!Number.isSafeInteger(startLine) || startLine < 1)) {
        throw new ProjectError('startLine muss eine positive ganze Zeilennummer sein.');
      }
      const positions = [];
      if (startLine === undefined) {
        const first = previous.indexOf(oldText);
        if (first >= 0) {
          positions.push(first);
          const second = previous.indexOf(oldText, first + 1);
          if (second >= 0) positions.push(second);
        }
      } else {
        let lineStart = 0;
        for (let line = 1; line < startLine && lineStart >= 0; line++) {
          const newline = previous.indexOf('\n', lineStart);
          lineStart = newline < 0 ? -1 : newline + 1;
        }
        if (lineStart >= 0) {
          const newline = previous.indexOf('\n', lineStart);
          const lineEnd = newline < 0 ? previous.length : newline;
          const first = previous.indexOf(oldText, lineStart);
          if (first >= lineStart && first <= lineEnd) {
            positions.push(first);
            const second = previous.indexOf(oldText, first + 1);
            if (second >= 0 && second <= lineEnd) positions.push(second);
          }
        }
      }
      if (positions.length !== 1) {
        const reason = positions.length ? 'mehrdeutig; nutze einen eindeutigen Ausschnitt oder startLine der aktuellen Datei' : 'nicht gefunden; lade die aktuelle Datei, verwende keine alte Basis und kopiere oldText exakt';
        throw new ProjectError('Der zu ersetzende Abschnitt fehlt oder ist mehrdeutig: ' + path + ' (' + reason + ').', 409);
      }
      const [at] = positions;
      updated = previous.slice(0, at) + newText + previous.slice(at + oldText.length);
    } else if (operation !== 'write') {
      throw new ProjectError('Unbekannte Dateioperation.');
    }
    verifyContent(path, updated);
    if (updated === originalContent.get(path)) pending.delete(path);
    else pending.set(path, updated);
  }
  if (checkSyntax) for (const path of touched) {
    if (pending.has(path)) verifyJavaScriptSyntax(path,pending.get(path));
  }
  const paths = new Set(originals.keys());
  for (const [path, content] of pending) {
    if (content === null) paths.delete(path);
    else paths.add(path);
  }
  verifyUniquePaths(paths);
  const changeBytes = [...pending.values()].reduce((total, content) => total + (content === null ? 0 : encoder.encode(content).length), 0);
  if (pending.size > MAX_CHANGES || changeBytes > MAX_CHANGED_BYTES) {
    throw new ProjectError('Das Änderungspaket überschreitet 24 Dateien oder 768 KiB.', 413);
  }
  return [...pending].sort(([a], [b]) => a.localeCompare(b)).map(([path, content]) => ({ path, content }));
}

function verifyUniquePaths(paths) {
  const canonical = new Map();
  for (const path of paths) {
    const parts = path.split('/');
    while (parts.length) {
      const current = parts.join('/');
      const key = current.normalize('NFC').toLowerCase();
      if (canonical.has(key) && canonical.get(key) !== current) {
        throw new ProjectError('Mehrdeutige Schreibweise im Dateipfad: ' + current, 409);
      }
      if (current !== path && paths.has(current)) {
        throw new ProjectError('Datei und Verzeichnis haben denselben Pfad.', 409);
      }
      canonical.set(key, current);
      parts.pop();
    }
  }
}

function changedLines(oldText, newText) {
  const oldLines = oldText.match(/[^\n]*\n|[^\n]+$/gu) || [];
  const newLines = newText.match(/[^\n]*\n|[^\n]+$/gu) || [];
  const rows = [];
  let start = 0;
  while (start < oldLines.length && oldLines[start] === newLines[start]) {
    rows.push([' ', oldLines[start]]);
    start += 1;
  }
  let oldEnd = oldLines.length;
  let newEnd = newLines.length;
  while (oldEnd > start && newEnd > start && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
    oldEnd -= 1;
    newEnd -= 1;
  }
  const removed = oldLines.slice(start, oldEnd);
  const added = newLines.slice(start, newEnd);
  const stride = added.length + 1;
  const cells = (removed.length + 1) * stride;
  if (removed.length && added.length && cells <= 1_000_000) {
    const lengths = new Uint32Array(cells);
    for (let a = removed.length - 1; a >= 0; a -= 1) {
      for (let b = added.length - 1; b >= 0; b -= 1) {
        const index = a * stride + b;
        lengths[index] = removed[a] === added[b]
          ? 1 + lengths[index + stride + 1]
          : Math.max(lengths[index + stride], lengths[index + 1]);
      }
    }
    let a = 0;
    let b = 0;
    while (a < removed.length || b < added.length) {
      if (a < removed.length && b < added.length && removed[a] === added[b]) {
        rows.push([' ', removed[a]]);
        a += 1;
        b += 1;
      } else if (a < removed.length &&
          (b === added.length || lengths[(a + 1) * stride + b] >= lengths[a * stride + b + 1])) {
        rows.push(['-', removed[a]]);
        a += 1;
      } else {
        rows.push(['+', added[b]]);
        b += 1;
      }
    }
  } else {
    for (const line of removed) rows.push(['-', line]);
    for (const line of added) rows.push(['+', line]);
  }
  for (let position = oldEnd; position < oldLines.length; position += 1) {
    rows.push([' ', oldLines[position]]);
  }
  return rows;
}

function hunkRanges(rows) {
  const ranges = [];
  for (let position = 0; position < rows.length; position += 1) {
    if (rows[position][0] === ' ') continue;
    const start = Math.max(0, position - 3);
    const end = Math.min(rows.length, position + 4);
    const last = ranges.at(-1);
    if (last && last.end >= start) last.end = end;
    else ranges.push({ start, end });
  }
  return ranges;
}

function patchFile(path, original, before, after) {
  const header = ['diff --git a/' + path + ' b/' + path + '\n'];
  if (!original) header.push('new file mode 100644\n');
  if (after === null) header.push('deleted file mode ' + (original?.mode || '100644') + '\n');
  const rows = changedLines(before || '', after || '');
  const ranges = hunkRanges(rows);
  if (!ranges.length) return header.join('');
  header.push('--- ' + (original ? 'a/' + path + '\t' : '/dev/null') + '\n');
  header.push('+++ ' + (after === null ? '/dev/null' : 'b/' + path + '\t') + '\n');
  let oldLine = 0;
  let newLine = 0;
  let position = 0;
  for (const { start, end } of ranges) {
    for (; position < start; position += 1) {
      if (rows[position][0] !== '+') oldLine += 1;
      if (rows[position][0] !== '-') newLine += 1;
    }
    const hunk = rows.slice(start, end);
    const oldCount = hunk.filter(([sign]) => sign !== '+').length;
    const newCount = hunk.filter(([sign]) => sign !== '-').length;
    header.push('@@ -' + (oldLine + Number(oldCount > 0)) + ',' + oldCount +
      ' +' + (newLine + Number(newCount > 0)) + ',' + newCount + ' @@\n');
    for (const [sign, line] of hunk) {
      header.push(sign + line);
      if (!line.endsWith('\n')) header.push('\n\\ No newline at end of file\n');
    }
    oldLine += oldCount;
    newLine += newCount;
    position = end;
  }
  return header.join('');
}

// The reviewer receives the actual staged diff, not a relevance guess over the
// entire file. Redact each source before diffing, including multiline secrets.
export async function reviewEvidence(git, base, change, redact, limit = SOURCE_PAGE_CHARS) {
  const original = base.files.find(file => file.path === change.path);
  let before;
  try { before = original ? redact(await textBlob(git, original), true) : null; }
  catch (error) {
    if (change.content !== null || ![413, 415].includes(error.status)) throw error;
    return { path: change.path, unavailable: true, reason: 'Nicht als Text prüfbare Löschung' };
  }
  const after = change.content === null ? null : redact(change.content, true);
  const diff = patchFile(change.path, original, before, after);
  if (diff.length <= limit) return { path: change.path, diff, truncated: false };
  const page = sourcePage(diff, 1, diff.split('\n').length, 1, limit);
  return { path: change.path, diff: page.text, truncated: true, diffLineCount: page.lineCount };
}

export async function projectDiff(git, base, changes) {
  const files = new Map(base.files.map(file => [file.path, file]));
  const patches = await batches(changes, async ({ path, content }) => {
    const original = files.get(path);
    try {
      const before = original ? await textBlob(git, original) : null;
      return patchFile(path, original, before, content);
    } catch (error) {
      if (content !== null || ![413, 415].includes(error.status)) throw error;
      const header = patchFile(path, original, '', null);
      return header + 'Binary files a/' + path + ' and /dev/null differ\n';
    }
  });
  return patches.join('');
}

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit += 1) {
    value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
  }
  return value;
});

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}

function concatenate(parts, size = parts.reduce((total, part) => total + part.length, 0)) {
  const output = new Uint8Array(size);
  let position = 0;
  for (const part of parts) {
    output.set(part, position);
    position += part.length;
  }
  return output;
}

function zipEntries(entries) {
  const data = [];
  const directory = [];
  let offset = 0;
  let directoryBytes = 0;
  for (const { path, bytes, mode } of entries) {
    const name = encoder.encode(path);
    const crc = crc32(bytes);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true);
    local.setUint16(12, 0x0021, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, bytes.length, true);
    local.setUint32(22, bytes.length, true);
    local.setUint16(26, name.length, true);
    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 0x0314, true);
    central.setUint16(6, 20, true);
    central.setUint16(8, 0x0800, true);
    central.setUint16(14, 0x0021, true);
    central.setUint32(16, crc, true);
    central.setUint32(20, bytes.length, true);
    central.setUint32(24, bytes.length, true);
    central.setUint16(28, name.length, true);
    central.setUint32(38, Number.parseInt(mode || '100644', 8) << 16, true);
    central.setUint32(42, offset, true);
    data.push(new Uint8Array(local.buffer), name, bytes);
    directory.push(new Uint8Array(central.buffer), name);
    offset += local.byteLength + name.length + bytes.length;
    directoryBytes += central.byteLength + name.length;
  }
  const tail = new DataView(new ArrayBuffer(22));
  tail.setUint32(0, 0x06054b50, true);
  tail.setUint16(8, entries.length, true);
  tail.setUint16(10, entries.length, true);
  tail.setUint32(12, directoryBytes, true);
  tail.setUint32(16, offset, true);
  return concatenate([...data, ...directory, new Uint8Array(tail.buffer)]);
}

async function boundedBody(stream, limit) {
  if (!stream) throw new ProjectError('GitHub hat kein Archiv gesendet.', 502);
  const reader = stream.getReader();
  const parts = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        void reader.cancel().catch(() => {});
        throw new ProjectError('Das GitHub-Archiv ist zu groß.', 413);
      }
      parts.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return concatenate(parts, size);
}

function tarText(field) {
  const end = field.indexOf(0);
  return decoder.decode(end < 0 ? field : field.subarray(0, end));
}

function paxName(bytes) {
  let name = '';
  let position = 0;
  while (position < bytes.length) {
    const space = bytes.indexOf(32, position);
    if (space < 0) break;
    const length = Number(tarText(bytes.subarray(position, space)));
    if (!Number.isSafeInteger(length) || length <= space - position || position + length > bytes.length) break;
    const entry = tarText(bytes.subarray(space + 1, position + length - 1));
    if (entry.startsWith('path=')) name = entry.slice(5);
    position += length;
  }
  return name;
}

function archiveEntries(tar, expected) {
  let position = 0;
  let nextName = '';
  const result = new Map();
  while (position + 512 <= tar.length) {
    const header = tar.subarray(position, position + 512);
    if (header.every(byte => byte === 0)) break;
    const sizeField = tarText(header.subarray(124, 136)).trim();
    if (!/^[0-7]+$/u.test(sizeField)) throw new ProjectError('Ungültige Dateigröße im GitHub-Archiv.', 502);
    const size = Number.parseInt(sizeField, 8);
    const end = position + 512 + size;
    if (end > tar.length) throw new ProjectError('Unvollständiges GitHub-Archiv.', 502);
    const bytes = tar.subarray(position + 512, end);
    const type = header[156];
    if (type === 120 || type === 76) { // PAX and GNU store long paths in extension entries.
      nextName = type === 120 ? paxName(bytes) : tarText(bytes);
    } else if (type !== 103) { // PAX global metadata does not describe the next file.
      const prefix = tarText(header.subarray(257, 263)) === 'ustar' ? tarText(header.subarray(345, 500)) : '';
      const name = nextName || (prefix ? prefix + '/' : '') + tarText(header.subarray(0, 100));
      const slash = name.indexOf('/');
      if (slash >= 0 && (type === 0 || type === 48)) {
        const path = name.slice(slash + 1);
        if (expected.has(path)) result.set(path, bytes);
      }
      nextName = '';
    }
    position += 512 + Math.ceil(size / 512) * 512;
  }
  return result;
}

async function blobSha(bytes) {
  const header = encoder.encode('blob ' + bytes.length + '\0');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-1', concatenate([header, bytes])));
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

async function blobsFromArchive(git, snapshot, files) {
  const limit = MAX_ZIP_BYTES + 16 * MiB;
  const archive = await git.readArchive(snapshot.sha);
  const body = await boundedBody(archive.body, limit);
  const tar = body[0] === 31 && body[1] === 139
    ? await boundedBody(new Blob([body]).stream().pipeThrough(new DecompressionStream('gzip')), limit)
    : body;
  const expected = new Set(files.map(file => file.path));
  const archived = archiveEntries(tar, expected);
  const blobs = new Map();
  await batches(files, async file => {
    const bytes = archived.get(file.path);
    // Archive export rules can omit files or substitute contents; always use the git blob when they differ.
    if (bytes && bytes.length === file.size && await blobSha(bytes) === file.sha) blobs.set(file.path, bytes);
  });
  const missing = files.filter(file => !blobs.has(file.path));
  if (missing.length > MAX_ZIP_BLOB_READS) {
    throw new ProjectError('Zu viele Git-Objekte fehlen im GitHub-Archiv oder weichen vom Commit ab.', 422);
  }
  await batches(missing, async file => {
    blobs.set(file.path, await git.readBlob(file.sha));
  });
  return blobs;
}

export async function projectZip(git, snapshot, report, { validateBlob } = {}) {
  const files = snapshot.files.filter(file => file.type !== 'tree');
  const total = files.reduce((size, file) => size + (file.size || 0), 0);
  const reportBytes = encoder.encode(String(report));
  if (files.length > MAX_ZIP_FILES || total + reportBytes.length > MAX_ZIP_BYTES) {
    throw new ProjectError('Das ZIP-Paket überschreitet 4.000 Dateien oder 24 MiB.', 413);
  }
  if (files.some(file => !isRegular(file) || !isSafePath(file.path) || isPrivatePath(file.path))) {
    throw new ProjectError('Der Commit enthält geschützte Dateien, unsichere Pfade oder Git-Sonderobjekte.', 422);
  }
  const paths = new Set(files.map(file => file.path));
  paths.add(REPORT_PATH);
  if (paths.size !== files.length + 1) throw new ProjectError('Der Pfad des Entwicklungsberichts ist bereits belegt.', 409);
  verifyUniquePaths(paths);
  const blobs = files.length > MAX_ZIP_BLOB_READS
    ? await blobsFromArchive(git, snapshot, files)
    : new Map(await batches(files, async ({ path, sha }) => [path, await git.readBlob(sha)]));
  const entries = files.map(file => ({ path: file.path, mode: file.mode, bytes: blobs.get(file.path) }));
  entries.push({ path: REPORT_PATH, bytes: reportBytes });
  if (entries.reduce((size, file) => size + file.bytes.length, 0) > MAX_ZIP_BYTES) {
    throw new ProjectError('Das ZIP-Paket überschreitet 24 MiB.', 413);
  }
  if (validateBlob) {
    for (const { path, bytes } of entries) await validateBlob({ path, bytes });
  }
  return zipEntries(entries);
}
