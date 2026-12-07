import {expect,it,vi} from 'vitest';
import {ProductionIntegration} from '../../integrate/gateway/production-integration';
import type {Scope} from './ports';
import type {OwnerGroup} from './conversation-owner';

const gpu:Scope={tenantId:'tenant',userId:'owner',runtimeId:'gpu',installationId:'gpu-install',authGeneration:'auth'};
const cpu:Scope={...gpu,runtimeId:'cpu',installationId:'cpu-install'};
const summary=(id='conversation',environmentId?:string)=>({id,name:id,conversationRole:'primary',conversationKind:'standard',lastActivityAt:1,updatedAt:1,...(environmentId===undefined?{}:{environmentId,environmentName:'display only'})});
const binding=(groupId='g',conversationId='conversation',controllerUserId='ag-gpu'):OwnerGroup=>({groupId,conversationId,controllerUserId,membershipGeneration:1,status:'ready'});
function adapter(rows:Record<string,unknown>[]=[],scoped=true,groups:OwnerGroup[]=[binding()]){
 const integration=new ProductionIntegration({authCode:'fixture'},{clientId:'fixture',readinessMode:scoped?'scoped':'legacy'});
 const gpuTarget={scope:gpu,target:'ag-gpu',name:'GPU',session:'gpu-session',agents:[]};
 const cpuTarget={scope:cpu,target:'ag-cpu',name:'CPU',session:'cpu-session',agents:[]};
 const rpc=vi.fn(async(_target:unknown,method:string)=>{
  if(method==='initialize')return {methods:['gateway.listSidebarConversations']};
  if(method==='gateway.getSession')return {conversation:rows[0]};
  if(method==='gateway.listSessions')return {conversations:rows,total:rows.length};
  if(method==='gateway.listSidebarConversations')return {conversations:rows};
  throw Error('Unexpected RPC '+method);
 });
 const messages={waitForGroupDirectory:vi.fn(async()=>{}),listGroupSyncStates:vi.fn(()=>[]),
  listDirectoryPage:vi.fn(async(_q:{cursor?:string;limit:number})=>({groups,nextCursor:null,hasMore:false})),
  getDirectoryGroups:vi.fn(async(ids:string[])=>({groups:groups.filter(g=>ids.includes(g.groupId)),unavailable:[]})),
  isCurrentGroupMembership:vi.fn((id:string,generation:number)=>groups.some(g=>g.groupId===id&&g.membershipGeneration===generation&&g.status==='ready')),
  isStoredGroupMembershipCurrent:vi.fn(async(id:string,cid:string,generation:number)=>groups.some(g=>g.groupId===id&&g.conversationId===cid&&g.membershipGeneration===generation&&g.status==='ready')),
  syncGroup:vi.fn(async()=>{}),getGroupSyncState:vi.fn((id:string)=>{const g=groups.find(g=>g.groupId===id);return g?{...g,state:'ready',targetSeq:'1',receivedSeq:'1',appliedSeq:'1',hasUpdates:false}:null;})};
 Object.assign(integration,{targets:new Map([['gpu',gpuTarget],['cpu',cpuTarget]]),messages,rpc});
 integration.directory.initialize({principal:{tenantId:'tenant',userId:'owner'},machines:[{runtimeId:'gpu',target:'ag-gpu',name:'GPU'},{runtimeId:'cpu',target:'ag-cpu',name:'CPU'}]});
 return {integration,rpc,messages,gpuTarget,cpuTarget};
}
it('keeps ordinary and pinned sidebar paging metadata-only and never treats an environment label as owner',async()=>{
 const x=adapter([summary('remote','cpu'),summary('local','not-authorized')]);
 const page=await x.integration.read(gpu,'sidebarRows',{runtimeId:'gpu',pin:'unpinned',limit:2}) as any;
 expect(page.items.map((r:any)=>[r.conversationId,r.runtimeId])).toEqual([['remote','gpu'],['local','gpu']]);
 expect(page.items[0].capabilities.send).toEqual({supported:false,reasonCode:'SUMMARY_REQUIRES_ACTIVATION'});
 expect(x.messages.listDirectoryPage).not.toHaveBeenCalled();expect(x.messages.syncGroup).not.toHaveBeenCalled();
 expect(x.rpc.mock.calls.map(c=>c[1])).toEqual(['initialize','gateway.listSidebarConversations']);
});
it('uses the IM controller for a newly created local conversation even when its environmentId names another authorized machine',async()=>{
 const x=adapter([summary('conversation','cpu')]);
 expect(await x.integration.read(gpu,'conversationSummary',{conversationId:'conversation'})).toMatchObject({runtimeId:'gpu',conversationId:'conversation',availability:'unknown'});
 expect(x.messages.getDirectoryGroups).toHaveBeenCalledExactlyOnceWith(['g']);
 expect(x.messages.listDirectoryPage).toHaveBeenCalledExactlyOnceWith({cursor:undefined,limit:200});
 expect(x.messages.syncGroup).not.toHaveBeenCalled();
});
it('routes a unique CID to its authorized IM owner without connecting that Runtime or downloading history',async()=>{
 const x=adapter([summary('conversation','gpu')],true,[binding('cpu-group','conversation','ag-cpu')]);
 const connect=vi.spyOn(x.integration,'connectRuntime');
 expect(await x.integration.read(gpu,'conversationSummary',{conversationId:'conversation'})).toMatchObject({runtimeId:'cpu'});
 expect(connect).not.toHaveBeenCalled();expect(x.messages.syncGroup).not.toHaveBeenCalled();
});
it('uses the explicit Runtime only to disambiguate multiple authorized IM bindings',async()=>{
 const x=adapter([summary('conversation','cpu')],true,[binding('gpu-group'),binding('cpu-group','conversation','ag-cpu')]);
 expect(await x.integration.read(gpu,'conversationSummary',{conversationId:'conversation'})).toMatchObject({runtimeId:'gpu'});
 expect(x.messages.getDirectoryGroups).toHaveBeenCalledExactlyOnceWith(['gpu-group']);
});
it('rejects two IM groups with the same CID and controller rather than selecting a cached or newest one',async()=>{
 const x=adapter([summary()],true,[binding('one'),binding('two')]);
 await expect(x.integration.read(gpu,'conversationSummary',{conversationId:'conversation'})).rejects.toMatchObject({code:'CONFLICT'});
 expect(x.messages.syncGroup).not.toHaveBeenCalled();
});
it('ignores an unknown display environment but refuses a controller missing from the authenticated Runtime directory',async()=>{
 const good=adapter([summary('conversation','not-authorized')]);
 expect(await good.integration.read(gpu,'conversationSummary',{conversationId:'conversation'})).toMatchObject({runtimeId:'gpu',availability:'unknown'});
 const bad=adapter([summary()],true,[binding('foreign','conversation','not-authorized')]);
 expect(await bad.integration.read(gpu,'conversationSummary',{conversationId:'conversation'})).toMatchObject({availability:'unavailable',capabilities:{send:{supported:false,reasonCode:'SUMMARY_SOURCE_RUNTIME_UNAVAILABLE'}}});
});
it('never turns an ambiguous controller-to-Runtime mapping into a serving AG fallback',async()=>{
 const x=adapter([summary()]);
 x.integration.directory.initialize({principal:{tenantId:'tenant',userId:'owner'},machines:[{runtimeId:'gpu',target:'ag-gpu',name:'GPU'},{runtimeId:'duplicate',target:'ag-gpu',name:'duplicate'}]});
 expect(await x.integration.read(gpu,'conversationSummary',{conversationId:'conversation'})).toMatchObject({availability:'unavailable'});
});
it('reuses a previously proven exact binding through one authoritative batch instead of rescanning the whole directory',async()=>{
 const x=adapter([summary('conversation','cpu')]);
 await x.integration.groupSync.sync(gpu,'conversation');
 x.messages.listDirectoryPage.mockClear();x.messages.getDirectoryGroups.mockClear();
 expect(await x.integration.read(gpu,'conversationSummary',{conversationId:'conversation'})).toMatchObject({runtimeId:'gpu'});
 expect(x.messages.getDirectoryGroups).toHaveBeenCalledExactlyOnceWith(['g']);
 expect(x.messages.listDirectoryPage).not.toHaveBeenCalled();
});
it('withdraws an exact binding on revocation rather than reading from a previous owner proof',async()=>{
 const groups=[binding()];const x=adapter([summary()],true,groups);
 await x.integration.groupSync.sync(gpu,'conversation');
 groups.length=0;x.messages.getDirectoryGroups.mockResolvedValueOnce({groups:[],unavailable:[{groupId:'g',code:'NOT_VIRTUAL_GROUP_MEMBER'}]} as any);
 await expect(x.integration.read(gpu,'conversationSummary',{conversationId:'conversation'})).rejects.toMatchObject({code:'SYNC_NOT_READY'});
 expect(await x.integration.read(gpu,'conversationSummary',{conversationId:'conversation'})).toMatchObject({availability:'unavailable'});
 expect(x.messages.listDirectoryPage).toHaveBeenCalledTimes(2);
});
it('rechecks ownership when an exact binding membership generation changes',async()=>{
 const groups=[binding()];const x=adapter([summary()],true,groups);
 await x.integration.groupSync.sync(gpu,'conversation');
 groups[0].membershipGeneration=2;x.messages.listDirectoryPage.mockClear();
 await expect(x.integration.read(gpu,'conversationSummary',{conversationId:'conversation'})).rejects.toMatchObject({code:'SYNC_NOT_READY'});
 expect(await x.integration.read(gpu,'conversationSummary',{conversationId:'conversation'})).toMatchObject({runtimeId:'gpu'});
 expect(x.messages.listDirectoryPage).toHaveBeenCalledTimes(1);
 expect(x.messages.getDirectoryGroups).toHaveBeenCalledTimes(2);
});
it('does not bypass a failed authoritative exact-binding batch with old cached ownership',async()=>{
 const x=adapter([summary()]);await x.integration.groupSync.sync(gpu,'conversation');
 x.messages.listDirectoryPage.mockClear();x.messages.getDirectoryGroups.mockRejectedValueOnce(Object.assign(Error('storage unavailable'),{code:'INTERNAL'}));
 await expect(x.integration.read(gpu,'conversationSummary',{conversationId:'conversation'})).rejects.toMatchObject({code:'SYNC_NOT_READY'});
 expect(x.messages.listDirectoryPage).not.toHaveBeenCalled();
});
it('rejects a late ready batch after revocation retired its exact binding',async()=>{
 const x=adapter([summary()]);await x.integration.groupSync.sync(gpu,'conversation');
 let release!:(v:any)=>void;x.messages.getDirectoryGroups.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
 const read=x.integration.read(gpu,'conversationSummary',{conversationId:'conversation'});void read.catch(()=>{});
 await vi.waitFor(()=>expect(x.messages.getDirectoryGroups).toHaveBeenCalledTimes(1));
 const current=x.messages.getGroupSyncState('g')!;const revoked={...current,membershipGeneration:2,state:'revoked'};
 (x.integration as any).groupReadinessChanged(x.messages,revoked);
 x.messages.getGroupSyncState.mockReturnValue(revoked as any);
 release({groups:[binding()],unavailable:[]});
 await expect(read).rejects.toMatchObject({code:'SYNC_NOT_READY'});
});
it('rejects an exact binding after the lower-level membership fence advanced ahead of visible sync state',async()=>{
 const x=adapter([summary()]);await x.integration.groupSync.sync(gpu,'conversation');
 x.messages.isCurrentGroupMembership.mockReturnValue(false);
 await expect(x.integration.read(gpu,'conversationSummary',{conversationId:'conversation'})).rejects.toMatchObject({code:'SYNC_NOT_READY'});
});
it('rejects a closed persistent membership even if a late metadata merge restored the old in-memory maps',async()=>{
 const x=adapter([summary()]);await x.integration.groupSync.sync(gpu,'conversation');
 x.messages.isStoredGroupMembershipCurrent.mockResolvedValue(false);
 await expect(x.integration.read(gpu,'conversationSummary',{conversationId:'conversation'})).rejects.toMatchObject({code:'SYNC_NOT_READY'});
});
it('uses the exact-binding fast route only while the current group is Ready',async()=>{
 const x=adapter([summary()]);await x.integration.groupSync.sync(gpu,'conversation');
 const prior=x.messages.getGroupSyncState('g')!;x.messages.getGroupSyncState.mockReturnValue({...prior,state:'failed'} as any);
 await expect(x.integration.read(gpu,'conversationSummary',{conversationId:'conversation'})).rejects.toMatchObject({code:'SYNC_NOT_READY'});
});
it('preserves legacy summary behavior and old server contracts',async()=>{
 const x=adapter([summary('conversation','cpu')],false);
 expect(await x.integration.read(gpu,'conversationSummary',{conversationId:'conversation'})).toMatchObject({runtimeId:'gpu',availability:'unknown'});
 expect(x.messages.listDirectoryPage).not.toHaveBeenCalled();expect(x.messages.getDirectoryGroups).not.toHaveBeenCalled();
});

function state(groupId='group',conversationId='conversation',controllerUserId='ag-cpu'){
 return {groupId,conversationId,controllerUserId,membershipGeneration:1,memberRevision:'1',joinedAfterSeq:'0',targetSeq:'1',receivedSeq:'1',appliedSeq:'1',state:'ready',hasUpdates:false};
}
function messageClient(current=state()){
 return {listDirectoryPage:vi.fn(async(_query?:{cursor?:string;limit:number;controllerUserId:string;conversationId:string})=>({groups:[current],hasMore:false,nextCursor:null})),syncGroup:vi.fn(async()=>{}),getGroupSyncState:vi.fn(()=>current),linkState:vi.fn(()=> 'ready')};
}
it('coalesces concurrent same-scope activation scans without sharing authority with another Runtime',async()=>{
 const x=adapter(),client=messageClient();Object.assign(x.integration,{messages:client});
 await Promise.all(Array.from({length:20},()=>x.integration.groupSync.sync(cpu,'conversation')));
 expect(client.listDirectoryPage).toHaveBeenCalledExactlyOnceWith({cursor:undefined,limit:200,controllerUserId:'ag-cpu',conversationId:'conversation'});
 expect(client.syncGroup).toHaveBeenCalledTimes(1);
 client.listDirectoryPage.mockResolvedValueOnce({groups:[state('gpu-group','conversation','ag-gpu')],hasMore:false,nextCursor:null});
 client.getGroupSyncState.mockReturnValueOnce(state('gpu-group','conversation','ag-gpu'));
 await expect(x.integration.groupSync.sync(gpu,'conversation')).resolves.toMatchObject({controllerUserId:'ag-gpu'});
 expect(client.listDirectoryPage).toHaveBeenCalledTimes(2);
 expect(client.listDirectoryPage.mock.calls[1][0]).toMatchObject({controllerUserId:'ag-gpu'});
});
it('does not retain failed activation as a negative cache when a new membership becomes visible',async()=>{
 const x=adapter(),client=messageClient();client.listDirectoryPage.mockResolvedValueOnce({groups:[],hasMore:false,nextCursor:null});Object.assign(x.integration,{messages:client});
 const results=await Promise.allSettled(Array.from({length:12},()=>x.integration.groupSync.sync(cpu,'conversation')));
 expect(results.every(r=>r.status==='rejected'&&(r.reason as {code:string}).code==='NOT_FOUND')).toBe(true);
 expect(client.listDirectoryPage).toHaveBeenCalledTimes(1);
 await expect(x.integration.groupSync.sync(cpu,'conversation')).resolves.toMatchObject({state:'ready'});
 expect(client.listDirectoryPage).toHaveBeenCalledTimes(2);
});
it('a replacement client never joins an old activation, and the retired result cannot grant a binding',async()=>{
 const x=adapter(),oldClient=messageClient(),fresh=messageClient();let release!:(v:any)=>void;
 oldClient.listDirectoryPage.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));Object.assign(x.integration,{messages:oldClient});
 const old=x.integration.groupSync.sync(cpu,'conversation');void old.catch(()=>{});
 Object.assign(x.integration,{messages:fresh});await expect(x.integration.groupSync.sync(cpu,'conversation')).resolves.toMatchObject({state:'ready'});
 release({groups:[state()],hasMore:false,nextCursor:null});await expect(old).rejects.toMatchObject({code:'FORBIDDEN'});
 expect(oldClient.syncGroup).not.toHaveBeenCalled();expect(fresh.syncGroup).toHaveBeenCalledTimes(1);
});
