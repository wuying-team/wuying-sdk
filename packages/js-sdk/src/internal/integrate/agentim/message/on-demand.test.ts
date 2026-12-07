import {afterEach,describe,it,expect} from 'vitest';
import {FakeAgmsgServer} from './testing/fake-agmsg-server';
import {makeHarness,group,waitFor,type Harness} from './testing/test-harness';

const clients: Harness['client'][]=[];
afterEach(async()=>{for(const c of clients.splice(0)) await c.close();});
const record=(n=1)=>({seq:String(n),messageId:`m${n}`,clientMessageId:`c${n}`,senderUserId:'peer',data:{type:'text',n}});
function setup(server:FakeAgmsgServer,limit=5){const h=makeHarness(server,undefined,{initialSync:{readyGroupLimit:limit},timing:{reconcileIntervalMs:0}});clients.push(h.client);return h;}

describe('on-demand complete-group readiness',()=>{
 it('keeps the original target across an apply timeout while new messages arrive',async()=>{
   const server=new FakeAgmsgServer({groups:[group('a')],history:{agv_a:[record(1),record(2)]}});
   const h=makeHarness(server,undefined,{initialSync:{readyGroupLimit:1},timing:{reconcileIntervalMs:0,syncTimeoutMs:30}});clients.push(h.client);
   let first!:()=>void,last!:()=>void;const a=new Promise<void>(r=>first=r),b=new Promise<void>(r=>last=r);
   h.client.onDelivery(m=>m.seq==='1'?a:m.seq==='3'?b:undefined);
   // 本例验证应用超时后的固定目标；连接取消只用于清理，不与异步存储争抢1500ms期限。
   const controller=new AbortController();let ready=false;
   const connected=h.client.connect({signal:controller.signal}).then(()=>{ready=true;});
   // 提前观察拒绝，失败清理时仍由下方await保留原错误。
   void connected.catch(()=>{});
   try{
     await waitFor(()=>h.client.getGroupSyncState('agv_a')?.state==='failed');
     expect(h.errors).toEqual(expect.arrayContaining([expect.objectContaining({code:'INTERNAL',message:'group business application is not complete'})]));
     expect(h.client.getGroupSyncState('agv_a')).toMatchObject({targetSeq:'2',receivedSeq:'2',appliedSeq:'0'});
     expect(ready).toBe(false);
     for(const n of [3,4,5])server.appendHistory('agv_a',record(n));
     server.pushDelivery('u1',server.makeDurableDelivery({groupId:'agv_a',seq:'5',messageId:'m5',clientMessageId:'c5',senderUserId:'peer',data:{type:'text',n:5}}));
     await waitFor(async()=>(await h.store.loadCursors('agv_a')).receivedSeq==='5');
     expect(h.client.getGroupSyncState('agv_a')).toMatchObject({targetSeq:'2',appliedSeq:'0'});
     expect(ready).toBe(false);
     first();await connected;
     expect(h.client.getGroupSyncState('agv_a')).toMatchObject({state:'ready',targetSeq:'2',appliedSeq:'2'});
   }finally{
     first();last();controller.abort();
     await connected.catch(()=>{});
   }
 });
 it.each([true,false])('preserves Push gap during frozen initialization without spinning (history available=%s)',async available=>{
   const server=new FakeAgmsgServer({groups:[group('a')],history:{agv_a:[record(1),record(2)]}});const h=setup(server,1);
   let release!:()=>void;const gate=new Promise<void>(r=>release=r);h.client.onDelivery(m=>m.seq==='1'?gate:undefined);
   const connected=h.client.connect();await waitFor(async()=>(await h.store.loadCursors('agv_a')).receivedSeq==='2');
   if(available){server.appendHistory('agv_a',record(3));server.appendHistory('agv_a',record(4));}
   server.pushDelivery('u1',server.makeDurableDelivery({groupId:'agv_a',seq:'4',messageId:'m4',clientMessageId:'c4',senderUserId:'peer',data:{type:'text',n:4}}));
   await waitFor(()=>h.client.getGroupSyncState('agv_a')?.hasUpdates===true);release();await connected;
   await waitFor(()=>server.historyGets.length>=2);
   if(available){await waitFor(async()=>(await h.store.loadCursors('agv_a')).appliedSeq==='4');}
   else{await new Promise(r=>setTimeout(r,20));expect(server.historyGets).toHaveLength(2);expect(h.client.getGroupSyncState('agv_a')?.hasUpdates).toBe(true);}
 });
 it('control relay readiness cannot restart an in-flight group initialization',async()=>{
   const server=new FakeAgmsgServer({groups:[group('a')],history:{agv_a:[record()]},suppressHistoryGroups:['agv_a']});
   const h=makeHarness(server,undefined,{initialSync:{readyGroupLimit:1},timing:{reconcileIntervalMs:0,acceptTimeoutMs:2000}});clients.push(h.client);h.client.onDelivery(()=>{});
   const connected=h.client.connect();await waitFor(()=>server.historyGets.length===1);
   const generation=h.client.getInitialSyncProgress().generation;
   await (h.client as unknown as {readyRelay():Promise<unknown>}).readyRelay();
   expect(h.client.getInitialSyncProgress().generation).toBe(generation);
   expect(server.callFrames.filter(f=>f.operation==='list_recent_virtual_groups')).toHaveLength(1);
   const request=server.historyGets[0];server.latestAgmsg.send({t:'history_page',frameId:request.frameId,groupId:'agv_a',snapshotMaxSeq:'1',nextAfterSeq:'1',more:false,records:[record()]});
   await connected;expect(h.client.getGroupSyncState('agv_a')?.state).toBe('ready');
 });
 it('reserves capacity for a new group while two hot histories are blocked',async()=>{
   const server=new FakeAgmsgServer({groups:[group('a',{activityAtMs:3}),group('b',{activityAtMs:2})],suppressHistoryGroups:['agv_a','agv_b']});
   const h=makeHarness(server,undefined,{initialSync:{readyGroupLimit:2},timing:{reconcileIntervalMs:0,acceptTimeoutMs:3000}});clients.push(h.client);h.client.onDelivery(()=>{});
   const connected=h.client.connect({signal:AbortSignal.timeout(1500)});
   await waitFor(()=>server.historyGets.length===2);
   server.groups.push(group('new',{joinedAtMs:1790000000001}));
   server.pushDelivery('u1',{t:'group_changed',groupId:'agv_new',event:'joined',membershipGeneration:1,memberRevision:1,joinedAtMs:1790000000001});
   await connected;
   expect(h.client.getGroupSyncState('agv_new')?.state).toBe('ready');
   expect(h.client.getGroupSyncState('agv_a')?.state).toBe('syncing');expect(h.client.getGroupSyncState('agv_b')?.state).toBe('syncing');
 });
 it('persistent directory baseline recognizes offline joins without activating all old groups',async()=>{
   const server=new FakeAgmsgServer({groups:[group('a',{activityAtMs:9}),group('old',{activityAtMs:1})]});
   const first=setup(server,1);await first.client.connect();await first.client.refreshGroupDirectory();
   await waitFor(async()=>!!(await first.store.loadDirectorySyncState())?.changeCursor);await first.client.close();
   server.groups.push(group('offline-new',{activityAtMs:2,joinedAtMs:1790000000001}));
   server.directoryChanges.push({t:'group_changed',groupId:'agv_offline-new',event:'joined',membershipGeneration:1,memberRevision:1,joinedAtMs:1790000000001});
   const second=makeHarness(server,first.fake,{initialSync:{readyGroupLimit:1},timing:{reconcileIntervalMs:15}});clients.push(second.client);
   second.client.onDelivery(()=>{});await second.client.connect();
   await waitFor(()=>second.client.getGroupSyncState('agv_offline-new')?.state==='ready');
   expect(server.historyGets.some(f=>f.groupId==='agv_old')).toBe(false);
 });
 it('unregistered handler reports one failed group without a wakeup spin',async()=>{
   const h=setup(new FakeAgmsgServer({groups:[group('a',{activityAtMs:2}),group('empty',{activityAtMs:1})],history:{agv_a:[record()]}}));
   await h.client.connect();await waitFor(()=>h.client.getGroupSyncState('agv_a')?.state==='failed');
   expect(h.client.getGroupSyncState('agv_a')?.errorCode).toBe('INVALID_ARGUMENT');
   expect(h.client.getGroupSyncState('agv_empty')?.state).toBe('ready');
 });
 it('first applied group is ready while a blocked hot group waits; sixth remains deferred',async()=>{
   const server=new FakeAgmsgServer({groups:Array.from({length:6},(_,i)=>group(String(i),{activityAtMs:100-i})),history:{agv_0:[record()],agv_1:[record()],agv_5:[record()]},suppressHistoryGroups:['agv_0']});
   const h=setup(server);const deliveries:string[]=[];h.client.onDelivery(m=>{deliveries.push(m.groupId);});
   await h.client.connect();
   expect(h.client.getGroupSyncState('agv_1')?.state).toBe('ready');
   expect(h.client.getGroupSyncState('agv_0')?.state).not.toBe('ready');
   expect(h.client.getGroupSyncState('agv_5')).toBeNull();
   expect(server.callFrames.some(frame=>frame.operation==='list_virtual_groups')).toBe(false);
   expect(server.historyGets.some(x=>x.groupId==='agv_5')).toBe(false);
   expect(deliveries).not.toContain('agv_5');
 });
 it('does not announce readiness until handler committed the frozen target',async()=>{
   const server=new FakeAgmsgServer({groups:[group('a')],history:{agv_a:[record()]}});const h=setup(server);
   let release!:()=>void;const blocked=new Promise<void>(r=>release=r);h.client.onDelivery(()=>blocked);
   let ready=false;const connected=h.client.connect().then(()=>{ready=true;});
   let wrongOrder=false;
   h.client.subscribeGroupSyncStates(s=>{if(s.state==='ready'&&h.client.linkState('group_message')!=='ready')wrongOrder=true;});
   await waitFor(async()=> (await h.store.loadCursors('agv_a')).receivedSeq==='1');
   expect(ready).toBe(false);expect(h.client.getGroupSyncState('agv_a')?.state).not.toBe('ready');
   release();await connected;expect(h.client.getGroupSyncState('agv_a')).toMatchObject({state:'ready',appliedSeq:'1',targetSeq:'1'});expect(wrongOrder).toBe(false);
 });
 it('deferred push cannot cause backfill, durable callbacks or preview; manual request activates it',async()=>{
   const server=new FakeAgmsgServer({groups:[group('a',{activityAtMs:2}),group('z',{activityAtMs:1})],history:{agv_z:[record()]}});const h=setup(server,1);
   const delivered:string[]=[];const previews:string[]=[];
   h.client.onDelivery(m=>{delivered.push(m.groupId);});h.client.onReceived(m=>previews.push(m.groupId));await h.client.connect();
   server.pushDelivery('u1',server.makeDurableDelivery({groupId:'agv_z',seq:'1',senderUserId:'peer',data:{type:'text',n:1}}));
   await waitFor(()=>h.client.getGroupSyncState('agv_z')?.hasUpdates===true);
   expect(server.historyGets.some(x=>x.groupId==='agv_z')).toBe(false);expect(previews).toEqual([]);expect(delivered).toEqual([]);
   await Promise.all([h.client.syncGroup('agv_z'),h.client.syncGroup('agv_z')]);
   expect(server.historyGets.filter(x=>x.groupId==='agv_z')).toHaveLength(1);expect(delivered).toEqual(['agv_z']);
 });
 it('new empty group notification activates it; old existing group stays deferred',async()=>{
   const server=new FakeAgmsgServer({groups:[group('a',{activityAtMs:2}),group('old',{activityAtMs:1,joinedAtMs:1})]});const h=setup(server,1);await h.client.connect();
   expect(h.client.getInitialSyncProgress().discoveryComplete).toBe(false);
   server.groups.push(group('new',{joinedAtMs:1790000000001}));
   const event={t:'group_changed',groupId:'agv_new',event:'joined',membershipGeneration:1,memberRevision:1,joinedAtMs:1790000000001};
   server.pushDelivery('u1',event);await waitFor(()=>h.client.getGroupSyncState('agv_new')?.state==='ready');
   server.pushDelivery('u1',event);server.pushDelivery('u1',{...event,groupId:'agv_old',joinedAtMs:1});
   await new Promise(r=>setTimeout(r,15));
   expect(server.historyGets.filter(x=>x.groupId==='agv_new')).toHaveLength(1);expect(server.historyGets.some(x=>x.groupId==='agv_old')).toBe(false);
 });
 it('explicit unsupported response fails instead of falling back to all history',async()=>{
   const server=new FakeAgmsgServer({groups:[group('a')],recentErrorCode:'UNSUPPORTED_VERSION'});const h=setup(server);
   await expect(h.client.connect()).rejects.toMatchObject({code:'UNSUPPORTED_VERSION'});
   expect(server.historyGets).toHaveLength(0);expect(server.callFrames.some(x=>x.operation==='list_virtual_groups')).toBe(false);
 });
 it('authoritatively empty directory is ready and state listeners replay snapshots',async()=>{
   const h=setup(new FakeAgmsgServer());await h.client.connect();expect(h.client.linkState('group_message')).toBe('ready');
   expect(h.client.listGroupSyncStates()).toEqual([]);
 });
});
