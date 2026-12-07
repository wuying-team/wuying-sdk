import { expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { ConversationManager } from '../../../manager/conversation-manager';
import { ProductionIntegration } from '../../integrate/gateway/production-integration';
import { Service } from './service';
import { testScope } from './test-fixture';
import type { MessageFilesQuery } from '../../../model/business';

const ref = {runtimeId:'runtime', conversationId:'conversation'};
function setup() {
 const integration = new ProductionIntegration({loginToken:'fixture',sessionId:'session',endUserId:'user'},{clientId:'test'});
 // Simulate authenticated transport readiness; keep the actual Manager, Service,
 // production read dispatch, request validation and response decoder intact.
 vi.spyOn(integration as any,'ready').mockResolvedValue({principal:{tenantId:'tenant',userId:'user'},scopes:[testScope]});
 vi.spyOn(integration,'start').mockResolvedValue(undefined);
 vi.spyOn(integration as any,'target').mockReturnValue({target:'machine',scope:testScope});
 const rpc=vi.spyOn(integration as any,'rpc').mockImplementation(async (_target:unknown, method:unknown, params:any)=>{
  expect(method).toBe('gateway.readMessageFiles');
  return {schemaVersion:1,conversationId:params.conversationId,messages:params.messages.map((m:any)=>({messageId:m.messageId,files:[],resourceRevision:'revision',coverage:'complete'}))};
 });
 const service=new Service(integration,new IDBFactory(),crypto.randomUUID());
 return {manager:new ConversationManager(service),rpc,service};
}
it('passes legal message arrays through the real public entry and production RPC and accepts empty files',async()=>{
 const f=setup();
 try {
  const messages=[{messageId:'plain-user'},{messageId:'plain-agent'},{messageId:'attachment',cursor:'revision:5'}];
  const value=await f.manager.getMessageFiles({}, {...ref,messages});
  expect(f.rpc).toHaveBeenCalledOnce();
  expect(f.rpc.mock.calls[0]?.slice(1)).toEqual(['gateway.readMessageFiles',{schemaVersion:1,conversationId:ref.conversationId,messages},undefined,expect.any(Number)]);
  expect(value.data.messages.map(m=>m.files)).toEqual([[],[],[]]);
 } finally {await f.service.close();}
});
it('keeps exact attachment and artifact coordinates through the public entry',async()=>{
 const f=setup();
 try {
  const files=[{refId:'a',sourceKind:'attachment',attachmentId:'formal',name:'input.txt',size:'1',state:'ready',groupId:'group',driveId:'drive',fileId:'source'},
   {refId:'b',sourceKind:'artifact',name:'result.txt',state:'unknown',reason:'CLOUD_REFERENCE_UNAVAILABLE'}];
  f.rpc.mockResolvedValue({schemaVersion:1,conversationId:ref.conversationId,messages:[{messageId:'m',files,resourceRevision:'revision',coverage:'complete'}]});
  expect((await f.manager.getMessageFiles({}, {...ref,messages:[{messageId:'m'}]})).data.messages[0].files).toEqual(files);
 } finally {await f.service.close();}
});
it.each([
 undefined, [], Array.from({length:21},(_,i)=>({messageId:String(i)})), [{messageId:'m'},{messageId:'m'}],
 [{messageId:''}], [{messageId:'x'.repeat(257)}], [{messageId:'m',cursor:12}], [{messageId:'m',cursor:'x'.repeat(129)}], [{messageId:'m',unknown:true}],
])('rejects invalid message selections before transport: %j',async messages=>{
 const f=setup();
 try {
  expect(()=>f.manager.getMessageFiles({}, {...ref,messages} as MessageFilesQuery)).toThrowError(expect.objectContaining({code:'INVALID_ARGUMENT'}));
  expect(f.rpc).not.toHaveBeenCalled();
 } finally {await f.service.close();}
});
