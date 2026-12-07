import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConversationHistoryReader, type HistoryPorts } from './conversation-history';
import { agOutboxType } from './agmessage-envelope';
import type { HistoryRecord, VisibleGroup, HistoryPage } from '../../integrate/agentim/message/types';
import { BusinessError } from './common';
import { ProductionIntegration } from '../../integrate/gateway/production-integration';
import { Service } from './service';
import { ConversationManager } from '../../../manager/conversation-manager';
import { FixtureIntegration } from './test-fixture';
import { IDBFactory } from 'fake-indexeddb';
import { sha256Hex } from '../../integrate/agentim/message/canonical';
const groupId='agv_'+'a'.repeat(64),otherId='agv_'+'b'.repeat(64);
const group={groupId,conversationId:'root',controllerUserId:'agi-owner',conversationIdIm:'agc_root',membershipGeneration:1,memberRevision:1,status:'ready',groupName:'Root',joinedAfterSeq:'0',persistedSeq:'100',localState:'ok'} as VisibleGroup;
function wire(type:string,id:string,payload:Record<string,unknown>,version=id){return {ID:version,Source:'store',DataType:type,EntityKey:id,RootConversationID:'root',Payload:JSON.stringify({op:'upsert',...payload})};}
const conversation=wire('conversation','root',{conversation_id:'root',conversation_role:'group',name:'Root',deleted_at:'0'} ,'1');
const member=wire('conversation_member','member',{conversation_id:'root',root_conversation_id:'root',member_id:'member',agent_identity_id:'expert',identity_name:'Expert',role:'participant',status:'active',removed_at:'0'},'2');
function message(id:string,position:string){return wire('conversation_message',id,{conversation_id:'root',id,member_id:'member',turn_id:'turn',source_conversation_id:'child',start_item_id:'reason',end_item_id:'answer',message_sequence:position,revision:'1',created_at:'1',deleted_at:'0',execution_status:'completed',summary_output_json:{text:'summary '+id}},String(10+Number(position)));}
function item(id:string,position:string,kind:string){return wire('turn_item',id,{conversation_id:'child',root_conversation_id:'root',turn_id:'turn',msg_id:id,position,kind,status:'completed',data_json:JSON.stringify({text:id+' full content'}),updated_at:'1'},String(20+Number(position)));}
function history(rows:any[]):HistoryRecord[]{return rows.map((row,i)=>({seq:String(i+1),senderUserId:'agi-owner',messageId:'im-'+i,clientMessageId:'client-'+i,data:{type:agOutboxType,machineId:'agi-owner',rootConversationId:'root',row}}));}
function fixture(records=history([conversation,member,message('one','1'),message('two','2'),item('reason','1','reasoning'),item('tool','2','tool_call'),item('answer','3','assistant_message')])){
 let current:VisibleGroup|undefined={...group},valid=true;
 const ports:HistoryPorts={principal:{tenantId:'tenant',userId:'human'},controller:()=> 'agi-wrong',runtime:()=> 'actual-runtime',valid:()=>valid,
  resolve:vi.fn(async()=>({...current!})),batch:vi.fn(async()=>current?{...current}:undefined),history:vi.fn(async(id,after)=>{const rows=records.filter(r=>BigInt(r.seq)>BigInt(after)).slice(0,2);const next=rows.at(-1)?.seq??after;return {groupId:id,records:rows,snapshotMaxSeq:String(records.length),nextAfterSeq:next,more:BigInt(next)<BigInt(records.length)};})};
 return {reader:new ConversationHistoryReader(ports),ports,setCurrent:(value:VisibleGroup|undefined)=>{current=value;},revoke:()=>{valid=false;},records};
}
afterEach(()=>vi.useRealTimers());
describe('independent IM conversation history',()=>{
 it('reads full group facts with wrong Runtime hint, preserves process/tools and pages only display messages',async()=>{
  const {reader,ports}=fixture();
  const binding=await reader.resolve({conversationId:'root',runtimeId:'wrong-runtime'});
  expect(binding).toMatchObject({runtimeId:'actual-runtime',groupId,controllerUserId:'agi-owner'});
  expect(ports.resolve).toHaveBeenCalledWith('root','agi-wrong');
  const first=await reader.list({conversationId:'root',runtimeId:'wrong-runtime',groupId,limit:1});
  expect(first.data.items.map(m=>m.messageId)).toEqual(['two']);
  expect(first.data.members).toMatchObject([{memberId:'member',displayName:'Expert'}]);
  expect(first.data.presentations.find(p=>p.message.messageId==='two')?.process.items.map(i=>i.kind)).toEqual(['reasoning','tool']);
  expect(first.data.presentations.find(p=>p.message.messageId==='two')?.answer.blocks).toEqual([{kind:'text',text:'answer full content'}]);
  expect(first.projection).toMatchObject({phase:'ready',coverage:'complete',controlReady:false});
  expect(first.data.conversation?.capabilities.send.supported).toBe(false);
  const calls=(ports.history as any).mock.calls.length;
  const second=await reader.list({conversationId:'root',runtimeId:'wrong-runtime',groupId,limit:1,cursor:first.data.nextCursor!});
  expect(second.data.items.map(m=>m.messageId)).toEqual(['one']);expect(second.data.nextCursor).toBeNull();
  expect(ports.resolve).toHaveBeenCalledTimes(1);expect(ports.history).toHaveBeenCalledTimes(calls);
  reader.close();
 });
 it('applies later tombstones and does not revive child contents through older rows',async()=>{
  const records=history([conversation,member,message('one','1'),item('reason','1','reasoning'),item('answer','2','assistant_message'),wire('conversation','child',{conversation_id:'child',root_conversation_id:'root',deleted_at:'1',op:'delete'},'99')]);
  const {reader}=fixture(records);const result=await reader.list({conversationId:'root'});
  expect(JSON.stringify(result.data)).not.toContain('answer full content');reader.close();
 });
 it('retries a watermark ending in the middle of a chunk after the remaining chunk persists',async()=>{
  const bytes=new TextEncoder().encode(JSON.stringify({type:agOutboxType,machineId:'agi-owner',rootConversationId:'root',row:conversation}));
  const split=Math.floor(bytes.length/2),digest=sha256Hex(bytes);
  const records=[bytes.slice(0,split),bytes.slice(split)].map((part,index):HistoryRecord=>({seq:String(index+1),senderUserId:'agi-owner',messageId:'chunk-'+index,clientMessageId:'chunk-'+index,data:{type:agOutboxType+'.chunk',machineId:'agi-owner',rootConversationId:'root',source:'store',outboxId:'1',sha256:digest,index,count:2,encoding:'base64',data:btoa(String.fromCharCode(...part))}}));
  const f=fixture(records);let available=1;const calls:string[]=[];
  f.ports.history=async(id,after)=>{calls.push(after);const items=records.slice(Number(after),available);return {groupId:id,records:items,snapshotMaxSeq:String(available),nextAfterSeq:String(available),more:false};};
  await expect(f.reader.list({conversationId:'root'})).rejects.toMatchObject({code:'SYNC_NOT_READY'});
  available=2;const result=await f.reader.list({conversationId:'root'});
  expect(result.data.conversation?.conversationId).toBe('root');expect(result.projection.viewVersion).toBe('2');expect(calls).toEqual(['0','1']);f.reader.close();
 });
 it('keeps a display cursor bound to its old complete snapshot when another root read absorbs a deletion',async()=>{
  const f=fixture(),first=await f.reader.list({conversationId:'root',limit:1});
  const deleted=wire('conversation_message','one',{conversation_id:'root',op:'delete'},'99');
  f.records.push({...history([deleted])[0],seq:String(f.records.length+1)});
  const fresh=await f.reader.list({conversationId:'root',limit:1});expect(fresh.projection.viewVersion).not.toBe(first.projection.viewVersion);
  const old=await f.reader.list({conversationId:'root',limit:1,cursor:first.data.nextCursor!});
  expect(old.data.items.map(m=>m.messageId)).toEqual(['one']);expect(old.projection.viewVersion).toBe(first.projection.viewVersion);f.reader.close();
 });
 it('explicitly expires a display cursor after its bounded old snapshot is evicted',async()=>{
  const f=fixture(),first=await f.reader.list({conversationId:'root',limit:1});
  for(let n=0;n<3;n++){f.records.push({seq:String(f.records.length+1),senderUserId:'agi-owner',messageId:'ordinary-'+n,clientMessageId:'ordinary-'+n,data:{type:'ordinary'}});await f.reader.list({conversationId:'root'});}
  await expect(f.reader.list({conversationId:'root',limit:1,cursor:first.data.nextCursor!})).rejects.toMatchObject({code:'CURSOR_EXPIRED'});f.reader.close();
 });
 it('skips every legal non-business JSON shape while preserving the continuous IM sequence',async()=>{
  const values:any[]=[null,'ordinary member text',true,17,[],{type:'ordinary'}];
  const records=history([conversation]);values.forEach((value,index)=>records.push({seq:String(index+2),senderUserId:'agi-owner',messageId:'ordinary-'+index,clientMessageId:'ordinary-'+index,data:value}));
  const f=fixture(records),result=await f.reader.list({conversationId:'root'});
  expect(result.data.conversation?.conversationId).toBe('root');expect(result.projection.viewVersion).toBe('7');f.reader.close();
 });
 it('continues a fixed first snapshot even if later pages see newer messages',async()=>{
  const {reader,ports,records}=fixture(history([conversation,member,message('one','1'),message('two','2')]));
  (ports.history as any).mockImplementation(async(id:string,after:string)=>{const rows=records.filter(r=>BigInt(r.seq)>BigInt(after));return {groupId:id,records:after==='0'?rows.slice(0,2):rows,snapshotMaxSeq:after==='0'?'3':'4',nextAfterSeq:after==='0'?'2':'4',more:after==='0'};});
  const result=await reader.list({conversationId:'root'});expect(result.data.items.map(m=>m.messageId)).toEqual(['one']);expect(result.projection.viewVersion).toBe('3');reader.close();
 });
 it.each(['gap','duplicate','wrong-group','early-end'])('rejects %s without publishing a partial ready snapshot',async(kind)=>{
  const {reader,ports,records}=fixture();
  (ports.history as any).mockResolvedValue({groupId:kind==='wrong-group'?otherId:groupId,records:kind==='gap'?[records[1]]:kind==='duplicate'?[records[0],records[0]]:[records[0]],snapshotMaxSeq:'7',nextAfterSeq:kind==='gap'?'2':'1',more:kind!=='early-end'});
  await expect(reader.list({conversationId:'root'})).rejects.toMatchObject({code:'PROTOCOL_ERROR'});reader.close();
 });
 it('denies a membership generation change after history awaited and clears old read access',async()=>{
  const {reader,ports,setCurrent}=fixture();const original=ports.history;
  ports.history=async(id,after)=>{const reply=await original(id,after);setCurrent({...group,membershipGeneration:2});return reply;};
  await expect(reader.list({conversationId:'root'})).rejects.toMatchObject({code:'FORBIDDEN'});reader.close();
 });
 it('denies a locally revoked read even if a late old metadata batch succeeds',async()=>{
  const {reader,ports,revoke}=fixture();await reader.resolve({conversationId:'root'});
  ports.batch=async()=>{revoke();return {...group};};
  await expect(reader.list({conversationId:'root'})).rejects.toMatchObject({code:'FORBIDDEN'});reader.close();
 });
 it('never crosses a different explicit group or reuses a cursor in another binding',async()=>{
  const {reader}=fixture();await expect(reader.list({conversationId:'root',groupId:otherId})).rejects.toMatchObject({code:'CONFLICT'});
  const first=await reader.list({conversationId:'root',limit:1});
  await expect(reader.list({conversationId:'root',cursor:encodeURIComponent(JSON.stringify({bind:'other',generation:'other',after:[]}))})).rejects.toMatchObject({code:'INVALID_ARGUMENT'});
  expect(first.data.nextCursor).not.toBeNull();reader.close();
 });
 it('does not publish partially processed updates after a malformed page and can retry the identical range',async()=>{
  const f=fixture(),{reader,records}=f;
  const first=await reader.list({conversationId:'root',limit:1});
  const changed=message('one','1');changed.ID='99';changed.Payload=JSON.stringify({...JSON.parse(changed.Payload),summary_output_json:{text:'changed'}});
  const bad=message('bad','3');bad.ID='not-a-decimal';
  const additions=history([changed,bad]).map((r,i)=>({...r,seq:String(records.length+i+1)}));records.push(...additions);
  await expect(reader.list({conversationId:'root'})).rejects.toMatchObject({code:'PROTOCOL_ERROR'});
  const old=await reader.list({conversationId:'root',cursor:first.data.nextCursor!,limit:1});
  expect(old.data.items[0].blocks).toEqual([{kind:'text',text:'summary one'}]);
  bad.ID='100';(records.at(-1)!.data as any).row=bad;
  const updated=await reader.list({conversationId:'root'});expect(updated.data.items.find(m=>m.messageId==='one')?.blocks).toEqual([{kind:'text',text:'changed'}]);reader.close();
 });
 it('propagates authoritative conflict and storage failures without guessing an owner',async()=>{
  for(const code of ['CONFLICT','STORAGE_UNAVAILABLE'] as const){const {reader,ports}=fixture();ports.resolve=async()=>{throw new BusinessError(code,'failed');};await expect(reader.resolve({conversationId:'root'})).rejects.toMatchObject({code});reader.close();}
 });
 it('shares one in-flight fetch and never admits another underlying request on a local timeout',async()=>{
  const {reader,ports}=fixture();let release!:(page:HistoryPage)=>void;
  (ports.history as any).mockImplementationOnce(()=>new Promise<HistoryPage>(resolve=>{release=resolve;}));
  const a=reader.list({conversationId:'root'}),b=reader.list({conversationId:'root'});
  await vi.waitFor(()=>expect(ports.history).toHaveBeenCalledTimes(1));reader.close();
  release({groupId,records:[],snapshotMaxSeq:'0',nextAfterSeq:'0',more:false});
  await expect(a).rejects.toMatchObject({code:'CLIENT_CLOSED'});await expect(b).rejects.toMatchObject({code:'CLIENT_CLOSED'});
 });
});
it('manager IM-only methods do not connect or initialize any execution Runtime',async()=>{
 const f=fixture(),integration=new FixtureIntegration();
 integration.ready=async()=>({principal:{tenantId:'tenant',userId:'human'},scopes:[]});
 const connect=vi.fn(async()=>{throw Error('must never connect Runtime');});
 Object.assign(integration,{connectRuntime:connect,conversationHistory:{resolve:(req:any)=>f.reader.resolve(req),list:(req:any)=>f.reader.list(req),observe:async()=>()=>{}}});
 const service=new Service(integration,new IDBFactory(),crypto.randomUUID()),manager=new ConversationManager(service);
 expect(await manager.resolveConversationRead({}, {conversationId:'root'})).toMatchObject({groupId});
 expect((await manager.listConversationHistory({}, {conversationId:'root'})).items).toHaveLength(2);
 expect(connect).not.toHaveBeenCalled();f.reader.close();await service.close();
});
it('production presence refreshes the same state, expires to unknown and never opens AG sessions',async()=>{
 vi.useFakeTimers();const integration=new ProductionIntegration({} as any,{} as any),value=integration as any;
 integration.directory.initialize({principal:{tenantId:'tenant',userId:'human'},machines:[{runtimeId:'runtime',target:'agi-owner',name:'Cloud'}]});
 const rpc=vi.fn(async()=>({checkedAtMs:Date.now(),states:[{userId:'agi-owner',state:'online'}]}));
 value.principal={tenantId:'tenant',userId:'human'};
 value.messages={relayGetPresence:rpc};value.ensureRelay=async()=>{};value.startPresence(new AbortController().signal);
 await vi.advanceTimersByTimeAsync(0);expect(integration.directory.snapshot().data[0].state).toBe('online');
 await vi.advanceTimersByTimeAsync(15000);expect(integration.directory.snapshot().data[0].state).toBe('online');expect(rpc).toHaveBeenCalledTimes(4);
 rpc.mockRejectedValue(new Error('network'));await vi.advanceTimersByTimeAsync(5000);expect(integration.directory.snapshot().data[0].state).toBe('unknown');
 value.presenceLife.abort();clearInterval(value.presenceTimer);integration.directory.close();
});
