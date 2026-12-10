import {VERSION} from './math.js';
export {DevelopmentJobs} from './dev/jobs.js';

const DEFAULT_ORIGIN='https://tonikausbrbannerh-ops.github.io';
const LOCAL_HOSTS=new Set(['localhost','127.0.0.1','[::1]']);

function allowedOrigin(value) {
  if(value==null||value==='')return DEFAULT_ORIGIN;
  if(typeof value!=='string')return null;
  const configured=value.trim();
  if(!/^https?:\/\/[^/?#\\@\s]+\/?$/i.test(configured))return null;
  try{
    const url=new URL(configured);
    if(url.protocol==='http:'&&!LOCAL_HOSTS.has(url.hostname))return null;
    return url.origin;
  }catch{return null}
}

function equals(a,b) {
  if(typeof a!=='string'||a.length!==b.length)return false;
  let difference=0;
  for(let i=0;i<a.length;i++)difference|=a.charCodeAt(i)^b.charCodeAt(i);
  return difference===0;
}

export default {
  async fetch(request,env) {
    const origin=request.headers.get('Origin');
    const allowed=allowedOrigin(env.DEV_FRONTEND_ORIGIN);
    const cors=new Headers({'Cache-Control':'no-store','Vary':'Origin','X-Content-Type-Options':'nosniff','X-HotteAI-Version':VERSION});
    if(allowed&&origin===allowed){
      cors.set('Access-Control-Allow-Origin',allowed);
      cors.set('Access-Control-Allow-Methods','GET, POST, OPTIONS');
      cors.set('Access-Control-Allow-Headers','Authorization, Content-Type');
      cors.set('Access-Control-Expose-Headers','Content-Disposition, X-HotteAI-Version');
    }
    const error=(message,status)=>Response.json({error:message},{status,headers:cors});
    if(!/^\/api\/dev(?:\/|$)/.test(new URL(request.url).pathname))return error('Unbekannter Endpunkt.',404);
    if(!allowed)return error('DEV_FRONTEND_ORIGIN muss eine HTTPS-Origin ohne Seitenpfad oder eine lokale HTTP-Origin sein.',503);
    if(origin!==allowed)return error('Nicht erlaubter Ursprung.',403);
    if(request.method==='OPTIONS')return new Response(null,{status:204,headers:cors});
    if(typeof env.DEV_ACCESS_TOKEN!=='string'||env.DEV_ACCESS_TOKEN.length<24){
      return error('Das Cloudflare-Secret DEV_ACCESS_TOKEN fehlt oder ist zu kurz.',503);
    }
    if(!equals(request.headers.get('Authorization'),'Bearer '+env.DEV_ACCESS_TOKEN)){
      return error('Falscher privater Entwicklungszugang.',401);
    }
    if(!env.DEV_JOBS)return error('Die Durable-Object-Bindung DEV_JOBS fehlt im Entwicklungsworker.',503);
    try{
      const object=env.DEV_JOBS.get(env.DEV_JOBS.idFromName('hotteai-development'));
      const response=await object.fetch(request);
      const headers=new Headers(response.headers);
      for(const [name,value] of cors)headers.set(name,value);
      return new Response(response.body,{status:response.status,headers});
    }catch{
      return error('Der Entwicklungsspeicher ist vorübergehend nicht erreichbar.',503);
    }
  }
};
