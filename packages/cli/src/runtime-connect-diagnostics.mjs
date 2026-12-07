const PREFIX='mindcenter.runtime_connect ';
const processBudget={records:0,bytes:0};
const stages=new Set(['relay_connect','runtime_open','agent_catalog']);
const requestIdValid=x=>typeof x==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(x);
const runtimeIdValid=x=>typeof x==='string'&&/^ecd-[a-z0-9]{1,64}$/.test(x);
/** Optional stderr projection only. It never changes SDK routing, readiness or control flow. */
export function createRuntimeConnectDiagnostics({env={},stderr=process.stderr,credentials={}}={}){
 let runtimeId,requestId,secrets;
 try{if(env.WUYING_RUNTIME_CONNECT_DIAGNOSTICS!=='1')return ()=>{};runtimeId=env.WUYING_RUNTIME_CONNECT_RUNTIME_ID;requestId=env.WUYING_RUNTIME_CONNECT_REQUEST_ID;if(!runtimeIdValid(runtimeId)||!requestIdValid(requestId))return ()=>{};secrets=Object.values(credentials).filter(x=>typeof x==='string'&&x.length>0);}catch{return ()=>{};}
 return message=>{try{
  if(processBudget.records>=16||typeof message!=='string'||!message.startsWith(PREFIX)||Buffer.byteLength(message)>512)return;
  const value=JSON.parse(message.slice(PREFIX.length));if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!=='code,runtimeId,stage')return;
  if(value.runtimeId!==runtimeId||!stages.has(value.stage)||typeof value.code!=='string'||!/^[A-Z0-9_]{1,64}$/.test(value.code))return;
  if(message!==PREFIX+JSON.stringify({runtimeId:value.runtimeId,stage:value.stage,code:value.code}))return;
  if([runtimeId,requestId,value.stage,value.code].some(text=>secrets.some(secret=>text.includes(secret))))return;
  const line=JSON.stringify({schema:'wuying-cli-runtime-connect-diagnostic/v1',requestId,runtimeId,pid:process.pid,stage:value.stage,code:value.code})+'\n',size=Buffer.byteLength(line);
  if(size>512||processBudget.bytes+size>8192)return;processBudget.records++;processBudget.bytes+=size;
  const result=stderr.write(line);if(result&&typeof result.then==='function')void Promise.resolve(result).catch(()=>{});
 }catch{/* Diagnostics are lossy and cannot affect the original action. */}};
}
