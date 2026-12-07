import {it,expect,vi} from 'vitest';
import {CloudResources} from './cloud-resources';
import {AuthType} from '../../model/credential';
import type {ServiceContainer} from '../container/container';
function setup(type=AuthType.LoginToken) {
  const rpc=vi.fn(async(_ctx:unknown,action:string,_version:string,p:Record<string,string>):Promise<any>=>{
    if(action==='DescribeWyDrives')return {WyDrives:[{WyDriveId:'d',RegionId:'cn-beijing',Name:'Files'}]};
    if(action==='DescribeWyDriveFiles')return {Files:[],TotalCount:0};
    if(action==='GetDownloadUrl')return {Url:'https://files.example.test/download'};
    if(action==='DeleteWyDriveFile')return {Success:true};
    if(action==='AnonymousListAgentKnowledgeSpaces')return {KnowledgeSpaces:[]};
    if(action==='AnonymousListKnowledgeFiles')return {Files:[],TotalCount:0};
    if(action==='AnonymousInitKnowledgeFileDownloadTasks')return {Tasks:[{TaskId:'task-'+p['Files.1.FileId']}]};
    if(action==='AnonymousStartKnowledgeFileDownloadTasks')return {TaskResults:[{TaskId:p['TaskIds.1'],Url:'https://files.example.test/download'}]};
    throw Error('Unexpected action');
  });
  const regional=vi.fn(()=>({doAnonymousRPC:rpc})); const ready=vi.fn(async()=>{});let closed=false;
  const container={credential:()=>({type:()=>type,waitForReady:ready,getLoginToken:()=> 'test-token',getSessionId:()=> 'test-session'}),config:()=>({clientId:()=> 'test-client'}),salesClient:()=>({doAnonymousRPC:rpc}),salesClientForRegion:regional,skillMgmtClient:()=>({doAnonymousRPC:rpc})} as unknown as ServiceContainer;
  return {api:new CloudResources(container,()=>{if(closed)throw Error('closed')}),rpc,regional,ready,close:()=>{closed=true}};
}
it.each([AuthType.AuthCode,AuthType.LoginToken])('uses shared login and HTTP without IM (%s)',async(type)=>{
 const {api,rpc,ready,regional}=setup(type);
 expect((await api.describeWyDrives({})).items[0].wyDriveId).toBe('d');expect(ready).toHaveBeenCalled();
 expect(rpc.mock.calls[0]).toMatchObject([{},'DescribeWyDrives','2025-07-30',{LoginToken:'test-token',SessionId:'test-session',ProductType:'AIAgentProducts'}]);
 await api.describeWyDriveFiles({}, {regionId:'cn-beijing',wyDriveId:'d',limit:20});
 expect(regional).toHaveBeenCalledWith('cn-beijing');expect(rpc.mock.calls.at(-1)?.[3]).toMatchObject({PageNumber:'1',PageSize:'20',WyDriveId:'d'});
});
it('rejects ambiguous identity, legacy session and invalid pagination before network',async()=>{
 const {api,rpc}=setup();
 await expect(api.listAgentKnowledgeSpaces({}, {agentId:'qoder'})).rejects.toMatchObject({code:'INVALID_ARGUMENT'});
 await expect(api.describeWyDriveFiles({}, {regionId:'r',wyDriveId:'d',jvsSessionId:'conversation'})).rejects.toMatchObject({code:'UNSUPPORTED'});
 await expect(api.describeWyDriveFiles({}, {regionId:'r',wyDriveId:'d',limit:0})).rejects.toMatchObject({code:'INVALID_ARGUMENT'});
 expect(rpc).not.toHaveBeenCalled();
});
it('download correlates each file by its own task, reuses UUID within init/start',async()=>{
 const {api,rpc}=setup();const files=[{fileId:'b'},{fileId:'a'}];
 const result=await api.downloadKnowledgeFiles({}, {knowledgeSpaceId:'s',files,uuid:'operation'});
 expect(result.map(r=>[r.fileId,r.taskId])).toEqual([['b','task-b'],['a','task-a']]);
 expect(rpc.mock.calls.map(c=>c[3].Uuid)).toEqual(['operation-0','operation-0','operation-1','operation-1']);
});
it('cancelled and closed calls do not send; writes are not retried',async()=>{
 const {api,rpc,close}=setup();const c=new AbortController();c.abort();
 await expect(api.describeWyDrives({signal:c.signal})).rejects.toMatchObject({code:'CANCELLED'});expect(rpc).not.toHaveBeenCalled();
 rpc.mockRejectedValueOnce(Error('offline'));
 await expect(api.deleteWyDriveFile({}, {regionId:'r',wyDriveId:'d',fileId:'f'})).rejects.toThrow('offline');expect(rpc).toHaveBeenCalledTimes(1);
 close();await expect(api.describeWyDrives({})).rejects.toThrow('closed');expect(rpc).toHaveBeenCalledTimes(1);
});
it('missing download task fails instead of fabricating success',async()=>{
 const {api,rpc}=setup();rpc.mockResolvedValueOnce({Tasks:[]});
 await expect(api.downloadKnowledgeFiles({}, {knowledgeSpaceId:'s',files:[{fileId:'f'}]})).rejects.toMatchObject({code:'PROTOCOL_ERROR'});
 expect(rpc).toHaveBeenCalledTimes(1);
});
it('parses nested knowledge pagination and rejects malformed responses',async()=>{
 const {api,rpc}=setup();rpc.mockResolvedValueOnce({Data:{Files:[],TotalCount:0,PageNumber:1,PageSize:50}});
 expect(await api.listKnowledgeFiles({}, {knowledgeSpaceId:'s'})).toMatchObject({items:[],nextCursor:null});
 rpc.mockResolvedValueOnce({Data:{unexpected:true}});
 await expect(api.listKnowledgeFiles({}, {knowledgeSpaceId:'s'})).rejects.toThrow('malformed');
});
