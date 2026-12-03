import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const ID=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,191}$/;
const CODE=/^[A-Z][A-Z0-9_]{0,63}$/;
const fail=code=>Object.assign(new Error(code),{code});
const cleanCode=value=>typeof value==='string'&&CODE.test(value)?value:'ASP_PROCESS_FAILED';
const allowedStatus=new Set(['connecting','connected','disconnected','error']);

/** Owns only the local viewer child/handle; CLI and browser retain ASP/auth authority. */
export class AspSessions {
  constructor(config,{spawnProcess=spawn}={}) {
    this.config=config;this.spawnProcess=spawnProcess;this.current=undefined;this.disposed=false;
    if(!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(config.aspProfile))throw fail('INVALID_PROFILE');
    if(config.aspProfile===config.profile)throw fail('ASP_PROFILE_MUST_BE_SEPARATE');
    if(!Number.isInteger(config.aspLifetimeMs)||config.aspLifetimeMs<1000||config.aspLifetimeMs>3600000)throw fail('INVALID_LIFETIME');
    if(!Array.isArray(config.aspEmbedOrigins)||config.aspEmbedOrigins.some(x=>!validEmbedOrigin(x)))throw fail('INVALID_ORIGIN');
  }
  snapshot(){
    const r=this.current;
    return r?{id:r.id,desktop:r.desktop,region:r.region,state:r.state,...r.code?{code:r.code}:{}}:{state:'idle'};
  }
  async open(input,signal){
    if(this.disposed)throw fail('PLUGIN_UNLOADED');
    if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(x=>!['desktop','region','origin'].includes(x)))throw fail('INVALID_ARGUMENT');
    const {desktop,region,origin}=input;
    if(typeof desktop!=='string'||!ID.test(desktop)||!this.config.runtimeAllowlist.includes(desktop))throw fail('TARGET_NOT_ALLOWED');
    if(typeof region!=='string'||!/^[a-z]{2}-[a-z0-9-]{1,40}$/.test(region))throw fail('INVALID_REGION');
    if(!this.config.aspEmbedOrigins.includes(origin))throw fail('ORIGIN_NOT_ALLOWED');
    if(signal?.aborted)throw fail('CANCELLED');
    if(this.current&&!this.current.closed)throw fail('VIEWER_BUSY');
    let readyYes,readyNo,closedYes;
    const ready=new Promise((yes,no)=>{readyYes=yes;readyNo=no});void ready.catch(()=>{});
    const closed=new Promise(yes=>{closedYes=yes});
    const r={id:randomUUID(),desktop,region,state:'starting',closed:false,child:undefined,done:closed,readyYes,readyNo,readySettled:false,buffer:'',pipe:'',bytes:0,timer:undefined,killTimer:undefined};
    this.current=r;
    const stop=()=>{void this.stop(r.id)};
    signal?.addEventListener('abort',stop,{once:true});
    try{
      r.child=this.config.spawnAuthenticatedViewer?await this.config.spawnAuthenticatedViewer({desktop,region,origin,profile:this.config.aspProfile,timeout:this.config.aspLifetimeMs},signal):this.spawnProcess(this.config.nodePath,[this.config.cliPath,'--data-dir',this.config.dataDir,'--profile',this.config.aspProfile,'--output','jsonl','--no-input','--timeout',String(this.config.aspLifetimeMs),'asp','open','--desktop',desktop,'--region',region,'--viewer-fd','3','--embed-origin',origin],{shell:false,windowsHide:true,stdio:['ignore','pipe','pipe','pipe'],env:process.env});
      r.child.stderr.resume();
      r.child.stderr.on('error',()=>{});
      r.child.stdout.setEncoding('utf8');r.child.stdio[3].setEncoding('utf8');
      const pipeError=()=>{r.code='ASP_PIPE_FAILED';readyNo(fail(r.code));void this.stop(r.id)};
      r.child.stdout.on('error',pipeError);r.child.stdio[3].on('error',pipeError);
      r.child.stdout.on('data',chunk=>this.consume(r,chunk));
      r.child.stdio[3].on('data',chunk=>{
        if(r.readySettled)return;
        r.pipe+=chunk;
        if(r.pipe.length>4096){r.code='INVALID_HANDOFF';readyNo(fail(r.code));void this.stop(r.id);return}
        if(!r.pipe.includes('\n'))return;
        try{
          const packet=JSON.parse(r.pipe.trim()),url=new URL(packet.url);
          if(packet.schemaVersion!==1||packet.type!=='asp-viewer'||typeof packet.sessionId!=='string'||!ID.test(packet.sessionId)
            ||url.protocol!=='http:'||url.hostname!=='127.0.0.1'||!url.port||url.username||url.password||url.pathname!=='/'||url.search||!/^#[A-Za-z0-9_-]{43}$/.test(url.hash))throw fail('INVALID_HANDOFF');
          r.readySettled=true;r.state='viewer_ready';r.pipe='';clearTimeout(r.timer);
          readyYes({id:r.id,desktop,region,state:'viewer_ready',url:url.href});
        }catch{r.code='INVALID_HANDOFF';readyNo(fail(r.code));void this.stop(r.id)}
      });
      r.child.on('error',()=>{r.code='ASP_START_FAILED';readyNo(fail(r.code))});
      r.child.once('close',()=>{
        r.closed=true;clearTimeout(r.timer);clearTimeout(r.killTimer);r.pipe='';r.buffer='';
        signal?.removeEventListener('abort',stop);
        if(r.state!=='closed'){r.state=r.code?'error':'closed';}
        if(!r.readySettled)readyNo(fail(r.code||'ASP_START_FAILED'));
        closedYes();
      });
      r.timer=setTimeout(()=>{r.code='ASP_START_TIMEOUT';readyNo(fail(r.code));void this.stop(r.id)},45000);
      if(signal?.aborted)stop();
      const result=await ready;
      if(signal?.aborted){await this.stop(r.id);throw fail('CANCELLED')}
      return result;
    }catch(error){
      if(!r.child){r.closed=true;signal?.removeEventListener('abort',stop);closedYes()}
      await this.stop(r.id);throw fail(cleanCode(error.code));
    }
  }
  consume(r,chunk){
    r.bytes+=Buffer.byteLength(chunk);
    if(r.bytes>65536){r.code='ASP_OUTPUT_LIMIT';void this.stop(r.id);return}
    r.buffer+=chunk;
    if(r.buffer.length>16384){r.code='ASP_INVALID_RESPONSE';void this.stop(r.id);return}
    let end;
    while((end=r.buffer.indexOf('\n'))>=0){
      const line=r.buffer.slice(0,end);r.buffer=r.buffer.slice(end+1);
      try{
        const value=JSON.parse(line);
        if(value.schemaVersion!==1)continue;
        if(value.status==='error'){r.code=cleanCode(value.error?.code);r.state='error';if(!r.readySettled)r.readyNo(fail(r.code));}
        else if(value.type==='asp-session'&&allowedStatus.has(value.data?.status)){
          if(value.data.resourceId!==r.desktop||value.data.regionId!==r.region){r.code='ASP_TARGET_MISMATCH';void this.stop(r.id);return}
          r.state=value.data.status;
        }else if(value.status==='closed')r.state='closed';
      }catch{r.code='ASP_INVALID_RESPONSE';void this.stop(r.id);return}
    }
  }
  async stop(id){
    const r=this.current;
    if(!r||r.id!==id)throw fail('VIEWER_NOT_FOUND');
    if(!r.closed){
      r.state='closing';
      if(r.child){
        r.child.kill();
        r.killTimer??=setTimeout(()=>{if(!r.closed){r.code??='LOCAL_CLOSE_UNCONFIRMED';r.child.kill('SIGKILL')}},1500);
        r.killTimer.unref();
      }
      await r.done;
    }
    return this.snapshot();
  }
  async dispose(){this.disposed=true;if(this.current&&!this.current.closed)await this.stop(this.current.id)}
}
export function validEmbedOrigin(value){
  if(value==='dsh-app://app')return true;
  try{const u=new URL(value);return ['http:','https:'].includes(u.protocol)&&['127.0.0.1','[::1]','localhost'].includes(u.hostname)&&value===u.origin&&!u.username&&!u.password}catch{return false}
}

/** Private owner-only Fetch route: no handoff URL enters a model tool or layout. */
export function installAspRoutes(ctx,config){
  const viewers=new AspSessions(config);
  const reply=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json','Cache-Control':'no-store','Referrer-Policy':'no-referrer'}});
  ctx.effect(()=>()=>viewers.dispose(),'wuying ASP child lifetime');
  ctx.connection.fetch.register({path:'/api/wuying-asp/session',methods:['GET','POST'],requestBody:'buffered',async fetch(request){
    if(request.method==='GET')return reply(viewers.snapshot());
    try{
      if(request.headers.get('content-type')?.split(';')[0]!=='application/json')return reply({code:'INVALID_ARGUMENT'},415);
      const raw=await request.text();if(raw.length>2048)return reply({code:'INVALID_ARGUMENT'},413);
      const input=JSON.parse(raw);
      if(input?.action==='open'&&Object.keys(input).every(k=>['action','desktop','region','origin'].includes(k)))return reply(await viewers.open({desktop:input.desktop,region:input.region,origin:input.origin},request.signal));
      if(input?.action==='close'&&Object.keys(input).every(k=>['action','id'].includes(k))&&typeof input.id==='string')return reply(await viewers.stop(input.id));
      return reply({code:'INVALID_ARGUMENT'},400);
    }catch(error){return reply({code:cleanCode(error.code)},400)}
  }});
  return viewers;
}
