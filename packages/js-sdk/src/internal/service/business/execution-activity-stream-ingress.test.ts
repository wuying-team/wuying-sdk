import {IDBFactory} from 'fake-indexeddb';
import {readFileSync} from 'node:fs';
import {afterEach,expect,it,vi} from 'vitest';
import {ProductionIntegration} from '../../integrate/gateway/production-integration';
import {Service} from './service';
import {NativeProjection,nativeEntityKey} from './native-projection';
import {ConversationManager} from '../../../manager/conversation-manager';
import {FixtureIntegration,testScope} from './test-fixture';
import type {ExecutionActivity,LiveProcessSnapshot} from '../../../model/business';
import {sha256Hex} from '../../integrate/agentim/message/canonical';
const services:Service[]=[];
afterEach(async()=>{for(const service of services.splice(0))await service.close();});
const ref={runtimeId:'runtime',conversationId:'root'};
const normalized=JSON.parse(readFileSync(new URL('../../../../../../testdata/live-process/gateway-tool-activity-running.json',import.meta.url),'utf8'));
async function fixture(){
 const transport=new FixtureIntegration();transport.recipe=new NativeProjection();
 const service=new Service(transport,new IDBFactory(),crypto.randomUUID());services.push(service);
 const manager=new ConversationManager(service);await service.query({},ref,()=>undefined);
 transport.sink!.status(testScope,{phase:'ready',coverage:'complete'});
 const production=new ProductionIntegration({loginToken:'synthetic',sessionId:'synthetic',endUserId:'synthetic'},{clientId:'synthetic'});
 const group={groupId:'group',conversationId:'root',controllerUserId:'controller',state:'ready',membershipGeneration:3};
 const client={getGroupSyncState:(id:string)=>id==='group'?group:undefined},target={scope:testScope,target:'controller'};
 Object.assign(production,{messages:client,targets:new Map([['runtime',target]]),sink:transport.sink});
 const accept=(production as any).previewProcessStream.bind(production);
 const packet=(frame:any,sequence='1')=>{
  const row={ID:sequence,Source:'hub',DataType:'hub_frame',EntityKey:'h'+sequence,RootConversationID:'root',GroupID:'group',Payload:JSON.stringify(frame)};
  return {groupId:'group',senderUserId:'controller',streamId:'stream',seq:sequence,phase:'start',data:{type:'gateway.outbox.agmessage.v1',machineId:'controller',rootConversationId:'root',row}};
 };
 const send=(frame:any,sequence='1')=>accept(client,{type:'packet',packet:packet(frame,sequence)});
 return {manager,service,transport,production,group,client,send,accept,packet};
}
it('actual stream ingress publishes the same original Tool to public activity list and both subscribers, independently of LiveProcess',async()=>{
 const f=await fixture(),live:LiveProcessSnapshot[]=[],a:ExecutionActivity[][]=[],b:ExecutionActivity[][]=[],errors:unknown[]=[];
 await f.manager.subscribeLiveProcess({},ref,{onSnapshot:s=>live.push(s.data),onError:e=>errors.push(e)});
 const sa=await f.manager.subscribeExecutionActivity({},ref,{onSnapshot:s=>a.push(s.data),onError:e=>errors.push(e)});
 const sb=await f.manager.subscribeExecutionActivity({},ref,{onSnapshot:s=>b.push(s.data),onError:e=>errors.push(e)});
 expect(a.at(-1)).toEqual([]);expect(b.at(-1)).toEqual([]);
 f.send(normalized[0]);
 await vi.waitFor(()=>expect(live.at(-1)?.items).toMatchObject([{kind:'tool',state:'running',toolCallId:'functions.exec_command:0'}]));
 await vi.waitFor(()=>expect(a.at(-1)).toMatchObject([{kind:'tool',state:'running',toolCallId:'functions.exec_command:0',conversationId:'root',turnId:'run'}]));
 expect(b.at(-1)).toEqual(a.at(-1));
 const page=await f.manager.listExecutionActivity({},ref);expect(page.items).toEqual(a.at(-1));expect(errors).toEqual([]);
 sa.unsubscribe();const before=a.length;
 f.send(normalized[1],'2');await vi.waitFor(()=>expect(b.at(-1)?.[0].state).toBe('completed'));
 expect(a).toHaveLength(before);expect((await f.manager.listExecutionActivity({},ref)).items).toEqual(b.at(-1));sb.unsubscribe();
});
it('activity-only subscription receives the admitted stream without acquiring a LiveProcess lease or persisting rows',async()=>{
 const f=await fixture(),seen:ExecutionActivity[][]=[];
 await f.manager.subscribeExecutionActivity({},ref,{onSnapshot:s=>seen.push(s.data),onError:()=>{}});
 f.send(normalized[0]);await vi.waitFor(()=>expect(seen.at(-1)?.[0]).toMatchObject({kind:'tool',state:'running'}));
 expect((await f.service.replica.database.read(testScope)).rows).toEqual([]);
 expect(f.service.replica.previewRows(testScope,'native_outbox')).toHaveLength(1);
});
it.each(['sender','group','controller','machine','envelope-root','row-root','row-group','old-client','internal','malformed','oversize'])('retains current admission, public visibility and existing preview budgets: %s',async mode=>{
 const f=await fixture(),frame=structuredClone(normalized[0]),packet=f.packet(frame);
 if(mode==='sender')packet.senderUserId='foreign';
 if(mode==='group')f.group.state='revoked';
 if(mode==='controller')f.group.controllerUserId='foreign';
 if(mode==='machine')packet.data.machineId='foreign';
 if(mode==='envelope-root')packet.data.rootConversationId='foreign';
 if(mode==='row-root')packet.data.row.RootConversationID='foreign';
 if(mode==='row-group')packet.data.row.GroupID='foreign';
 if(mode==='internal'){frame.visibility='internal';packet.data.row.Payload=JSON.stringify(frame);}
 if(mode==='malformed')packet.data.row.Payload='{"invalid"';
 if(mode==='oversize'){frame.body.content.input='x'.repeat(263000);packet.data.row.Payload=JSON.stringify(frame);}
 f.accept(mode==='old-client'?{...f.client}:f.client,{type:'packet',packet});
 expect((await f.manager.listExecutionActivity({},ref)).items).toEqual([]);
 expect(f.service.replica.previewRows(testScope,'native_outbox')).toEqual([]);
 expect((await f.service.replica.database.read(testScope)).rows).toEqual([]);
});
it('deduplicates stream replay and original durable cutover without promoting the stream to a Store fact',async()=>{
 const f=await fixture(),packet=f.packet(normalized[0]);f.send(normalized[0]);f.send(normalized[0]);
 expect((await f.manager.listExecutionActivity({},ref)).items).toMatchObject([{kind:'tool',frameCount:1}]);
 expect((await f.service.replica.database.read(testScope)).rows).toHaveLength(0);
 const row={table:'native_outbox',key:nativeEntityKey(packet.data.row),version:'1',data:packet.data.row};
 await f.transport.sink!.store({scope:testScope,streamId:'original-archive',checkpoint:'1',predecessor:null,phase:{kind:'incremental'},changes:[{op:'upsert',row}]});
 expect(f.service.replica.previewRows(testScope,'native_outbox')).toHaveLength(0);
 expect((await f.manager.listExecutionActivity({},ref)).items).toMatchObject([{kind:'tool',frameCount:1}]);
});
it('withdraws the same original activity owner on runtime revocation',async()=>{
 const f=await fixture();f.send(normalized[0]);expect((await f.manager.listExecutionActivity({},ref)).items).toHaveLength(1);
 f.transport.sink!.revoke(testScope);
 await expect(f.manager.listExecutionActivity({},ref)).rejects.toMatchObject({code:'FORBIDDEN'});
 expect(()=>f.service.replica.previewRows(testScope,'native_outbox')).toThrow();
});
it.each([false,true])('only a complete hash-verified chunk assembly enters the existing bounded activity preview (corrupt=%s)',async corrupt=>{
 const f=await fixture(),frame=structuredClone(normalized[0]);frame.body.content.input='x'.repeat(20000);
 const original=f.packet(frame),bytes=new TextEncoder().encode(JSON.stringify(original.data)),count=Math.ceil(bytes.length/16000),hash=corrupt?'0'.repeat(64):sha256Hex(bytes);
 const chunks=Array.from({length:count},(_,index)=>({type:'gateway.outbox.agmessage.v1.chunk',machineId:'controller',rootConversationId:'root',source:'hub',outboxId:'1',sha256:hash,index,count,encoding:'base64',data:btoa(String.fromCharCode(...bytes.slice(index*16000,(index+1)*16000)))}));
 for(let index=0;index<count;index++){
  f.accept(f.client,{type:'packet',packet:{...original,seq:String(index+1),phase:index===count-1?'end':'start',data:chunks[index]}});
  if(index<count-1){expect((await f.manager.listExecutionActivity({},ref)).items).toEqual([]);expect(f.service.replica.previewRows(testScope,'native_outbox')).toEqual([]);}
 }
 expect((await f.manager.listExecutionActivity({},ref)).items).toHaveLength(corrupt?0:1);
 expect((await f.service.replica.database.read(testScope)).rows).toHaveLength(0);
});
