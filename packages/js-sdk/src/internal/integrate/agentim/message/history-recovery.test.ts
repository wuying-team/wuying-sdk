// 真实fake transport覆盖历史页错误恢复；不会访问云，也不触发publish。
import {afterEach,describe,expect,it,vi} from 'vitest';
import {FakeAgmsgServer,type FakeAgmsgConnection} from './testing/fake-agmsg-server';
import {group,makeHarness,waitFor,type Harness} from './testing/test-harness';

type Frame=Record<string,unknown>;
const clients:Harness[]=[];
afterEach(async()=>{for(const h of clients.splice(0)){await h.client.close();expect(h.server.publishes).toHaveLength(0);}vi.restoreAllMocks();});
const record=(n:number)=>({seq:String(n),messageId:`history-${n}`,clientMessageId:`client-${n}`,senderUserId:'peer',data:{type:'text',n}});
function setup(script:(frame:Frame,attempt:number,connection:FakeAgmsgConnection)=>boolean,options:{acceptTimeoutMs?:number;history?:Frame[];pageSizes?:number[];legacy?:boolean;reconcileIntervalMs?:number}={}){
 const server=new FakeAgmsgServer({groups:[group('a')],history:{agv_a:options.history??[record(1)]},historyPageSizes:options.pageSizes});
 const privateServer=server as unknown as {handleHistoryGet(connection:FakeAgmsgConnection,frame:Frame):void};
 const original=privateServer.handleHistoryGet.bind(server),attempts:Frame[]=[];
 vi.spyOn(privateServer,'handleHistoryGet').mockImplementation((connection,frame)=>{
  attempts.push({...frame});if(script(frame,attempts.length,connection))server.historyGets.push(frame);else original(connection,frame);
 });
 const h=makeHarness(server,undefined,{initialSync:{readyGroupLimit:1,waitForAllGroups:options.legacy===true},timing:{acceptTimeoutMs:options.acceptTimeoutMs??1000,syncTimeoutMs:1500,reconcileIntervalMs:options.reconcileIntervalMs??0,reconnectInitialBackoffMs:1000,reconnectMaxBackoffMs:1000}});clients.push(h);
 const delivered:string[]=[];h.client.onDelivery(message=>{delivered.push(message.seq!);});
 const connected=h.client.connect();void connected.catch(()=>{});
 return {...h,attempts,connected,delivered};
}
const fail=(connection:FakeAgmsgConnection,frame:Frame,code='PERSISTENCE_UNKNOWN',retryable?:boolean,delay=0)=>connection.send({t:'error',frameId:frame.frameId,code,retryable,message:'history is temporarily unavailable'},delay);
const delay=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
function observeBackoff(h:Harness){const target=h.client as unknown as {syncDelay(ms:number):Promise<void>};return vi.spyOn(target,'syncDelay');}

describe('bounded read-only history page recovery',()=>{
 it('recovers two typed retryable errors with the same cursor before announcing Ready',async()=>{
  const h=setup((frame,attempt,connection)=>{if(attempt>2)return false;fail(connection,frame,'PERSISTENCE_UNKNOWN',true);return true;});
  const backoff=observeBackoff(h);await waitFor(()=>['ready','failed'].includes(h.client.getGroupSyncState('agv_a')?.state??''));expect(h.client.getGroupSyncState('agv_a')?.state).toBe('ready');await h.connected;
  expect(backoff.mock.calls.map(([ms])=>ms)).toEqual([50,100]);expect(h.attempts).toHaveLength(3);
  expect(h.attempts.map(frame=>[frame.groupId,frame.afterSeq,frame.maxRecords])).toEqual(Array(3).fill(['agv_a','0',20]));
  expect(new Set(h.attempts.map(frame=>frame.frameId)).size).toBe(3);
  expect(h.client.getGroupSyncState('agv_a')).toMatchObject({state:'ready',targetSeq:'1',receivedSeq:'1',appliedSeq:'1'});expect(h.delivered).toEqual(['1']);
 });
 it.each([{code:'PERSISTENCE_UNKNOWN',retryable:false},{code:'PERSISTENCE_UNKNOWN',retryable:undefined},{code:'INTERNAL',retryable:true}])('does not retry $code with retryable=$retryable',async error=>{
  const h=setup((frame,_attempt,connection)=>{fail(connection,frame,error.code,error.retryable);return true;});
  await waitFor(()=>h.client.getGroupSyncState('agv_a')?.state==='failed');await delay(80);
  expect(h.attempts).toHaveLength(1);expect(h.client.linkState()).not.toBe('ready');expect((await h.store.loadCursors('agv_a')).receivedSeq).toBe('0');
 });
 it('stops a permanent typed error after four attempts without Ready or cursor progress',async()=>{
  const h=setup((frame,_attempt,connection)=>{fail(connection,frame,'PERSISTENCE_UNKNOWN',true);return true;}),backoff=observeBackoff(h);
  await waitFor(()=>h.client.getGroupSyncState('agv_a')?.state==='failed');await delay(80);
  expect(h.attempts).toHaveLength(4);expect(backoff.mock.calls.map(([ms])=>ms)).toEqual([50,100,200]);
  expect(h.client.linkState()).not.toBe('ready');expect((await h.store.loadCursors('agv_a')).receivedSeq).toBe('0');
 });
 it('automatically recovers an exhausted failed page on the next reconcile tick without a new business call',async()=>{
  let unavailable=true;
  const h=setup((frame,_attempt,connection)=>{if(!unavailable)return false;fail(connection,frame,'PERSISTENCE_UNKNOWN',true);return true;},{history:[record(1),record(2),record(3)],reconcileIntervalMs:100});
  const observed:string[]=[];h.client.subscribeGroupSyncStates(state=>{if(state.groupId==='agv_a')observed.push(state.state);});
  await waitFor(()=>h.client.getGroupSyncState('agv_a')?.state==='failed');
  const connection=h.server.latestAgmsg,generation=h.client.getInitialSyncProgress().generation;
  expect(h.attempts).toHaveLength(4);expect(h.client.linkState()).not.toBe('ready');
  expect(await h.store.loadCursors('agv_a')).toMatchObject({receivedSeq:'0',appliedSeq:'0'});
  // 明确观察本轮失败后才恢复后端；只等待原有tick，不再调用Sync/Connect。
  unavailable=false;
  await waitFor(()=>h.client.getGroupSyncState('agv_a')?.state==='ready');await h.connected;
  expect(h.server.latestAgmsg).toBe(connection);expect(h.client.getInitialSyncProgress().generation).toBe(generation);
  expect(h.attempts.filter(frame=>frame.afterSeq==='0').map(frame=>[frame.groupId,frame.afterSeq,frame.maxRecords])).toEqual(Array(5).fill(['agv_a','0',20]));
  expect(h.delivered).toEqual(['1','2','3']);expect(await h.store.loadCursors('agv_a')).toMatchObject({receivedSeq:'3',appliedSeq:'3'});
  expect(h.client.getGroupSyncState('agv_a')).toMatchObject({state:'ready',targetSeq:'3',receivedSeq:'3',appliedSeq:'3'});
  expect(observed.indexOf('failed')).toBeGreaterThanOrEqual(0);expect(observed.lastIndexOf('ready')).toBeGreaterThan(observed.indexOf('failed'));
 });
 it.each(['close','disconnect','membership'] as const)('does not issue another old page after %s during backoff',async action=>{
  const h=setup((frame,_attempt,connection)=>{fail(connection,frame,'PERSISTENCE_UNKNOWN',true);return true;}),backoff=observeBackoff(h);
  await waitFor(()=>backoff.mock.calls.length===1);
  const connection=h.server.latestAgmsg;
  if(action==='close')await h.client.close();else if(action==='disconnect')connection.drop();else (h.client as unknown as {membershipEpochs:Map<string,number>}).membershipEpochs.set('agv_a',2);
  await delay(250);expect(connection.framesOfType('history_get')).toHaveLength(1);expect(h.client.linkState()).not.toBe('ready');
 });
 it('rejects a late page after the legacy membership epoch changes',async()=>{
  const h=setup(()=>{(h.client as unknown as {membershipEpochs:Map<string,number>}).membershipEpochs.set('agv_a',2);return false;},{legacy:true});
  await waitFor(()=>h.client.linkState()==='ready'||h.errors.length>0);
  expect(h.client.linkState()).not.toBe('ready');expect(h.attempts).toHaveLength(1);expect((await h.store.loadCursors('agv_a')).receivedSeq).toBe('0');expect(h.delivered).toEqual([]);
 });
 it('does not refresh the original page deadline when a typed error arrives near expiry',async()=>{
  const h=setup((frame,_attempt,connection)=>{fail(connection,frame,'PERSISTENCE_UNKNOWN',true,90);return true;},{acceptTimeoutMs:120});
  await waitFor(()=>h.client.getGroupSyncState('agv_a')?.state==='failed');await delay(120);
  expect(h.attempts).toHaveLength(1);expect(h.client.linkState()).not.toBe('ready');
 });
 it('does not flush an expired history retry after another queued writer is released',async()=>{
  let release!:()=>void;const blocked=new Promise<void>(resolve=>{release=resolve;});
  const h=setup((frame,attempt,connection)=>{
   if(attempt!==1)return false;
   const transport=(h.client as unknown as {groupTransport:{send(text:string):void;socket:{send(text:string):void;sendAsync?:(text:string)=>Promise<void>}}}).groupTransport;
   const socket=transport.socket;socket.sendAsync=async text=>{if((JSON.parse(text) as Frame).t==='ping')await blocked;socket.send(text);};
   transport.send(JSON.stringify({t:'ping',tsMs:Date.now()}));fail(connection,frame,'PERSISTENCE_UNKNOWN',true);return true;
  },{acceptTimeoutMs:120});
  try{
   await waitFor(()=>h.client.getGroupSyncState('agv_a')?.state==='failed');release();await delay(80);expect(h.attempts).toHaveLength(1);
   await h.client.syncGroup('agv_a');await h.connected;expect(h.attempts).toHaveLength(2);expect(h.delivered).toEqual(['1']);expect(h.client.getGroupSyncState('agv_a')?.state).toBe('ready');
  }finally{release();}
 });
 it('retries a later page without changing its cursor, order, deduplication or frozen target',async()=>{
  let failures=0;
  const h=setup((frame,_attempt,connection)=>{
   if(frame.afterSeq!=='1')return false;
   if(failures<2){if(failures++===0)h.server.appendHistory('agv_a',record(4));fail(connection,frame,'PERSISTENCE_UNKNOWN',true);return true;}
   // 后页故意重复边界记录且提高服务端快照，验证本地幂等与首次目标不变。
   connection.send({t:'history_page',frameId:frame.frameId,groupId:'agv_a',snapshotMaxSeq:'4',nextAfterSeq:'3',more:true,records:[record(1),record(2),record(3)]});return true;
  },{history:[record(1),record(2),record(3)],pageSizes:[1]});
  await waitFor(()=>['ready','failed'].includes(h.client.getGroupSyncState('agv_a')?.state??''));expect(h.client.getGroupSyncState('agv_a')?.state).toBe('ready');await h.connected;
  expect(h.attempts.map(frame=>frame.afterSeq)).toEqual(['0','1','1','1']);
  expect(new Set(h.attempts.slice(1).map(frame=>frame.maxRecords)).size).toBe(1);
  expect(h.delivered).toEqual(['1','2','3']);expect((await h.store.loadCursors('agv_a')).appliedSeq).toBe('3');
  expect(h.client.getGroupSyncState('agv_a')).toMatchObject({state:'ready',targetSeq:'3',receivedSeq:'3',appliedSeq:'3'});
 });
});
