import {it,expect,vi} from 'vitest';
import {ProductionIntegration} from '../../integrate/gateway/production-integration';
import {testScope} from './test-fixture';
import {canonical} from './common';
import {BusinessError} from './common';
import type {AttachmentAdapter} from './attachments';
import type {GroupSyncState} from '../../../model/business';
function setup(){
 const p=new ProductionIntegration({loginToken:'synthetic',sessionId:'test',endUserId:'test'},{clientId:'test',readinessMode:'scoped'});
 const target={scope:testScope,target:'m',session:'s',agents:[]};
 const group:GroupSyncState={groupId:'g',controllerUserId:'m',conversationId:'c',groupName:'x',membershipGeneration:1,state:'ready',targetSeq:'1',receivedSeq:'1',appliedSeq:'1',hasUpdates:false};
 const ref={id:'staged',kind:'text',name:'notes.txt',mime:'text/plain',size:3};
 const rows=[{table:'native_outbox',key:'c',version:'1',data:{ID:1,Source:'store',DataType:'conversation',EntityKey:'c',Payload:JSON.stringify({op:'upsert',conversation_id:'c',conversation_role:'primary',deleted_at:'0',last_activity_at:'1'})}}];
 const rpc=vi.fn(async(_target:unknown,method:string,params:Record<string,unknown>)=>{
  if(method==='gateway.stageAttachmentRemote')return {staged:{draftId:params.draftId,status:'ready',attachment:ref},transfer:{state:'ready'}};
  if(method==='gateway.commitDraftAttachments')return [{...ref,id:'formal'}];
  if(method==='gateway.prepareAttachmentsForTurn')return [{type:'text',text:'read'},{type:'local_path',attachmentId:'formal'}];
  throw Error('unexpected write '+method);
 });
 Object.assign(p,{targets:new Map([[testScope.runtimeId,target]]),controlReady:true,catalogFacts:new WeakMap([[target,{routes:true,agents:true,models:true}]]),bindings:new Map([[canonical([testScope,'c']),{groupId:'g',membershipGeneration:1,conversationId:'c',controllerUserId:'m'}]]),messages:{getGroupSyncState:()=>group,linkState:()=> 'ready'},sink:{rows:async()=>rows},rpc});
 const stage=()=>p.command.execute({key:'upload',traceId:'t',scope:testScope,kind:'attachment.stage',params:{conversationId:'c',file:new Blob(['abc'],{type:'text/plain'}),name:'notes.txt'}});
 const send=()=>p.command.execute({key:'send',traceId:'t',scope:testScope,kind:'message.send',params:{conversationId:'c',text:'read',clientMessageId:'send',attachmentIds:['staged']}});
 return {p,group,rpc,ref,stage,send};
}
it('a post-stage readiness withdrawal preserves an unknown original upload instead of a safe rejection',async()=>{
 const x=setup();const implementation=x.rpc.getMockImplementation()!;
 x.rpc.mockImplementation(async(t,m,p)=>{const result=await implementation(t,m,p);if(m==='gateway.stageAttachmentRemote')x.group.state='revoked';return result;});
 expect(await x.stage()).toEqual({state:'unknown'});expect(x.rpc).toHaveBeenCalledTimes(1);
 expect(await x.p.command.query(testScope,'upload')).toEqual({state:'unknown'});expect(x.rpc).toHaveBeenCalledTimes(1);
});
it('pre-first-write readiness failure is still a proven no-effect rejection',async()=>{
 const x=setup();x.group.state='syncing';expect(await x.stage()).toEqual({state:'failed',code:'SYNC_NOT_READY',failureEffect:'none'});expect(x.rpc).not.toHaveBeenCalled();
});
it('commit followed by a readiness failure cannot be reported as an unstarted send',async()=>{
 const x=setup();expect(await x.stage()).toMatchObject({state:'succeeded'});
 const implementation=x.rpc.getMockImplementation()!;x.rpc.mockImplementation(async(t,m,p)=>{const result=await implementation(t,m,p);if(m==='gateway.commitDraftAttachments')x.group.state='revoked';return result;});
 expect(await x.send()).toEqual({state:'unknown'});expect(x.rpc.mock.calls.map(c=>c[1])).toEqual(['gateway.stageAttachmentRemote','gateway.commitDraftAttachments']);
});
it('the final send gate accounts for prior completed attachment preparation',async()=>{
 const x=setup();expect(await x.stage()).toMatchObject({state:'succeeded'});
 const adapter=(x.p as unknown as {attachments:AttachmentAdapter}).attachments,prepare=adapter.prepare.bind(adapter);
 vi.spyOn(adapter,'prepare').mockImplementation(async(...args)=>{const value=await prepare(...args);x.group.state='syncing';return value;});
 expect(await x.send()).toEqual({state:'unknown'});expect(x.rpc.mock.calls.map(c=>c[1])).toEqual(['gateway.stageAttachmentRemote','gateway.commitDraftAttachments','gateway.prepareAttachmentsForTurn']);
});

it('attachment commits survive a confirmed send rejection and later receipt lookup without replay',async()=>{
 const x=setup();await x.stage();const implementation=x.rpc.getMockImplementation()!;
 x.rpc.mockImplementation(async(t,m,p)=>{if(m==='gateway.sendMessage')throw new BusinessError('CONFLICT','synthetic rejection','confirmed');return implementation(t,m,p);});
 expect(await x.send()).toEqual({state:'unknown'});expect(x.rpc.mock.calls.map(c=>c[1])).toEqual(['gateway.stageAttachmentRemote','gateway.commitDraftAttachments','gateway.prepareAttachmentsForTurn','gateway.sendMessage']);
 Object.assign(x.p,{messages:{relayGetRequest:async()=>({lookup:'found',result:{}})},decodeRPC:()=>{throw new BusinessError('CONFLICT','synthetic rejection','confirmed');}});
 expect(await x.p.command.query(testScope,'send')).toEqual({state:'unknown'});
 for(const hasAttachments of [true,undefined])expect(await x.p.command.query(testScope,'reloaded',undefined,{kind:'message.send',params:{conversationId:'c',hasAttachments}})).toEqual({state:'unknown'});
 expect(await x.p.command.query(testScope,'text-only',undefined,{kind:'message.send',params:{conversationId:'c',hasAttachments:false}})).toMatchObject({state:'failed',code:'CONFLICT'});expect(x.rpc).toHaveBeenCalledTimes(4);
});
