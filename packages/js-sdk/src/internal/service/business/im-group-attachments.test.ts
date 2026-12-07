import { expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { Service } from './service';
import { FixtureIntegration, testScope } from './test-fixture';
import { ConversationManager } from '../../../manager/conversation-manager';
import { AttachmentManager } from '../../../manager/attachment-manager';
import { ProductionIntegration } from '../../integrate/gateway/production-integration';
const req={runtimeId:'runtime',conversationId:'conversation',operationId:'55b829f2-6eb8-4c6f-a137-c149de99434d',regionId:'cn-hangzhou',driveId:'drive',fileId:'file'};
const cloud=(v=req)=>{const {runtimeId,conversationId,operationId,...file}=v;return {runtimeId,conversationId,clientCommandId:operationId,file};};
const ready={schemaVersion:1,conversationId:req.conversationId,operationId:req.operationId,state:'ready',attachmentId:'formal',fileName:'a.txt',mimeType:'text/plain',sizeBytes:1};
it('exposes coordinate-only methods, scoped authoritative results and no legacy command',async()=>{
 const imGroupAttachment=vi.fn().mockResolvedValue(ready),integration=Object.assign(new FixtureIntegration(),{imGroupAttachment});
 const service=new Service(integration,new IDBFactory(),crypto.randomUUID());
 try {
  const resources=new AttachmentManager(service);
  expect(await resources.attachCloudFile({},cloud())).toMatchObject({attachmentId:'formal',name:'a.txt',mime:'text/plain',size:'1'});
  expect(imGroupAttachment).toHaveBeenCalledWith(expect.any(Object),'attach',{schemaVersion:1,conversationId:req.conversationId,operationId:req.operationId,regionId:req.regionId,driveId:req.driveId,fileId:req.fileId},expect.any(Number));
  imGroupAttachment.mockResolvedValue({...ready,state:'not_found'});await expect(resources.attachCloudFile({},cloud())).rejects.toMatchObject({code:'PROTOCOL_ERROR',outcome:'unknown'});
  expect(()=>resources.attachCloudFile({},{...cloud(),url:'https://example.com'} as never)).toThrow();
  imGroupAttachment.mockResolvedValue({...ready,conversationId:'other'});await expect(resources.attachCloudFile({},cloud())).rejects.toMatchObject({code:'PROTOCOL_ERROR'});
  imGroupAttachment.mockResolvedValue({schemaVersion:1,conversationId:req.conversationId,state:'ready',productType:'AIStorage',driveType:'imGroup',storageEnvironment:['online'],imGroupId:'g',groupPlatform:'p',storageConversationId:'sg_g'});
  await expect(new ConversationManager(service).prepareConversationAttachmentTarget({},{runtimeId:req.runtimeId,conversationId:req.conversationId})).rejects.toMatchObject({code:'PROTOCOL_ERROR'});
 } finally {await service.close();}
});
it('gates old Gateway and records new formal receipt without SDK fetch or staging',async()=>{
 const integration=new ProductionIntegration({loginToken:'test',sessionId:'session',endUserId:'user'},{clientId:'test'});
 const target={target:'machine',scope:testScope};vi.spyOn(integration as any,'target').mockReturnValue(target);
 const rpc=vi.spyOn(integration as any,'rpc').mockResolvedValue({methods:[]});const fetchSpy=vi.spyOn(globalThis,'fetch');
 try {
  await expect(integration.imGroupAttachment(testScope,'attach',req)).rejects.toMatchObject({code:'UNSUPPORTED'});expect(rpc).toHaveBeenCalledTimes(1);
  rpc.mockResolvedValueOnce({methods:['gateway.attachImGroupFile']}).mockResolvedValueOnce(ready);
  const committed=vi.spyOn((integration as any).attachments,'committed');
  expect(await integration.imGroupAttachment(testScope,'attach',req)).toEqual(ready);
  expect(committed).toHaveBeenCalledWith(testScope,req.conversationId,[{id:'formal',kind:undefined,name:'a.txt',mime:'text/plain',size:1}]);expect(fetchSpy).not.toHaveBeenCalled();
  expect(rpc.mock.calls.map(c=>c[1])).toEqual(['initialize','initialize','gateway.attachImGroupFile']);
 } finally {fetchSpy.mockRestore();await integration.close();}
});

it('never dispatches an already cancelled imGroup write',async()=>{
 const imGroupAttachment=vi.fn().mockResolvedValue(ready),service=new Service(Object.assign(new FixtureIntegration(),{imGroupAttachment}),new IDBFactory(),crypto.randomUUID());
 try {const controller=new AbortController();controller.abort();
  await expect(new AttachmentManager(service).attachCloudFile({signal:controller.signal},cloud())).rejects.toMatchObject({code:'CANCELLED',outcome:'not_started'});
  expect(imGroupAttachment).not.toHaveBeenCalled();
 }finally{await service.close();}
});
it.each(['attach','prepare'] as const)('reports an unknown outcome when %s is cancelled after dispatch',async action=>{
 let release!:(v:unknown)=>void;const imGroupAttachment=vi.fn(()=>new Promise(resolve=>{release=resolve;}));
 const service=new Service(Object.assign(new FixtureIntegration(),{imGroupAttachment}),new IDBFactory(),crypto.randomUUID());
 try {const controller=new AbortController();const result=action==='attach'?new AttachmentManager(service).attachCloudFile({signal:controller.signal},cloud()):new ConversationManager(service).prepareConversationAttachmentTarget({signal:controller.signal},{runtimeId:req.runtimeId,conversationId:req.conversationId});
  const rejected=expect(result).rejects.toMatchObject({code:'CANCELLED',outcome:'unknown'});
  await vi.waitFor(()=>expect(imGroupAttachment).toHaveBeenCalledTimes(1));controller.abort();await rejected;release(ready);
 }finally{await service.close();}
});
it('does not dispatch after cancellation while waiting for runtime readiness',async()=>{
 const imGroupAttachment=vi.fn().mockResolvedValue(ready),service=new Service(Object.assign(new FixtureIntegration(),{imGroupAttachment}),new IDBFactory(),crypto.randomUUID());
 let release!:()=>void;vi.spyOn(service as any,'ensureRuntime').mockImplementation(()=>new Promise<void>(resolve=>{release=resolve;}));
 try{const controller=new AbortController();const result=new AttachmentManager(service).attachCloudFile({signal:controller.signal},cloud());const rejected=expect(result).rejects.toMatchObject({code:'CANCELLED',outcome:'not_started'});
  controller.abort();await rejected;release();await Promise.resolve();expect(imGroupAttachment).not.toHaveBeenCalled();
 }finally{await service.close();}
});
it('marks an expired local wait unknown after the attachment RPC starts',async()=>{
 let release!:(v:unknown)=>void;const imGroupAttachment=vi.fn(()=>new Promise(resolve=>{release=resolve;})),service=new Service(Object.assign(new FixtureIntegration(),{imGroupAttachment}),new IDBFactory(),crypto.randomUUID());
 try{await expect(new AttachmentManager(service).attachCloudFile({timeout:1000},cloud())).rejects.toMatchObject({code:'OUTCOME_UNKNOWN',outcome:'unknown'});expect(imGroupAttachment).toHaveBeenCalledTimes(1);release(ready);}
 finally{await service.close();}
});
it('does not call a malformed post-dispatch success a not-started write or grant a receipt',async()=>{
 const integration=new ProductionIntegration({loginToken:'test',sessionId:'session',endUserId:'user'},{clientId:'test'}),target={target:'machine',scope:testScope};
 vi.spyOn(integration as any,'target').mockReturnValue(target);
 const rpc=vi.spyOn(integration as any,'rpc'),committed=vi.spyOn((integration as any).attachments,'committed');
 try{for(const value of [{...ready,operationId:'foreign'},{...ready,sizeBytes:0},{...ready,fileName:''}]){
  rpc.mockResolvedValueOnce({methods:['gateway.attachImGroupFile']}).mockResolvedValueOnce(value);
  await expect(integration.imGroupAttachment(testScope,'attach',req)).rejects.toMatchObject({code:'PROTOCOL_ERROR',outcome:'unknown'});
 }expect(committed).not.toHaveBeenCalled();}finally{await integration.close();}
});
it('preserves an unknown write outcome when public receipt decoding fails',async()=>{
 const imGroupAttachment=vi.fn().mockResolvedValue({...ready,conversationId:'foreign'}),service=new Service(Object.assign(new FixtureIntegration(),{imGroupAttachment}),new IDBFactory(),crypto.randomUUID());
 try{await expect(new AttachmentManager(service).attachCloudFile({},cloud())).rejects.toMatchObject({code:'PROTOCOL_ERROR',outcome:'unknown'});}
 finally{await service.close();}
});

it('accepts preparation without advisory environment and forwards explicit routes for attach and recovery',async()=>{
 const imGroupAttachment=vi.fn().mockResolvedValue({schemaVersion:1,conversationId:req.conversationId,state:'ready',productType:'AIStorage',driveType:'imGroup',imGroupId:'g',groupPlatform:'p',storageConversationId:'sg_g'});
 const service=new Service(Object.assign(new FixtureIntegration(),{imGroupAttachment}),new IDBFactory(),crypto.randomUUID());
 try{
  expect(await new ConversationManager(service).prepareConversationAttachmentTarget({},{runtimeId:req.runtimeId,conversationId:req.conversationId})).toMatchObject({state:'ready',imGroupId:'g'});
  imGroupAttachment.mockResolvedValue(ready);const resources=new AttachmentManager(service);
  for(const storageEnvironment of ['online','pre'] as const){
   await resources.attachCloudFile({},cloud({...req,storageEnvironment} as typeof req));
   expect(imGroupAttachment).toHaveBeenLastCalledWith(expect.any(Object),'attach',expect.objectContaining({storageEnvironment}),expect.any(Number));
   await resources.attachCloudFile({},cloud({...req,storageEnvironment} as typeof req));
   expect(imGroupAttachment).toHaveBeenLastCalledWith(expect.any(Object),'attach',expect.objectContaining({storageEnvironment}),expect.any(Number));
  }
  const calls=imGroupAttachment.mock.calls.length;
  for(const storageEnvironment of ['https://evil.invalid','',null,['pre']])expect(()=>resources.attachCloudFile({},cloud({...req,storageEnvironment} as never))).toThrow();
  expect(imGroupAttachment).toHaveBeenCalledTimes(calls);
 }finally{await service.close();}
});

it('accepts optional authoritative kind without requiring it from older Gateways',async()=>{
 const integration=Object.assign(new FixtureIntegration(),{imGroupAttachment:vi.fn().mockResolvedValue({...ready,kind:'text'})});
 const service=new Service(integration,new IDBFactory(),crypto.randomUUID());
 try {const resources=new AttachmentManager(service);expect(await resources.attachCloudFile({},cloud())).toMatchObject({kind:'text'});
  for(const kind of ['video',['text'],null,{}]) {integration.imGroupAttachment.mockResolvedValue({...ready,kind} as never);await expect(resources.attachCloudFile({},cloud())).rejects.toMatchObject({code:'PROTOCOL_ERROR'});}
 }finally{await service.close();}
});

it('returns only an attachment and explicitly resumes the same persisted identity without client retries',async()=>{
 const imGroupAttachment=vi.fn().mockRejectedValueOnce(new Error('lost reply')).mockResolvedValue(ready);
 const service=new Service(Object.assign(new FixtureIntegration(),{imGroupAttachment}),new IDBFactory(),crypto.randomUUID());
 try {
  const resources=new AttachmentManager(service),request=cloud();
  await expect(resources.attachCloudFile({},request)).rejects.toThrow('lost reply');
  expect(imGroupAttachment).toHaveBeenCalledTimes(1);
  const attached=await resources.attachCloudFile({},request);
  expect(attached).toEqual({attachmentId:'formal',name:'a.txt',mime:'text/plain',size:'1'});
  expect(imGroupAttachment).toHaveBeenCalledTimes(2);
  // 显式恢复复用原 scope/action/operation 参数；每次调用有各自的新截止时间。
  expect(imGroupAttachment.mock.calls[0].slice(0,3)).toEqual(imGroupAttachment.mock.calls[1].slice(0,3));
  for(const call of imGroupAttachment.mock.calls)expect(Number.isSafeInteger(call[3])).toBe(true);
  for(const key of ['operationId','schemaVersion','state','runtimeId','conversationId','imGroupId'])expect(attached).not.toHaveProperty(key);
  for(const name of ['attachImGroupFile','getImGroupAttachmentOperation'])expect(resources).not.toHaveProperty(name);
  for(const file of [{...request.file,url:'https://example.invalid'}, {...request.file,fileId:''}, {...request.file,storageEnvironment:'invalid'}])
   expect(()=>resources.attachCloudFile({},{...request,file} as never)).toThrow();
  expect(imGroupAttachment).toHaveBeenCalledTimes(2);
 }finally{await service.close();}
});
