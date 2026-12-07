import { expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { ProductionIntegration } from '../../integrate/gateway/production-integration';
import { Service } from './service';
import { ConversationManager } from '../../../manager/conversation-manager';
import { AttachmentManager } from '../../../manager/attachment-manager';
import { testScope } from './test-fixture';
import { AttachmentAdapter } from './attachments';
import { imGroupResult } from './im-group-attachments';

function fixture(kind: string | undefined = 'text') {
 const p=new ProductionIntegration({loginToken:'synthetic',sessionId:'synthetic',endUserId:'synthetic'},{clientId:'test'});
 const calls:any[]=[];
 const ref={runtimeId:testScope.runtimeId,conversationId:'c'};
 const receipt={schemaVersion:1,conversationId:'c',operationId:'55b829f2-6eb8-4c6f-a137-c149de99434d',state:'ready',attachmentId:'formal',fileName:'notes.md',mimeType:'text/markdown',sizeBytes:66490,...(kind?{kind}:{})};
 let unknown=false, recovered=false;
 const accepted={turnId:'turn',messageId:'reply',conversationMessage:{id:'user'}};
 Object.assign(p,{
  ready:async()=>({principal:{tenantId:testScope.tenantId,userId:testScope.userId},scopes:[testScope]}),
  start:async(sink:any)=>{Object.assign(p,{sink});},
  targets:new Map([[testScope.runtimeId,{scope:testScope,target:'fixture-machine',session:'fixture-session',agents:[]}]]),
  messages:{linkState:()=> 'ready',listDirectoryPage:async(q:any)=>({groups:[{groupId:'agv_'+q.conversationId,conversationId:q.conversationId,controllerUserId:q.controllerUserId,membershipGeneration:1}],hasMore:false,nextCursor:null}),syncGroup:async()=>{},getGroupSyncState:(id:string)=>({groupId:id,conversationId:id.slice(4),controllerUserId:'fixture-machine',membershipGeneration:1,state:'ready',hasUpdates:false}),close:async()=>{},relayGetRequest:async()=>recovered?{lookup:'found',result:{status:'completed',data:{jsonrpc:'2.0',id:calls.find(c=>c.method==='gateway.sendMessage')?.id,result:accepted}}}:{lookup:'missing'},relayRequest:async(request:any)=>{
   const {id,method,params}=request.data.payload;calls.push({id,method,params});
   if(method==='gateway.sendMessage'&&unknown)throw Error('fixture lost reply');
   const result=method==='initialize'?{methods:['gateway.attachImGroupFile','gateway.getImGroupAttachmentOperation']}:
    method==='gateway.attachImGroupFile'||method==='gateway.getImGroupAttachmentOperation'?receipt:
    method==='gateway.commitDraftAttachments'?[{id:'formal',kind:'text',name:'notes.md',mime:'text/markdown',size:66490}]:
    method==='gateway.prepareAttachmentsForTurn'?[{type:'text',text:'read'},{type:'local_path',attachmentId:'formal',path:'/private/notes.md'}]:accepted;
   return {status:'completed',data:{jsonrpc:'2.0',id,result}};
  }}
 });
 const service=new Service(p,new IDBFactory(),crypto.randomUUID()),manager=new ConversationManager(service),resources=new AttachmentManager(service);
 return {p,service,manager,resources,calls,ref,receipt,unknown(){unknown=true;},recover(){recovered=true;}};
}
it.each(['attach','query'] as const)('preserves authoritative imGroup %s metadata through public managers to actual send RPC',async action=>{
 const f=fixture();try {
  const req={...f.ref,operationId:f.receipt.operationId,regionId:'cn-hangzhou',driveId:'d',fileId:'f'};
  const {runtimeId,conversationId,operationId,...file}=req;
  const result=action==='attach'?await f.resources.attachCloudFile({},{runtimeId,conversationId,clientCommandId:operationId,file}):await f.service.imGroupAttachment({},req,'query',{schemaVersion:1,conversationId,operationId,...file},v=>imGroupResult(v,req));
  expect(result).toMatchObject({kind:'text',name:'notes.md',size:'66490'});
  await f.manager.sendMessage({},{...f.ref,text:'read',attachmentIds:['formal']});
  const sent=f.calls.find(c=>c.method==='gateway.sendMessage').params;
  expect(sent.inputParts).toEqual([{type:'text',text:'read'},{type:'attachment',attachmentId:'formal',kind:'text',name:'notes.md',mime:'text/markdown',size:66490}]);
  expect(sent.inputParts).not.toEqual(sent.content);expect(JSON.stringify(sent.inputParts)).not.toContain('/private');
 }finally{await f.service.close();}
});
it('preserves complete draft commit snapshots, order and final IDs without retaining paths',async()=>{
 const adapter=new AttachmentAdapter();
 adapter.committed(testScope,'c',[{id:'a',kind:'image',name:'a.png',mime:'image/png',size:1,localPath:'/private'},{id:'b',kind:'file',name:'b.png',mime:'image/png',size:9*1024*1024}]);
 const ports={check(){},owns:async()=>false,rpc:async()=>[{type:'local_path',attachmentId:'b'},{type:'local_path',attachmentId:'a'}]};
 const result=await adapter.prepare(testScope,'c',['b','a'],'',ports);
 expect(result.inputParts).toEqual([{type:'attachment',attachmentId:'b',kind:'file',name:'b.png',mime:'image/png',size:9*1024*1024},{type:'attachment',attachmentId:'a',kind:'image',name:'a.png',mime:'image/png',size:1}]);
 expect(JSON.stringify(result.inputParts)).not.toContain('/private');
});
it('uses scoped formal replica metadata after refresh, not another conversation or login',async()=>{
 const f=fixture();try {
  await f.manager.listMessages({},f.ref);
  const sink=(f.p as any).sink;
  await sink.store({scope:testScope,streamId:'fixture',checkpoint:'1',predecessor:null,phase:{kind:'incremental'},changes:[{op:'upsert',row:{table:'native_outbox',key:'file',version:'1',data:{Source:'store',DataType:'attachment',RootConversationID:'c',Payload:JSON.stringify({op:'upsert',attachment_id:'formal',conversation_id:'c',root_conversation_id:'c',kind:'text',file_name:'notes.md',mime_type:'text/markdown',size_bytes:66490})}}}]});
  await f.manager.sendMessage({},{...f.ref,text:'read',attachmentIds:['formal']});
  expect(f.calls.find(c=>c.method==='gateway.sendMessage').params.inputParts[1]).toMatchObject({kind:'text',name:'notes.md',size:66490});
  await expect(f.manager.sendMessage({},{...f.ref,conversationId:'foreign',text:'read',attachmentIds:['formal']})).rejects.toMatchObject({code:'NOT_FOUND'});
 }finally{await f.service.close();}
});
it('recovers an unknown old-Gateway send by receipt without re-preparing or changing its identity',async()=>{
 const f=fixture(undefined);try {
  // Explicitly omit optional kind to simulate the older response.
  delete (f.receipt as any).kind;
  await f.resources.attachCloudFile({},{...f.ref,clientCommandId:f.receipt.operationId,file:{regionId:'cn-hangzhou',driveId:'d',fileId:'f'}});
  f.unknown();const req={...f.ref,text:'read',attachmentIds:['formal'],clientCommandId:'stable-send'};
  await expect(f.manager.sendMessage({timeout:1000},req)).rejects.toMatchObject({outcome:'unknown'});
  expect(f.calls.filter(c=>c.method==='gateway.sendMessage')).toHaveLength(1);
  // Later authoritative metadata cannot alter the already attempted request.
  (f.p as any).attachments.committed(testScope,'c',[{id:'formal',kind:'text',name:'new.md',mime:'text/markdown',size:66490}]);
  await expect(f.manager.sendMessage({},req)).rejects.toMatchObject({code:'OUTCOME_UNKNOWN'});
  f.recover();
  await vi.waitFor(async()=>expect((await f.manager.getCommandReceipt({},{...f.ref,clientCommandId:'stable-send'})).data.state).toBe('succeeded'),{timeout:5000});
  expect(f.calls.filter(c=>c.method==='gateway.prepareAttachmentsForTurn')).toHaveLength(1);
  expect(f.calls.filter(c=>c.method==='gateway.sendMessage')).toHaveLength(1);
 }finally{await f.service.close();}
});

it('preserves formal IDs and display metadata from public draft commit through production send',async()=>{
 const f=fixture();try {
  const refs=await f.resources.commitDraftAttachments({},{...f.ref,draftId:'restored-draft',attachmentIds:['staged']});
  expect(refs).toMatchObject([{attachmentId:'formal',name:'notes.md'}]);
  await f.manager.sendMessage({},{...f.ref,text:'read',attachmentIds:refs.map(r=>r.attachmentId)});
  expect(f.calls.find(c=>c.method==='gateway.sendMessage').params.inputParts[1]).toEqual({type:'attachment',attachmentId:'formal',kind:'text',name:'notes.md',mime:'text/markdown',size:66490});
 }finally{await f.service.close();}
});
