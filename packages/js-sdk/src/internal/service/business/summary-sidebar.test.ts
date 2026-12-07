import {it,expect,vi} from 'vitest';
import {summarySidebar,summaryConversation} from './summary-sidebar';
import {testScope} from './test-fixture';
const req={runtimeId:testScope.runtimeId,archive:'active' as const,pin:'unpinned' as const,dimension:'agent' as const,limit:1};
const group={key:'["agent","product"]',kind:'agent',name:'Agent',agentProductId:'product',count:100,lastActivityAt:7};
const row=(id:string,pinned=0,pinnedOrder=0)=>({id,name:id,agentId:'a',conversationRole:'primary',conversationKind:'standard',originType:'shell',pinned,pinnedOrder,archived:0,lastActivityAt:7,updatedAt:8,extra:'{"private":"must not retain"}'});
it('reads a cold aggregate page with server search and exact query counts, never hydrates bodies',async()=>{
 const rpc=vi.fn(async()=>({groups:[group],nextCursor:'server-next'}));
 const result=await summarySidebar(testScope,'sidebarGroups',{...req,titleQuery:'literal_%',groupSearch:'test'},rpc);
 expect(rpc).toHaveBeenCalledExactlyOnceWith('gateway.listSidebarGroups',{dataScope:'local_root',dimension:'agent',search:'test',titleQuery:'literal_%',limit:1});
 expect(result.items[0]).toMatchObject({count:100,countAccuracy:'exact',runtimeId:testScope.runtimeId});expect(result.nextCursor).toBeTruthy();
 const key=(result.items[0] as {groupKey:string}).groupKey;
 await summarySidebar(testScope,'sidebarRows',{runtimeId:testScope.runtimeId,pin:'unpinned',group:{dimension:'agent',groupKey:key}},async(method,p)=>{expect(method).toBe('gateway.listSidebarConversations');expect(p.groupKey).toBe(group.key);return {conversations:[row('cold')]};});
});
it('binds opaque cursors and group keys to current authorization and exact filter',async()=>{
 const first=await summarySidebar(testScope,'sidebarGroups',req,async()=>({groups:[group],nextCursor:'next'}));
 const cursor=first.nextCursor!;expect(decodeURIComponent(cursor)).not.toContain('authGeneration');const rpc=vi.fn();
 await expect(summarySidebar({...testScope,authGeneration:'new'},'sidebarGroups',{...req,cursor},rpc)).rejects.toMatchObject({code:'CURSOR_EXPIRED'});
 await expect(summarySidebar(testScope,'sidebarGroups',{...req,titleQuery:'changed',cursor},rpc)).rejects.toMatchObject({code:'CURSOR_EXPIRED'});expect(rpc).not.toHaveBeenCalled();
 const foreign=JSON.stringify(['gateway-sidebar-v1','other',group.key]);await expect(summarySidebar(testScope,'sidebarRows',{runtimeId:testScope.runtimeId,pin:'unpinned',group:{dimension:'agent',groupKey:foreign}},rpc)).rejects.toMatchObject({code:'INVALID_ARGUMENT'});
});
it('does not use remaining-page total or IM metadata as completeness or mutation authority',()=>{
 const result=summaryConversation({...row('cold'),permissionPreset:'full-access',extra:'secret',messages:['private']},testScope.runtimeId);
 expect(result.capabilities.send.supported).toBe(false);expect(result).not.toHaveProperty('messages');expect(result).not.toHaveProperty('extra');expect(result).not.toHaveProperty('permissionPreset');expect(result.header).toBeUndefined();
});
it('sorts the complete bounded pinned set before paging, preserving title filtering',async()=>{
 const result=await summarySidebar(testScope,'sidebarRows',{runtimeId:testScope.runtimeId,archive:'active',pin:'pinned',order:'pinned',limit:1},async()=>({conversations:[row('later',1,9),row('first',1,1)],total:9999}));
 expect(result.items[0]).toMatchObject({conversationId:'first'});expect(result.nextCursor).toBeTruthy();
});
it('fails locally on unsupported archived/all or non-progressing pages without fallback history reads',async()=>{
 const rpc=vi.fn(async()=>({groups:[],nextCursor:'same'}));
 await expect(summarySidebar(testScope,'sidebarGroups',{...req,archive:'all'},rpc)).rejects.toMatchObject({code:'UNSUPPORTED'});expect(rpc).not.toHaveBeenCalled();
 const first=await summarySidebar(testScope,'sidebarGroups',req,rpc);
 await expect(summarySidebar(testScope,'sidebarGroups',{...req,cursor:first.nextCursor!},rpc)).rejects.toMatchObject({code:'PROTOCOL_ERROR'});
});
it('refuses a global pinned-order claim when more than the bounded summary working set exists',async()=>{
 let count=0;const rpc=vi.fn(async()=>({conversations:Array.from({length:100},()=>row(String(count++),1,count)),total:100000}));
 await expect(summarySidebar(testScope,'sidebarRows',{runtimeId:testScope.runtimeId,pin:'pinned',order:'pinned'},rpc)).rejects.toMatchObject({code:'UNSUPPORTED'});expect(rpc).toHaveBeenCalledTimes(10);
});
it('authorizes and observes summaries with bounded metadata invalidation, independent of replica bodies',async()=>{
 const {FixtureIntegration}=await import('./test-fixture');const {Service}=await import('./service');const {IDBFactory}=await import('fake-indexeddb');
 const read=vi.fn(async()=>({items:[],nextCursor:null}));const integration=Object.assign(new FixtureIntegration(),{scopedReadiness:true,read});const service=new Service(integration,new IDBFactory());
 const body=vi.spyOn(service.replica,'read').mockRejectedValue(Error('body must not be read'));
 let stop:{unsubscribe():void}|undefined;
 try{
 vi.useFakeTimers({toFake:['Date','setTimeout','clearTimeout']});
 stop=await service.subscribeSummaryPage({},req,'sidebarGroups',{onSnapshot(){},onError:e=>{throw e;}});expect(read).toHaveBeenCalledTimes(1);expect(body).not.toHaveBeenCalled();
 for(let i=0;i<100;i++){integration.sink!.summaryInvalidated!(testScope);integration.sink!.invalidate!(testScope);}
 await vi.advanceTimersByTimeAsync(4999);expect(read).toHaveBeenCalledTimes(1);await vi.advanceTimersByTimeAsync(1);expect(read).toHaveBeenCalledTimes(2);
 await vi.advanceTimersByTimeAsync(60000);expect(read).toHaveBeenCalledTimes(2);
 }finally{stop?.unsubscribe();vi.useRealTimers();await service.close();}
});
it('uses a projection-only single summary and probes cold sidebar method support without any fallback',async()=>{
 const {ProductionIntegration}=await import('../../integrate/gateway/production-integration');
 const integration=new ProductionIntegration({authCode:'test'},{clientId:'test',readinessMode:'scoped'});const target={scope:testScope,target:'m'};
 const rpc=vi.fn(async(_target:unknown,method:string,p:Record<string,unknown>)=>{if(method==='initialize')return {methods:[]};expect(method).toBe('gateway.getSession');expect(p).toEqual({conversationId:'cold',projectionOnly:true});return {conversation:row('cold')};});
 Object.assign(integration,{targets:new Map([[testScope.runtimeId,target]]),rpc,messages:{waitForGroupDirectory:async()=>{},listGroupSyncStates:()=>[],listDirectoryPage:async()=>({groups:[{groupId:'g',conversationId:'cold',controllerUserId:'m',membershipGeneration:1,status:'ready'}],nextCursor:null,hasMore:false}),getDirectoryGroups:async()=>({groups:[{groupId:'g',conversationId:'cold',controllerUserId:'m',membershipGeneration:1,status:'ready'}],unavailable:[]})}});
 integration.directory.initialize({principal:{tenantId:testScope.tenantId,userId:testScope.userId},machines:[{runtimeId:testScope.runtimeId,target:'m',name:'fixture'}]});
 expect(await integration.read(testScope,'conversationSummary',{conversationId:'cold'})).toMatchObject({conversationId:'cold',capabilities:{send:{supported:false}}});
 await expect(integration.read(testScope,'sidebarGroups',req)).rejects.toMatchObject({code:'UNSUPPORTED'});expect(rpc.mock.calls.map(c=>c[1])).toEqual(['gateway.getSession','initialize']);
});

it('normalizes legacy summary clocks while preserving raw source keysets',()=>{
 expect(summaryConversation({...row('seconds'),lastActivityAt:1790000000},testScope.runtimeId).lastActivityAt).toBe('1790000000000');
 expect(summaryConversation({...row('zero'),lastActivityAt:0,createdAt:1790000000},testScope.runtimeId).lastActivityAt).toBe('1790000000000');
 expect(summaryConversation({...row('negative'),lastActivityAt:-1,createdAt:1790000000001},testScope.runtimeId).lastActivityAt).toBe('1790000000001');
});
it('keeps the existing standard-sidebar visibility policy in the pinned working set',async()=>{
 const result=await summarySidebar(testScope,'sidebarRows',{runtimeId:testScope.runtimeId,pin:'pinned'},async()=>({conversations:[row('normal',1),{...row('hidden',1),originType:'digital_avatar'},{...row('mindinsight-daily-summary-1',1)}]}));
 expect(result.items.map(r=>(r as {conversationId:string}).conversationId)).toEqual(['normal']);
});

it('preserves explicit grouped computer identity separately from the serving Runtime without guessing missing metadata',async()=>{
 const result=await summarySidebar(testScope,'sidebarGroups',{runtimeId:testScope.runtimeId,dimension:'computer',limit:3},async()=>({groups:[
  {key:'computer-a',kind:'computer',name:'same-name',environmentId:'environment-a',environmentType:'cloud-desktop',count:1,lastActivityAt:1},
  {key:'computer-b',kind:'computer',name:'same-name',environmentId:'environment-b',environmentType:'cloud-desktop',count:1,lastActivityAt:1},
  {key:'computer-unknown',kind:'computer',name:testScope.runtimeId,count:1,lastActivityAt:1},
 ]}));
 expect(result.items).toMatchObject([{runtimeId:testScope.runtimeId,environmentId:'environment-a',environmentType:'cloud-desktop'},{runtimeId:testScope.runtimeId,environmentId:'environment-b',environmentType:'cloud-desktop'},{runtimeId:testScope.runtimeId}]);
 expect(result.items[2]).not.toHaveProperty('environmentId');expect(result.items[2]).not.toHaveProperty('environmentType');
 const groupKey=(result.items[1] as {groupKey:string}).groupKey;
 await summarySidebar(testScope,'sidebarRows',{runtimeId:testScope.runtimeId,group:{dimension:'computer',groupKey}},async(_method,params)=>{expect(params.groupKey).toBe('computer-b');return {conversations:[]};});
});

it.each(['unpinned','pinned'] as const)('clears stale execution state from %s summary responses',async pin=>{
 const result=await summarySidebar(testScope,'sidebarRows',{runtimeId:testScope.runtimeId,pin},async()=>({conversations:[{...row('c',pin==='pinned'?1:0),executionState:'running'}],total:1,readProjection:{stale:true}}));
 expect(result.items[0]).toMatchObject({executionState:'unknown'});
});
