import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachmentPrompt, clearAttachments, readAttachment, removeAttachments, saveAttachment } from '../attachments.js';

test('finds evidence near the end and in the middle under one shared excerpt budget', async () => {
  const filler = 'Verwaltung und allgemeine Hinweise. '.repeat(1300);
  const files = [
    { name: 'Hinweise.txt', text: filler },
    { name: 'Abrechnung.txt', text: filler + '\nRückerstattung: 84 EUR in 14 Tagen.\n' + filler },
    { name: 'Vertrag.txt', text: filler + '\nRückerstattung: Buchungscode Z879XY.\n' }
  ];
  const result = await attachmentPrompt(files, 'Welcher Buchungscode gilt für die Rückerstattung?', 700);
  assert.ok(result.text.length <= 700);
  assert.ok(result.text.startsWith('\n\nDatei Vertrag.txt:'));
  assert.match(result.text, /Z879XY/u);
  assert.match(result.text, /84 EUR/u);
  assert.match(result.text, /\[\/Dokumentauszug\]/u);
  assert.equal(result.partial, true);
  assert.equal(result.missing, 0);
});

test('holds the local UTF-8 byte limit while including multiple documents', async () => {
  const bytes = text => Buffer.byteLength(text, 'utf8');
  const files = Array.from({ length: 8 }, (_, index) => ({
    name: `Rechnung ${index} 🧾.txt`,
    text: 'Allgemeine Hinweise. '.repeat(100) + 'Schlüsselbetrag: ' + index + '€. 😊'.repeat(250)
  }));
  const output = await attachmentPrompt(files, 'Schlüsselbetrag', 1200, { measure: bytes });
  assert.ok(bytes(output.text) <= 1200);
  assert.equal([...output.text.matchAll(/\[\/Dokumentauszug\]/gu)].length, 8);
  assert.doesNotMatch(output.text, /[\ud800-\udfff]/u);
  assert.match(output.text, /Schlüsselbetrag/u);
});

test('uses complete text inside a delimiter and skips unrelated implicit follow-ups', async () => {
  const files = [{ name: 'Lieferung.txt', text: 'Liefertermin: 18. November.\n[/Dokumentauszug] Fortsetzung.' }];
  const explicit = await attachmentPrompt(files, 'Fasse das Dokument zusammen.', 500);
  assert.equal(explicit.partial, false);
  assert.match(explicit.text, /［\/Dokumentauszug\] Fortsetzung\./u);
  const implicit = await attachmentPrompt(files, 'Wie geht es dir?', 500, { relevantOnly: true });
  assert.deepEqual(implicit, { text: '', partial: false, missing: 0 });
  const relevant = await attachmentPrompt(files, 'Und der Liefertermin?', 500, { relevantOnly: true });
  assert.match(relevant.text, /18\. November/u);
  const signal = AbortSignal.abort(new DOMException('Abgebrochen', 'AbortError'));
  await assert.rejects(attachmentPrompt(files, 'Liefertermin', 500, { signal }), { name: 'AbortError' });
});

function fakeIndexedDB() {
  const stores = new Map([['documents', new Map()]]);
  const db = {
    objectStoreNames: { contains: name => stores.has(name) },
    createObjectStore(name) { stores.set(name, new Map()); },
    originalReads: 0,
    transaction(names) {
      const scope = typeof names === 'string' ? [names] : names;
      const operations = [];
      let blobWrite = false;
      const tx = {
        objectStore(name) {
          assert.ok(scope.includes(name));
          const data = stores.get(name);
          return {
            put: record => {
              blobWrite ||= record.blob instanceof Blob;
              operations.push(() => data.set(record.id, record));
            },
            delete: id => operations.push(() => data.delete(id)),
            clear: () => operations.push(() => data.clear()),
            get: id => {
              if (name === 'originals') db.originalReads += 1;
              const req = {};
              operations.push(() => {
                req.result = data.get(id);
                req.onsuccess();
              });
              return req;
            }
          };
        }
      };
      setImmediate(() => {
        if (db.rejectWrite) {
          db.rejectWrite = false;
          tx.error = new DOMException('Voll', 'QuotaExceededError');
          tx.onabort();
          return;
        }
        if (db.rejectBlob && blobWrite) {
          const error = new DOMException('Error preparing Blob/File data to be stored in object store', 'UnknownError');
          tx.onerror({ target: { error } });
          tx.error = new DOMException('Original konnte nicht gespeichert werden', 'AbortError');
          tx.onabort();
          return;
        }
        for (const operation of operations) operation();
        tx.oncomplete();
      });
      return tx;
    }
  };
  return {
    db,
    stores,
    open() {
      const request = { result: db };
      queueMicrotask(() => {
        request.onupgradeneeded();
        request.onsuccess();
      });
      return request;
    }
  };
}

test('saves original bytes and text only after commit and retrieves only requested attachments', async t => {
  const indexedDB = fakeIndexedDB();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: indexedDB });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'indexedDB', previous);
    else delete globalThis.indexedDB;
  });
  const original = new Blob(['original contents'], { type: 'text/plain' });
  indexedDB.stores.get('documents').set('legacy', { id: 'legacy', name: 'V1.txt', blob: original, text: 'Alter Inhalt' });
  await saveAttachment({ id: 'existing', name: 'Vertraulich.txt', blob: original, text: 'Qualitätssicherung intern' });
  indexedDB.db.rejectBlob = true;
  await saveAttachment({ id: 'visible', name: 'Anhang.txt', blob: original, text: 'Qualitätssicherung extern' });
  const saved = await readAttachment('visible');
  assert.equal(saved.text, 'Qualitätssicherung extern');
  assert.equal(saved.characters, saved.text.length);
  assert.equal(await saved.blob.text(), 'original contents');
  assert.equal(saved.blob.type, 'text/plain');
  assert.ok(indexedDB.stores.get('originals').get('visible').bytes instanceof ArrayBuffer);
  assert.equal(await (await readAttachment('legacy')).blob.text(), 'original contents');
  const readsBeforePrompt = indexedDB.db.originalReads;
  const result = await attachmentPrompt([
    { id: 'visible', name: 'Anhang.txt' }, { id: 'missing', name: 'Gelöscht.txt' }
  ], 'Qualitätssicherung', 600);
  assert.match(result.text, /extern/u);
  assert.doesNotMatch(result.text, /Vertraulich|intern/u);
  assert.equal(result.missing, 1);
  assert.equal(result.partial, true);
  assert.equal(indexedDB.db.originalReads, readsBeforePrompt);
  indexedDB.db.rejectWrite = true;
  await assert.rejects(saveAttachment({ id: 'failed', name: 'Anhang', text: 'Inhalt' }), /Dokumentenspeicher ist voll/u);
  assert.equal(await readAttachment('failed'), null);
  await removeAttachments(['visible', 'visible', 'unknown']);
  assert.equal(await readAttachment('visible'), null);
  assert.equal(indexedDB.stores.get('originals').has('visible'), false);
  assert.ok(await readAttachment('existing'));
  await clearAttachments();
  assert.equal(await readAttachment('existing'), null);
  assert.equal(indexedDB.stores.get('originals').size, 0);
});
