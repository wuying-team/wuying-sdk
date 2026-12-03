// 本地fake覆盖优先集合冻结、Ready/后台完成分离、失败/关闭和三端共享向量，不访问预发。
import {afterEach,describe,it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
import {FakeAgmsgServer} from './testing/fake-agmsg-server';
import {makeHarness,group,waitFor,type Harness} from './testing/test-harness';

const clients: Harness['client'][]=[];
afterEach(async()=>{for(const c of clients.splice(0))await c.close();});
function history(n:number){return Array.from({length:n},(_,i)=>({seq:String(i+1),messageId:`m-${i+1}`,clientMessageId:`c-${i+1}`,senderUserId:'u2',data:{type:'test',n:i+1}}));}
function setup(server:FakeAgmsgServer,initialSync:{readyGroupLimit?:number;waitForAllGroups?:boolean}={}){
 const h=makeHarness(server,undefined,{initialSync,timing:{reconcileIntervalMs:0,acceptTimeoutMs:40,reconnectInitialBackoffMs:5}});clients.push(h.client);h.client.onDelivery(()=>{});return h;
}

describe('recent-group-first initial synchronization',()=>{
  const vectors=JSON.parse(readFileSync(new URL('./testdata/recent-vectors.json',import.meta.url),'utf8')) as {cases:Array<{name:string;valid:boolean;result:Record<string,unknown>}>};
  it.each(vectors.cases)('consumes shared selection vector $name',async vector=>{
   const h=setup(new FakeAgmsgServer({recentResult:vector.result,groups:(vector.result.groups??[]) as Record<string,unknown>[]}));
   // 校验协议处理结果，不把 CI 的存储调度耗时当作协议失败；总时限由测试框架负责。
   if (vector.valid) {
    await h.client.connect();
    expect(h.client.linkState('group_message')).toBe('ready');
    expect(h.errors).toEqual([]);
   } else {
    await expect(h.client.connect()).rejects.toMatchObject({code:'INVALID_ARGUMENT'});
    expect(h.client.linkState('group_message')).not.toBe('ready');
    expect(h.server.framesOfType('history_get')).toHaveLength(0);
   }
  });

 it('queries recent first and leaves all other history for explicit demand',async()=>{
  const server=new FakeAgmsgServer({groups:[group('a',{activityAtMs:1}),group('b',{activityAtMs:2}),group('z',{activityAtMs:100})],
   history:{agv_a:history(2),agv_b:history(2),agv_z:history(2)}});
  const h=setup(server,{readyGroupLimit:1});await h.client.connect();
  expect(h.client.linkState('group_message')).toBe('ready');
  expect((await h.store.loadCursors('agv_z')).appliedSeq).toBe('2');
  expect(h.client.getInitialSyncProgress().discoveryComplete).toBe(false);
  expect(server.historyGets.every(f=>f.groupId==='agv_z')).toBe(true);
  expect(server.callFrames[0]?.operation).toBe('list_recent_virtual_groups');
  expect(h.client.getInitialSyncProgress()).toMatchObject({priorityTotal:1,priorityCompleted:1,phase:'complete'});
  await h.client.syncGroup('agv_b');expect((await h.store.loadCursors('agv_b')).appliedSeq).toBe('2');
  expect((await h.store.loadCursors('agv_a')).receivedSeq).toBe('0');
 });
 it('defaults to five preload groups and never fetches the sixth automatically',async()=>{
  const groups=Array.from({length:6},(_,i)=>group(String(i),{activityAtMs:100-i}));
  const server=new FakeAgmsgServer({groups,history:Object.fromEntries(groups.map(g=>[String(g.groupId),history(1)]))});
  const h=setup(server);await h.client.connect();
  await waitFor(()=>h.client.getInitialSyncProgress().priorityCompleted===5);
  expect(h.client.getInitialSyncProgress()).toMatchObject({priorityTotal:5,priorityCompleted:5});
  expect(server.historyGets.some(f=>f.groupId==='agv_5')).toBe(false);
 });

 it('retains explicit full-wait semantics',async()=>{
  const server=new FakeAgmsgServer({groups:[group('a')],history:{agv_a:history(2)}});
  const h=setup(server,{waitForAllGroups:true});await h.client.connect();
  expect(server.callFrames[0]?.operation).toBe('list_virtual_groups');
  expect((await h.store.loadCursors('agv_a')).receivedSeq).toBe('2');
 });

 it.each([
  {},
  {groups:[],selectionComplete:false,indexSource:'redis',indexGeneration:'v',indexUpdatedAtMs:1},
  {groups:[],selectionComplete:true,indexSource:'invalid',indexGeneration:'v',indexUpdatedAtMs:1},
  {groups:[group('a'),group('a')],selectionComplete:true,indexSource:'redis',indexGeneration:'v',indexUpdatedAtMs:1},
 ])('never announces Ready for malformed recent selection %j',async recentResult=>{
  const server=new FakeAgmsgServer({recentResult});const h=setup(server);
  // 必须观察到协议校验拒绝，不能让任意超时替代非法响应断言。
  await expect(h.client.connect()).rejects.toMatchObject({code:'INVALID_ARGUMENT'});
  expect(h.client.linkState('group_message')).not.toBe('ready');
  expect(server.framesOfType('history_get')).toHaveLength(0);
 });

 it('does not replace a cached full list with a partial selection',async()=>{
  const server=new FakeAgmsgServer({groups:[group('z',{activityAtMs:100})],history:{agv_z:history(1)},suppressListResult:true});
  const h=setup(server,{readyGroupLimit:1});await h.store.saveVisibleGroups([group('cached') as never]);
  await h.client.connect();expect((await h.store.loadVisibleGroups()).map(g=>g.groupId).sort()).toEqual(['agv_cached','agv_z']);
 });

 it('isolates progress snapshots and observer exceptions',async()=>{
  const h=setup(new FakeAgmsgServer({groups:[group('a')]}));
  h.client.onInitialSyncProgress(p=>{p.failedGroups.push('mutated');throw new Error('observer');});
  await h.client.connect();expect(h.client.getInitialSyncProgress().failedGroups).not.toContain('mutated');
  const snapshot=h.client.getInitialSyncProgress();snapshot.failedGroups.push('again');expect(h.client.getInitialSyncProgress().failedGroups).not.toContain('again');
 });

 it.each([-1,101,1.5,Number.NaN])('rejects invalid priority count %s',limit=>{
  expect(()=>setup(new FakeAgmsgServer(),{readyGroupLimit:limit})).toThrow();
 });
});
