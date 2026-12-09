import assert from 'node:assert/strict';
import {test} from 'node:test';
import {crc32, deflateRawSync} from 'node:zlib';
import {PROJECT_ARCHIVE_LIMITS, createProjectArchive, openProjectArchive, projectFolderInput, projectPath} from '../project-archive.js';

const text = new TextEncoder();
const decode = new TextDecoder();

function file(path, value, options = {}) {
  const bytes = typeof value === 'string' ? text.encode(value) : value;
  return {path, kind: 'file', size: bytes.length, read: async () => bytes, ...options};
}

function picked(path, value) {
  const item = new File([value], path.split('/').at(-1));
  Object.defineProperty(item, 'webkitRelativePath', {value: path});
  return item;
}

function zipFixture(entries, {disk = 0, comment = ''} = {}) {
  const localParts = [];
  const directoryParts = [];
  let localOffset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name);
    const localName = Buffer.from(entry.localName ?? entry.name);
    const content = Buffer.from(entry.text ?? '');
    const checksum = entry.crc ?? crc32(content);
    const mode = entry.mode ?? (name.at(-1) === 47 ? 0o040755 : 0o100644);
    const flags = entry.flags ?? (0x0800 | (entry.descriptor ? 8 : 0));
    const method = entry.method ?? 8;
    const packed = method === 8 ? deflateRawSync(content) : content;
    const size = entry.size ?? content.length;
    const extra = Buffer.from(entry.extra ?? []);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    if (!entry.descriptor) {
      local.writeUInt32LE(checksum, 14);
      local.writeUInt32LE(packed.length, 18);
      local.writeUInt32LE(size, 22);
    }
    local.writeUInt16LE(localName.length, 26);
    local.writeUInt16LE(extra.length, 28);
    const descriptor = Buffer.alloc(entry.descriptor === 'signed' ? 16 : entry.descriptor ? 12 : 0);
    if (descriptor.length) {
      const start = descriptor.length - 12;
      if (start) descriptor.writeUInt32LE(0x08074b50, 0);
      descriptor.writeUInt32LE(checksum, start);
      descriptor.writeUInt32LE(packed.length, start + 4);
      descriptor.writeUInt32LE(size, start + 8);
    }
    localParts.push(local, localName, extra, packed, descriptor);

    const directory = Buffer.alloc(46);
    directory.writeUInt32LE(0x02014b50, 0);
    directory.writeUInt16LE(0x0314, 4);
    directory.writeUInt16LE(20, 6);
    directory.writeUInt16LE(flags, 8);
    directory.writeUInt16LE(method, 10);
    directory.writeUInt32LE(checksum, 16);
    directory.writeUInt32LE(packed.length, 20);
    directory.writeUInt32LE(size, 24);
    directory.writeUInt16LE(name.length, 28);
    directory.writeUInt16LE(extra.length, 30);
    directory.writeUInt32LE(mode * 65536, 38);
    directory.writeUInt32LE(entry.offset ?? localOffset, 42);
    directoryParts.push(directory, name, extra);
    localOffset += local.length + localName.length + extra.length + packed.length + descriptor.length;
  }
  const central = Buffer.concat(directoryParts);
  const note = Buffer.from(comment);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(disk, 4);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(localOffset, 16);
  end.writeUInt16LE(note.length, 20);
  return new File([...localParts, central, end, note], 'Projekt.zip');
}

test('Folder selection imports more than 60 nested directories as one named project', async () => {
  const source = Array.from({length: 73}, (_, index) => picked(`App/source/module-${index}/entry.mjs`, `export const module = ${index};`));
  const imported = projectFolderInput(source);
  assert.equal(imported.name, 'App');
  assert.equal(imported.entries.filter(entry => entry.kind === 'directory').length, 74);
  assert.equal(imported.entries.filter(entry => entry.kind === 'file').length, 73);
  const writer = imported.entries.find(entry => entry.path === 'source/module-72/entry.mjs');
  assert.equal(decode.decode(await writer.read()), 'export const module = 72;');
});

test('The folder picker retains multiple root names and demands real relative paths', () => {
  const roots = projectFolderInput([picked('api/main.js', 'api'), picked('client/main.js', 'ui')]);
  assert.equal(roots.name, 'Importiertes Projekt');
  assert.deepEqual(roots.entries.map(entry => entry.path), ['api', 'api/main.js', 'client', 'client/main.js']);
  assert.throws(() => projectFolderInput([new File([], 'main.js')]), /relative.*Ordnerpfade/);
});

test('ZIP32 reading supports raw DEFLATE, signed and unsigned descriptors, and empty roots', async () => {
  const source = zipFixture([
    {name: './', method: 0},
    {name: './leerer Ordner/'},
    {name: './src/ä.js', text: 'const ää = "Wert";\n'.repeat(1000), descriptor: 'signed', mode: 0o100755},
    {name: 'src/raw.bin', text: Buffer.from([0, 255, 0, 71]), descriptor: 'unsigned'},
    {name: Buffer.from([0x84, 0x2e, 0x6d, 0x64]), method: 0, flags: 0, text: 'CP437'}
  ], {comment: 'An archive comment.'});
  const imported = await openProjectArchive(source);
  assert.equal(imported.name, 'Projekt');
  assert.deepEqual(imported.entries.map(entry => entry.path), ['leerer Ordner', 'src', 'src/ä.js', 'src/raw.bin', 'ä.md']);
  assert.equal(imported.entries[2].mode, 0o100755);
  assert.equal(decode.decode(await imported.entries[2].read()), 'const ää = "Wert";\n'.repeat(1000));
  assert.deepEqual(await imported.entries[3].read(), Uint8Array.of(0, 255, 0, 71));
  assert.equal(decode.decode(await imported.entries[4].read()), 'CP437');
});

test('ZIP export round trips thousands of files, exact Linux paths, executable bits, and empty directories', async () => {
  const items = [
    {path: 'empty-folder', kind: 'directory', size: 0},
    file('Start.sh', '#!/bin/sh\nexit 0', {mode: 0o100755}),
    file('start.sh', 'other'),
    file('ä.json', '{}'),
    file('a\u0308.json', '[]'),
    ...Array.from({length: 1500}, (_, index) => file(`work/folder-${index % 80}/file-${index}.bin`, Uint8Array.of(0, index % 255)))
  ];
  const progress = [];
  const zipped = await createProjectArchive(items, {onProgress: event => progress.push(event)});
  assert.equal(zipped.type, 'application/zip');
  const restored = await openProjectArchive(zipped);
  const indexed = new Map(restored.entries.map(entry => [entry.path, entry]));
  assert.equal(indexed.size, 1586);
  assert.equal(indexed.get('empty-folder').kind, 'directory');
  assert.equal(indexed.get('Start.sh').mode, 0o100755);
  assert.equal(decode.decode(await indexed.get('start.sh').read()), 'other');
  assert.equal(decode.decode(await indexed.get('ä.json').read()), '{}');
  assert.equal(decode.decode(await indexed.get('a\u0308.json').read()), '[]');
  assert.deepEqual(await indexed.get('work/folder-59/file-1499.bin').read(), Uint8Array.of(0, 1499 % 255));
  assert.equal(progress[0].completed, 0);
  assert.equal(progress.at(-1).completed, indexed.size);
});

test('Traversal, device names, duplicates, and file-directory collisions are rejected', async () => {
  for (const path of ['../private', 'a/../private', '/absolute', 'folder\\file', 'AUX.txt', 'x/file. ', 'x//file', 'a\0b']) {
    assert.throws(() => projectPath(path), /Projektpfad/);
    await assert.rejects(openProjectArchive(zipFixture([{name: path, text: 'unsafe'}])), /Projektpfad/);
  }
  await assert.rejects(openProjectArchive(zipFixture([{name: './same', text: 'one'}, {name: 'same', text: 'two'}])), /Doppelter/);
  await assert.rejects(createProjectArchive([file('main', 'file'), file('main/child', 'collision')]), /widersprüchlicher/);
  assert.throws(() => projectFolderInput([picked('root/a', 'first'), picked('root/a', 'second')]), /Doppelter/);
});

test('Link entries, encryption, split archives, ZIP64, and aliased records are rejected', async () => {
  await assert.rejects(openProjectArchive(zipFixture([{name: 'link', mode: 0o120777, text: 'target'}])), /Symbolische Links/);
  await assert.rejects(openProjectArchive(zipFixture([{name: 'private', flags: 0x0801}])), /Verschlüsselte/);
  await assert.rejects(openProjectArchive(zipFixture([], {disk: 1})), /mehreren Teilen/);
  await assert.rejects(openProjectArchive(zipFixture([{name: 'test', extra: [1, 0, 0, 0]}])), /ZIP64/);
  await assert.rejects(openProjectArchive(zipFixture([{name: 'file'}, {name: 'alias', offset: 0}])), /überschneiden/);
});

test('CRC, deflate expansion, and local header corruption are caught when opening an entry', async () => {
  const corrupted = await openProjectArchive(zipFixture([
    {name: 'checksum', text: 'payload', crc: 123},
    {name: 'expansion', text: 'more than claimed', size: 1},
    {name: 'different', localName: 'wrongname'}
  ]));
  await assert.rejects(corrupted.entries[0].read(), /Prüfsumme/);
  await assert.rejects(corrupted.entries[1].read(), /größer als angegeben/);
  await assert.rejects(corrupted.entries[2].read(), /Dateiname stimmt nicht/);
});

test('Limits and cancellation fail before reading payloads', async () => {
  const unexpected = () => assert.fail('Read called for an invalid operation');
  await assert.rejects(createProjectArchive([file('too-large.bin', '', {size: PROJECT_ARCHIVE_LIMITS.fileBytes + 1, read: unexpected})]), /64 MiB/);
  await assert.rejects(openProjectArchive({size: PROJECT_ARCHIVE_LIMITS.zipBytes + 1, slice: unexpected}), /576 MiB/);
  await assert.rejects(createProjectArchive(Array.from({length: 9}, (_, index) =>
    file(`file-${index}.bin`, '', {size: PROJECT_ARCHIVE_LIMITS.fileBytes, read: unexpected}))), /512 MiB/);
  assert.throws(() => projectFolderInput({length: PROJECT_ARCHIVE_LIMITS.entries + 1}), /20.000/);
  const signal = AbortSignal.abort();
  const source = zipFixture([{name: 'file'}]);
  await assert.rejects(openProjectArchive(source, {signal}), {name: 'AbortError'});
  await assert.rejects(createProjectArchive([], {signal}), {name: 'AbortError'});
  const {entries: [entry]} = await openProjectArchive(source);
  await assert.rejects(entry.read({signal}), {name: 'AbortError'});
});
