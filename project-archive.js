export const PROJECT_ARCHIVE_LIMITS = Object.freeze({
  entries: 20_000,
  bytes: 512 * 1024 * 1024,
  zipBytes: 576 * 1024 * 1024,
  fileBytes: 64 * 1024 * 1024,
  directoryBytes: 64 * 1024 * 1024,
  pathBytes: 1024,
  depth: 64
});

const ZIP_LOCAL = 0x04034b50;
const ZIP_CENTRAL = 0x02014b50;
const ZIP_END = 0x06054b50;
const ZIP_DESCRIPTOR = 0x08074b50;
const ZIP_SIGNATURE = 0x05054b50;
const UTF8_FLAG = 0x0800;
const DESCRIPTOR_FLAG = 0x0008;
const zipEndLength = 22;
const localLength = 30;
const centralLength = 46;
const encoder = new TextEncoder();
const utf8 = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const cp437 = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';
const pathCharacter = /[\\:*?"<>|\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\p{Surrogate}]/u;
const reservedName = /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]|CONIN\$|CONOUT\$)$/iu;

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}

const crcTable = Uint32Array.from({length: 256}, (_, initial) => {
  let value = initial;
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value;
});

function abortIfNeeded(...signals) {
  for (const signal of signals) {
    if (signal?.aborted) throw signal.reason ?? new DOMException('Abgebrochen.', 'AbortError');
  }
}

function view(bytes) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function invalid(reason) {
  return Error('Ungültiges ZIP-Archiv. ' + reason);
}

function checkSize(size, limit, message) {
  if (!Number.isSafeInteger(size) || size < 0 || size > limit) throw Error(message);
}

function checkFileSize(size, path) {
  checkSize(size, PROJECT_ARCHIVE_LIMITS.fileBytes, 'Eine Projektdatei überschreitet 64 MiB: ' + path);
}

function checkTotalBytes(bytes) {
  checkSize(bytes, PROJECT_ARCHIVE_LIMITS.bytes, 'Das Projekt überschreitet 512 MiB.');
}

function checkEntryCount(count) {
  checkSize(count, PROJECT_ARCHIVE_LIMITS.entries, 'Das Projekt enthält mehr als 20.000 Dateien und Ordner.');
}

export function projectPath(path) {
  if (typeof path !== 'string' || path.length === 0 || path.length > PROJECT_ARCHIVE_LIMITS.pathBytes || pathCharacter.test(path)) {
    throw Error('Ungültiger Projektpfad.');
  }
  const parts = path.split('/');
  if (parts.length > PROJECT_ARCHIVE_LIMITS.depth || encoder.encode(path).length > PROJECT_ARCHIVE_LIMITS.pathBytes || parts.some(part =>
    !part || part === '.' || part === '..' || /[. ]$/u.test(part) || encoder.encode(part).length > 255 ||
    reservedName.test(part.split('.')[0].replace(/ +$/u, ''))
  )) {
    throw Error('Ungültiger oder nicht portabler Projektpfad: ' + path);
  }
  return path;
}

function directory(path) {
  return {path, kind: 'directory', size: 0, read: async ({signal} = {}) => {
    abortIfNeeded(signal);
    return new Uint8Array();
  }};
}

function projectTree() {
  const paths = new Map();
  let bytes = 0;

  function addToTree(entry, explicit) {
    const previous = paths.get(entry.path);
    if (previous?.entry.kind === 'directory' && entry.kind === 'directory' && (!previous.explicit || !explicit)) {
      if (explicit) paths.set(entry.path, {entry, explicit});
      return;
    }
    if (previous) throw Error('Doppelter oder widersprüchlicher Projektpfad: ' + entry.path);
    checkEntryCount(paths.size + 1);
    paths.set(entry.path, {entry, explicit});
  }

  return {
    add(entry) {
      const path = projectPath(entry?.path);
      if (entry.kind === 'file') {
        checkFileSize(entry.size, path);
        if (typeof entry.read !== 'function') throw Error('Die Projektdatei kann nicht gelesen werden: ' + path);
        bytes += entry.size;
        checkTotalBytes(bytes);
      } else if (entry.kind !== 'directory' || entry.size !== 0) {
        throw Error('Ungültiger Eintrag im Projekt: ' + path);
      }
      for (let slash = path.indexOf('/'); slash !== -1; slash = path.indexOf('/', slash + 1)) {
        addToTree(directory(path.slice(0, slash)), false);
      }
      addToTree(entry, true);
    },
    entries() { return [...paths.values()].map(({entry}) => entry); }
  };
}

export function projectFolderInput(files) {
  if (!files || files.length === 0) throw Error('Der ausgewählte Ordner enthält keine Dateien. Leere Ordner lassen sich als ZIP importieren.');
  if (typeof files.length === 'number') checkEntryCount(files.length);
  const roots = new Set();
  const picked = [];
  for (const file of files) {
    const relative = file?.webkitRelativePath;
    const slash = typeof relative === 'string' ? relative.indexOf('/') : -1;
    if (slash < 1) throw Error('Der Browser hat keine relativen Ordnerpfade übergeben. Wähle einen gemeinsamen Ordner oder ein ZIP.');
    const root = projectPath(relative.slice(0, slash));
    roots.add(root);
    checkEntryCount(picked.length + 1);
    picked.push({file, root, relative: relative.slice(slash + 1)});
  }
  if (!picked.length) throw Error('Der ausgewählte Ordner enthält keine Dateien.');
  const tree = projectTree();
  const singleRoot = roots.size === 1;
  for (const {file, root, relative} of picked) {
    const path = projectPath(singleRoot ? relative : root + '/' + relative);
    tree.add({path, kind: 'file', size: file.size, read: async ({signal} = {}) => {
      abortIfNeeded(signal);
      const bytes = new Uint8Array(await file.arrayBuffer());
      abortIfNeeded(signal);
      if (bytes.length !== file.size) throw Error('Die Projektdatei wurde beim Lesen verändert: ' + path);
      return bytes;
    }});
  }
  return {name: singleRoot ? roots.values().next().value : 'Importiertes Projekt', entries: tree.entries()};
}

async function bytesAt(blob, offset, length, ...signals) {
  abortIfNeeded(...signals);
  const bytes = new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer());
  abortIfNeeded(...signals);
  if (bytes.length !== length) throw invalid('Eine ZIP-Struktur wurde abgeschnitten.');
  return bytes;
}

async function centralDirectory(blob, signal) {
  if (blob.size < zipEndLength) throw invalid('Der ZIP-Abschluss fehlt.');
  const tailOffset = Math.max(0, blob.size - zipEndLength - 0xffff);
  const tail = await bytesAt(blob, tailOffset, blob.size - tailOffset, signal);
  const data = view(tail);
  for (let end = tail.length - zipEndLength; end >= 0; end--) {
    if (data.getUint32(end, true) !== ZIP_END || end + zipEndLength + data.getUint16(end + 20, true) !== tail.length) continue;
    const count = data.getUint16(end + 10, true);
    const size = data.getUint32(end + 12, true);
    const offset = data.getUint32(end + 16, true);
    if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) throw Error('ZIP64 wird nicht unterstützt.');
    if (data.getUint16(end + 4, true) || data.getUint16(end + 6, true) || data.getUint16(end + 8, true) !== count) {
      throw Error('ZIP-Archive aus mehreren Teilen werden nicht unterstützt.');
    }
    checkEntryCount(count);
    checkSize(size, PROJECT_ARCHIVE_LIMITS.directoryBytes, 'Das ZIP-Verzeichnis überschreitet 64 MiB.');
    if (offset + size !== tailOffset + end || count * centralLength > size) throw invalid('Das Dateiverzeichnis passt nicht zum ZIP-Abschluss.');
    return {count, offset, bytes: await bytesAt(blob, offset, size, signal)};
  }
  throw invalid('Der ZIP-Abschluss fehlt.');
}

function zipType(mode) {
  const type = mode & 0xf000;
  if (type !== 0 && type !== 0x4000 && type !== 0x8000) {
    throw Error('Symbolische Links und andere Sonderdateien werden im ZIP nicht unterstützt.');
  }
  return type;
}

function extraFields(extra, rawName) {
  const data = view(extra);
  let offset = 0;
  let unicodeName;
  while (offset < extra.length) {
    if (offset + 4 > extra.length) throw invalid('Ein ZIP-Zusatzfeld ist unvollständig.');
    const type = data.getUint16(offset, true);
    const size = data.getUint16(offset + 2, true);
    const start = offset + 4;
    offset = start + size;
    if (offset > extra.length) throw invalid('Ein ZIP-Zusatzfeld ist abgeschnitten.');
    if (type === 0x0001) throw Error('ZIP64 wird nicht unterstützt.');
    if ((type === 0x000d && size > 12) || (type === 0x756e && size > 14)) {
      throw Error('Unix-Verweise und Sonderdateien werden im ZIP nicht unterstützt.');
    }
    if (type === 0x756e && size >= 6) zipType(data.getUint16(start + 4, true));
    if (type === 0x7075 && size >= 5 && extra[start] === 1 && data.getUint32(start + 1, true) === crc32(rawName)) {
      const candidate = decodeUtf8(extra.subarray(start + 5, offset));
      if (unicodeName !== undefined && unicodeName !== candidate) throw invalid('Mehrdeutiger Unicode-Dateiname.');
      unicodeName = candidate;
    }
  }
  return unicodeName;
}

function decodeUtf8(bytes) {
  try { return utf8.decode(bytes); }
  catch { throw invalid('Ein Dateiname enthält ungültiges UTF-8.'); }
}

function zipPath(name) {
  if (name === './') return null;
  const path = name.startsWith('./') ? name.slice(2) : name;
  return projectPath(path.endsWith('/') ? path.slice(0, -1) : path);
}

function zipName(rawName, flags, unicodeName) {
  if (flags & UTF8_FLAG) {
    const name = decodeUtf8(rawName);
    if (unicodeName !== undefined && unicodeName !== name) throw invalid('Mehrdeutiger Unicode-Dateiname.');
    return name;
  }
  const legacy = Array.from(rawName, byte => byte < 128 ? String.fromCharCode(byte) : cp437[byte - 128]).join('');
  zipPath(legacy);
  return unicodeName ?? legacy;
}

function readCentralEntries({count, offset, bytes}) {
  const data = view(bytes);
  const records = [];
  let cursor = 0;
  for (let index = 0; index < count; index++) {
    if (cursor + centralLength > bytes.length || data.getUint32(cursor, true) !== ZIP_CENTRAL) throw invalid('Ein Verzeichniseintrag fehlt.');
    const flags = data.getUint16(cursor + 8, true);
    const method = data.getUint16(cursor + 10, true);
    const crc = data.getUint32(cursor + 16, true);
    const packed = data.getUint32(cursor + 20, true);
    const size = data.getUint32(cursor + 24, true);
    const nameLength = data.getUint16(cursor + 28, true);
    const extraLength = data.getUint16(cursor + 30, true);
    const commentLength = data.getUint16(cursor + 32, true);
    const disk = data.getUint16(cursor + 34, true);
    const attributes = data.getUint32(cursor + 38, true);
    const local = data.getUint32(cursor + 42, true);
    const nameOffset = cursor + centralLength;
    const extraOffset = nameOffset + nameLength;
    cursor = extraOffset + extraLength + commentLength;
    if (!nameLength || cursor > bytes.length) throw invalid('Ein Verzeichniseintrag ist unvollständig.');
    if (packed === 0xffffffff || size === 0xffffffff || local === 0xffffffff) throw Error('ZIP64 wird nicht unterstützt.');
    if (disk) throw Error('ZIP-Archive aus mehreren Teilen werden nicht unterstützt.');
    if (flags & 0x2041) throw Error('Verschlüsselte ZIP-Dateien werden nicht unterstützt.');
    if (method !== 0 && method !== 8) throw Error('Das ZIP verwendet eine nicht unterstützte Komprimierung.');
    if (flags & ~(UTF8_FLAG | DESCRIPTOR_FLAG | (method === 8 ? 6 : 0))) throw invalid('Der ZIP-Eintrag hat nicht unterstützte Optionen.');
    const rawName = bytes.slice(nameOffset, extraOffset);
    const unicodeName = extraFields(bytes.subarray(extraOffset, extraOffset + extraLength), rawName);
    const name = zipName(rawName, flags, unicodeName);
    const wantsDirectory = name.endsWith('/');
    const type = zipType(attributes >>> 16);
    if (attributes & 0x408) throw Error('Das ZIP enthält besondere Windows-Dateieinträge.');
    const isDirectory = wantsDirectory || type === 0x4000 || Boolean(attributes & 0x10);
    const kind = isDirectory ? 'directory' : 'file';
    const path = zipPath(name);
    const mode = kind === 'file' ? ((attributes >>> 16) & 0o111 ? 0o100755 : 0o100644) : undefined;
    checkFileSize(size, path ?? './');
    if ((kind === 'directory' && (size !== 0 || crc !== 0 || type === 0x8000)) || (method === 0 && packed !== size)) {
      throw invalid('Dateityp und ZIP-Größe passen nicht zusammen: ' + path);
    }
    records.push({local, flags, method, crc, packed, size, rawName, path, kind, mode});
  }
  if (cursor !== bytes.length && (cursor + 6 > bytes.length || data.getUint32(cursor, true) !== ZIP_SIGNATURE ||
      cursor + 6 + data.getUint16(cursor + 4, true) !== bytes.length)) throw invalid('Das ZIP-Verzeichnis enthält unerwartete Daten.');
  const ordered = [...records].sort((a, b) => a.local - b.local);
  for (const [index, record] of ordered.entries()) {
    record.limit = ordered[index + 1]?.local ?? offset;
    const minimum = localLength + record.rawName.length + record.packed + ((record.flags & DESCRIPTOR_FLAG) ? 12 : 0);
    if (record.local + minimum > record.limit) throw invalid('ZIP-Dateieinträge überschneiden sich.');
  }
  return records;
}

async function checkDescriptor(blob, record, offset, signals) {
  const length = Math.min(16, record.limit - offset);
  if (length < 12) throw invalid('Ein ZIP-Datendeskriptor fehlt.');
  const descriptor = view(await bytesAt(blob, offset, length, ...signals));
  const matches = start => descriptor.getUint32(start, true) === record.crc &&
    descriptor.getUint32(start + 4, true) === record.packed && descriptor.getUint32(start + 8, true) === record.size;
  if (!matches(0) && !(length === 16 && descriptor.getUint32(0, true) === ZIP_DESCRIPTOR && matches(4))) {
    throw invalid('Ein ZIP-Datendeskriptor passt nicht zum Dateiverzeichnis.');
  }
}

async function localData(blob, record, signals) {
  const local = view(await bytesAt(blob, record.local, localLength, ...signals));
  if (local.getUint32(0, true) !== ZIP_LOCAL || local.getUint16(6, true) !== record.flags || local.getUint16(8, true) !== record.method) {
    throw invalid('Ein lokaler ZIP-Eintrag passt nicht zum Verzeichnis: ' + record.path);
  }
  const descriptor = Boolean(record.flags & DESCRIPTOR_FLAG);
  const fields = [[14, record.crc], [18, record.packed], [22, record.size]];
  if (fields.some(([position, expected]) => local.getUint32(position, true) !== expected && !(descriptor && local.getUint32(position, true) === 0))) {
    throw invalid('Ein lokaler ZIP-Eintrag hat andere Prüfdaten als im Verzeichnis: ' + record.path);
  }
  const nameLength = local.getUint16(26, true);
  const extraLength = local.getUint16(28, true);
  const start = record.local + localLength + nameLength + extraLength;
  const end = start + record.packed;
  if (end > record.limit || nameLength !== record.rawName.length) throw invalid('Ein ZIP-Dateieintrag ist zu groß oder hat einen anderen Namen.');
  const metadata = await bytesAt(blob, record.local + localLength, nameLength + extraLength, ...signals);
  if (record.rawName.some((byte, index) => byte !== metadata[index])) throw invalid('Ein ZIP-Dateiname stimmt nicht mit dem Verzeichnis überein.');
  const unicodeName = extraFields(metadata.subarray(nameLength), record.rawName);
  if (unicodeName !== undefined && zipPath(unicodeName) !== record.path) {
    throw invalid('Ein Unicode-ZIP-Dateiname stimmt nicht mit dem Verzeichnis überein.');
  }
  if (descriptor) await checkDescriptor(blob, record, end, signals);
  return blob.slice(start, end);
}

async function inflate(part, expected, signals) {
  let decompressor;
  try { decompressor = new DecompressionStream('deflate-raw'); }
  catch { throw Error('Dieser Browser kann keine komprimierten ZIP-Dateien lesen. Verwende ein unkomprimiertes ZIP oder einen aktuellen Browser.'); }
  const bytes = new Uint8Array(expected);
  const reader = part.stream().pipeThrough(decompressor).getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  for (const signal of signals) signal?.addEventListener('abort', cancel, {once: true});
  let written = 0;
  try {
    for (;;) {
      abortIfNeeded(...signals);
      const {done, value} = await reader.read();
      if (done) break;
      if (written + value.length > expected) throw invalid('Eine entpackte ZIP-Datei ist größer als angegeben.');
      bytes.set(value, written);
      written += value.length;
    }
    abortIfNeeded(...signals);
    if (written !== expected) throw invalid('Eine entpackte ZIP-Datei ist zu kurz.');
    return bytes;
  } finally {
    for (const signal of signals) signal?.removeEventListener('abort', cancel);
    await reader.cancel().catch(() => {});
  }
}

async function readRecord(blob, record, ...signals) {
  const part = await localData(blob, record, signals);
  const bytes = record.method === 0 ? new Uint8Array(await part.arrayBuffer()) : await inflate(part, record.size, signals);
  abortIfNeeded(...signals);
  if (bytes.length !== record.size || crc32(bytes) !== record.crc) throw invalid('Die ZIP-Prüfsumme stimmt nicht: ' + record.path);
  return bytes;
}

export async function openProjectArchive(blob, {signal} = {}) {
  if (!blob || typeof blob.slice !== 'function') throw Error('Wähle eine ZIP-Datei.');
  checkSize(blob.size, PROJECT_ARCHIVE_LIMITS.zipBytes, 'Die ZIP-Datei überschreitet 576 MiB.');
  const central = await centralDirectory(blob, signal);
  const records = readCentralEntries(central);
  const tree = projectTree();
  let rootSeen = false;
  for (const record of records) {
    const {path, kind, size, mode} = record;
    if (path === null) {
      if (rootSeen) throw invalid('Der ZIP-Wurzeleintrag ist doppelt vorhanden.');
      rootSeen = true;
      continue;
    }
    tree.add({path, kind, size, ...(mode !== undefined && {mode}), read: ({signal: readSignal} = {}) => readRecord(blob, record, signal, readSignal)});
  }
  // An empty directory still has a local ZIP header and may contain a deflate stream.
  for (const record of records) {
    if (record.kind === 'directory') await readRecord(blob, record, signal);
  }
  const name = typeof blob.name === 'string' ? blob.name.replace(/\.zip$/iu, '').trim() : '';
  return {name: name || 'Importiertes Projekt', entries: tree.entries()};
}

function zipHeader(entry, name, crc, offset, central) {
  const length = central ? centralLength : localLength;
  const bytes = new Uint8Array(length + name.length);
  const data = view(bytes);
  const version = central ? 6 : 4;
  data.setUint32(0, central ? ZIP_CENTRAL : ZIP_LOCAL, true);
  if (central) data.setUint16(4, 0x0314, true);
  data.setUint16(version, 20, true);
  data.setUint16(version + 2, UTF8_FLAG, true);
  data.setUint16(version + 8, 0x0021, true);
  data.setUint32(version + 10, crc, true);
  data.setUint32(version + 14, entry.size, true);
  data.setUint32(version + 18, entry.size, true);
  data.setUint16(version + 22, name.length, true);
  if (central) {
    const attributes = entry.kind === 'directory' ? 0x41ed0010 : entry.mode === 0o100755 ? 0x81ed0000 : 0x81a40000;
    data.setUint32(38, attributes, true);
    data.setUint32(42, offset, true);
  }
  bytes.set(name, length);
  return bytes;
}

export async function createProjectArchive(entries, {signal, onProgress} = {}) {
  abortIfNeeded(signal);
  const tree = projectTree();
  for (const entry of entries) tree.add(entry);
  const records = tree.entries().map(entry => ({
    entry, name: encoder.encode(entry.path + (entry.kind === 'directory' ? '/' : ''))
  }));
  const archiveSize = records.reduce((sum, {entry, name}) => sum + localLength + centralLength + 2 * name.length + entry.size, zipEndLength);
  checkSize(archiveSize, PROJECT_ARCHIVE_LIMITS.zipBytes, 'Das ZIP für dieses Projekt überschreitet 576 MiB.');
  const files = [];
  const central = [];
  let offset = 0;
  let centralSize = 0;
  onProgress?.({completed: 0, total: records.length, path: null});
  for (const [index, {entry, name}] of records.entries()) {
    abortIfNeeded(signal);
    const bytes = entry.kind === 'directory' ? new Uint8Array() : await entry.read({signal});
    abortIfNeeded(signal);
    if (!(bytes instanceof Uint8Array) || bytes.length !== entry.size) throw Error('Dateigröße stimmt beim ZIP-Export nicht: ' + entry.path);
    const crc = crc32(bytes);
    const header = zipHeader(entry, name, crc, offset, false);
    const listing = zipHeader(entry, name, crc, offset, true);
    files.push(header);
    if (bytes.length) files.push(new Blob([bytes]));
    central.push(listing);
    offset += header.length + bytes.length;
    centralSize += listing.length;
    onProgress?.({completed: index + 1, total: records.length, path: entry.path});
  }
  abortIfNeeded(signal);
  const end = new Uint8Array(zipEndLength);
  const data = view(end);
  data.setUint32(0, ZIP_END, true);
  data.setUint16(8, records.length, true);
  data.setUint16(10, records.length, true);
  data.setUint32(12, centralSize, true);
  data.setUint32(16, offset, true);
  return new Blob([...files, ...central, end], {type: 'application/zip'});
}
