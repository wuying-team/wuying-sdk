// 新合同：服务端先发版。接口关闭/错误明确报告，不自动下载所有历史。
import {afterEach,describe,it,expect} from 'vitest';
import {FakeAgmsgServer} from './testing/fake-agmsg-server';
import {makeHarness,group,waitFor,type Harness} from './testing/test-harness';
const clients: Harness['client'][]=[];
afterEach(async()=>{for(const c of clients.splice(0))await c.close();});
function setup(server:FakeAgmsgServer){const h=makeHarness(server,undefined,{initialSync:{readyGroupLimit:1},timing:{reconcileIntervalMs:0,acceptTimeoutMs:80,reconnectInitialBackoffMs:5}});h.client.onDelivery(()=>{});clients.push(h.client);return h;}
describe('recent capability has no implicit full fallback',()=>{
 it.each(['UNSUPPORTED_VERSION','UNAUTHORIZED','INTERNAL','INVALID_ARGUMENT'])('reports %s without enumerating or downloading all groups',async code=>{
  const server=new FakeAgmsgServer({recentErrorCode:code,groups:[group('a'),group('b')]}),h=setup(server);
  await expect(h.client.connect()).rejects.toMatchObject({code});
  expect(h.client.linkState('group_message')).not.toBe('ready');
  expect(server.callFrames.some(f=>f.operation==='list_virtual_groups')).toBe(false);
  expect(server.historyGets).toHaveLength(0);
 });
 it('close after capability failure cannot announce ready',async()=>{
  const server=new FakeAgmsgServer({recentErrorCode:'UNSUPPORTED_VERSION',groups:[group('a')]}),h=setup(server);
  await h.client.connect().catch(()=>{});await h.client.close();
  expect(h.client.linkState('group_message')).toBe('closed');expect(server.historyGets).toHaveLength(0);
 });
 it('a restored capability on reconnect retries recent selection and keeps deferred groups untouched',async()=>{
  const server=new FakeAgmsgServer({recentErrorCode:'UNSUPPORTED_VERSION',groups:[group('a',{activityAtMs:1}),group('z',{activityAtMs:100})]}),h=setup(server);
  await h.client.connect().catch(()=>{});
  server.options.recentErrorCode=undefined;server.latestAgmsg.drop();
  await waitFor(()=>h.client.linkState('group_message')==='ready');
  expect(server.callFrames.filter(f=>f.operation==='list_recent_virtual_groups').length).toBeGreaterThanOrEqual(2);
  expect(server.historyGets.every(f=>f.groupId==='agv_z')).toBe(true);
 });
});

it('reads a bounded activity selection on demand without downloading history or touching the directory cursor', async () => {
 const server = new FakeAgmsgServer({groups:[group('a',{activityAtMs:1}),group('z',{activityAtMs:100})]});
 const h = makeHarness(server, undefined, {initialSync:{waitForAllGroups:false,readyGroupLimit:0},timing:{reconcileIntervalMs:0}});
 clients.push(h.client);
 await h.client.connect();
 const reads = server.historyGets.length;
 const frames = server.callFrames.length;
 const rows = await h.client.listRecentDirectory(2);
 expect(rows.map(row => row.groupId)).toEqual(['agv_z','agv_a']);
 expect(rows[0].activityAtMs).toBeGreaterThan(rows[1].activityAtMs!);
 expect(server.callFrames.slice(frames).map(frame => frame.operation)).toEqual(['list_recent_virtual_groups']);
 expect(server.historyGets).toHaveLength(reads);
 await expect(h.client.listRecentDirectory(101)).rejects.toMatchObject({code:'INVALID_ARGUMENT'});
});
