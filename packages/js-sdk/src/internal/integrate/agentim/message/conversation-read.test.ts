import {afterEach,expect,it} from 'vitest';
import {FakeAgmsgServer} from './testing/fake-agmsg-server';
import {makeHarness,group,type Harness} from './testing/test-harness';
import {ProductionIntegration} from '../../gateway/production-integration';
const clients:Harness['client'][]=[];
afterEach(async()=>{for(const client of clients.splice(0))await client.close();});
function setup(){
 const server=new FakeAgmsgServer({groups:[group('hot'),group('cold',{controllerUserId:'agi-real',conversationId:'business-cid'})]});
 const h=makeHarness(server,undefined,{initialSync:{readyGroupLimit:1},timing:{reconcileIntervalMs:0}});clients.push(h.client);
 const handle=(server as any).handleCall.bind(server);
 (server as any).handleCall=(connection:any,frame:any)=>{if(frame.operation==='resolve_virtual_group_v1'){server.callFrames.push(frame);connection.send({t:'call_result',frameId:frame.frameId,operation:frame.operation,result:server.groups[1]});}else handle(connection,frame);};
 return h;
}
it('sends CID-first read operation without write proof and caches metadata without activating the cold group',async()=>{
 const h=setup();await h.client.connect();const count=h.server.historyGets.length;
 const cursors=await h.store.loadCursors('agv_cold');
 const actual=await h.client.resolveConversationGroup('business-cid','agi-wrong');
 expect(actual).toMatchObject({groupId:'agv_cold',controllerUserId:'agi-real',conversationId:'business-cid'});
 const frame=h.server.callFrames.find(frame=>frame.operation==='resolve_virtual_group_v1');
 expect(frame?.request).toEqual({conversationId:'business-cid',controllerUserId:'agi-wrong'});expect(frame).not.toHaveProperty('proof');
 expect(h.server.historyGets).toHaveLength(count);expect(await h.store.loadCursors('agv_cold')).toEqual(cursors);
});
it('rejects a mismatched locator CID before caching the returned group',async()=>{
 const h=setup();await h.client.connect();h.server.groups[1]=group('injected',{controllerUserId:'agi-real',conversationId:'business-cid'});
 await expect(h.client.resolveConversationGroup('other-cid')).rejects.toMatchObject({code:'CONFLICT'});
 expect((await h.store.loadVisibleGroups()).some(group=>group.groupId==='agv_injected')).toBe(false);
});
it('reads exactly one history frame without changing received/applied watermarks',async()=>{
 const h=setup();await h.client.connect();const count=h.server.historyGets.length,cursors=await h.store.loadCursors('agv_hot');
 const result=await h.client.readHistoryPage({groupId:'agv_hot',afterSeq:'0',limit:500});
 expect(result).toMatchObject({groupId:'agv_hot',snapshotMaxSeq:'0',records:[]});expect(h.server.historyGets).toHaveLength(count+1);
 expect(await h.store.loadCursors('agv_hot')).toEqual(cursors);
});
it('does not weaken OWNER semantics on an old server or swallow infrastructure errors',async()=>{
 for(const remote of [{code:'INTERNAL',message:'unsupported operation: resolve_virtual_group_v1',expected:'UNSUPPORTED'},{code:'INTERNAL',message:'storage unavailable',expected:'SYNC_NOT_READY'},{code:'CONFLICT',message:'duplicate',expected:'CONFLICT'}]){
  const h=setup();await h.client.connect();
  const handle=(h.server as any).handleCall.bind(h.server);
  (h.server as any).handleCall=(connection:any,frame:any)=>{if(frame.operation==='resolve_virtual_group_v1')connection.send({t:'error',frameId:frame.frameId,code:remote.code,message:remote.message,retryable:false});else handle(connection,frame);};
  const integration=new ProductionIntegration({} as any,{} as any),value=integration as any;
  value.principal={tenantId:'tenant',userId:'u1'};value.messages=h.client;value.ensureRelay=async()=>{};
  integration.directory.initialize({principal:value.principal,machines:[]});
  const before=h.server.callFrames.filter(frame=>frame.operation==='list_virtual_groups_v1').length;
  await expect(integration.conversationHistory.resolve({conversationId:'business-cid'},new AbortController().signal)).rejects.toMatchObject({code:remote.expected});
  expect(h.server.callFrames.filter(frame=>frame.operation==='list_virtual_groups_v1')).toHaveLength(before);
  value.historyReader?.reader.close();integration.directory.close();
 }
});
