import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';

export const AUTH_KEY='wuying-cloud-desktops/account';
export const AUTH_PATH='/api/wuying-cloud/auth';
const failure=code=>Object.assign(new Error(code),{code});
const safeCode=code=>['UNAUTHENTICATED','LOGIN_CHALLENGE_REQUIRED','CANCELLED','PROFILE_BUSY','AUTH_CHANGED','AUTH_BUSY','INVALID_ARGUMENT','LOCAL_STORAGE','CLI_OUTCOME_UNKNOWN','CLI_INVALID_RESPONSE','CLI_OUTPUT_LIMIT','AUTH_WORKER_FAILED'].includes(code)?code:'AUTH_FAILED';
const REQUIRED=['clientId','loginToken','sessionId','endUserId'];
export function credential(value){
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>![...REQUIRED,'loginRegionId'].includes(k))||Object.values(value).some(x=>typeof x!=='string'||!x.trim()||x.length>8192)||!REQUIRED.every(k=>value[k]))throw failure('UNAUTHENTICATED');
 return Object.fromEntries(Object.entries(value));
}
export function cleanEnvironment(env=process.env){return Object.fromEntries(Object.entries(env).filter(([key])=>!key.toUpperCase().startsWith('WUYING_')));}
function account(record){
 if(record?.kind!=='grant'||record.payload?.version!==1||typeof record.payload.generation!=='string'||typeof record.payload.organizationId!=='string'||record.payload.organizationId.length>512||typeof record.payload.verifiedAt!=='string'||!Number.isFinite(Date.parse(record.payload.verifiedAt)))throw failure('UNAUTHENTICATED');
 return {...record.payload,credential:credential(record.payload.credential)};
}
const sameIdentity=(a,b)=>['clientId','sessionId','endUserId','loginRegionId'].every(k=>(a[k]??'')===(b[k]??''));

/** SDK/CLI execute in an isolated child. Secrets use Node IPC, never argv/stdout. */
export function runWorker(config,request,{signal,onCredential,spawnProcess=spawn}={}){
 return new Promise((resolve,reject)=>{
  if(signal?.aborted)return reject(failure('CANCELLED'));
  const worker=config.authWorkerPath??fileURLToPath(new URL('./auth-worker.mjs',import.meta.url));
  const child=spawnProcess(config.nodePath,[worker],{shell:false,windowsHide:true,stdio:['ignore','pipe','pipe','ipc'],env:cleanEnvironment()});
  let output='',bytes=0,result,error,closing=false,deadline,force;
  let writes=Promise.resolve();
  const stop=code=>{error??=failure(code);child.kill();force??=setTimeout(()=>child.kill('SIGKILL'),1500);force.unref();};
  const abort=()=>stop('CANCELLED');signal?.addEventListener('abort',abort,{once:true});
  child.stderr.resume();child.stdout.setEncoding('utf8');
  child.stdout.on('data',x=>{bytes+=Buffer.byteLength(x);if(bytes>262144)stop('CLI_OUTPUT_LIMIT');else output+=x;});
  child.on('error',()=>{error??=failure('AUTH_WORKER_FAILED');});
  child.on('message',packet=>{
   if(packet?.type==='credential'){
    writes=writes.then(async()=>{
     try{if(signal?.aborted||closing||!onCredential)throw failure('AUTH_CHANGED');await onCredential(credential(packet.value));if(child.connected)child.send({type:'saved',id:packet.id,ok:true});}
     catch{error??=failure('AUTH_CHANGED');if(child.connected)child.send({type:'saved',id:packet.id,ok:false});}
    });
   }else if(packet?.type==='result')result=packet;
  });
  deadline=setTimeout(()=>stop('CLI_OUTCOME_UNKNOWN'),Math.min(config.waitMs??30000,120000)+15000);
  child.once('close',async()=>{
   closing=true;clearTimeout(deadline);clearTimeout(force);signal?.removeEventListener('abort',abort);await writes;
   if(error)return reject(error);
   if(request.mode==='run'){
    try{const value=JSON.parse(output);if(value.schemaVersion!==1||typeof value.status!=='string')throw 0;resolve(value);}catch{reject(failure('CLI_INVALID_RESPONSE'));}
   }else if(result?.ok){try{resolve(credential(result.credential));}catch{reject(failure('AUTH_FAILED'));}}
   else reject(failure(safeCode(result?.code)));
  });
  child.send({type:'start',...request,profile:config.profile,dataDir:config.dataDir,timeout:config.waitMs??30000});
  if(signal?.aborted)abort();
 });
}

/** DSH credential records are the sole credential store for this plugin. */
export class WuyingAuthentication{
 constructor(ctx,config,{execute=runWorker,environment=process.env}={}){
  this.ctx=ctx;this.config=config;this.execute=execute;this.environment=environment;this.active=new Set();this.jobs=new Set();this.listeners=new Set();this.changing=false;this.loggingOut=false;this.epoch=0;this.disposed=false;
  this.unregister=ctx.authorization.registerFlow({key:AUTH_KEY,label:'无影云电脑',methods:[{id:'organization',label:'组织账号登录'},{id:'existing-cli',label:'导入已有 CLI 登录态'}],run:async session=>{
   let input,organizationId;
   if(session.method==='organization'){
    organizationId=await session.prompt({kind:'text',message:'组织 ID'});
    const username=await session.prompt({kind:'text',message:'用户名'});
    const password=await session.prompt({kind:'secret',message:'密码'});
    input={organizationId,username,password,clientId:'dsh-wuying-plugin'};
   }else{
    try{input=credential(JSON.parse(this.environment.WUYING_CREDENTIALS??''));}catch{throw failure('UNAUTHENTICATED');}
   }
   let value;
   const job=this.execute(this.config,{mode:'login',credential:input},{signal:session.signal});this.jobs.add(job);
   try{value=await job;}
   finally{this.jobs.delete(job);if(input){input.password='';input=undefined;}}
   if(session.signal.aborted||this.disposed)throw failure('CANCELLED');
   await session.commit({kind:'grant',payload:{version:1,generation:randomUUID(),organizationId:organizationId??'',username:value.endUserId,credential:credential(value),verifiedAt:new Date().toISOString()}});
   this.epoch++;await this.invalidate();
  }});
 }
 async state(){
  let value;try{value=account(await this.ctx.credentials.readRecord(AUTH_KEY));}catch{}
  return {configured:!!value,status:value?'signed-in':'signed-out',...(value?{username:value.credential.endUserId,organizationId:value.organizationId,verifiedAt:value.verifiedAt}:{}),canImport:!!this.environment.WUYING_CREDENTIALS,busy:this.changing||this.loggingOut};
 }
 async login(input,signal){
  if(this.changing||this.loggingOut||this.disposed)throw failure('AUTH_BUSY');this.changing=true;
  try{
   if(!input||!['organization','existing-cli'].includes(input.method)||Object.keys(input).some(k=>!['method','organizationId','username','password'].includes(k)))throw failure('INVALID_ARGUMENT');
   if(input.method==='organization'&&!['organizationId','username','password'].every(k=>typeof input[k]==='string'&&input[k].trim()&&input[k].length<=512))throw failure('INVALID_ARGUMENT');
   const fields={'组织 ID':input.organizationId,'用户名':input.username,'密码':input.password};
   this.pendingLogin=this.ctx.authorization.begin({key:AUTH_KEY,method:input.method,signal,interaction:{notify(){},prompt:async prompt=>{if(signal?.aborted)throw failure('CANCELLED');return fields[prompt.message];}}});
   await this.pendingLogin;
   return {...await this.state(),busy:false};
  }finally{if(input&&typeof input==='object')input.password='';this.changing=false;this.pendingLogin=undefined;}
 }
 async invalidate(){
  for(const controller of this.active)controller.abort();
  for(const listener of this.listeners)await listener();
  await Promise.allSettled([...this.jobs]);
 }
 async logout(){
  if(this.disposed||this.loggingOut)throw failure('AUTH_BUSY');
  this.loggingOut=true;this.epoch++;this.ctx.authorization.cancel(AUTH_KEY);
  try{await this.invalidate();await this.pendingLogin?.catch(()=>{});await this.ctx.credentials.deleteRecord(AUTH_KEY);return {...await this.state(),busy:false,remoteTokenRevoked:false};}
  finally{this.loggingOut=false;}
 }
 async run(argv,{signal,input,references={}}={}){
  try{
   const epoch=this.epoch,initial=account(await this.ctx.credentials.readRecord(AUTH_KEY));
   if(this.changing||this.loggingOut||this.disposed||epoch!==this.epoch)throw failure('AUTH_CHANGED');
   const controller=new AbortController(),abort=()=>controller.abort();signal?.addEventListener('abort',abort,{once:true});this.active.add(controller);
   if(signal?.aborted)abort();
   let job;
   try{
    job=this.execute(this.config,{mode:'run',credential:initial.credential,argv,input},{signal:controller.signal,onCredential:value=>this.commitSnapshot(initial,value,controller.signal)});this.jobs.add(job);
    return JSON.stringify(await job);
   }finally{this.jobs.delete(job);this.active.delete(controller);signal?.removeEventListener('abort',abort);}
  }catch(error){return JSON.stringify({schemaVersion:1,status:'error',error:{code:safeCode(error.code),message:'请在插件设置中登录无影账号；若操作已经提交，请按原会话和任务 ID 查询结果。',outcome:'unknown'},references});}
 }
 async commitSnapshot(initial,value,signal){
  value=credential(value);
  if(!sameIdentity(initial.credential,value)||signal?.aborted)throw failure('AUTH_CHANGED');
  await this.ctx.credentials.modifyRecord(AUTH_KEY,async current=>{
   const now=account(current);
   if(now.generation!==initial.generation||now.credential.loginToken!==initial.credential.loginToken||signal?.aborted||this.loggingOut||this.disposed)throw failure('AUTH_CHANGED');
   return {kind:'grant',payload:{...now,credential:value}};
  });
  initial.credential=value;
 }
 async spawnViewer(viewer,signal){
  const epoch=this.epoch,initial=account(await this.ctx.credentials.readRecord(AUTH_KEY));
  if(epoch!==this.epoch||this.changing||this.loggingOut||this.disposed||signal?.aborted)throw failure('AUTH_CHANGED');
  const controller=new AbortController();this.active.add(controller);
  const child=spawn(this.config.nodePath,[this.config.authWorkerPath??fileURLToPath(new URL('./auth-worker.mjs',import.meta.url))],{shell:false,windowsHide:true,stdio:['ignore','pipe','pipe','pipe','ipc'],env:cleanEnvironment()});
  let queue=Promise.resolve(),force;
  const abort=()=>{child.kill();force??=setTimeout(()=>child.kill('SIGKILL'),1500);force.unref();};
  signal?.addEventListener('abort',abort,{once:true});controller.signal.addEventListener('abort',abort,{once:true});
  child.on('error',()=>{});
  child.on('message',packet=>{if(packet?.type==='credential')queue=queue.then(async()=>{
   let ok=false;try{await this.commitSnapshot(initial,packet.value,controller.signal);ok=true;}catch{}
   if(child.connected)child.send({type:'saved',id:packet.id,ok});
  });});
  const done=new Promise(resolve=>child.once('close',()=>{clearTimeout(force);this.active.delete(controller);signal?.removeEventListener('abort',abort);controller.signal.removeEventListener('abort',abort);resolve();}));
  this.jobs.add(done);void done.then(()=>this.jobs.delete(done));
  child.send({type:'start',mode:'asp',credential:initial.credential,profile:viewer.profile,dataDir:this.config.dataDir,timeout:viewer.timeout,desktop:viewer.desktop,region:viewer.region,origin:viewer.origin});
  return child;
 }
 async environmentForViewer(){const epoch=this.epoch,value=account(await this.ctx.credentials.readRecord(AUTH_KEY));if(this.loggingOut||this.changing||this.disposed||epoch!==this.epoch)throw failure('AUTH_CHANGED');return {...cleanEnvironment(),WUYING_CREDENTIALS:JSON.stringify(value.credential)};}
 async dispose(){this.disposed=true;this.ctx.authorization.cancel(AUTH_KEY);this.unregister();await this.invalidate();}
}

export function installAuthenticationRoute(ctx,auth){
 const reply=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'}});
 ctx.connection.fetch.register({path:AUTH_PATH,methods:['GET','POST'],requestBody:'buffered',async fetch(request){
  try{
   if(request.method==='GET')return reply(await auth.state());
   const origin=request.headers.get('origin'),url=new URL(request.url);
   if(origin&&origin!=='dsh-app://app'&&origin!==url.origin)return reply({code:'ORIGIN_NOT_ALLOWED'},403);
   if(request.headers.get('x-wuying-auth-ui')!=='1'||request.headers.get('content-type')?.split(';')[0]!=='application/json')return reply({code:'INVALID_ARGUMENT'},415);
   const text=await request.text();if(text.length>8192)return reply({code:'INVALID_ARGUMENT'},413);
   const input=JSON.parse(text);
   if(input?.action==='logout'&&Object.keys(input).length===1)return reply(await auth.logout());
   if(input?.action==='login'){delete input.action;return reply(await auth.login(input,request.signal));}
   return reply({code:'INVALID_ARGUMENT'},400);
  }catch(error){return reply({code:safeCode(error.code)},400);}
 }});
}
