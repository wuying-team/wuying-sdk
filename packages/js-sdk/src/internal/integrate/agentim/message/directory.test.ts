import {afterEach,describe,it,expect} from 'vitest';
import {FakeAgmsgServer} from './testing/fake-agmsg-server';
import {makeHarness,group,waitFor,type Harness} from './testing/test-harness';
import {IndexedDbAgMessageStore,type DirectorySyncState,type VisibleGroupRecord} from './store';
import {resolveGatewayUrls} from './transport/websocket';

const clients:Harness['client'][]=[];
afterEach(async()=>{for(const c of clients.splice(0))await c.close();});
function setup(server:FakeAgmsgServer,fake?:Harness['fake']){const h=makeHarness(server,fake,{initialSync:{readyGroupLimit:1},timing:{reconcileIntervalMs:0}});clients.push(h.client);return h;}
type Internal={directoryState:DirectorySyncState;directoryTask:Promise<void>|null;directoryBackoffUntilMs:number;runDirectoryTask():Promise<void>};
const internal=(h:Harness)=>h.client as unknown as Internal;
async function settled(h:Harness){await waitFor(()=>internal(h).directoryTask===null&&internal(h).directoryState!==null);}
async function tick(h:Harness){await settled(h);await internal(h).runDirectoryTask();}
const joined=(id:string)=>({t:'group_changed',groupId:`agv_${id}`,event:'joined',membershipGeneration:1,memberRevision:1,joinedAtMs:1790000000001});

describe('paged group directory',()=>{
 it('serializes foreground metadata batches behind a pending directory page while history keeps its independent lane',async()=>{
  const server=new FakeAgmsgServer({groups:[group('a')]});const h=makeHarness(server,undefined,{initialSync:{readyGroupLimit:1},timing:{reconcileIntervalMs:0,acceptTimeoutMs:1000}});clients.push(h.client);await h.client.connect();await settled(h);
  server.options.directoryReplyDelayMs=80;
  const base=server.callFrames.length,historyBefore=server.historyGets.length;
  const page=h.client.listDirectoryPage({limit:1});await waitFor(()=>server.callFrames.slice(base).some(frame=>frame.operation==='list_virtual_groups_v1'));
  const batch=h.client.getDirectoryGroups(['agv_a']);
  try {
    await h.client.readHistoryPage({groupId:'agv_a',afterSeq:'0',limit:1});
    expect(server.historyGets.length).toBeGreaterThan(historyBefore);
    expect(server.callFrames.slice(base).some(frame=>frame.operation==='get_virtual_groups_v1')).toBe(false);
    await page;expect((await batch).groups[0].groupId).toBe('agv_a');
  }finally{await Promise.allSettled([page,batch]);}
 });
 it('does not enumerate on cold start; pages do not activate historical groups',async()=>{
  const server=new FakeAgmsgServer({groups:[group('a',{activityAtMs:9}),group('b'),group('c')]});
  const h=setup(server);await h.client.connect();await settled(h);
  expect(server.callFrames.some(f=>f.operation==='list_virtual_groups'||f.operation==='list_virtual_groups_v1')).toBe(false);
  const first=await h.client.listDirectoryPage({limit:1});expect(first.groups).toHaveLength(1);expect(first.hasMore).toBe(true);
  const second=await h.client.listDirectoryPage({limit:1,cursor:first.nextCursor!});expect(second.groups[0].groupId).toBe('agv_b');
  expect(server.callFrames.filter(f=>f.operation==='list_virtual_groups_v1')).toHaveLength(2);
  expect(server.historyGets.map(f=>f.groupId)).toEqual(['agv_a']);
  expect((await h.store.loadVisibleGroups()).map(g=>g.groupId).sort()).toEqual(['agv_a','agv_b']);
 });
 it('keeps an empty filtered page resumable and rejects a changed scope',async()=>{
  const server=new FakeAgmsgServer({groups:[group('a',{controllerUserId:'AG1'}),group('z',{controllerUserId:'AG2',conversationId:'raw-business-id'})]});
  const h=setup(server);await h.client.connect();
  const q={limit:1,controllerUserId:'AG2',conversationId:'raw-business-id'};
  const first=await h.client.listDirectoryPage(q);expect(first.groups).toEqual([]);expect(first.hasMore).toBe(true);
  await expect(h.client.listDirectoryPage({...q,controllerUserId:'AG1',cursor:first.nextCursor!})).rejects.toMatchObject({code:'INVALID_ARGUMENT'});
  const second=await h.client.listDirectoryPage({...q,cursor:first.nextCursor!});expect(second.groups[0].groupId).toBe('agv_z');expect(second.hasMore).toBe(false);
 });
 it('does not issue a background directory RPC before the first hot group is ready',async()=>{
  const server=new FakeAgmsgServer({groups:[group('a')],suppressHistoryGroups:['agv_a'],changesErrorCode:'INTERNAL'});
  const h=setup(server);const connected=h.client.connect();await waitFor(()=>server.historyGets.length===1);
  expect(server.callFrames.some(f=>f.operation==='list_group_changes_v1')).toBe(false);
  const req=server.historyGets[0];server.latestAgmsg.send({t:'history_page',frameId:req.frameId,groupId:'agv_a',snapshotMaxSeq:'0',nextAfterSeq:'0',more:false,records:[]});
  await connected;await settled(h);expect(h.client.linkState('group_message')).toBe('ready');
  expect(internal(h).directoryState.rebuildRequired).toBe(true);
 });
 it('runs metadata reconciliation despite a Redis failure and automatically finds a new group',async()=>{
  const server=new FakeAgmsgServer({groups:[group('a',{activityAtMs:9})],changesErrorCode:'INTERNAL'});
  const h=setup(server);await h.client.connect();await settled(h);
  server.groups.push(group('offline',{joinedAtMs:1790000000001}));
  internal(h).directoryState.lastReconcileAtMs=0;
  await tick(h);await waitFor(()=>h.client.getGroupSyncState('agv_offline')?.state==='ready');
  expect(h.client.linkState('group_message')).toBe('ready');
  expect(internal(h).directoryState.rebuildRequired).toBe(true);
  expect(internal(h).directoryState.lastReconcileAtMs).toBeGreaterThan(0);
 });
 it('persists synchronization intent before the change cursor advances and restores it after restart',async()=>{
  const server=new FakeAgmsgServer({groups:[group('a',{activityAtMs:9})],suppressHistoryGroups:['agv_new']});
  const first=setup(server);await first.client.connect();await settled(first);
  server.groups.push(group('new',{joinedAtMs:1790000000001}));server.directoryChanges.push(joined('new'));
  await tick(first);
  const state=await first.store.loadDirectorySyncState();expect(state?.pendingSync.map(g=>g.groupId)).toContain('agv_new');expect(state?.changeCursor).toBe('directory-v1:1');
  await first.client.close();server.options.suppressHistoryGroups=[];
  const second=setup(server,first.fake);await second.client.connect();await settled(second);
  await waitFor(()=>second.client.getGroupSyncState('agv_new')?.state==='ready');
 });
 it('completes more than twenty directory pages in bounded slices without old history downloads',async()=>{
  const server=new FakeAgmsgServer({groups:Array.from({length:25},(_,i)=>group(String(i).padStart(2,'0'),{activityAtMs:25-i})),directoryPageSize:1});
  const h=setup(server);await h.client.connect();await settled(h);internal(h).directoryState.lastReconcileAtMs=0;
  for(let i=0;i<26&&!h.client.getInitialSyncProgress().discoveryComplete;i++)await tick(h);
  expect(h.client.getInitialSyncProgress().discoveryComplete).toBe(true);
  expect(server.callFrames.filter(f=>f.operation==='list_virtual_groups_v1')).toHaveLength(25);
  expect(server.historyGets).toHaveLength(1);
 },20000);
 it('rebuilds after a cursor reset without making the ready link syncing',async()=>{
  const server=new FakeAgmsgServer({groups:[group('a',{activityAtMs:9})]});const h=setup(server);await h.client.connect();await settled(h);
  server.directoryEpoch='new-epoch';server.groups.push(group('new',{joinedAtMs:1790000000001}));
  await tick(h);expect(internal(h).directoryState.resetPending).toBe(true);await tick(h);
  await waitFor(()=>h.client.getGroupSyncState('agv_new')?.state==='ready');expect(h.client.linkState('group_message')).toBe('ready');
 });
 it('atomically merges concurrent metadata pages and never downgrades a member generation',async()=>{
  const h=setup(new FakeAgmsgServer({groups:[group('a')]}));await h.client.connect();await settled(h);
  const record=(id:string,gen:number):VisibleGroupRecord=>({groupId:`agv_${id}`,conversationId:id,conversationIdIm:`agc_${id}`,status:'ready',memberRevision:gen,membershipGeneration:gen,joinedAfterSeq:'0',persistedSeq:'0',groupName:id,faceURL:''});
  await Promise.all([h.store.mergeDirectoryRecords([record('b',2)]),h.store.mergeDirectoryRecords([record('c',1)])]);
  await h.store.mergeDirectoryRecords([record('b',1)]);
  expect((await h.store.loadVisibleGroups()).map(g=>g.groupId).sort()).toEqual(['agv_a','agv_b','agv_c']);
  expect((await h.store.loadGroupState('agv_b'))?.membershipGeneration).toBe(2);
  expect(await h.store.cleanupGroupIfGeneration('agv_b',1)).toBe(false);
  expect((await h.store.loadGroupState('agv_b'))?.status).toBe('ready');
 });
 it('continues empty-account discovery beyond a twenty-page slice',async()=>{
  const server=new FakeAgmsgServer({groups:Array.from({length:25},(_,i)=>group(String(i),{status:'closed'})),directoryPageSize:1});
  const h=makeHarness(server,undefined,{initialSync:{readyGroupLimit:1},timing:{reconcileIntervalMs:10}});clients.push(h.client);
  await h.client.connect({signal:AbortSignal.timeout(2000)});
  expect(server.callFrames.filter(f=>f.operation==='list_virtual_groups_v1')).toHaveLength(25);
  expect(server.historyGets).toHaveLength(0);
 });
 it('retries a failed pending-task write before activating a scan-discovered group',async()=>{
  const server=new FakeAgmsgServer({groups:[group('a',{activityAtMs:9})],changesErrorCode:'INTERNAL'});
  const h=setup(server);await h.client.connect();await settled(h);
  const c=h.client as unknown as {store:Harness['store'];onDemand:{ports:{sync:(id:string)=>Promise<unknown>}}};
  const save=c.store.saveDirectorySyncState.bind(c.store);let injected=false,checked=false;
  c.store.saveDirectorySyncState=async state=>{if(!injected&&state.pendingSync.some(item=>item.groupId==='agv_new')){injected=true;throw Error('injected pending save failure');}await save(state);};
  const sync=c.onDemand.ports.sync.bind(c.onDemand.ports);
  c.onDemand.ports.sync=async id=>{if(id==='agv_new'){checked=true;expect((await h.store.loadDirectorySyncState())?.pendingSync.some(item=>item.groupId===id)).toBe(true);}return sync(id);};
  server.groups.push(group('new',{joinedAtMs:1790000000001}));internal(h).directoryState.lastReconcileAtMs=0;
  await tick(h);expect(injected).toBe(true);expect(checked).toBe(false);
  internal(h).directoryBackoffUntilMs=0;await tick(h);
  await waitFor(()=>h.client.getGroupSyncState('agv_new')?.state==='ready');expect(checked).toBe(true);
 });
 it('keeps live receiver checkpoints separate and recovers outstanding work from another receiver',async()=>{
  const h=setup(new FakeAgmsgServer({groups:[group('a')]}));await h.client.connect();await settled(h);
  const own=(h.client as unknown as {store:Harness['store']}).store;
  const other=new IndexedDbAgMessageStore(h.fake.factory,undefined,resolveGatewayUrls('wss://gateway.test',{}).groupMessageUrl);other.bindAuthenticatedUser('u1');
  const seed=await other.loadDirectorySyncState();expect(seed).not.toBeNull();
  const state={...internal(h).directoryState,changeCursor:'receiver-a',pendingSync:[{groupId:'agv_unfinished',membershipGeneration:1,joinedAtMs:1790000000001}]};
  internal(h).directoryState=state;await own.saveDirectorySyncState(state);
  await other.saveDirectorySyncState({...seed!,changeCursor:'receiver-b',pendingSync:[]});
  expect((await own.loadDirectorySyncState())?.changeCursor).toBe('receiver-a');
  expect((await other.loadDirectorySyncState())?.changeCursor).toBe('receiver-b');
  const recovered=await h.store.loadDirectorySyncState();expect(recovered?.pendingSync.some(item=>item.groupId==='agv_unfinished')).toBe(true);
  await other.close();
 });
 it('does not reactivate a previously completed new group after a cold restart',async()=>{
  const server=new FakeAgmsgServer({groups:[group('a',{activityAtMs:9})]});const first=setup(server);await first.client.connect();await settled(first);
  server.groups.push(group('new',{joinedAtMs:1790000000001}));server.pushDelivery('u1',joined('new'));
  await waitFor(()=>first.client.getGroupSyncState('agv_new')?.state==='ready');await tick(first);await first.client.close();
  const before=server.historyGets.filter(frame=>frame.groupId==='agv_new').length;
  const second=setup(server,first.fake);await second.client.connect();await settled(second);internal(second).directoryState.lastReconcileAtMs=0;await tick(second);
  expect(server.historyGets.filter(frame=>frame.groupId==='agv_new')).toHaveLength(before);
 });
 it('removes a non-active cached group when its departure notice was lost',async()=>{
  const server=new FakeAgmsgServer({groups:[group('a',{activityAtMs:9}),group('old')]});const h=setup(server);await h.client.connect();await settled(h);
  internal(h).directoryState.lastReconcileAtMs=0;await tick(h);
  server.groups=server.groups.filter(g=>g.groupId!=='agv_old');internal(h).directoryState.lastReconcileAtMs=0;await tick(h);
  expect(h.client.getGroupSyncState('agv_old')?.state).toBe('revoked');
  expect((await h.store.loadVisibleGroups()).some(g=>g.groupId==='agv_old')).toBe(false);
 });
});
