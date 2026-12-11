import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { test } from 'node:test';
import {
  applyActions, fileContent, isEditable, projectDiff, projectIndex, projectZip, searchProject
} from '../dev/project.js';

function fixture(entries) {
  const blobs = new Map();
  const files = Object.entries(entries).map(([path, value]) => {
    const bytes = Buffer.from(value);
    const sha = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
    blobs.set(sha, bytes);
    return { path, sha, size: bytes.length, mode: '100644', type: 'blob' };
  });
  const stored = [];
  return {
    git: {
      async readBlob(sha) {
        assert.ok(blobs.has(sha));
        stored.push(sha);
        return blobs.get(sha);
      }
    },
    base: { sha: 'a'.repeat(40), version: '4.0.0', files },
    stored
  };
}

test('links the application shell, Worker modules and source symbols', async () => {
  const { git, base } = fixture({
    'index.html': '<link href="theme.css"><script>import {open} from "./ui.js";</script>',
    'ui.js': 'export const open = async () => {};\nfunction encode() {}',
    'theme.css': 'body { color: red }',
    'sw.js': "const shell = ['./index.html', './ui.js'];",
    'worker.js': 'import {verify} from "./dev/security.js";',
    'dev/security.js': 'export function verify() {}',
    '.dev.vars': 'API_TOKEN=private'
  });
  const { files, version } = await projectIndex(git, base);
  const info = Object.fromEntries(files.map(file => [file.path, file]));
  assert.equal(version, '4.0.0');
  assert.deepEqual(info['index.html'].links, ['theme.css', 'ui.js']);
  assert.deepEqual(info['sw.js'].links, ['index.html', 'ui.js']);
  assert.deepEqual(info['worker.js'].links, ['dev/security.js']);
  assert.match(info['ui.js'].summary, /open, encode/);
  assert.equal(info['dev/security.js'].editable, false);
  assert.equal(info['.dev.vars'], undefined);
});

test('validates edits atomically and emits a unified diff with exact line endings', async () => {
  const { git, base } = fixture({
    'app.js': 'alpha()\nrepeat()\nrepeat()\nomega()',
    'icon.png': [0, 255, 254]
  });
  const replace = (oldText, newText) => ({ path: 'app.js', operation: 'replace', oldText, newText });
  const changes = await applyActions(git, base, [], [replace('omega()', 'finalStep()')], { allowedPaths: ['app.js'] });
  await assert.rejects(applyActions(git, base, changes, [replace('alpha()', 'start()'), replace('repeat()', 'once()')]), { status: 409 });
  assert.equal(await fileContent(git, base, changes, 'app.js'), 'alpha()\nrepeat()\nrepeat()\nfinalStep()');
  assert.deepEqual((await searchProject(git, base, changes, 'finalStep')).matches, [
    { path: 'app.js', line: 4, text: 'finalStep()' }
  ]);
  const diff = await projectDiff(git, base, changes);
  assert.match(diff, /@@ -1,4 \+1,4 @@/u);
  assert.match(diff, /-omega\(\)\n\\ No newline at end of file\n\+finalStep\(\)/u);
  const restored = await applyActions(git, base, changes, [replace('finalStep()', 'omega()')]);
  assert.deepEqual(restored, []);
  await assert.rejects(applyActions(git, base, [], [replace('alpha()', 'start()')], { allowedPaths: ['somewhere.js'] }), { status: 403 });
  const deletion = await applyActions(git, base, [], [{ path: 'icon.png', operation: 'delete' }]);
  assert.match(await projectDiff(git, base, deletion), /Binary files a\/icon\.png and \/dev\/null differ/u);
  for (const path of ['../test', 'bad\\name', '.git/config', '.github/workflows/test.yml', 'dev/models.js',
    'dev-worker.js', 'wrangler.dev.json', 'package.json', '.env', 'data/con.txt']) assert.equal(isEditable(path), false, path);
});

function tarball(entries) {
  const chunks = [];
  for (const [path, content] of Object.entries(entries)) {
    const bytes = Buffer.from(content);
    const header = Buffer.alloc(512);
    header.write('repository/' + path);
    header.write(bytes.length.toString(8).padStart(11, '0'), 124);
    header[156] = 48;
    header.write('ustar', 257);
    chunks.push(header, bytes, Buffer.alloc((512 - (bytes.length % 512)) % 512));
  }
  return gzipSync(Buffer.concat([...chunks, Buffer.alloc(1024)]));
}

function zipFiles(zip) {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const entries = new Map();
  let position = 0;
  while (view.getUint32(position, true) === 0x04034b50) {
    const nameSize = view.getUint16(position + 26, true);
    const length = view.getUint32(position + 18, true);
    const start = position + 30;
    const name = new TextDecoder().decode(zip.slice(start, start + nameSize));
    const dataStart = start + nameSize;
    entries.set(name, Buffer.from(zip.slice(dataStart, dataStart + length)));
    position = dataStart + length;
  }
  assert.equal(view.getUint32(position, true), 0x02014b50);
  assert.equal(view.getUint32(zip.length - 22, true), 0x06054b50);
  return entries;
}

test('exports the exact tracked bytes plus the release report using a verified GitHub archive', async () => {
  const inputs = Object.fromEntries(Array.from({ length: 40 }, (_, index) => ['src/code-' + index + '.js', 'run(' + index + ');\n']));
  inputs['assets/icon.png'] = [0, 1, 128, 255];
  inputs['src/Groß.js'] = 'export const name = "Groß";\n';
  const { git, base, stored } = fixture(inputs);
  const incomplete = { ...inputs, 'src/code-10.js': 'archive substitution' };
  delete incomplete['src/code-8.js'];
  git.readArchive = async sha => {
    assert.equal(sha, base.sha);
    return new Response(tarball(incomplete));
  };
  const inspected = [];
  const zip = await projectZip(git, base, '# Geprüft\n', {
    validateBlob: ({ path }) => inspected.push(path)
  });
  const files = zipFiles(zip);
  assert.equal(files.size, base.files.length + 1);
  assert.equal(inspected.length, files.size);
  for (const [path, value] of Object.entries(inputs)) assert.deepEqual(files.get(path), Buffer.from(value));
  assert.equal(files.get('HOTTEAI-ENTWICKLUNGSBERICHT.md').toString(), '# Geprüft\n');
  assert.equal(stored.length, 2);
  await assert.rejects(projectZip(git, base, '# Geprüft\n', {
    validateBlob: () => { throw new Error('Zugangsdaten gefunden'); }
  }), /Zugangsdaten gefunden/);
});

test('Core: line anchor resolves repeated exact text without fuzzy edits', async () => {
  const {git,base}=fixture({'app.js':'call();\ncall();\ncall(); call();'});
  const action={path:'app.js',operation:'replace',oldText:'call();',newText:'next();',startLine:2};
  const changes=await applyActions(git,base,[],[action],{checkSyntax:true});
  assert.equal(await fileContent(git,base,changes,'app.js'),'call();\nnext();\ncall(); call();');
  for(const startLine of [3,4,0]) await assert.rejects(applyActions(git,base,[],[{...action,startLine}]));
});

test('Core: rejects a duplicate exported function atomically before staging', async () => {
  const original='export function directAnswer(q){return q;}\n';
  const {git,base}=fixture({'math.js':original});
  const insert={path:'math.js',operation:'replace',oldText:'export function directAnswer(q){',newText:'export function statistik(){}\nexport function directAnswer(q){'};
  const changes=await applyActions(git,base,[],[insert],{checkSyntax:true});
  const before=await fileContent(git,base,changes,'math.js');
  await assert.rejects(applyActions(git,base,changes,[insert],{checkSyntax:true}),{status:422});
  assert.equal(await fileContent(git,base,changes,'math.js'),before);
  const repair={path:'math.js',operation:'replace',oldText:'export function statistik(){}',newText:'export function statistik(){return 1;}'};
  const fixed=await applyActions(git,base,changes,[repair],{checkSyntax:true});
  assert.equal((await fileContent(git,base,fixed,'math.js')).match(/function statistik/g).length,1);
});
