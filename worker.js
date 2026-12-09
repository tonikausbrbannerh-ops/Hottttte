const ORIGIN='https://tonikausbrbannerh-ops.github.io';
const MODELS=new Set(['openai/gpt-oss-20b','openai/gpt-oss-120b']);
const BASE='https://api.groq.com/openai/v1';
function headers(origin){return {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Vary':'Origin',...(origin===ORIGIN?{'Access-Control-Allow-Origin':ORIGIN,'Access-Control-Allow-Methods':'GET, POST, OPTIONS','Access-Control-Allow-Headers':'Authorization, Content-Type'}:{})}}
function json(origin,data,status=200){return new Response(JSON.stringify(data),{status,headers:headers(origin)})}
function equal(a,b){if(typeof a!=='string'||typeof b!=='string'||a.length!==b.length)return false;let d=0;for(let i=0;i<a.length;i++)d|=a.charCodeAt(i)^b.charCodeAt(i);return d===0}
export default {async fetch(req,env){
 const origin=req.headers.get('Origin');const path=new URL(req.url).pathname;
 if(origin!==ORIGIN)return json(origin,{error:'Nicht erlaubter Ursprung.'},403);
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers:headers(origin)});
 if(!env.GROQ_API_KEY||!env.APP_TOKEN||env.APP_TOKEN.length<24)return json(origin,{error:'Server-Secrets fehlen oder Zugangscode ist zu kurz.'},503);
 if(!equal(req.headers.get('Authorization'),'Bearer '+env.APP_TOKEN))return json(origin,{error:'Falscher privater Zugangscode.'},401);
 try{
  const auth={Authorization:'Bearer '+env.GROQ_API_KEY,'Content-Type':'application/json'};
  if(path==='/health'&&req.method==='GET'){
   const check=await fetch(BASE+'/models',{headers:auth,signal:AbortSignal.timeout(12000)});
   if(!check.ok)return json(origin,{error:'Groq-Zugang nicht gültig oder nicht verfügbar (HTTP '+check.status+').'},502);
   const list=await check.json();if(!list.data?.some(m=>MODELS.has(m.id)))return json(origin,{error:'Kein unterstütztes Modell für diesen API-Zugang verfügbar.'},502);
   return json(origin,{ok:true});
  }
  if(path!=='/chat'||req.method!=='POST')return json(origin,{error:'Unbekannter Endpunkt.'},404);
  if(Number(req.headers.get('Content-Length')||0)>100000)return json(origin,{error:'Anfrage zu groß.'},413);
  const raw=await req.text();if(raw.length>100000)return json(origin,{error:'Anfrage zu groß.'},413);
  let b;try{b=JSON.parse(raw)}catch{return json(origin,{error:'Ungültiges JSON.'},400)}
  if(!b||!MODELS.has(b.model)||!Array.isArray(b.messages)||!b.messages.length||b.messages.length>100||b.messages.some(m=>!m||!['system','user','assistant'].includes(m.role)||typeof m.content!=='string'||m.content.length>25000)||b.messages.reduce((n,m)=>n+m.content.length,0)>26000)return json(origin,{error:'Ungültige Anfrage oder zu viel Kontext.'},400);
  const research=b.research===true;
  if(research&&env.ENABLE_WEB!=='true')return json(origin,{error:'Web-Recherche ist deaktiviert. Prüfe zuerst die Groq-Toolpreise und setze ENABLE_WEB=true im Worker, wenn gewünscht.'},403);
  const payload={model:b.model,messages:b.messages.map(({role,content})=>({role,content})),temperature:Math.max(0,Math.min(1.2,Number(b.temperature)||0.6)),reasoning_effort:research?'low':b.deep?'high':'medium',max_completion_tokens:b.deep?6500:3500,stream:false};
  if(research){payload.tools=[{type:'browser_search'}];payload.tool_choice='required'}
  const result=await fetch(BASE+'/chat/completions',{method:'POST',headers:auth,body:JSON.stringify(payload),signal:AbortSignal.timeout(150000)});
  if(!result.ok){let msg=result.status===429?'Groq-Kontingent erreicht. Versuche es später oder wähle das kleinere Modell.':result.status===401?'Groq-Schlüssel ungültig.':result.status===403?'Modell oder Werkzeug für diesen Zugang nicht freigegeben.':'Groq-Anfrage fehlgeschlagen (HTTP '+result.status+').';return json(origin,{error:msg},result.status===429?429:502)}
  const data=await result.json(),choice=data.choices?.[0],message=choice?.message;
  const sources=[];for(const a of message?.annotations||[]){const c=a.url_citation||a;if(typeof c.url==='string'&&/^https?:\/\//i.test(c.url)&&!sources.some(s=>s.url===c.url))sources.push({url:c.url,title:String(c.title||c.url).slice(0,300)})}
  return json(origin,{text:typeof message?.content==='string'?message.content:'',finish:choice?.finish_reason,sources});
 }catch(e){return json(origin,{error:e.name==='TimeoutError'||e.name==='AbortError'?'Zeitlimit beim KI-Anbieter erreicht.':'Serverfehler. Konfiguration prüfen.'},502)}
}};
