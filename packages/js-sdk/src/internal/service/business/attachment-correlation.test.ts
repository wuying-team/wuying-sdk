import {expect,it,vi} from 'vitest';
import {AttachmentAdapter,type AttachmentPorts} from './attachments';
import {testScope} from './test-fixture';
it('reuses the Gateway upload idempotency key with fresh RPC correlation for each explicit stage attempt',async()=>{
 const ids=new Set<string>(),keys:string[]=[],rpc=vi.fn(async(_method:string,params:Record<string,unknown>,id:string)=>{if(ids.has(id))throw new Error('REQUEST_CONFLICT: terminal relay correlation cannot be registered again');ids.add(id);keys.push(String(params.idempotencyKey));return {staged:{draftId:'owned-draft',status:'ready',attachment:{id:'owner-returned',kind:'text',name:'owned.txt',mime:'text/plain',size:3}},transfer:{state:'ready'}};}),ports:AttachmentPorts={check(){},owns:async()=>false,rpc},adapter=new AttachmentAdapter(),file=new Blob(['abc'],{type:'text/plain'});
 const first=await adapter.stage(testScope,'',file,'owned.txt','stable-upload-owner-key',ports,'owned-draft'),second=await adapter.stage(testScope,'',file,'owned.txt','stable-upload-owner-key',ports,'owned-draft');expect(second).toEqual(first);expect(ids.size).toBe(2);expect(keys).toEqual(['stable-upload-owner-key','stable-upload-owner-key']);expect(rpc).toHaveBeenCalledTimes(2);
});
