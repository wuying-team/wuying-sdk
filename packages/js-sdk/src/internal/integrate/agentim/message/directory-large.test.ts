import { afterEach, expect, it } from 'vitest';
import { FakeAgmsgServer } from './testing/fake-agmsg-server';
import { group, makeHarness, waitFor, type Harness } from './testing/test-harness';
const clients: Harness['client'][] = [];
afterEach(async () => { for (const client of clients.splice(0)) await client.close(); });
async function setup() {
 const server=new FakeAgmsgServer({groups:[group('kept')]});
 const h=makeHarness(server,undefined,{timing:{reconcileIntervalMs:0,acceptTimeoutMs:1000}});clients.push(h.client);
 await h.client.connect();server.options.suppressListResult=true;return h;
}
// 每页仍只有50群；增加的是可完成的目录页数，不扩大单帧和群消息预算。
it('completes 1302 visible groups across 27 pages without restarting the cursor',async()=>{
 const h=await setup();const cursors:string[]=[];
 h.server.latestAgmsg.onClientFrame(frame=>{
  if(frame.operation!=='list_virtual_groups')return;
  const req=frame.request as Record<string,unknown>,cursor=String(req.cursor??'');cursors.push(cursor);
  const start=Number(cursor),end=Math.min(start+50,1302);
  h.server.latestAgmsg.send({t:'call_result',frameId:frame.frameId,operation:frame.operation,result:{groups:Array.from({length:end-start},(_,i)=>group('large_'+(start+i))),nextCursor:end<1302?String(end):''}});
 });
 await (h.client as any).refreshVisibleGroups();
 const groups=await h.store.loadVisibleGroups();expect(groups).toHaveLength(1302);expect(new Set(groups.map(g=>g.groupId)).size).toBe(1302);
 expect(cursors).toEqual(['',...Array.from({length:26},(_,i)=>String((i+1)*50))]);
},15000);
it('allows empty advancing pages and publishes only the final complete inventory',async()=>{
 const h=await setup();let pages=0;
 h.server.latestAgmsg.onClientFrame(frame=>{
  if(frame.operation!=='list_virtual_groups')return;pages++;
  h.server.latestAgmsg.send({t:'call_result',frameId:frame.frameId,operation:frame.operation,result:{groups:pages===27?[group('last')]:[],nextCursor:pages<27?'page-'+pages:''}});
 });
 await (h.client as any).refreshVisibleGroups();expect(pages).toBe(27);expect((await h.store.loadVisibleGroups()).map(g=>g.groupId)).toEqual(['agv_last']);
});
it('closing an unfinished advancing directory stops requests and preserves the old inventory',async()=>{
 const h=await setup();let pages=0;let closing:Promise<void>|undefined;
 h.server.latestAgmsg.onClientFrame(frame=>{
  if(frame.operation!=='list_virtual_groups')return;pages++;
  if(pages===25){closing=h.client.close();return;}
  h.server.latestAgmsg.send({t:'call_result',frameId:frame.frameId,operation:frame.operation,result:{groups:[],nextCursor:'page-'+pages}});
 });
 await expect((h.client as any).refreshVisibleGroups()).rejects.toBeDefined();await closing;
 expect(pages).toBe(25);
 // 测试的独立store读取实例核对关闭前提交的目录；不能写入部分扫描结果。
 expect((await h.store.loadVisibleGroups()).map(g=>g.groupId)).toEqual(['agv_kept']);await h.store.close();
});

// 不直接调用目录私有函数：从公开connect开始，完整恢复1302群，并冻结最后一群验证Ready边界。
it.each([false,true])('cold starts all 1302 groups and waits for last history, reconnect=%s',async disconnect=>{
 const groups=Array.from({length:1302},(_,i)=>group('cold_'+i,{persistedSeq:'1'}));
 const history=Object.fromEntries(groups.map(g=>[String(g.groupId),[{seq:'1',messageId:'m-'+g.groupId,clientMessageId:'cm-'+g.groupId,senderUserId:'sender',data:{type:'cold'}}]]));
 const server=new FakeAgmsgServer({groups,history});let pages=0,dropped=false;
 const originalCall=(server as any).handleCall.bind(server),originalHistory=(server as any).handleHistoryGet.bind(server);
 (server as any).handleCall=(connection:any,frame:any)=>{
  if(frame.operation!=='list_virtual_groups')return originalCall(connection,frame);
  const start=Number(frame.request.cursor??0);
  if(disconnect&&start===1000&&!dropped){dropped=true;connection.drop();return;}
  const end=Math.min(start+50,groups.length);pages++;
  connection.send({t:'call_result',frameId:frame.frameId,operation:frame.operation,result:{groups:groups.slice(start,end),nextCursor:end<groups.length?String(end):''}});
 };
 let release:(()=>void)|undefined;
 (server as any).handleHistoryGet=(connection:any,frame:any)=>{
  if(frame.groupId==='agv_cold_1301'){release=()=>originalHistory(connection,frame);return;}
  return originalHistory(connection,frame);
 };
 const h=makeHarness(server,undefined,{timing:{reconcileIntervalMs:0,acceptTimeoutMs:2000}});clients.push(h.client);
 let connected=false;const connecting=h.client.connect().then(()=>{connected=true;}).catch(()=>undefined);
 await waitFor(()=>!!release,'last group history requested',20000);
 expect(connected).toBe(false);expect(h.client.linkState('group_message')).not.toBe('ready');
 expect((await h.store.loadCursors('agv_cold_1301')).receivedSeq).toBe('0');release!();
 await waitFor(()=>h.client.linkState('group_message')==='ready','full cold ready',3000);await connecting;
 const listed=await h.store.loadVisibleGroups();expect(listed).toHaveLength(1302);
 for(const g of listed){expect((await h.store.loadCursors(g.groupId)).receivedSeq).toBe('1');expect(await h.store.loadDurable(g.groupId,'0',2)).toHaveLength(1);}
 expect(pages).toBe(disconnect?47:27);
 if(disconnect)expect(server.connections.filter(c=>c.dialect==='agmsg').length).toBeGreaterThanOrEqual(2);
},30000);
