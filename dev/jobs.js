import {GitHub} from './github.js';
import {askCodingModel} from './models.js';
import {AgentOutputError,cacheSourceLookups,codeFile,planWork,reviewFile,SOURCE_ROUNDS} from './agent.js';
import {applyActions,fileContent,isEditable,projectDiff,projectIndex,projectZip,redactForModel,searchProject} from './project.js';
import {addLesson,lessonFromJob,MAX_FEEDBACK_LENGTH,relevantLessons} from './memory.js';

const ACTIVE = new Set(['queued','indexing','planning','coding','committing','testing','repairing','packaging','publishing','restoring']);
const EDITABLE = new Set(['review','blocked','failed']);
const TEST_ATTEMPTS = 3;
const QUALITY_REPAIRS = 2;
const TRANSIENT_ATTEMPTS = 5;
const TEST_TIMEOUT = 35 * 60_000;
const INTERRUPTED_LEASE = 4 * 60_000;
const ACTIVE_JOB_LIMIT = 8;
const ARCHIVE_CHUNK = 512 * 1024;
const JOB_KEY = 'job:';
const LIST_KEY = 'list:';
const CHECK_LABELS = {node:'Node-Tests',browser:'Browser-Tests',build:'Anwendungs-Build'};
const CHECK_RESULT = {passed:'bestanden',failed:'fehlgeschlagen',skipped:'übersprungen',unknown:'unbekannt'};

class JobError extends Error {
  constructor(status,message) {
    super(message);
    this.status=status;
  }
}

function json(data,status=200) {
  return Response.json(data,{status});
}

function uiJob(job,details=false,busy=false) {
  const view={
    id:job.id,task:job.task,phase:job.paused?'paused':job.phase,version:job.base?.version,
    baseSha:job.base?.sha,backupRef:job.branch?'hotteai-backup/'+job.base.sha:undefined,
    repoUrl:job.repoUrl,branch:job.branch,sha:job.sha,plan:job.plan||[],summary:job.summary||'',
    test:job.test,pr:job.pr,attempt:job.attempt,createdAt:job.createdAt,updatedAt:job.updatedAt,
    history:job.history,error:job.error,busy
  };
  if(details){
    const files=new Map((job.base?.files||[]).filter(file=>file.type!=='tree').map(file=>[file.path,{
      path:file.path,size:file.size,type:file.type,mode:file.mode,editable:isEditable(file.path)
    }]));
    for(const change of job.changes){
      const previous=files.get(change.path);
      const status=change.content===null?'deleted':previous?'modified':'added';
      files.set(change.path,{...previous,path:change.path,status,editable:true});
    }
    view.files=[...files.values()].sort((a,b)=>a.path.localeCompare(b.path));
    view.logs=job.logs;
    view.feedback=job.feedback||'';
    if(job.work)view.scope={paths:job.work.map(item=>item.path),completed:job.cursor};
  }
  return view;
}

function publicMessage(error,env) {
  return scrub(String(error?.message||'Unerwarteter Fehler im Entwicklungsworker.'),secretValues(env)).slice(0,600);
}

function secretValues(env) {
  return [env.DEV_GITHUB_TOKEN,env.DEV_ACCESS_TOKEN,env.GROQ_API_KEY,env.GEMINI_API_KEY,env.CEREBRAS_API_KEY]
    .filter(secret=>typeof secret==='string'&&secret.trim().length>=8).map(secret=>secret.trim());
}

function scrub(content,secrets) {
  if(typeof content!=='string')return content;
  return redactForModel(secrets.reduce((text,secret)=>text.split(secret).join('[entfernt]'),content));
}

function reportFor(job,snapshot) {
  return [
    '# HotteAI – Entwicklungsbericht', '',
    'Auftrag: '+job.task,'', 'Basis: '+job.base.sha,'Kandidat: '+snapshot.sha,
    'Version: '+(snapshot.version||job.base.version||'unbekannt'),'',
    '## Entwicklungsplan','',...job.plan.map(step=>'- '+step),'',
    '## Änderungen','',job.summary||'Siehe Versionsvergleich.','',
    ...job.changes.map(change=>'- '+change.path+(change.content===null?' (entfernt)':'')),'',
    '## Automatisierte Tests','',
    'GitHub Actions hat den Kandidaten erfolgreich geprüft.',
    ...(job.test.checks||[]).map(check=>'- '+CHECK_LABELS[check.name]+': '+CHECK_RESULT[check.status]),
    ...(job.test.url?[job.test.url]:[]),'',
    'Die Produktionsfreigabe erfolgt separat nach Prüfung des Pull Requests.',''
  ].join('\n');
}

async function bodyJson(request,limit=800_000) {
  if(!request.body||Number(request.headers.get('Content-Length')||0)>limit)throw new JobError(400,'Ungültige oder zu große Anfrage.');
  const reader=request.body.getReader(),decoder=new TextDecoder();
  let total=0,text='';
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      total+=value.byteLength;
      if(total>limit){
        void reader.cancel().catch(()=>{});
        throw new JobError(413,'Anfrage zu groß.');
      }
      text+=decoder.decode(value,{stream:true});
    }
    return JSON.parse(text+decoder.decode());
  }catch(error){
    if(error instanceof JobError)throw error;
    throw new JobError(400,'Ungültiges JSON.');
  }finally{reader.releaseLock()}
}

export class DevelopmentJobs {
  constructor(ctx,env,dependencies={}) {
    this.storage=ctx.storage;
    this.env=env;
    const GitHubClass=dependencies.GitHubClass||GitHub;
    this.git=new GitHubClass(env);
    const repository=this.git.repository();
    this.memoryKey='memory:'+repository.name.toLowerCase()+'#'+repository.branch;
    this.askModel=dependencies.askModel||askCodingModel;
    this.now=dependencies.now||Date.now;
    this.lock=Promise.resolve();
    this.running=null;
  }

  async serial(action) {
    const previous=this.lock;
    let unlock;
    this.lock=new Promise(resolve=>{unlock=resolve});
    await previous;
    try{return await action()}finally{unlock()}
  }

  async jobs() {
    return [...(await this.storage.list({prefix:LIST_KEY})).values()];
  }

  async memory() {
    return (await this.storage.get(this.memoryKey))||[];
  }

  async save(job,recordLesson=false) {
    job.updatedAt=this.now();
    const entry={view:uiJob(job),nextAt:ACTIVE.has(job.phase)&&!job.paused?job.nextAt:null};
    const updates={[JOB_KEY+job.id]:job,[LIST_KEY+job.id]:entry};
    if(recordLesson&&job.repoUrl===this.git.repository().url){
      updates[this.memoryKey]=addLesson(await this.memory(),lessonFromJob(job,text=>this.withoutSecrets(text)));
    }
    await this.storage.put(updates);
  }

  async schedule() {
    const due=(await this.jobs()).reduce((time,entry)=>Math.min(time,entry.nextAt??Infinity),Infinity);
    const previous=await this.storage.getAlarm();
    if(Number.isFinite(due)){
      const next=Math.max(this.now()+1,due);
      if(previous===null||next<previous)await this.storage.setAlarm(next);
    }else if(previous!==null&&!this.running){
      await this.storage.deleteAlarm();
    }
  }

  log(job,message,level='info') {
    job.logs.push({at:this.now(),level,message:publicMessage({message},this.env)});
    job.logs=job.logs.slice(-90);
  }

  modelFor(job) {
    return (env,request)=>this.askModel(env,{...request,onProviderEvent:event=>{
      const metadata=[event.provider,event.model,event.state];
      if(Number.isInteger(event.httpStatus))metadata.push('HTTP '+event.httpStatus);
      if(Number.isInteger(event.providerCode))metadata.push('Code '+event.providerCode);
      if(Number.isFinite(event.retryAfter))metadata.push('Wartezeit '+event.retryAfter+' s');
      if(Number.isSafeInteger(event.totalTokens))metadata.push('Tokens '+event.totalTokens);
      if(event.skipped)metadata.push('übersprungen');
      this.log(job,'Modell: '+metadata.join(' · '),event.state==='success'?'info':'warning');
    }});
  }

  move(job,phase,message) {
    job.phase=phase;
    job.nextAt=this.now();
    job.failures=0;
    job.error=null;
    delete job.agentRetryHint;
    if(message)this.log(job,message);
  }

  clearTest(job) {
    job.test=null;
    job.archive=null;
  }

  async fetch(request) {
    try{
      const url=new URL(request.url);
      if(url.pathname==='/api/dev'){
        if(request.method==='GET'){
          const jobs=(await this.jobs()).map(entry=>entry.view).sort((a,b)=>b.createdAt-a.createdAt);
          return json({jobs,repository:this.git.repository()});
        }
        if(request.method==='POST')return await this.create(await bodyJson(request,20_000));
      }
      if(url.pathname==='/api/dev/repository'){
        if(request.method!=='GET')throw new JobError(405,'Methode nicht erlaubt.');
        return json({repository:await this.git.verifyRepository()});
      }
      if(url.pathname==='/api/dev/memory'){
        if(request.method!=='GET')throw new JobError(405,'Methode nicht erlaubt.');
        return json({entries:await this.memory()});
      }
      if(url.pathname==='/api/dev/diagnostics'){
        if(request.method!=='GET')throw new JobError(405,'Methode nicht erlaubt.');
        await this.storage.getAlarm();
        const diagnostics=await this.git.diagnostics();
        if(diagnostics.github.error)diagnostics.github.error=this.withoutSecrets(diagnostics.github.error);
        return json({worker:{access:'verified',persistence:'ready'},...diagnostics});
      }
      const match=url.pathname.match(/^\/api\/dev\/jobs\/([\da-f-]{36})(?:\/(stop|resume|edit|rollback|approve|feedback|file|search|diff|zip))?$/);
      if(!match)throw new JobError(404,'Unbekannter Endpunkt.');
      const [,id,action]=match;
      const job=await this.storage.get(JOB_KEY+id);
      if(!job)throw new JobError(404,'Entwicklungsauftrag wurde nicht gefunden.');
      if(request.method==='GET')return await this.read(job,action,url);
      if(request.method==='POST'&&['stop','resume','edit','rollback','approve','feedback'].includes(action)){
        const payload=action==='feedback'?await bodyJson(request,12_000):['edit','rollback'].includes(action)?await bodyJson(request):null;
        return await this.serial(()=>this.command(id,action,payload));
      }
      throw new JobError(405,'Methode nicht erlaubt.');
    }catch(error){
      return json({error:publicMessage(error,this.env)},error instanceof JobError?error.status:validStatus(error?.status));
    }
  }

  async create(payload) {
    const task=typeof payload?.task==='string'?payload.task.trim():'';
    if(!task||task.length>8000)throw new JobError(400,'Der Auftrag muss zwischen 1 und 8.000 Zeichen enthalten.');
    return await this.serial(async()=>{
      if((await this.jobs()).filter(entry=>entry.nextAt!==null).length>=ACTIVE_JOB_LIMIT){
        throw new JobError(409,'Es laufen bereits acht Entwicklungsaufträge.');
      }
      const id=crypto.randomUUID(),createdAt=this.now();
      const repo=this.git.repo;
      const job={id,task:this.withoutSecrets(task),repoUrl:repo?'https://github.com/'+repo:undefined,
        createdAt,updatedAt:createdAt,phase:'queued',nextAt:createdAt,attempt:1,
        changes:[],plan:[],logs:[],history:[],paused:false,failures:0};
      this.log(job,'Entwicklungsauftrag gespeichert.');
      await this.save(job);
      await this.schedule();
      return json({job:uiJob(job,true)},201);
    });
  }

  withoutSecrets(content) {
    return scrub(content,secretValues(this.env));
  }

  async read(job,action,url) {
    if(!action)return json({job:uiJob(job,true,this.running===job.id)});
    if(!job.base)throw new JobError(409,'Der Quellcode wird noch eingelesen.');
    if(action==='file'){
      const path=url.searchParams.get('path')||'';
      const content=await fileContent(this.git,job.base,job.changes,path);
      const safe=this.withoutSecrets(content);
      return json({path,content:safe,editable:isEditable(path)&&safe===content});
    }
    if(action==='search'){
      const found=await searchProject(this.git,job.base,job.changes,this.withoutSecrets(url.searchParams.get('q')||''));
      return json({...found,matches:found.matches.map(match=>({
        ...match,path:this.withoutSecrets(match.path),text:this.withoutSecrets(match.text)
      }))});
    }
    if(action==='diff'){
      return new Response(this.withoutSecrets(await projectDiff(this.git,job.base,job.changes)),{headers:{'Content-Type':'text/plain; charset=utf-8'}});
    }
    if(action==='zip'){
      if(!job.archive||job.archive.sha!==job.sha||job.test?.status!=='passed'||!['review','publishing','approved'].includes(job.phase)){
        throw new JobError(409,'Das getestete Release-Paket ist noch nicht verfügbar.');
      }
      const keys=Array.from({length:job.archive.parts},(_,index)=>this.archiveKey(job,index));
      const parts=await this.storage.get(keys);
      if(parts.size!==keys.length)throw new JobError(503,'Das Release-Paket ist unvollständig.');
      return new Response(new Blob(keys.map(key=>parts.get(key))),{headers:{
        'Content-Type':'application/zip','Content-Disposition':'attachment; filename="HotteAI-'+job.sha.slice(0,12)+'.zip"'
      }});
    }
    throw new JobError(405,'Methode nicht erlaubt.');
  }

  async command(id,action,payload) {
    const job=await this.storage.get(JOB_KEY+id);
    const busy=this.running===id;
    if(action==='feedback'){
      if(busy||job.repoUrl!==this.git.repository().url||!['passed','failed'].includes(job.test?.status)){
        throw new JobError(409,'Feedback ist für einen abgeschlossenen Prüfstand dieses Repositorys verfügbar.');
      }
      if(typeof payload?.text!=='string'||payload.text.length>MAX_FEEDBACK_LENGTH){
        throw new JobError(400,'Das Feedback darf höchstens 1.200 Zeichen enthalten.');
      }
      job.feedback=this.withoutSecrets(payload.text.trim());
      await this.save(job,true);
      return json({job:uiJob(job,true)});
    }
    if(action==='stop'){
      if(!ACTIVE.has(job.phase)&&job.phase!=='blocked'||job.phase==='publishing'){
        throw new JobError(409,'Dieser Auftrag kann derzeit nicht angehalten werden.');
      }
      job.paused=true;
      this.log(job,'Entwicklung angehalten. Ein laufender Schritt kann noch abschließen.');
    }else if(action==='resume'){
      if(busy)throw new JobError(409,'Der aktuelle Schritt wird noch abgeschlossen.');
      if(!job.paused&&job.phase!=='blocked')throw new JobError(409,'Dieser Auftrag ist nicht unterbrochen.');
      job.paused=false;
      this.move(job,job.phase==='blocked'?job.resumePhase:job.phase,'Entwicklung aus gespeichertem Stand fortgesetzt.');
      if(job.phase==='testing'&&job.test?.status==='pending')job.test.started=this.now();
    }else{
      if(busy)throw new JobError(409,'Der aktuelle Schritt wird noch abgeschlossen.');
      if(action==='approve'){
        if(job.phase!=='review'||job.test?.status!=='passed'||job.test.sha!==job.sha||job.archive?.sha!==job.sha){
          throw new JobError(409,'Für diesen Stand liegt kein bestandenes Testpaket zur Freigabe vor.');
        }
        this.move(job,'publishing','Freigabe erteilt. Der Pull Request wird vorbereitet.');
      }else{
        if(!job.index||(!job.paused&&!EDITABLE.has(job.phase))){
          throw new JobError(409,'Halte die Entwicklung vor einer manuellen Änderung an.');
        }
        if(action==='edit'){
          if(!isEditable(payload?.path)||!(typeof payload.content==='string'||payload.content===null)){
            throw new JobError(400,'Ungültiger oder geschützter Dateipfad.');
          }
          if(payload.content!==this.withoutSecrets(payload.content))throw new JobError(400,'Die Datei enthält Zugangsdaten.');
          const updated=await applyActions(this.git,job.base,job.changes,[{
            path:payload.path,operation:payload.content===null?'delete':'write',content:payload.content
          }]);
          if(!updated.length)throw new JobError(409,'Der Auftrag benötigt mindestens eine Änderung gegenüber der Basis.');
          job.changes=updated;
          this.log(job,'Manuelle Änderung: '+payload.path);
        }else{
          const target=job.history.find(entry=>entry.sha===payload?.sha&&entry.testStatus==='passed');
          if(!target||target.sha===job.sha)throw new JobError(409,'Wähle einen früheren, erfolgreich getesteten Stand.');
          job.restoreSha=target.sha;
          this.log(job,'Wiederherstellung angefordert: '+target.sha.slice(0,12));
        }
        await this.removeArchive(job);
        job.paused=false;
        job.attempt=1;
        this.clearSources(job);
        this.clearTest(job);
        this.move(job,action==='edit'?'committing':'restoring');
      }
    }
    await this.save(job);
    await this.schedule();
    return json({job:uiJob(job,true,busy)});
  }

  archiveKey(job,index) {
    return 'archive:'+job.id+':'+job.sha+':'+index;
  }

  async removeArchive(job) {
    if(!job.archive)return;
    const keys=Array.from({length:job.archive.parts},(_,index)=>this.archiveKey(job,index));
    await this.storage.delete(keys);
  }

  async alarm() {
    const job=await this.serial(async()=>{
      if(this.running){
        await this.storage.setAlarm(this.now()+INTERRUPTED_LEASE);
        return null;
      }
      const entry=(await this.jobs()).filter(item=>item.nextAt!==null&&item.nextAt<=this.now())
        .sort((a,b)=>a.nextAt-b.nextAt)[0];
      if(!entry){
        await this.schedule();
        return null;
      }
      const candidate=await this.storage.get(JOB_KEY+entry.view.id);
      if(!candidate)return null;
      // The persisted wake-up lets another instance retry a step after an eviction.
      candidate.nextAt=this.now()+INTERRUPTED_LEASE;
      await this.save(candidate);
      await this.schedule();
      this.running=candidate.id;
      return candidate;
    });
    if(!job)return;
    try{
      await this.step(job);
    }catch(error){
      this.onStepError(job,error);
    }finally{
      await this.serial(async()=>{
        this.running=null;
        const latest=await this.storage.get(JOB_KEY+job.id);
        job.paused=latest.paused;
        if(latest.logs.at(-1)?.message!==job.logs.at(-1)?.message&&latest.paused){
          this.log(job,'Entwicklung bleibt angehalten.');
        }
        const recorded=['passed','failed'].includes(job.test?.status)&&job.test.status!==latest.test?.status;
        await this.save(job,recorded);
        await this.schedule();
      });
    }
  }

  onStepError(job,error) {
    const phase=job.phase;
    const message=publicMessage(error,this.env);
    const retry=error.retryable===true||error.transient===true||error.name==='TypeError';
    job.failures++;
    job.error=message;
    if(error instanceof AgentOutputError)job.agentRetryHint=message;
    this.log(job,message,'error');
    if(retry&&job.failures<TRANSIENT_ATTEMPTS){
      const providerDelay=Math.max(0,Number(error.retryAfter)*1000||0,Number(error.retryAt)-this.now()||0);
      // A provider reset time is a lower bound, not a suggestion to retry early.
      const delay=Math.max(providerDelay,Math.min(90_000,3000*2**job.failures),error.kind==='quota'?60_000:0);
      job.nextAt=this.now()+delay;
      if(error.kind==='quota'||error.kind==='upstream')this.log(job,'Zwischenstand gespeichert. Automatische Fortsetzung frühestens nach '+Math.ceil(delay/1000)+' Sekunden.','info');
      return;
    }
    job.resumePhase=phase;
    job.phase='blocked';
    this.log(job,'Zwischenstand gespeichert. Nach Behebung der Ursache kann der Auftrag fortgesetzt werden.','warning');
  }

  async step(job) {
    // Fetch on the persisted job, not the planning copy: a provider cooldown
    // must not discard successful reads. The existing final save persists them.
    if(['planning','repairing','coding'].includes(job.phase)&&job.sourceLookups?.length){
      await cacheSourceLookups(this.env,this.git,job);
    }
    switch(job.phase){
      case 'queued':
        job.base=await this.git.snapshot();
        this.move(job,'indexing','Ausgangsstand '+job.base.sha.slice(0,12)+' eingelesen.');
        break;
      case 'indexing':
        job.index=await projectIndex(this.git,job.base);
        this.move(job,'planning','Dateien und Querverweise erfasst.');
        break;
      case 'planning':
      case 'repairing': {
        const repair=job.phase==='repairing';
        const lessons=relevantLessons(await this.memory(),job.task,job.id);
        const work=await planWork(this.env,this.git,{...job,lessons},this.modelFor(job),repair);
        if(work.sourceLookups){
          this.queueLookups(job,work);
          break;
        }
        this.clearSources(job);
        const steps=work.steps.map(step=>this.withoutSecrets(step));
        job.plan=repair?[...job.plan,...steps.map(step=>'Korrektur: '+step)].slice(-30):steps;
        job.work=work.files;
        delete job.qualityReview;
        
        job.cursor=0;
        job.reads=[];
        job.readRounds=0;
        this.move(job,'coding',repair?'Korrekturschritte geplant.':'Entwicklungsplan gespeichert.');
        break;
      }
      case 'coding':
        await this.performCode(job);
        break;
      case 'restoring':
        await this.restore(job);
        break;
      case 'committing':
        await this.commit(job);
        break;
      case 'testing':
        await this.test(job);
        break;
      case 'packaging':
        await this.package(job);
        break;
      case 'publishing':
        await this.publish(job);
        break;
    }
  }

  clearSources(job) {
    delete job.sourceLookups;
    delete job.sourceFetched;
    delete job.sourceHistory;
    delete job.sourceRequests;
    delete job.sourceRounds;
  }

  queueLookups(job,{sourceLookups:lookups,sourceHistory=[],sourceRequests=[]}) {
    const rounds=job.sourceRounds??(job.sourceLookups?.length?1:0);
    if(rounds>=SOURCE_ROUNDS||!Array.isArray(lookups)||lookups.length<1||lookups.length>2){
      throw new AgentOutputError('Das Modell hat das Limit für Quellcode-Abfragen erreicht.');
    }
    job.sourceLookups=lookups;
    delete job.sourceFetched;
    job.sourceHistory=sourceHistory;
    job.sourceRequests=sourceRequests;
    job.sourceRounds=rounds+1;
    const description=lookups.map(request=>request.operation==='read'?request.path+':'+request.start+'-'+request.end:
      request.operation==='list'?'Dateiliste '+(request.prefix||'Repository'):'Suche '+request.query).join(' · ');
    const retryHint=job.agentRetryHint;
    this.move(job,job.phase,'Quellkontext angefordert ('+job.sourceRounds+'/'+SOURCE_ROUNDS+'). '+description);
    if(retryHint)job.agentRetryHint=retryHint;
  }

  async performCode(job) {
    if(job.cursor>=job.work.length){
      if(!job.changes.length){
        if(!job.emptyReplanned){
          job.emptyReplanned=true;
          delete job.qualityReview;
          this.clearSources(job);
          this.move(job,'planning','Keine Codeänderung entstanden; einmalige Neuplanung.');
          job.agentRetryHint='Der bisherige Plan erzeugte keine Codeänderung. Plane die notwendige konkrete Implementierung und verwende aktuelle Quelldaten.';
          return;
        }
        throw new JobError(409,'Der Auftrag hat auch nach der Neuplanung keine Änderungen am Quellcode ergeben.');
      }
      await this.performQualityReview(job);
      return;
    }
    const result=await codeFile(this.env,this.git,job,this.modelFor(job));
    if(result.sourceLookups){
      this.queueLookups(job,result);
      return;
    }
    if(result.reads){
      if(result.sourceHistory?.length){
        job.sourceHistory=result.sourceHistory;
        job.sourceRequests=result.sourceRequests;
        delete job.sourceLookups;
        delete job.sourceFetched;
      }
      job.reads=result.reads;
      job.readRounds=(job.readRounds||0)+1;
      this.move(job,'coding');
      return;
    }
    const path=job.work[job.cursor].path;
    try{
      if(job.qualityReview?.repairs&&!result.actions.length)throw new JobError(409,'Qualitätskorrektur benötigt eine tatsächliche Änderung am vorgemerkten Code.');
      if(result.actions.length){
        const after=await applyActions(this.git,job.base,job.changes,result.actions,{allowedPaths:[path],checkSyntax:true});
        if(job.qualityReview?.repairs && JSON.stringify(after)===JSON.stringify(job.changes))throw new JobError(409,'Qualitätskorrektur hat die aktuelle Datei nicht geändert.');
        if(after.some(change=>change.content!==this.withoutSecrets(change.content)))throw new JobError(400,'Eine Änderung enthält Zugangsdaten.');
        job.changes=after;
      }
    }catch(error){
      if(error.status>=400&&error.status<500){
        job.work[job.cursor].instruction=(job.work[job.cursor].instruction+'\nLetzte Änderung abgelehnt: '+publicMessage(error,this.env)).slice(-1700);
        throw new AgentOutputError(publicMessage(error,this.env));
      }
      throw error;
    }
    if(result.actions.length){
      const summary=this.withoutSecrets(path+': '+(result.summary||'Datei bearbeitet'));
      job.summary=[job.summary,summary].filter(Boolean).join('\n').slice(-6500);
      this.log(job,summary);
    }
    this.clearSources(job);
    job.cursor++;
    job.reads=[];
    job.readRounds=0;
    this.move(job,'coding');
  }
    
  async performQualityReview(job) {
    const review=job.qualityReview||{cursor:0,repairs:0};
    job.qualityReview=review;
    if(review.cursor>=job.changes.length){
      this.move(job,'committing','KI-Qualitätsprüfung abgeschlossen (keine ausgeführten Funktionstests).');
      return;
    }
    const path=job.changes[review.cursor].path;
    const result=await reviewFile(this.env,this.git,job,this.modelFor(job),path);
    if(result.sourceLookups){
      this.queueLookups(job,result);
      return;
    }
    this.clearSources(job);
    this.log(job,'KI-Qualitätsprüfung '+path+': '+result.finding,result.verdict==='pass'?'info':'warning');
    if(result.verdict==='pass'){
      review.cursor++;
      this.move(job,'coding');
      return;
    }
    if(result.verdict==='uncertain'||review.repairs>=QUALITY_REPAIRS){
      this.move(job,'failed');
      job.error='KI-Qualitätsprüfung nicht bestanden: '+this.withoutSecrets(result.finding);
      this.log(job,job.error,'error');
      return;
    }
    review.repairs++;
    review.cursor=0;
    job.work=[{path,instruction:'Korrigiere ausschließlich den bereits vorgemerkten Kandidaten dieser Datei. Bereits ausgeführte Einfügungen nicht wiederholen. Befund: '+this.withoutSecrets(result.finding)}];
    job.cursor=0;
    job.reads=[];
    job.readRounds=0;
    this.move(job,'coding','Automatische Qualitätskorrektur '+review.repairs+' von '+QUALITY_REPAIRS+'.');
  }


  prepareTest(job,{branch,sha,treeSha}) {
    job.branch=branch;
    job.sha=sha;
    job.treeSha=treeSha;
    job.test={status:'pending',sha,nonce:crypto.randomUUID(),stage:'status',started:this.now(),log:''};
    this.move(job,'testing','Entwicklungscommit '+sha.slice(0,12)+' wartet auf isolierte Tests.');
  }

  async commit(job) {
    const result=await this.git.commit({
      id:job.id,base:job.base,parent:job.sha,fromBase:true,changes:job.changes,
      message:'HotteAI-Entwicklung: '+job.id+' / Versuch '+job.attempt
    });
    this.prepareTest(job,result);
  }

  async restore(job) {
    const target=job.history.find(entry=>entry.sha===job.restoreSha&&entry.testStatus==='passed');
    if(!target)throw new JobError(409,'Der getestete Zielstand ist nicht verfügbar.');
    const restored=await this.git.snapshot(target.sha);
    const original=new Map(job.base.files.map(file=>[file.path,file]));
    const desired=new Map(restored.files.map(file=>[file.path,file]));
    const files=[...new Set([...original.keys(),...desired.keys()])].filter(path=>
      original.get(path)?.sha!==desired.get(path)?.sha&&isEditable(path)
    );
    const changes=await Promise.all(files.map(async path=>({
      path,content:desired.has(path)?await this.git.readFile(desired.get(path).sha):null
    })));
    const result=await this.git.commit({
      id:job.id,base:job.base,parent:job.sha,changes:[],targetTree:restored.treeSha,
      message:'HotteAI-Wiederherstellung: '+job.restoreSha
    });
    job.changes=changes;
    job.summary='Wiederhergestellter Stand '+target.sha+'.';
    this.prepareTest(job,result);
  }

  async test(job) {
    const test=job.test;
    const input={sha:job.sha,branch:job.branch,base:job.base,nonce:test.nonce,runId:test.runId};
    if(test.stage==='status'){
      await this.git.writeTestStatus({sha:job.sha,status:'pending'});
      test.stage='dispatch';
      this.move(job,'testing');
      return;
    }
    if(test.stage==='dispatch'){
      const run=await this.git.startTests(input);
      test.runId=run||undefined;
      test.stage='poll';
      test.started=this.now();
      this.move(job,'testing','GitHub Actions wurde gestartet.');
      job.nextAt=this.now()+5000;
      return;
    }
    if(test.stage==='poll'){
      const outcome=await this.git.pollTests(input);
      if(outcome.runId)test.runId=outcome.runId;
      if(outcome.url)test.url=outcome.url;
      if(outcome.log)test.log=this.withoutSecrets(outcome.log).slice(-16_000);
      if(Array.isArray(outcome.checks)){
        test.checks=outcome.checks.filter(check=>Object.hasOwn(CHECK_LABELS,check?.name)&&Object.hasOwn(CHECK_RESULT,check?.status))
          .slice(0,3).map(({name,status})=>({name,status}));
      }
      if(outcome.status==='pending'){
        if(this.now()-test.started>TEST_TIMEOUT)throw new JobError(504,'Für GitHub Actions liegt noch kein abgeschlossenes Ergebnis vor.');
        job.nextAt=this.now()+15_000;
        job.failures=0;
        return;
      }
      if(!['passed','failed'].includes(outcome.status))throw new JobError(502,'GitHub Actions hat kein gültiges Testergebnis geliefert.');
      test.outcome=outcome.status;
      test.stage='record';
      this.move(job,'testing');
      return;
    }
    const passed=test.outcome==='passed';
    await this.git.writeTestStatus({sha:job.sha,status:passed?'success':'failure',url:test.url});
    test.status=test.outcome;
    if(!passed){
      const failure=this.withoutSecrets(test.log).trim().slice(-440);
      job.testFailures=[...(job.testFailures||[]),failure||'Die isolierte Prüfung ist fehlgeschlagen.'].slice(-3);
    }
    job.history=[...job.history.filter(entry=>entry.sha!==job.sha),{
      sha:job.sha,treeSha:job.treeSha,testStatus:test.status,at:this.now(),url:test.url
    }].slice(-30);
    if(passed){
      this.move(job,'packaging','Der Entwicklungscommit hat die isolierten Tests bestanden.');
    }else if(job.attempt<TEST_ATTEMPTS){
      job.attempt++;
      this.move(job,'repairing','Tests fehlgeschlagen. Die automatische Fehlerkorrektur startet.');
    }else{
      this.move(job,'failed');
      job.error='Die isolierten Tests sind nach drei Entwicklungsversuchen fehlgeschlagen.';
      this.log(job,job.error,'error');
    }
  }

  async package(job) {
    const snapshot=await this.git.snapshot(job.sha);
    if(snapshot.sha!==job.test.sha||job.test.status!=='passed')throw new JobError(409,'Der Quellstand stimmt mit dem getesteten Commit nicht überein.');
    const secrets=secretValues(this.env);
    const decoder=new TextDecoder();
    const archive=await projectZip(this.git,snapshot,reportFor(job,snapshot),{validateBlob:({path,bytes})=>{
      const text=decoder.decode(bytes);
      if(secrets.some(secret=>path.includes(secret)||text.includes(secret))){
        throw new JobError(409,'Eine Release-Datei enthält einen geschützten Zugangswert.');
      }
    }});
    const parts=Math.ceil(archive.length/ARCHIVE_CHUNK);
    for(let index=0;index<parts;index++){
      await this.storage.put(this.archiveKey(job,index),archive.slice(index*ARCHIVE_CHUNK,(index+1)*ARCHIVE_CHUNK));
    }
    job.archive={sha:job.sha,parts};
    this.move(job,'review','Getestetes Release-Paket erstellt. Manuelle Freigabe steht aus.');
  }

  async publish(job) {
    const basis=await this.git.snapshot();
    if(basis.sha!==job.base.sha)throw new JobError(409,'Der Basisbranch hat sich geändert. Starte einen neuen Auftrag auf dem aktuellen Stand.');
    const candidate=await this.git.snapshot(job.branch);
    if(candidate.sha!==job.sha||job.test.sha!==candidate.sha||job.test.status!=='passed'){
      throw new JobError(409,'Der Entwicklungsbranch wurde seit den Tests geändert.');
    }
    job.pr=await this.git.pullRequest({
      branch:job.branch,sha:job.sha,title:'HotteAI: '+job.task.replace(/\s+/g,' ').slice(0,90),
      body:reportFor(job,candidate)
    });
    this.move(job,'approved','Pull Request erstellt. Die Veröffentlichung erfolgt nach Prüfung in GitHub.');
  }
}

function validStatus(status) {
  return Number.isInteger(status)&&status>=400&&status<=599?status:502;
}
