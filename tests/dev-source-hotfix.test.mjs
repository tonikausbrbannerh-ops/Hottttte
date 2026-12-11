import assert from 'node:assert/strict';
import {test} from 'node:test';
import {planWork,codeFile,reviewFile,SOURCE_ROUNDS} from '../dev/agent.js';
import {DevelopmentJobs} from '../dev/jobs.js';

function fixture(entries){
  const files=Object.entries(entries).map(([path,text])=>({path,sha:path,size:Buffer.byteLength(text),type:'blob',mode:'100644'}));
  const opened=[];
  const git={async readBlob(path){opened.push(path);assert.ok(Object.hasOwn(entries,path));return Buffer.from(entries[path]);}};
  const job={base:{files,version:'test'},index:{files},changes:[],task:'Prüfe math.js und die Dokumentation.',plan:[],cursor:0,phase:'planning'};
  const worker=Object.create(DevelopmentJobs.prototype);
  worker.move=(job,phase)=>{job.phase=phase;};
  return {git,job,opened,worker};
}
const plan={steps:['Prüfen'],files:[{path:'math.js',instruction:'Anpassen'}]};
const read=(path,start=1,end=start)=>({operation:'read',path,start,end});

test('list, search and read work across persisted checkpoints; all prior evidence survives',async()=>{
  const {git,job,worker}=fixture({'math.js':'export const needle = 1;\nexport const y = 2;'});
  let checkpoint=structuredClone(job);
  const requests=[{operation:'list',prefix:''},{operation:'search',query:'needle',prefix:''},read('math.js',2)];
  for(let i=0;i<requests.length;i++){
    const result=await planWork({},git,checkpoint,async(_env,{input})=>{
      assert.equal(input.sources?.length||0,i);
      if(i===2)assert.equal(input.sources[1].matches[0].line,1);
      return {tools:[requests[i]]};
    });
    worker.queueLookups(checkpoint,result);
    checkpoint=structuredClone(checkpoint);
    assert.equal(checkpoint.sourceRounds,i+1);
  }
  const result=await planWork({},git,checkpoint,async(_env,{input})=>{
    assert.equal(input.sources.length,3);
    assert.match(input.sources[2].text,/y = 2/);
    return plan;
  });
  assert.deepEqual(result,plan);
  worker.clearSources(checkpoint);
  assert.equal(checkpoint.sourceRounds,undefined);
  assert.equal(checkpoint.sourceHistory,undefined);
});

test('invalid range receives a corrective prompt without executing invalid read',async()=>{
  const {git,job,opened}=fixture({'math.js':'export const x = 1;'});
  let calls=0;
  const result=await planWork({},git,job,async(_env,{input})=>{
    if(++calls===1)return {tools:[read('math.js',1,500)]};
    assert.match(input.instructions,/vorherige Werkzeuganfrage wurde abgelehnt/);
    return {tools:[read('math.js')]};
  });
  assert.deepEqual(result.sourceLookups,[read('math.js')]);
  assert.equal(calls,2);
  assert.deepEqual(opened,['math.js']);
});

test('private paths remain blocked and are never read',async()=>{
  const {git,job,opened}=fixture({'math.js':'export const x = 1;','.env':'private fixture'});
  await assert.rejects(planWork({},git,job,async()=>({tools:[read('.env')]})),/Korrekturversuch/);
  assert.equal(opened.includes('.env'),false);
});

test('duplicate lookup is corrected, not executed again',async()=>{
  const {git,job,worker}=fixture({'math.js':'export const x = 1;\nexport const y = 2;'});
  worker.queueLookups(job,await planWork({},git,job,async()=>({tools:[read('math.js')]})));
  let calls=0;
  const next=await planWork({},git,job,async(_env,{input})=>{
    if(++calls===1)return {tools:[read('math.js')]};
    assert.match(input.instructions,/bereits verwendet/);
    return {tools:[read('math.js',2)]};
  });
  assert.equal(next.sourceLookups[0].start,2);
});

test('exhausted source budget permits a final corrective answer but never extra tools',async()=>{
  const {git,job}=fixture({'math.js':'export const x = 1;'});
  job.sourceRounds=SOURCE_ROUNDS;
  job.sourceLookups=[read('math.js')];
  let calls=0;
  const result=await planWork({},git,job,async(_env,{input})=>{
    assert.match(input.instructions,/Verbleibende Werkzeugrunden: 0/);
    return ++calls===1?{tools:[{operation:'list'}]}:plan;
  });
  assert.deepEqual(result,plan);
  assert.equal(calls,2);
  await assert.rejects(planWork({},git,job,async()=>({tools:[{operation:'list'}]})),error=>error.retryable===false&&/Grenze/.test(error.message));
});

test('legacy range requests retain source history and reject already loaded ranges',async()=>{
  const {git,job,worker}=fixture({'math.js':'export const x = 1;\nexport const y = 2;'});
  job.work=plan.files;
  worker.queueLookups(job,await codeFile({},git,job,async()=>({tools:[read('math.js')]})));
  const range={path:'math.js',start:2,end:2};
  const result=await codeFile({},git,job,async()=>({reads:[range]}));
  assert.equal(result.sourceHistory[0].text,'export const x = 1;');
  assert.deepEqual(result.reads,[range]);
  job.reads=result.reads;job.readRounds=1;
  await assert.rejects(codeFile({},git,job,async()=>({reads:[range]})),/bereits geladen/);
});

test('file review includes other staged documents and does not mislabel itself as a global review',async()=>{
  const {git,job}=fixture({'math.js':'export const x = 1;'});
  job.changes=[{path:'analysis/report.md',content:'Architektur'},{path:'analysis/weaknesses.md',content:'Schwachstelle A'},{path:'design/solutions.md',content:'Lösung A'}];
  job.work=job.changes.map(({path})=>({path,instruction:'Dokument erstellen'}));
  const verdict=await reviewFile({},git,job,async(_env,{input})=>{
    assert.equal(input.changedPaths.length,3);
    assert.match(input.instructions,/Einzeldateiprüfung/);
    assert.equal(input.context.find(item=>item.path==='analysis/weaknesses.md').text,'Schwachstelle A');
    assert.equal(input.context.find(item=>item.path==='design/solutions.md').text,'Lösung A');
    return {verdict:'pass',finding:'Keine konkreten Mängel in dieser Datei.'};
  },'analysis/report.md');
  assert.equal(verdict.verdict,'pass');
});

test('protected development files may be read, but cannot become an editable plan',async()=>{
  const {git,job,worker}=fixture({'dev/agent.js':'export const protectedCode = true;','math.js':'export const x = 1;'});
  worker.queueLookups(job,await planWork({},git,job,async()=>({tools:[read('dev/agent.js')]})));
  await assert.rejects(planWork({},git,job,async(_env,{input})=>{
    assert.match(input.sources[0].text,/protectedCode/);
    assert.equal(input.index.find(file=>file.path==='dev/agent.js').editable,false);
    return {steps:['Bearbeiten'],files:[{path:'dev/agent.js',instruction:'Nicht erlaubt'}]};
  }),/keinen gültigen Entwicklungsplan/);
});

test('large source requests describe the actual delivered lines and can be continued without loss',async()=>{
  const lines=Array.from({length:110},(_,i)=>'line '+(i+1)+' '+ 'x'.repeat(100));
  const {git,job}=fixture({'worker.js':lines.join('\n')});
  const {lookupProjectSource,SOURCE_PAGE_CHARS}=await import('../dev/project.js');
  const chunks=[];
  let request=read('worker.js',1,110);
  for(let i=0;i<5;i++){
    const [page]=await lookupProjectSource(git,job.base,[],[request]);
    assert.ok(page.text.length<=SOURCE_PAGE_CHARS);
    assert.equal(page.text,lines.slice(page.start-1,page.end).join('\n'));
    chunks.push(page.text);
    if(!page.truncated)break;
    assert.equal(page.nextStart,page.end+1);
    assert.equal(page.requestedEnd,110);
    request=read('worker.js',page.nextStart,page.requestedEnd);
  }
  assert.equal(chunks.join('\n'),lines.join('\n'));
});

test('oversized individual lines have lossless column continuation without splitting emoji',async()=>{
  const {sourcePage,SOURCE_PAGE_CHARS,validateSourceLookups}=await import('../dev/project.js');
  const line='a'.repeat(SOURCE_PAGE_CHARS-1)+'😀'+'b'.repeat(5300);
  const chunks=[];
  let column=1;
  for(let i=0;i<4;i++){
    const page=sourcePage(line,1,1,column);
    chunks.push(page.text);
    if(!page.truncated)break;
    assert.equal(page.nextStart,1);
    assert.equal(page.nextColumn,page.endColumn);
    assert.ok(page.nextColumn>column);
    assert.doesNotMatch(page.text,/[\uD800-\uDFFF]/u);
    const [validated]=validateSourceLookups([{...read('worker.js'),startColumn:page.nextColumn}]);
    column=validated.startColumn;
  }
  assert.equal(chunks.join(''),line);
  assert.throws(()=>validateSourceLookups([{...read('worker.js'),startColumn:0}]),{status:400});
});

test('overlapping read requests advance to the first uncovered line',async()=>{
  const {git,job,worker}=fixture({'math.js':Array.from({length:10},(_,i)=>'line '+(i+1)).join('\n')});
  worker.queueLookups(job,await planWork({},git,job,async()=>({tools:[read('math.js',1,5)]})));
  const next=await planWork({},git,job,async()=>({tools:[read('math.js',3,8)]}));
  assert.deepEqual(next.sourceLookups,[read('math.js',6,8)]);
});

test('active application sources rank ahead of archived copies but explicit archive lookup works',async()=>{
  const {lookupProjectSource,projectIndex}=await import('../dev/project.js');
  const entries=Object.fromEntries(Array.from({length:10},(_,i)=>['BASIS/archive-'+i+'/worker.js','const chatRules = "old";']));
  entries['worker.js']='const chatRules = "active";';
  const {git,job}=fixture(entries);
  const [result]=await lookupProjectSource(git,job.base,[],[{operation:'search',query:'chatRules'}]);
  assert.equal(result.matches[0].path,'worker.js');
  const [archive]=await lookupProjectSource(git,job.base,[],[{operation:'search',prefix:'BASIS',query:'chatRules'}]);
  assert.ok(archive.matches.every(item=>item.path.startsWith('BASIS/')));
  const index=await projectIndex(git,job.base);
  assert.ok(index.files.some(item=>item.path==='worker.js'));
});

test('review sees the exact staged modification even late in a long file and redacts both versions',async()=>{
  const secret='fixture-review-secret-123456';
  const old=Array.from({length:700},(_,i)=>'// irrelevant '+i+' '+ 'x'.repeat(80));
  old[258]='const chatRules = "old '+secret+'";';
  const {git,job}=fixture({'worker.js':old.join('\n')});
  job.task='Verbessere chatRules in Zeile 259.';
  const after=[...old];after[258]='const chatRules = "new";';
  job.changes=[{path:'worker.js',content:after.join('\n')}];
  const result=await reviewFile({APP_TOKEN:secret},git,job,async(_env,{input})=>{
    assert.match(input.changeEvidence.diff,/-const chatRules = "old \[entfernt\]";/);
    assert.match(input.changeEvidence.diff,/\+const chatRules = "new";/);
    assert.equal(input.changeEvidence.truncated,false);
    assert.ok(input.current.lines.some(([n,text])=>n===259&&text===after[258]));
    assert.doesNotMatch(JSON.stringify(input),new RegExp(secret));
    return {verdict:'pass',finding:'Änderung sichtbar.'};
  },'worker.js');
  assert.equal(result.verdict,'pass');
});

test('uncertain review with a known truncated source automatically requests its continuation, never passes',async()=>{
  const text=Array.from({length:120},(_,i)=>'// line '+i+' '+'x'.repeat(100)).join('\n');
  const {git,job,worker}=fixture({'worker.js':text});
  job.changes=[{path:'worker.js',content:text+'\nconst changed = true;'}];
  job.phase='coding';
  const first=await reviewFile({},git,job,async()=>({tools:[read('worker.js',1,120)]}),'worker.js');
  worker.queueLookups(job,first);
  const next=await reviewFile({},git,job,async(_env,{input})=>{
    assert.equal(input.sources[0].truncated,true);
    return {verdict:'uncertain',finding:'Rest des Ausschnitts fehlt.'};
  },'worker.js');
  assert.equal(next.verdict,undefined);
  assert.equal(next.sourceLookups[0].start,next.sourceHistory[0].nextStart);
  worker.queueLookups(job,next);
  job.sourceRounds=SOURCE_ROUNDS;
  const exhausted=await reviewFile({},git,job,async()=>({verdict:'uncertain',finding:'Weiterhin unklar.'}),'worker.js');
  assert.equal(exhausted.verdict,'uncertain');
});

test('sanitized pending source cache survives a provider interruption and is cleared by a new lookup',async()=>{
  const {cacheSourceLookups}=await import('../dev/agent.js');
  const secret='fixture-cached-secret-1234';
  const {git,job,worker,opened}=fixture({'math.js':'const x = "'+secret+'";'});
  job.sourceLookups=[read('math.js')];job.sourceRounds=1;
  const env={APP_TOKEN:secret};
  await cacheSourceLookups(env,git,job);
  const checkpoint=structuredClone(job);
  assert.doesNotMatch(JSON.stringify(checkpoint.sourceFetched),new RegExp(secret));
  assert.equal(opened.length,1);
  await assert.rejects(planWork(env,git,checkpoint,async()=>{throw Error('rate limit');}),/rate limit/);
  assert.equal(opened.length,1);
  const next=await planWork(env,git,checkpoint,async(_env,{input})=>{
    assert.match(input.sources[0].text,/\[entfernt\]/);
    return {tools:[{operation:'list'}]};
  });
  assert.equal(opened.length,1);
  worker.queueLookups(checkpoint,next);
  assert.equal(checkpoint.sourceFetched,undefined);
  await cacheSourceLookups(env,git,checkpoint);
  worker.clearSources(checkpoint);
  assert.equal(checkpoint.sourceFetched,undefined);
});
