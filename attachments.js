export const MAX_ATTACHMENTS = 20;
export const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024;
export const MAX_DOCUMENT_TEXT = 4_000_000;

const DATABASE = 'hotteai-attachments-v1';
const STORE = 'documents';
const ORIGINALS = 'originals';
const STORES = [STORE, ORIGINALS];
let connection;
let storeAsBuffer = false;

function storageError(error) {
  if (error?.name === 'QuotaExceededError') return new Error('Der lokale Dokumentenspeicher ist voll.', { cause: error });
  return new Error('Der lokale Dokumentenspeicher ist nicht verfügbar.', { cause: error });
}

function openDatabase() {
  if (!connection) {
    connection = new Promise((resolve, reject) => {
      const request = globalThis.indexedDB.open(DATABASE, 2);
      let blocked = false;
      request.onupgradeneeded = () => {
        const db = request.result;
        for (const name of STORES) {
          if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'id' });
        }
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => {
        blocked = true;
        reject(new Error('Die Dokumentendatenbank ist in einem weiteren Tab geöffnet.'));
      };
      request.onsuccess = () => {
        const db = request.result;
        if (blocked) {
          db.close();
          return;
        }
        db.onversionchange = () => {
          connection = undefined;
          db.close();
        };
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

async function transaction(stores, mode, action) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    let tx;
    try {
      tx = db.transaction(stores, mode);
      let result;
      let requestError;
      tx.oncomplete = () => resolve(result);
      tx.onerror = event => { requestError ||= event.target?.error; };
      tx.onabort = () => reject(storageError(requestError || tx.error));
      action(tx, value => { result = value; });
    } catch (error) {
      try { tx?.abort(); } catch { /* The transaction may already have aborted. */ }
      reject(storageError(error));
    }
  });
}

function validId(id) {
  return typeof id === 'string' && id.length > 0 && id.length <= 160;
}

export async function saveAttachment({ id, name, blob = null, text }) {
  if (!validId(id)) throw new Error('Ungültige Dokument-ID.');
  if (blob !== null && (!(blob instanceof Blob) || blob.size > MAX_DOCUMENT_BYTES)) {
    throw new Error('Datei ist größer als 20 MiB oder ungültig.');
  }
  if (typeof text !== 'string' || text.length > MAX_DOCUMENT_TEXT) {
    throw new Error('Dokumenttext überschreitet 4 Millionen Zeichen oder ist ungültig.');
  }
  const record = {
    id, name: String(name || 'Datei').slice(0, 250), text,
    size: blob?.size ?? 0, characters: text.length
  };
  const write = original => transaction(STORES, 'readwrite', tx => {
    tx.objectStore(STORE).put(record);
    const originals = tx.objectStore(ORIGINALS);
    if (original) originals.put(original);
    else originals.delete(id);
  });
  if (!blob) {
    await write(null);
  } else {
    if (!storeAsBuffer) {
      try {
        await write({ id, blob });
        return { ...record, blob };
      } catch (error) {
        // Safari can reject Blob or File cloning in a temporary browser session.
        if (!['UnknownError', 'DataCloneError'].includes(error.cause?.name)) throw error;
      }
    }
    const bytes = await blob.arrayBuffer();
    await write({ id, bytes, type: blob.type });
    storeAsBuffer = true;
  }
  return { ...record, blob };
}

export async function readAttachment(id, { includeOriginal = true } = {}) {
  if (!validId(id)) return null;
  const { record, original } = await transaction(includeOriginal ? STORES : STORE, 'readonly', (tx, result) => {
    const loaded = {};
    for (const [name, field] of [[STORE, 'record'], [ORIGINALS, 'original']]) {
      if (name === ORIGINALS && !includeOriginal) continue;
      const request = tx.objectStore(name).get(id);
      request.onsuccess = () => { loaded[field] = request.result; };
    }
    result(loaded);
  });
  if (!record) return null;
  const blob = includeOriginal ? original?.blob || (original?.bytes
    ? new Blob([original.bytes], { type: original.type })
    : record.blob ?? null) : null;
  return { ...record, blob };
}

export async function removeAttachments(ids) {
  const keys = [...new Set(ids)].filter(validId);
  if (keys.length === 0) return;
  await transaction(STORES, 'readwrite', tx => {
    for (const name of STORES) {
      const store = tx.objectStore(name);
      for (const id of keys) store.delete(id);
    }
  });
}

export async function clearAttachments() {
  await transaction(STORES, 'readwrite', tx => {
    for (const name of STORES) tx.objectStore(name).clear();
  });
}

const STOP_WORDS = new Set((
  'aber alle als also an and auf aus bei bis bitte das dass dein deine dem den der des die diese ' +
  'doch document dokument dokumente du ein eine einer eines er es falls file files for frage from ' +
  'fur fasse gebe gib hat have hier ihr ihre im in info information ist kann kurz lese lies man mir ' +
  'mit nach noch of oder sag schreibe sehr sei sich sie sind so soll steht text the this uber um und ' +
  'uns unter vom von vor war was welche welcher welches wenn wer werde wie wird wo with zeigen zeig ' +
  'zum zur zusammen zusammenfassen zusammenfassung datei dateien beigefugt beigefugte beigefugten ' +
  'angehangt angehangte angehangten anhange anhang summarize summary tell are you geht dir'
).split(' '));
const CHUNK_LENGTH = 850;
const CHUNK_OVERLAP = 80;
const SEPARATOR = '\n[…]\n';
const FOOTER = '\n[/Dokumentauszug]';
const ENCODER = new TextEncoder();
const DECODER = new TextDecoder('utf-8', { ignoreBOM: true });

function folded(text) {
  return text.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replaceAll('ß', 'ss');
}

function queryTerms(question) {
  const words = folded(String(question ?? '').slice(0, 6000)).match(/[\p{L}\p{N}]+/gu) || [];
  return [...new Set(words.filter(word => word.length >= 2 && !STOP_WORDS.has(word)))]
    .sort((a, b) => b.length - a.length)
    .slice(0, 16);
}

function termIndex(text, term) {
  if (term.length >= 5) return text.indexOf(term);
  const word = /[\p{L}\p{N}]/u;
  for (let match = text.indexOf(term); match >= 0; match = text.indexOf(term, match + term.length)) {
    if (!word.test(text[match - 1] || '') && !word.test(text[match + term.length] || '')) return match;
  }
  return -1;
}

function relevance(text, terms) {
  const normalized = folded(text);
  let score = 0;
  let pivot = 0;
  let best = 0;
  for (const term of terms) {
    const alternate = term.length >= 7 ? term.replace(/(?:ern|en|er|es|e)$/u, '') : term;
    const index = termIndex(normalized, term);
    const match = index >= 0 || alternate === term ? index : termIndex(normalized, alternate);
    if (match < 0) continue;
    const weight = Math.min(10, term.length) + (/\d/u.test(term) ? 3 : 0);
    score += index >= 0 ? weight : weight * 0.6;
    if (weight > best) {
      best = weight;
      pivot = Math.round(match * text.length / normalized.length);
    }
  }
  return { score, pivot };
}

function safeRange(text, start, end) {
  if (start > 0 && /[\udc00-\udfff]/u.test(text[start])) start += 1;
  if (end < text.length && /[\ud800-\udbff]/u.test(text[end - 1])) end -= 1;
  return text.slice(start, end);
}

function sampledChunks(text, limit) {
  const right = Math.max(0, text.length - CHUNK_LENGTH);
  return [...new Set([0, right, ...Array.from({ length: limit }, (_, index) =>
    Math.round(right * (index + 1) / (limit + 1)))])]
    .map(start => ({
      start, text: safeRange(text, start, Math.min(text.length, start + CHUNK_LENGTH)), pivot: 0, score: 0
    }));
}

function checkAbort(signal) {
  if (signal?.aborted) throw signal.reason ?? new DOMException('Abgebrochen', 'AbortError');
}

function retrieveChunks(text, terms, limit, signal) {
  const matches = [];
  if (terms.length) {
    let start = 0;
    while (start < text.length) {
      checkAbort(signal);
      const boundary = Math.min(text.length, start + CHUNK_LENGTH);
      const paragraph = text.lastIndexOf('\n', boundary);
      const end = boundary < text.length && paragraph > start + CHUNK_LENGTH / 2 ? paragraph + 1 : boundary;
      const section = safeRange(text, start, end);
      const match = relevance(section, terms);
      if (match.score > 0 && (matches.length < limit || match.score > matches.at(-1).score)) {
        const overlap = matches.findIndex(chunk => Math.abs(chunk.start + chunk.pivot - start - match.pivot) < CHUNK_OVERLAP);
        if (overlap < 0 || matches[overlap].score < match.score) {
          if (overlap >= 0) matches.splice(overlap, 1);
          matches.push({ start, text: section, ...match });
          matches.sort((a, b) => b.score - a.score || a.start - b.start);
          if (matches.length > limit) matches.pop();
        }
      }
      if (end >= text.length) break;
      start = end - CHUNK_OVERLAP;
    }
  }
  const samples = sampledChunks(text, Math.min(limit - 2, 5))
    .filter(sample => !matches.some(match => Math.abs(sample.start - match.start) < CHUNK_LENGTH / 2));
  return [...matches, ...samples];
}

function documentName(name) {
  return safeRange(String(name || 'Datei').replace(/[\p{C}\[\]]/gu, ' ').trim() || 'Datei', 0, 80);
}

function excerptText(text) {
  return text.replace(/\[\/?Dokumentauszug(?:[:\]])/giu, prefix => '［' + prefix.slice(1));
}

function makeDocument(text, name, terms, budget, includeMore, index, measure, signal) {
  const title = documentName(name);
  const chunkLimit = Math.min(includeMore ? 14 : 9, Math.max(3, Math.ceil(budget / CHUNK_LENGTH) + 2));
  const result = retrieveChunks(text, terms, chunkLimit, signal);
  // Detach small substrings from large backing strings before loading the next document.
  const chunks = result.map(chunk => ({ ...chunk, text: DECODER.decode(ENCODER.encode(excerptText(chunk.text))) }));
  const whole = text.length <= Math.min(budget, 12_000) ? excerptText(text) : null;
  return {
    index, chunks, whole,
    size: whole === null ? budget : measure(whole),
    score: (chunks[0]?.score || 0) + relevance(title, terms).score * 2,
    header: '\n\nDatei ' + title + ':\n[Dokumentauszug]\n',
    allocation: 0
  };
}

function allocate(documents, budget, measure) {
  const selected = [];
  let remaining = budget;
  for (const document of [...documents].sort((a, b) => b.score - a.score || a.index - b.index)) {
    const overhead = measure(document.header) + measure(FOOTER);
    const minimum = Math.min(document.size, 45);
    if (overhead + minimum > remaining && (selected.length || remaining <= overhead)) continue;
    document.allocation = Math.min(minimum, remaining - overhead);
    remaining -= overhead + document.allocation;
    selected.push(document);
  }
  let unsaturated = selected.filter(document => document.allocation < document.size);
  while (remaining > 0 && unsaturated.length) {
    const share = Math.max(1, Math.floor(remaining / unsaturated.length));
    for (const document of unsaturated) {
      const add = Math.min(share, document.size - document.allocation, remaining);
      document.allocation += add;
      remaining -= add;
    }
    unsaturated = unsaturated.filter(document => document.allocation < document.size);
  }
  return selected;
}

function fit(text, budget, measure, fromEnd = false) {
  if (measure(text) <= budget) return text;
  const section = length => fromEnd ? safeRange(text, text.length - length, text.length) : safeRange(text, 0, length);
  let lower = 0;
  let upper = text.length;
  while (lower + 1 < upper) {
    const middle = Math.floor((lower + upper) / 2);
    if (measure(section(middle)) <= budget) lower = middle;
    else upper = middle;
  }
  return section(lower);
}

function describe(document, measure) {
  const { allocation, whole, chunks, size } = document;
  if (whole !== null && size <= allocation) return { text: whole, partial: false };
  const snippets = [];
  const separator = measure(SEPARATOR);
  let available = allocation;
  for (const chunk of chunks) {
    const reserved = snippets.length ? separator : 0;
    if (reserved && available < reserved + 36) break;
    const left = fit(safeRange(chunk.text, 0, chunk.pivot), Math.floor((available - reserved) / 3), measure, true);
    const start = chunk.pivot - left.length;
    const fragment = fit(safeRange(chunk.text, start, chunk.text.length), available - reserved, measure).trim();
    if (!fragment) continue;
    snippets.push({ start: chunk.start + start, text: fragment });
    available -= measure(fragment) + reserved;
    if (available === 0) break;
  }
  snippets.sort((a, b) => a.start - b.start);
  return { text: snippets.map(snippet => snippet.text).join(SEPARATOR), partial: true };
}

export async function attachmentPrompt(files, question, budget, {
  includeMore = false, relevantOnly = false, signal, measure = value => value.length
} = {}) {
  checkAbort(signal);
  const limit = Number.isFinite(budget) ? Math.max(0, Math.floor(budget)) : 0;
  if (!files.length || !limit) return { text: '', partial: Boolean(files.length), missing: 0 };
  const terms = queryTerms(question);
  if (relevantOnly && !terms.length) return { text: '', partial: false, missing: 0 };
  const documents = [];
  let missing = 0;
  for (const [index, file] of files.slice(0, MAX_ATTACHMENTS).entries()) {
    let source = file;
    if (file.id) {
      try {
        source = await readAttachment(file.id, { includeOriginal: false });
      } catch {
        source = null;
      }
    }
    checkAbort(signal);
    if (typeof source?.text !== 'string' || !/\S/u.test(source.text)) {
      missing += 1;
      continue;
    }
    const document = makeDocument(source.text, source.name || file.name, terms, limit, includeMore, index, measure, signal);
    if (!relevantOnly || document.score >= 4) documents.push(document);
  }
  const output = allocate(documents, limit, measure);
  let partial = output.length < documents.length || files.length > MAX_ATTACHMENTS || missing > 0;
  const parts = output.map(document => {
    const excerpt = describe(document, measure);
    partial ||= excerpt.partial;
    return document.header + excerpt.text + FOOTER;
  });
  let text = parts.join('');
  while (parts.length && measure(text) > limit) {
    partial = true;
    parts.pop();
    text = parts.join('');
  }
  return { text, partial, missing };
}
