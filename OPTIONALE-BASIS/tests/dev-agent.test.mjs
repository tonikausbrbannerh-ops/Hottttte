import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AgentOutputError, codeFile, planWork } from '../dev/agent.js';
import { lookupProjectSource } from '../dev/project.js';

function project(entries) {
  const contents = new Map(Object.entries(entries));
  const opened = [];
  const files = [...contents].map(([path, text]) => ({
    path, sha: path, size: Buffer.byteLength(text), type: 'blob', mode: '100644'
  }));
  const git = { async readBlob(sha) {
    assert.ok(contents.has(sha));
    opened.push(sha);
    return Buffer.from(contents.get(sha));
  } };
  const job = {
    base: { version: '4.3.2', files }, index: { files: files.map(({ path, size }) => ({ path, size })) },
    changes: [], task: 'Ermittle die Abhängigkeiten für die Bearbeitung.', cursor: 0, plan: []
  };
  return { git, job, opened };
}

test('planning checkpoints source commands and resumes with actual worktree search and redacted lines', async () => {
  const key = 'fixture-app-token-abcd-efgh';
  const entries = {
    ...Object.fromEntries(Array.from({ length: 205 }, (_, i) => ['samples/sample-' + i + '.js', 'export const demo = ' + i])),
    'modules/handler.js': 'export const resolveDownstream = originalResolver;',
    'notes/contract.md': 'Notes\n-----BEGIN PRIVATE KEY-----\nprivate-blob-data\n-----END PRIVATE KEY-----\nvalue=' + key + '\nUse the revised resolver.',
    'notes/.env': 'APP_TOKEN=' + key
  };
  const { git, job, opened } = project(entries);
  job.changes = [{ path: 'modules/handler.js', content: 'export const resolveDownstream = activeResolver;' }];
  job.lessons = [{ id: 'foreign-field', task: 'Frühere Fehler prüfen', feedback: key,
    failures: ['Beispieldiagnose'], testStatus: 'failed' }];
  const env = { APP_TOKEN: key };
  const initial = await planWork(env, git, job, async (_env, { input }) => {
    assert.equal(input.stage, 'planning');
    assert.equal(input.index.some(file => file.path === 'modules/handler.js'), false);
    assert.deepEqual(input.lessons[0].failures, ['Beispieldiagnose']);
    assert.equal(input.lessons[0].feedback, '[entfernt]');
    assert.equal(JSON.stringify(input).includes('foreign-field'), false);
    return { tools: [
      { operation: 'search', query: 'resolveDownstream', prefix: 'modules/' },
      { operation: 'read', path: 'notes/contract.md', start: 3, end: 6 }
    ] };
  });
  assert.deepEqual(initial.sourceLookups, [
    { operation: 'search', query: 'resolveDownstream', prefix: 'modules' },
    { operation: 'read', path: 'notes/contract.md', start: 3, end: 6 }
  ]);
  assert.equal(opened.includes('notes/contract.md'), false);
  const resumed = await planWork(env, git, { ...job, sourceLookups: structuredClone(initial.sourceLookups) },
    async (_env, { input }) => {
      assert.equal(input.sources.length, 2);
      assert.deepEqual(input.sources[0].matches, [{
        path: 'modules/handler.js', line: 1, text: 'export const resolveDownstream = activeResolver;'
      }]);
      assert.deepEqual(input.sources[1], { operation: 'read', path: 'notes/contract.md', start: 3, end: 6,
        lineCount: 6, text: '\n\nvalue=[entfernt]\nUse the revised resolver.', truncated: false
      });
      assert.doesNotMatch(JSON.stringify(input), /private-blob-data|fixture-app-token|notes\/\.env/);
      return { steps: ['Verbindung korrigieren'], files: [{ path: 'modules/handler.js', instruction: 'Vereinheitliche Resolver' }] };
    });
  assert.equal(resumed.files[0].path, 'modules/handler.js');
  assert.equal(opened.includes('modules/handler.js'), false, 'pending changes should serve the active file');
  assert.equal(opened.includes('notes/.env'), false);
});

test('coding uses the exact fetched lines, keeps legacy range reads, and rejects another tool round', async () => {
  const { git, job } = project({ 'worker.js': 'Header\r\nexport const version = 1;\r\nFooter' });
  job.work = [{ path: 'worker.js', instruction: 'Version ändern' }];
  const checkpoint = await codeFile({}, git, job, async () => ({
    tools: [{ operation: 'read', path: 'worker.js', start: 2, end: 2 }]
  }));
  const resumed = { ...job, ...checkpoint };
  const coded = await codeFile({}, git, resumed, async (_env, { input }) => {
    assert.equal(input.sources[0].text, 'export const version = 1;\r');
    return { actions: [{ path: 'worker.js', operation: 'replace', oldText: 'version = 1', newText: 'version = 2' }] };
  });
  assert.equal(coded.actions[0].newText, 'version = 2');
  assert.deepEqual((await codeFile({}, git, job, async () => ({ reads: [{ path: 'worker.js', start: 1, end: 2 }] }))).reads,
    [{ path: 'worker.js', start: 1, end: 2 }]);
  await assert.rejects(codeFile({}, git, resumed, async () => ({
    tools: [{ operation: 'list' }]
  })), AgentOutputError);
});

test('repository lookup validates tools before all reads, pages full metadata and bounds text search', async () => {
  const { git, job, opened } = project(Object.fromEntries([
    ...Array.from({ length: 250 }, (_, i) => ['src/file-' + i + '.js', 'export const needle = ' + i]),
    ['src/.env', 'needle=secret']
  ]));
  await assert.rejects(lookupProjectSource(git, job.base, [], [
    { operation: 'read', path: 'src/file-1.js', start: 1, end: 1 },
    { operation: 'execute', command: 'print' }
  ]), { status: 400 });
  await assert.rejects(lookupProjectSource(git, job.base, [], [
    { operation: 'read', path: 'src/.env', start: 1, end: 1 }
  ]), { status: 400 });
  assert.deepEqual(opened, []);
  const [list] = await lookupProjectSource(git, job.base, [], [{ operation: 'list', prefix: 'src/', offset: 211 }]);
  assert.equal(list.total, 250);
  assert.equal(list.files[0].path, 'src/file-211.js');
  assert.equal(list.nextOffset, 235);
  assert.deepEqual(opened, []);
  const [search] = await lookupProjectSource(git, job.base, [], [{ operation: 'search', prefix: 'src/', query: 'needle' }], {
    index: [{ path: 'src/file-240.js', summary: 'needle' }]
  });
  assert.ok(search.truncated);
  assert.deepEqual(search.matches[0], { path: 'src/file-240.js', line: 1, text: 'export const needle = 240' });
  assert.equal(opened.length, 8);
});


test('invalid source range is corrected before any tool is executed', async () => {
  const { git, job, opened } = project({'math.js':'export const value = 42;'});
  let calls=0;
  const result=await planWork({},git,job,async (_env,{input})=>{
    calls++;
    assert.match(input.instructions,/150 Zeilen/);
    if(calls===1)return {tools:[{operation:'read',path:'math.js',start:1,end:500}]};
    assert.match(input.instructions,/vorherige Werkzeuganfrage wurde abgelehnt/);
    return {tools:[{operation:'read',path:'math.js',start:1,end:150}]};
  });
  assert.equal(calls,2);
  assert.deepEqual(result.sourceLookups,[{operation:'read',path:'math.js',start:1,end:150}]);
  assert.deepEqual(opened,['math.js']); // Initial planning context only.
});

test('repeated invalid or private source requests never bypass validation', async () => {
  const { git, job, opened } = project({'math.js':'export const value = 42;','.env':'secret'});
  let calls=0;
  await assert.rejects(planWork({},git,job,async ()=>{
    calls++;
    return {tools:[{operation:'read',path:'.env',start:1,end:1}]};
  }),/Korrekturversuch war ungültig/);
  assert.equal(calls,2);
  assert.equal(opened.includes('.env'),false);
});

test('source correction may return a valid plan without another lookup', async () => {
  const { git, job }=project({'math.js':'export const value = 42;'});
  let calls=0;
  const result=await planWork({},git,job,async ()=>++calls===1
    ? {tools:[{operation:'read',path:'./math.js',start:1,end:1}]}
    : {steps:['Dokumentieren'],files:[{path:'docs/math.md',instruction:'Beschreibung ergänzen'}]});
  assert.equal(calls,2);
  assert.equal(result.files[0].path,'docs/math.md');
});
