const DATABASE = 'hotteai-own-voice:' + new URL('.', import.meta.url).pathname;
const DRAFTS = 'drafts';
const DRAFT = 'reference';
const MAX_BYTES = 20 * 1024 * 1024;
const FILE_TYPES = new Map([
  ['m4a','audio/mp4'], ['mp4','audio/mp4'], ['mp3','audio/mpeg'], ['wav','audio/wav'],
  ['wave','audio/wav'], ['aac','audio/aac'], ['webm','audio/webm'], ['ogg','audio/ogg'],
  ['oga','audio/ogg'], ['flac','audio/flac']
]);

function storageFailure(error) {
  const failure = Error(error?.name === 'QuotaExceededError'
    ? 'Der Browserspeicher für die Stimmprobe ist voll.'
    : 'Der private Browserspeicher für die Stimmprobe ist gerade nicht verfügbar.');
  failure.name = 'VoiceDraftStorageError';
  return failure;
}

async function transaction(mode, action) {
  let database;
  try {
    database = await new Promise((resolve, reject) => {
      const request = globalThis.indexedDB.open(DATABASE, 1);
      let blocked = false;
      request.onupgradeneeded = () => request.result.createObjectStore(DRAFTS);
      request.onblocked = () => {
        blocked = true;
        reject(Error('Die Stimmablage ist in einem anderen Tab geöffnet.'));
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        if (blocked) request.result.close();
        else resolve(request.result);
      };
    });
    return await new Promise((resolve, reject) => {
      const tx = database.transaction(DRAFTS, mode);
      const request = action(tx.objectStore(DRAFTS));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error || request.error);
    });
  } catch (error) {
    throw storageFailure(error);
  } finally {
    database?.close();
  }
}

export async function loadVoiceDraft() {
  const saved = await transaction('readonly', store => store.get(DRAFT));
  if (!saved) return null;
  return {blob:new Blob([saved.bytes], {type:saved.type}), name:saved.name, createdAt:saved.createdAt};
}

export async function storeVoiceDraft({blob, name}) {
  if (!(blob instanceof Blob) || !blob.size || blob.size > MAX_BYTES) {
    throw Error('Wähle eine Stimmprobe mit Inhalt und höchstens 20 MiB.');
  }
  const filename = String(name || 'Stimmprobe.wav').replace(/[\\/\p{C}]/gu, '_').slice(-180);
  const extension = filename.split('.').at(-1).toLowerCase();
  const declared = blob.type.toLowerCase().split(';', 1)[0].trim();
  const type = FILE_TYPES.get(extension) || (/^audio\/[a-z\d.+-]+$/.test(declared) ? declared : '');
  if (!type) throw Error('Wähle eine Audiodatei wie M4A, MP3, WAV, AAC oder WebM.');
  let bytes;
  try { bytes = await blob.arrayBuffer(); }
  catch { throw Error('Die Stimmprobe konnte auf diesem Gerät nicht gelesen werden.'); }
  const createdAt = Date.now();
  const draft = {blob:blob.type === type ? blob : new Blob([blob], {type}), name:filename, createdAt};
  try { await transaction('readwrite', store => store.put({bytes,type,name:filename,createdAt}, DRAFT)); }
  catch (error) { error.draft = draft; throw error; }
  return draft;
}

export async function clearVoiceDraft() {
  await transaction('readwrite', store => store.delete(DRAFT));
}
