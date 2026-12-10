import {
  applyLocalAgentTask, createLocalAgentTask, diffLocalAgentTask, exportLocalAgentCandidate, getLocalAgentTask,
  rollbackLocalAgentTask, runLocalAgentTask, stopLocalAgentTask
} from './local-agent.js';

const PHASE = {
  queued:'Auftrag gespeichert', planning:'Projekt analysieren und planen', coding:'Dateien bearbeiten',
  verifying:'Änderungen prüfen', repairing:'Fehler korrigieren', review:'Änderungen zur Freigabe bereit',
  paused:'Auftrag angehalten', blocked:'Auftrag unterbrochen', applied:'Änderungen übernommen',
  rolledBack:'Vorheriger Stand wiederhergestellt', failed:'Auftrag fehlgeschlagen'
};
const TERMINAL = new Set(['review','applied','rolledBack','failed']);
const TEST_STATUS = {passed:'Bestanden',failed:'Fehlgeschlagen',unavailable:'Nicht verfügbar',skipped:'Übersprungen'};

function testEndpoint(raw){
  const endpoint=new URL(raw);
  const local=['localhost','127.0.0.1','[::1]'].includes(endpoint.hostname);
  if(endpoint.protocol!=='https:'&&!(local&&endpoint.protocol==='http:')||
     endpoint.username||endpoint.password||endpoint.search||endpoint.hash||endpoint.pathname!=='/'){
    throw Error('Verwende die HTTPS-Adresse des Testdienstes oder HTTP auf localhost, jeweils ohne Zusatzpfad.');
  }
  return endpoint.origin;
}

export function initLocalAgentPanel({ask,beforeChange,afterChange,saveReport}){
  const get=id=>document.getElementById('devAgent'+id);
  let projectId='', task=null, running=null, action=false, readId=0, diffId=0, diffKey='';
  let allowedContext=new Set(), allowedRunner='';

  function show(message=''){
    get('Status').textContent=message||[PHASE[task?.phase],task?.error].filter(Boolean).join(' · ');
    get('Create').querySelector('button').disabled=Boolean(!projectId||running||action);
    get('Pause').hidden=!running;
    get('Resume').hidden=Boolean(!task||running||TERMINAL.has(task.phase));
    get('Apply').hidden=task?.phase!=='review';
    get('Rollback').hidden=task?.phase!=='applied';
    get('Report').hidden=!task?.report;
    for(const id of ['Apply','Rollback','Resume'])get(id).disabled=Boolean(running||action);
    const plan=(task?.plan||[]).map(step=>{
      const li=document.createElement('li');
      li.textContent=typeof step==='string'?step:step.title||step.text||'';
      return li;
    });
    get('Plan').replaceChildren(...plan);
    get('Plan').hidden=!plan.length;
    const checks=(task?.checks||[]).map(check=>
      [check.name,TEST_STATUS[check.status]||check.status,check.detail||check.log].filter(Boolean).join(' · '));
    const log=(task?.log||[]).slice(-12)
      .map(entry=>typeof entry==='string'?entry:entry.message||'').filter(Boolean);
    get('Checks').textContent=[...checks,...log].join('\n');
    get('ChecksWrap').hidden=!get('Checks').textContent;
    get('Summary').textContent=task?.summary||'';
    get('Summary').hidden=!task?.summary;
    const showDiff=Boolean(task?.changes?.length&&task.phase==='review');
    get('DiffWrap').hidden=!showDiff;
    if(!showDiff){diffKey='';diffId++;return}
    const key=projectId+':'+task.id+':'+task.updatedAt;
    if(key===diffKey)return;
    diffKey=key;
    const sequence=++diffId;
    get('Diff').textContent='Vergleich wird erstellt …';
    void diffLocalAgentTask(projectId).then(
      patch=>{if(sequence===diffId)get('Diff').textContent=patch||'Keine Änderungen.'},
      error=>{if(sequence===diffId)get('Diff').textContent=error.message}
    );
  }

  async function setProject(id){
    if(id===projectId)return;
    running?.controller.abort();
    projectId=id||'';
    task=null;allowedContext=new Set();allowedRunner='';
    get('Sharing').hidden=true;
    const sequence=++readId;
    show();
    if(!projectId)return;
    try{
      const latest=await getLocalAgentTask(projectId);
      if(sequence===readId){task=latest;show()}
    }catch(error){if(sequence===readId)show(error.message)}
  }

  function confirmContext({paths,sourcePaths}){
    const files=[...new Set((paths||[]).map(path=>typeof path==='string'?path:path.path))].filter(Boolean);
    const sources=new Set(sourcePaths||[]);
    const descriptions=files.map(path=>path+(sources.has(path)?' · Quelltextauszug':' · Dateipfad'));
    get('Sharing').textContent=files.length?descriptions.join('\n'):'Auftrag und Projektübersicht';
    get('Sharing').hidden=false;
    const scope=files.length?descriptions:['@Auftrag und Projektübersicht'];
    if(scope.every(path=>allowedContext.has(path)))return true;
    const display=descriptions.slice(0,22).join('\n');
    const further=files.length>22?'\nWeitere '+(files.length-22)+' Pfade stehen im Programmierbereich.':'';
    const consent=confirm('Ausgewählte Pfade und Quelltextausschnitte an ein freigegebenes kostenloses Programmiermodell senden?\n\n'+
      (display||'Auftrag und Projektübersicht')+further);
    if(consent)for(const path of scope)allowedContext.add(path);
    return consent;
  }

  async function runTests({projectId:id,changes,signal,expectedRevision}){
    const url=get('TestUrl').value.trim(), token=get('TestToken').value.trim();
    if(!url||!token)return {status:'unavailable',log:'Kein isolierter Testdienst verbunden.'};
    try{
      const endpoint=testEndpoint(url);
      if(allowedRunner!==endpoint){
        if(!confirm('Die ausgewählten Kandidatendateien als ZIP an deinen isolierten Testdienst senden?\n\n'+endpoint)){
          return {status:'unavailable',log:'Der ZIP-Transfer zum Testdienst wurde abgelehnt.'};
        }
        allowedRunner=endpoint;
      }
      const zip=await exportLocalAgentCandidate(id,changes,{signal,expectedRevision});
      const deadline=AbortSignal.timeout(210_000);
      const response=await fetch(endpoint+'/test',{
        method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/zip'},
        body:zip,signal:signal?AbortSignal.any([signal,deadline]):deadline,
        credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer'
      });
      const data=await response.json();
      if(!response.ok||!['passed','failed','unavailable'].includes(data?.status)){
        return {status:'unavailable',log:data?.error||'Der Testdienst hat keinen gültigen Testlauf gemeldet.'};
      }
      return data;
    }catch(error){
      signal?.throwIfAborted();
      return {status:'unavailable',log:error instanceof TypeError?'Der isolierte Testdienst ist nicht erreichbar.':error.message};
    }
  }

  async function run(){
    if(!projectId||!task||running||action)return;
    const id=projectId,controller=new AbortController();
    const session={id,controller};
    running=session;
    show();
    let failure='';
    try{
      const result=await runLocalAgentTask(id,{
        ask,confirmContext,runTests,signal:controller.signal,
        onUpdate:update=>{if(projectId===id&&running===session){task=update;show()}}
      });
      if(projectId===id&&result)task=result;
    }catch(error){
      if(projectId===id&&!controller.signal.aborted)failure=error.message;
    }finally{
      if(running===session)running=null;
      if(projectId===id){
        const current=await getLocalAgentTask(id).catch(()=>null);
        if(projectId===id){if(current)task=current;show(failure)}
      }else show();
    }
  }

  get('Create').onsubmit=async event=>{
    event.preventDefault();
    if(!projectId||running||action)return;
    const id=projectId, text=get('Task').value.trim();
    if(!text)return;
    if(task&&!confirm('Einen neuen Auftrag für dieses Projekt anlegen? Der Auftrag und ein Entwurf im Programmierbereich werden ersetzt.'))return;
    action=true;
    show();
    let failure='';
    try{
      const created=await createLocalAgentTask(id,text);
      if(projectId!==id)return;
      task=created;
      get('Task').value='';
      allowedContext=new Set();allowedRunner='';
      get('Sharing').hidden=true;
    }catch(error){failure=error.message}
    finally{action=false;show(failure)}
    if(failure)return;
    void run();
  };
  get('Pause').onclick=()=>{
    if(!running)return;
    const id=running.id;
    running.controller.abort();
    void stopLocalAgentTask(id).then(update=>{if(projectId===id&&update){task=update;show()}},error=>show(error.message));
  };
  get('Resume').onclick=()=>void run();
  async function commit(change,message){
    if(!projectId||running||action||!beforeChange()||!confirm(message))return;
    const id=projectId;
    action=true;
    show();
    let failure='';
    try{
      const updated=await change(id);
      if(projectId===id){task=updated;await afterChange();}
    }catch(error){failure=error.message}
    finally{action=false;show(failure)}
  }
  get('Apply').onclick=()=>void commit(applyLocalAgentTask,
    'Die Vorschläge in die lokale Projektkopie übernehmen?'+
    (task?.checks?.some(check=>check.status==='skipped')?' Übersprungene Ausführungstests stehen im Prüfprotokoll.':''));
  get('Rollback').onclick=()=>void commit(rollbackLocalAgentTask,'Den Projektstand vor der letzten KI-Übernahme wiederherstellen?');
  get('Report').onclick=()=>{if(task?.report)saveReport(task.report)};

  return {setProject};
}
