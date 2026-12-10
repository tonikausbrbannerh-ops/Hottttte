import assert from 'node:assert/strict';
import {test} from 'node:test';
import {MAX_DOCUMENT_BYTES, MAX_DOCUMENT_TEXT} from '../attachments.js';
import {crc32, readDocument} from '../document-readers.js';

test('Text documents are retained through their last sentence', async () => {
  const contents = 'Eine Übungszeile mit ä, ü und ß.\n'.repeat(650) + 'Wert aus dem letzten Abschnitt: 4738.';
  const file = new File([contents], 'notizen.txt');
  assert.ok(contents.length > 12_000);
  assert.equal(await readDocument(file), contents);
});

test('Document readers report true size limits instead of returning a prefix', async () => {
  await assert.rejects(readDocument(new File(['x'.repeat(MAX_DOCUMENT_TEXT + 1)], 'big.txt')), {
    message: /Der extrahierte Text ist größer als/
  });
  const tooLarge = {name: 'big.txt', size: MAX_DOCUMENT_BYTES + 1, text() { assert.fail('Read started'); }};
  await assert.rejects(readDocument(tooLarge), {message: 'Datei ist größer als 20 MB.'});
});

test('PDF loading respects device mode before requesting the PDF.js module', async () => {
  const file = new File(['%PDF'], 'Dokument.PDF');
  await assert.rejects(readDocument(file, {localOnly: true}), {message: /PDF-Import benötigt PDF.js im Cloud-Modus/});
});

test('Oversized and invalid Office archive directories are rejected explicitly', async () => {
  const directory = new Uint8Array(22);
  const end = new DataView(directory.buffer);
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, 10_001, true);
  end.setUint16(10, 10_001, true);
  await assert.rejects(readDocument(new File([directory], 'gross.xlsx')), {message: /mehr als 10.000 Einträge/});
  await assert.rejects(readDocument(new File(['bad'], 'falsch.docx')), {message: /Ungültiges oder nicht unterstütztes Office-Archiv/});
});

test('The shared ZIP checksum keeps the standard CRC-32 value', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
});
