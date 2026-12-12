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

test('coding uses the exact fetched lines, keeps legacy range reads, and accepts a bounded second tool round', async () => {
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
  const next=await codeFile({}, git, resumed, async () => ({tools: [{operation:'list'}]}));
  assert.equal(next.sourceLookups[0].operation,'list');
  assert.equal(next.sourceHistory[0].text,'export const version = 1;\r');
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

test('planning diagnostics distinguish invalid fields without exposing model-supplied values', async () => {
  const {git, job}=project({'worker.js':'export const x=1;'});
  const valid={steps:['Änderung planen'],files:[{path:'worker.js',instruction:'Ändere x'}]};
  const cases=[
    [{...valid,steps:[]},/steps fehlt/],
    [{...valid,files:null},/files muss ein Array sein/],
    [{...valid,files:[]},/files ist leer/],
    [{...valid,files:Array.from({length:13},(_,i)=>({path:'file-'+i+'.js',instruction:'Ändern'}))},/mehr als 12/],
    [{...valid,files:[{path:'dev/agent.js',instruction:'Ändern'}]},/path ist ungültig oder geschützt/],
    [{...valid,files:[{path:'worker.js',instruction:''}]},/instruction fehlt/],
    [{...valid,files:[valid.files[0],valid.files[0]]},/doppelte Pfade/]
  ];
  for(const [output,expected] of cases){
    await assert.rejects(planWork({},git,job,async()=>output),error=>
      error instanceof AgentOutputError && expected.test(error.message) && !error.message.includes('dev/agent.js'));
  }
  assert.deepEqual(await planWork({},git,job,async()=>valid),valid);
});

test('source diagnostics identify path, line and column constraints without weakening them', async () => {
  const {git,job,opened}=project({'worker.js':'export const x=1;'});
  for(const [request,expected] of [
    [{path:'.env',start:1,end:1},/path muss/],
    [{path:'worker.js',start:'1',end:1},/start und end/],
    [{path:'worker.js',start:1,end:151},/150 Zeilen/],
    [{path:'worker.js',start:1,end:1,startColumn:0},/startColumn muss/]
  ]){
    await assert.rejects(lookupProjectSource(git,job.base,[],[{operation:'read',...request}]),expected);
  }
  assert.equal(opened.length,0);
  const [read]=await lookupProjectSource(git,job.base,[],[{operation:'read',path:'worker.js',start:1,end:1}]);
  assert.equal(read.text,'export const x=1;');
});
