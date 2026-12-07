/** 双本地网关和真实 Redis Cluster 联调；只允许回环合成账号，不接触云凭据。 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { RelayClient } from '../src/internal/integrate/agentim/relay/client';
import { defaultWebSocketFactory, type WebSocketLike } from '../src/internal/integrate/agentim/relay/transport/websocket';
import { encodeClientFrame } from '../src/internal/integrate/agentim/relay/protocol';
import type { PendingOutboundRegistry } from '../src/internal/integrate/agentim/relay/pending';
assert.equal(process.env.RELAY_MEMORY_LOCAL_TEST,'1');
const clients:RelayClient[]=[];
const results:Record<string,unknown>={};
const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
const stats=(c:RelayClient)=>(c as unknown as {pending:PendingOutboundRegistry}).pending.budgetSnapshot();
async function waitFor(fn:()=>boolean|Promise<boolean>, ms=5000){const until=Date.now()+ms;while(!await fn()){if(Date.now()>until)throw new Error('local condition timed out');await sleep(10);}}
function make(id:string,port=17880,legacy=false,move=false){
 const sockets:WebSocketLike[]=[];let attempt=0;
 const client=new RelayClient({url:`ws://127.0.0.1:${port}/relay/v1/ws`,allowInsecureLoopback:true,peerKind:id.startsWith('agi-')?'desktop':'human',
  clientInstanceId:`local-instance-${id}`,credentials:async()=>({userId:id,token:'local-only',platformId:id.startsWith('agi-')?7:5}),
  advanced:{memoryDelivery:!legacy,random:()=>0,timing:{initialBackoffMs:10,maxBackoffMs:20},webSocketFactory:url=>{
   const destination=move&&attempt++>0?'ws://127.0.0.1:17881/relay/v1/ws':url;
   const socket=defaultWebSocketFactory(destination);sockets.push(socket);return socket;
  }}});
 clients.push(client);return{client,sockets};
}
async function mode(enabled:boolean|undefined,revision:number){
 const config={revision,transportWriteCreditEnabled:true,requestRateLimits:[{defaultPerAccount:true,qpsPerPod:250,burst:500}],concurrency:{preflightConcurrencyPerPod:128},
  ...(enabled===undefined?{}:{memoryDelivery:{enabled}})};
 execFileSync('docker',['exec','-i','codex-node-memory-redis','redis-cli','-c','-p','17101','-x','set','relay:{relay-load-node-memory-sdk}:runtime-config'],{input:JSON.stringify(config),stdio:['pipe','pipe','pipe']});
 await waitFor(async()=>{for(const port of [17880,17881]){const r=await fetch(`http://127.0.0.1:${port}/relay/readyz`).then(r=>r.json()) as any;if(r.memoryDelivery.Enabled!==(enabled??true))return false;}return true;},7000);
}
const request=(source:RelayClient,targetUserId:string,requestId:string,timeoutMs=5000)=>source.request({targetUserId,requestId,data:{marker:requestId},timeoutMs,timeoutPolicy:'continue'});
try{
 // 全新默认模式与老连接双向兼容。
 const a=make('human-main',17880,false,true),b=make('agi-old',17881,true);
 const seen:number[]=[];b.client.onRequest(req=>{const n=/order-(\d+)/.exec(req.requestId);if(n)seen.push(Number(n[1]));return req.data;});
 await a.client.connect();await b.client.connect();assert.equal(a.client.connectionInfo?.deliveryMode,'memory_wait_v1');assert.equal(b.client.connectionInfo?.deliveryMode,undefined);
 assert.equal((await request(a.client,'agi-old','new-to-old')).status,'completed');
 const old=make('human-old',17880,true),modern=make('agi-modern',17881);modern.client.onRequest(req=>req.data);
 await old.client.connect();await modern.client.connect();assert.equal((await request(old.client,'agi-modern','old-to-new')).status,'completed');results.legacyCompatibility=true;
 // 真实跨网关等待目标上线；queued 不结束请求 Promise。
 let resolved=false;const waiting=request(a.client,'agi-offline','wait-online').then(x=>{resolved=true;return x;});void waiting.catch(()=>undefined);
 await waitFor(()=>stats(a.client).replyWaiters===1&&stats(a.client).pendingSyncAdmission===0);await sleep(100);assert.equal(resolved,false);
 const offline=make('agi-offline',17881);offline.client.onRequest(req=>req.data);await offline.client.connect();assert.equal((await waiting).status,'completed');results.offlineRequest=true;
 // 同一客户端迁到另一个网关，保持逻辑端点并接收原请求结果。
 let release!:()=>void;const hold=new Promise<void>(resolve=>release=resolve);let received=false;let calls=0;let delivered:any;
 const target=make('agi-resume',17881);target.client.onRequest(async req=>{received=true;calls++;delivered=req;await hold;return{marker:'resumed'};});await target.client.connect();
 const pending=request(a.client,'agi-resume','resume-result');void pending.catch(()=>undefined);await waitFor(()=>received);
 const endpoint=a.client.connectionInfo!.returnEndpointId,session=a.client.connectionInfo!.sessionId;a.sockets.at(-1)!.close();
 await waitFor(()=>a.client.isConnected&&a.client.connectionInfo?.sessionId!==session);assert.equal(a.client.connectionInfo?.returnEndpointId,endpoint);release();
 assert.deepEqual((await pending).data,{marker:'resumed'});assert.equal(calls,1);results.crossGatewayResume=true;
 // 合法重复业务回包允许晚通知，但不再次完成原调用。
 const late:any[]=[];a.client.onLateResponse(x=>late.push(x));
 (target.client as unknown as {transport:{send:(text:string)=>void}}).transport.send(encodeClientFrame({version:1,type:'response',requestId:delivered.requestId,deliveryId:delivered.deliveryId,groupId:delivered.groupId,senderUserId:'agi-resume',status:'completed',persisted:false,data:{marker:'duplicate'}}));
 await waitFor(()=>late.some(x=>x.requestId==='resume-result'));assert.equal(calls,1);results.duplicateLateResponse=true;
 // 本地超时不删除继续执行请求的回包关联；只有元数据留在有限预算内。
 let releaseLate!:()=>void;const gate=new Promise<void>(resolve=>releaseLate=resolve);let lateReceived=false;
 const lateTarget=make('agi-late',17881);lateTarget.client.onRequest(async()=>{lateReceived=true;await gate;return{marker:'late'};});await lateTarget.client.connect();
 const timed=request(a.client,'agi-late','continue-late',1000);void timed.catch(()=>undefined);await waitFor(()=>lateReceived);
 await assert.rejects(timed,(e:any)=>e.code==='RESPONSE_TIMEOUT');assert.equal(stats(a.client).replyWaiters,1);assert.equal(stats(a.client).retainedReplyBytes,1024);
 const previous=a.client.connectionInfo!.sessionId;a.sockets.at(-1)!.close();await waitFor(()=>a.client.isConnected&&a.client.connectionInfo?.sessionId!==previous);
 releaseLate();await waitFor(()=>late.some(x=>x.requestId==='continue-late'));results.timeoutThenResumeLate=true;
 // 离线排队取消后不再投递，恢复后的状态查询仍报告取消事实。
 const abort=new AbortController();
 const cancelled=a.client.request({targetUserId:'agi-cancel-offline',requestId:'cancel-wait',data:null,timeoutMs:5000,timeoutPolicy:'cancel'},{signal:abort.signal});
 void cancelled.catch(()=>undefined);
 await waitFor(()=>stats(a.client).pendingSyncAdmission===0&&stats(a.client).replyWaiters>=2);
 abort.abort();await assert.rejects(cancelled,(e:any)=>e.code==='CANCELLED');
 await waitFor(async()=>['requested','confirmed'].includes((await a.client.getRequest('cancel-wait')).cancelState));
 let wronglyDelivered=0;const cancelledTarget=make('agi-cancel-offline',17881);cancelledTarget.client.onRequest(()=>{wronglyDelivered++;return null;});
 await cancelledTarget.client.connect();await sleep(100);assert.equal(wronglyDelivered,0);results.offlineCancel=true;
 // 每来源到同一目标的请求交接顺序保持不变。
 for(let block=0;block<4;block++){await Promise.all(Array.from({length:20},(_,j)=>request(a.client,'agi-old',`order-${block*20+j}`)));}
 assert.deepEqual(seen,Array.from({length:80},(_,i)=>i));results.order80=true;
 // 超过旧SDK防重上限，验证内存投递保留来源凭据后不会累计完成记录至1024。
 for(let block=0;block<103;block++){
  const size=Math.min(20,2050-block*20);
  await Promise.all(Array.from({length:size},(_,i)=>request(a.client,'agi-old',`legacy-many-${block*20+i}`)));
  await sleep(100);
 }
 results.legacyTarget2050=true;
 // 手动关闭不打断已接管回包，也不会影响新建旧SDK连接。
 const r=make('human-drain',17880,false,true),t=make('agi-drain',17881);let drainRelease!:()=>void;let drainReceived=false;
 const drainGate=new Promise<void>(resolve=>drainRelease=resolve);t.client.onRequest(async()=>{drainReceived=true;await drainGate;return{marker:'drained'};});await r.client.connect();await t.client.connect();
 const draining=request(r.client,'agi-drain','switch-off');void draining.catch(()=>undefined);await waitFor(()=>drainReceived);
 await mode(false,2);const before=r.client.connectionInfo!.sessionId;r.sockets.at(-1)!.close();await waitFor(()=>r.client.isConnected&&r.client.connectionInfo?.sessionId!==before);
 drainRelease();assert.equal((await draining).status,'completed');
 const fallback=make('human-fallback');await fallback.client.connect();assert.equal(fallback.client.connectionInfo?.deliveryMode,undefined);
 assert.equal((await request(fallback.client,'agi-old','off-legacy')).status,'completed');results.disabledDrainAndFallback=true;
 await mode(true,3);const on=make('human-on');await on.client.connect();assert.equal(on.client.connectionInfo?.deliveryMode,'memory_wait_v1');results.reenabled=true;
 const beforeRotation=on.client.connectionInfo!.returnEndpointId;
 const memory=(on.client as unknown as {memorySession:{readonly expiresAt:number|null}}).memorySession;
 Object.defineProperty(memory,'expiresAt',{configurable:true,get:()=>Date.now()+30000});
 assert.equal((await request(on.client,'agi-old','endpoint-rotation')).status,'completed');
 delete (memory as {expiresAt?:number|null}).expiresAt;
 assert.notEqual(on.client.connectionInfo!.returnEndpointId,beforeRotation);results.endpointRotation=true;
 await mode(undefined,4);results.omittedDefaultsOn=true;
}finally{
 await Promise.all(clients.map(c=>c.close()));
 results.budgetsZero=clients.every(c=>Object.values(stats(c)).every(n=>n===0));
 console.log(JSON.stringify(results));
}
assert.equal(results.budgetsZero,true);
