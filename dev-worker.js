export {DevelopmentJobs} from './dev/jobs.js';

const DEFAULT_ORIGIN='https://tonikausbrbannerh-ops.github.io';

function equals(a,b) {
  if(typeof a!=='string'||a.length!==b.length)return false;
  let difference=0;
  for(let i=0;i<a.length;i++)difference|=a.charCodeAt(i)^b.charCodeAt(i);
  return difference===0;
}

export default {
  async fetch(request,env) {
    const origin=request.headers.get('Origin');
    const allowed=env.DEV_FRONTEND_ORIGIN||DEFAULT_ORIGIN;
    const cors=new Headers({'Cache-Control':'no-store','Vary':'Origin','X-Content-Type-Options':'nosniff'});
    if(origin===allowed){
      cors.set('Access-Control-Allow-Origin',origin);
      cors.set('Access-Control-Allow-Methods','GET, POST, OPTIONS');
      cors.set('Access-Control-Allow-Headers','Authorization, Content-Type');
      cors.set('Access-Control-Expose-Headers','Content-Disposition');
    }
    const error=(message,status)=>Response.json({error:message},{status,headers:cors});
    if(!/^\/api\/dev(?:\/|$)/.test(new URL(request.url).pathname))return error('Unbekannter Endpunkt.',404);
    if(origin!==allowed)return error('Nicht erlaubter Ursprung.',403);
    if(request.method==='OPTIONS')return new Response(null,{status:204,headers:cors});
    if(typeof env.DEV_ACCESS_TOKEN!=='string'||env.DEV_ACCESS_TOKEN.length<24||!env.DEV_JOBS){
      return error('Der Entwicklungsworker ist noch nicht eingerichtet.',503);
    }
    if(!equals(request.headers.get('Authorization'),'Bearer '+env.DEV_ACCESS_TOKEN)){
      return error('Falscher privater Entwicklungszugang.',401);
    }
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
