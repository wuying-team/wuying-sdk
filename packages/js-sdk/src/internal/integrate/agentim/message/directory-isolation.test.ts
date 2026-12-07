import { afterEach, describe, expect, it } from 'vitest';
import { FakeAgmsgServer } from './testing/fake-agmsg-server';
import { makeHarness, group, waitFor, type Harness } from './testing/test-harness';
import type { DirectorySyncState } from './store';

const clients: Harness['client'][] = [];
afterEach(async () => { for (const client of clients.splice(0)) await client.close(); });
type Internal = { directoryTask: Promise<void>|null; directoryState: DirectorySyncState; runDirectoryTask(): Promise<void> };
const state = (h: Harness) => h.client as unknown as Internal;
async function settled(h: Harness) { await waitFor(() => state(h).directoryTask === null && !!state(h).directoryState); }

describe('目录慢查询与热点/消息隔离', () => {
  it('首群Ready后其余热点未完成，不启动到期全量扫描', async () => {
    const server = new FakeAgmsgServer({groups:[group('a',{activityAtMs:2}),group('b',{activityAtMs:1})],
      history:{agv_b:[{seq:'1',messageId:'b1',clientMessageId:'b1',senderUserId:'peer',data:{type:'test'}}]}});
    const h = makeHarness(server,undefined,{initialSync:{readyGroupLimit:2},timing:{reconcileIntervalMs:0,acceptTimeoutMs:2000,syncTimeoutMs:3000}}); clients.push(h.client);
    let release!:()=>void; const gate=new Promise<void>(r=>release=r);
    h.client.onDelivery(m=>m.groupId==='agv_b'?gate:undefined);
    try {
      await h.client.connect(); await settled(h);
      expect(h.client.getInitialSyncProgress().priorityCompleted).toBe(1);
      // 历史已收到，但第二热点尚未完整应用；不能把首群Ready当成全部热点完成。
      state(h).directoryState.lastReconcileAtMs=0; await state(h).runDirectoryTask();
      expect(server.callFrames.filter(f => f.operation === 'list_virtual_groups_v1')).toHaveLength(0);
      release(); await waitFor(() => h.client.getInitialSyncProgress().priorityCompleted===2);
      await state(h).runDirectoryTask(); expect(server.callFrames.filter(f => f.operation === 'list_virtual_groups_v1')).toHaveLength(1);
      expect(h.client.linkState('group_message')).toBe('ready');
    } finally { release(); }
  });

  it('后台目录回复未到时，publish、主动历史补拉和实时投递继续完成', async () => {
    const server = new FakeAgmsgServer({groups:[group('a',{activityAtMs:2}),group('b')]});
    const h = makeHarness(server,undefined,{initialSync:{readyGroupLimit:1},timing:{reconcileIntervalMs:0,acceptTimeoutMs:2000}}); clients.push(h.client);
    const received: string[]=[]; h.client.onDelivery(m => {received.push(m.groupId);});
    await h.client.connect(); await settled(h);
    server.options.directoryReplyDelayMs=800; state(h).directoryState.lastReconcileAtMs=0;
    let finished=false; const scan=state(h).runDirectoryTask().then(() => {finished=true;});
    await waitFor(() => server.callFrames.some(f => f.operation==='list_virtual_groups_v1'));
    const result=await h.client.publish({groupId:'agv_a',clientMessageId:'while-directory-slow',data:{type:'test'}});
    expect(result.state).toMatch(/accepted|persisted/);
    await h.client.syncGroup('agv_a');
    server.pushDelivery('u1',server.makeTransientDelivery({groupId:'agv_a',messageId:'live',senderUserId:'other',data:{type:'test'}}));
    await waitFor(() => received.length>0);
    expect(finished).toBe(false); expect(server.historyGets.filter(f=>f.groupId==='agv_a').length).toBeGreaterThan(1);
    await scan;
  });
});
