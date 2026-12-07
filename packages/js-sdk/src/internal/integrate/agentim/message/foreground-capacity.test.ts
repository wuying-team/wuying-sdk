import {afterEach,expect,it} from 'vitest';
import {OnDemandSync,type OnDemandPorts} from './on-demand';
import type {VisibleGroupRecord,DirectorySyncState} from './store';
import {FakeAgmsgServer} from './testing/fake-agmsg-server';
import {makeHarness,group,waitFor,type Harness} from './testing/test-harness';
const clients:Harness['client'][]=[];
afterEach(async()=>{for(const c of clients.splice(0))await c.close();});
const message=(n:number)=>({seq:String(n),messageId:'m'+n,clientMessageId:'c'+n,senderUserId:'peer',data:{type:'text',n}});
async function restored(){
 const ids=Array.from({length:1000},(_,i)=>'old'+String(i).padStart(4,'0'));
 const server=new FakeAgmsgServer({groups:[group('hot',{activityAtMs:99}),...ids.map(id=>group(id,{joinedAtMs:1})),group('manual')],history:{agv_manual:[message(1),message(2),message(3)],agv_old0002:[message(1),message(2),message(3)]},suppressHistoryGroups:ids.map(id=>'agv_'+id)});
 const h=makeHarness(server,undefined,{initialSync:{readyGroupLimit:1},timing:{reconcileIntervalMs:0,acceptTimeoutMs:4000}});clients.push(h.client);const received:{groupId:string;seq:string|null}[]=[];h.client.onDelivery(m=>{received.push({groupId:m.groupId,seq:m.seq});});await h.client.connect();
 const c=h.client as unknown as {directoryState:DirectorySyncState;directoryGeneration:number;directoryTask:Promise<void>|null;recoverPendingSync(state:DirectorySyncState,generation:number):Promise<void>};
 await waitFor(()=>c.directoryState!==null&&c.directoryTask===null);
 const state={...c.directoryState,pendingSync:ids.map(id=>({groupId:'agv_'+id,membershipGeneration:1,joinedAtMs:1}))};
 c.directoryState=state;await h.store.saveDirectorySyncState(state);await c.recoverPendingSync(state,c.directoryGeneration);
 await waitFor(()=>server.historyGets.filter(r=>String(r.groupId).startsWith('agv_old')).length>=2);
 return {h,server,ids,received};
}
async function timely<T>(task:Promise<T>):Promise<T>{let timer:ReturnType<typeof setTimeout>|undefined;try{return await Promise.race([task,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('foreground waited behind restored work')),700);})]);}finally{clearTimeout(timer);}}
it('keeps foreground capacity free while 1000 real recovered tasks remain unfinished',async()=>{
 const {h,server,received}=await restored();
 await timely(h.client.syncGroup('agv_manual'));
 expect(received.filter(m=>m.groupId==='agv_manual').map(m=>m.seq)).toEqual(['1','2','3']);expect(h.client.getGroupSyncState('agv_manual')).toMatchObject({state:'ready',appliedSeq:'3',targetSeq:'3'});
 expect(server.historyGets.filter(r=>String(r.groupId).startsWith('agv_old'))).toHaveLength(2);
 expect(h.client.getGroupSyncState('agv_old0000')?.state).not.toBe('ready');expect((await h.store.loadDirectorySyncState())?.pendingSync.filter(item=>item.groupId.startsWith('agv_old')).length).toBe(1000);
},20000);
it('promotes a queued recovered task once and shares its complete result with duplicate callers',async()=>{
 const {h,server}=await restored();server.options.suppressHistoryGroups=server.options.suppressHistoryGroups!.filter(id=>id!=='agv_old0002');
 await timely(Promise.all([h.client.syncGroup('agv_old0002'),h.client.syncGroup('agv_old0002')]));
 expect(server.historyGets.filter(r=>r.groupId==='agv_old0002')).toHaveLength(1);expect(h.client.getGroupSyncState('agv_old0002')).toMatchObject({state:'ready',appliedSeq:'3'});
},20000);
it.each(['refresh','reconcile'] as const)('bulk %s discovery cannot occupy the reserved foreground slot',async mode=>{
 const visible=(id:string)=>({...group(id),joinedAfterSeq:'0',groupRevision:1,profileRevision:1,introduction:'',visible:true,updatedAtMs:1,joinedAtMs:2}) as unknown as VisibleGroupRecord;
 const all=['hot','old1','old2','old3','manual'].map(visible),started:string[]=[],release=new Map<string,()=>void>();
 const ports:OnDemandPorts={recent:async()=>[all[0]],probe:async()=>({groups:[],more:false,nextCursor:null}),directory:async()=>all.slice(0,4),group:async id=>all.find(g=>g.groupId===id)!,cache:async()=>{},loadBaseline:async()=>[all[0]],saveBaseline:async()=>{},revoke:async()=>{},ready:()=>{},error:()=>{},sync:async id=>{started.push(id);if(id.startsWith('agv_old'))await new Promise<void>(r=>release.set(id,r));return {targetSeq:'0',receivedSeq:'0',appliedSeq:'0'};}};
 const scheduler=new OnDemandSync(ports);try{await scheduler.start(1);await waitFor(()=>scheduler.get('agv_hot')?.state==='ready');if(mode==='refresh')await scheduler.refreshDirectory();else await scheduler.completeReconcile(all.slice(0,4),[]);await waitFor(()=>release.size>=2);await timely(scheduler.syncGroup('agv_manual'));expect(started.filter(id=>id.startsWith('agv_old'))).toHaveLength(2);expect(scheduler.get('agv_manual')?.state).toBe('ready');}finally{scheduler.disconnect();for(const done of release.values())done();}
});

it('persisted old change page cannot occupy foreground capacity after restart',async()=>{
 const ids=Array.from({length:10},(_,i)=>'old'+i);
 const joinedAtMs=1790000000001;
 const server=new FakeAgmsgServer({groups:[group('hot',{activityAtMs:99}),...ids.map(id=>group(id,{joinedAtMs})),group('manual')],suppressHistoryGroups:ids.map(id=>'agv_'+id)});
 const first=makeHarness(server,undefined,{initialSync:{readyGroupLimit:1},timing:{reconcileIntervalMs:0,acceptTimeoutMs:12000}});
 let second:ReturnType<typeof makeHarness>|undefined;
 try{
  await first.client.connect();
  const c=first.client as unknown as {directoryState:DirectorySyncState;directoryTask:Promise<void>|null};
  await waitFor(()=>c.directoryState!==null&&c.directoryTask===null);
  const state={...c.directoryState,pending:ids.map(id=>({t:'group_changed',groupId:'agv_'+id,event:'joined',membershipGeneration:1,memberRevision:1,joinedAtMs})),pendingCursor:'directory-v1:10',pendingSync:[]};
  await first.store.saveDirectorySyncState(state as DirectorySyncState);await first.client.close();
  second=makeHarness(server,first.fake,{initialSync:{readyGroupLimit:1},timing:{reconcileIntervalMs:0,acceptTimeoutMs:12000}});
  await second.client.connect();
  const c2=second.client as unknown as {directoryState:DirectorySyncState;directoryTask:Promise<void>|null};
  await waitFor(()=>c2.directoryState!==null&&c2.directoryState.pending.length===0&&c2.directoryTask===null,'persisted change page replay completed',9000);
  let timer:ReturnType<typeof setTimeout>|undefined;
  try { await Promise.race([second.client.syncGroup('agv_manual'),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('persisted old change replay occupied reserved foreground slot')),200);})]); }
  finally {clearTimeout(timer);}
  expect(second.client.getGroupSyncState('agv_manual')?.state).toBe('ready');
 }finally{await second?.client.close();await first.client.close();}
},20000);

it.each(['refresh','reconcile'] as const)('live joined promotes same-generation queued group discovered by current %s',async mode=>{
 const visible=(id:string)=>({...group(id),joinedAfterSeq:'0',groupRevision:1,profileRevision:1,introduction:'',visible:true,updatedAtMs:1,joinedAtMs:2}) as unknown as VisibleGroupRecord;
 const all=['hot','old1','old2','new'].map(visible),started:string[]=[],release=new Map<string,()=>void>();
 const ports:OnDemandPorts={recent:async()=>[all[0]],probe:async()=>({groups:[],more:false,nextCursor:null}),directory:async()=>all,group:async id=>all.find(g=>g.groupId===id)!,cache:async()=>{},loadBaseline:async()=>[all[0]],saveBaseline:async()=>{},revoke:async()=>{},ready:()=>{},error:()=>{},sync:async id=>{started.push(id);if(id.startsWith('agv_old'))await new Promise<void>(r=>release.set(id,r));return {targetSeq:'0',receivedSeq:'0',appliedSeq:'0'};}};
 const scheduler=new OnDemandSync(ports);
 try{
  await scheduler.start(1);await waitFor(()=>scheduler.get('agv_hot')?.state==='ready');
  if(mode==='refresh')await scheduler.refreshDirectory();else await scheduler.completeReconcile(all,[]);
  await waitFor(()=>release.size===2);
  expect(started).not.toContain('agv_new');
  await scheduler.changed({t:'group_changed',groupId:'agv_new',event:'joined',membershipGeneration:1,memberRevision:1,joinedAtMs:2});
  await waitFor(()=>scheduler.get('agv_new')?.state==='ready','live discovered group becomes ready',700);
  expect(started.filter(id=>id==='agv_new')).toHaveLength(1);
 }finally{scheduler.disconnect();for(const done of release.values())done();}
});

it.each(['old','stale','new'] as const)('keeps restored provenance separate from live membership facts: %s',async mode=>{
 const visible=(id:string)=>({...group(id),joinedAfterSeq:'0',groupRevision:1,profileRevision:1,introduction:'',visible:true,updatedAtMs:1,joinedAtMs:2}) as unknown as VisibleGroupRecord;
 const all=['hot','old1','old2','restored'].map(visible),started:string[]=[],release=new Map<string,()=>void>();
 const ports:OnDemandPorts={recent:async()=>[all[0]],probe:async()=>({groups:[],more:false,nextCursor:null}),directory:async()=>all,group:async id=>all.find(g=>g.groupId===id)!,cache:async()=>{},loadBaseline:async()=>[all[0]],saveBaseline:async()=>{},revoke:async()=>{},ready:()=>{},error:()=>{},sync:async id=>{started.push(id);if(id==='agv_old1'||id==='agv_old2')await new Promise<void>(r=>release.set(id,r));return {targetSeq:'0',receivedSeq:'0',appliedSeq:'0'};}};
 const scheduler=new OnDemandSync(ports);scheduler.rememberRecovery([{groupId:'agv_restored',membershipGeneration:1}]);
 try{await scheduler.start(1);await waitFor(()=>scheduler.get('agv_hot')?.state==='ready');await scheduler.applyDirectory(all.slice(1),[],undefined,new Set(all.slice(1).map(g=>g.groupId)),'background');await waitFor(()=>release.size===2);
  if(mode!=='old')all[3]={...all[3],membershipGeneration:2};
  await scheduler.changed({t:'group_changed',groupId:'agv_restored',event:'joined',membershipGeneration:mode==='new'?2:1,memberRevision:2,joinedAtMs:2});
  if(mode==='new'){await waitFor(()=>scheduler.get('agv_restored')?.state==='ready','new generation foreground',700);}else{expect(started).not.toContain('agv_restored');await timely(scheduler.syncGroup('agv_restored'));}
  expect(started.filter(id=>id==='agv_restored')).toHaveLength(1);
 }finally{scheduler.disconnect();for(const done of release.values())done();scheduler.releaseRecoveryMetadata();}
});
