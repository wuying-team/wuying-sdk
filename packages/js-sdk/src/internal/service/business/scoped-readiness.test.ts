import {it,expect,vi} from 'vitest';
import {IDBFactory} from 'fake-indexeddb';
import {scopedProjection} from './scoped-readiness';
import {FixtureIntegration,testScope} from './test-fixture';
import {Service} from './service';
import {ProductionIntegration} from '../../integrate/gateway/production-integration';
import {Client} from '../../../client';
import type {GroupSyncState,Projection} from '../../../model/business';
const base:Projection={phase:'initializing',coverage:'partial',generation:'g',viewVersion:'1',statusVersion:'1'};
const group:GroupSyncState={groupId:'g',conversationId:'c',controllerUserId:'m',groupName:'x',membershipGeneration:2,state:'ready',targetSeq:'100',receivedSeq:'100',appliedSeq:'100',hasUpdates:false};
const facts={control:true,catalog:true,models:true,groups:[group],binding:{groupId:'g',membershipGeneration:2},messageLink:'syncing'};
it('separates empty/current catalog proofs and group catch-up without fabricating global readiness',()=>{
 expect(scopedProjection(base,'agents',{...facts,groups:[],models:false})).toMatchObject({phase:'ready',readinessDomain:'agents'});
 expect(scopedProjection(base,'models',{...facts,models:false})).toMatchObject({phase:'initializing'});
 expect(scopedProjection(base,'conversation',facts)).toMatchObject({phase:'ready',coverage:'complete'});
 expect(base.phase).toBe('initializing');
});
it.each([
 {binding:undefined},{binding:{groupId:'g',membershipGeneration:1}},{groups:[group,{...group,groupId:'duplicate'}]},
 {groups:[{...group,appliedSeq:'99'}]},{groups:[{...group,receivedSeq:'99'}]},
 {groups:[{...group,state:'revoked' as const}]},{control:false},{messageLink:'degraded'},
])('requires unique current membership and both durable watermarks (%j)',changes=>{
 expect(scopedProjection(base,'conversation',{...facts,...changes}).phase).toBe('initializing');
});
it('legacy integration preserves global Projection semantics and scoped mode rejects full mode',async()=>{
 const legacy=new ProductionIntegration({authCode:'test'},{clientId:'test'});
 expect(legacy.scopedProjection(testScope,base,'agents')).toBe(base);
 expect(()=>new Client({authCode:'test'},{readinessMode:'scoped',initialSync:{waitForAllGroups:true}})).toThrowError(expect.objectContaining({code:'INVALID_ARGUMENT'}));
 const c=Client.create({authCode:'test'},{readinessMode:'scoped'});
 expect(()=>Client.create({authCode:'test'},{readinessMode:'legacy'})).toThrowError(expect.objectContaining({code:'INVALID_ARGUMENT'}));
 await c.close();Client.resetInstance();
});
it('service observers follow scoped facts even without a Store change; admission remains SDK-owned',async()=>{
 let fresh=false;const execute=vi.fn(async()=>({state:'succeeded' as const,result:{ok:true}}));
 const integration=Object.assign(new FixtureIntegration({execute,query:async()=>({state:'unknown' as const})}),{scopedReadiness:true,scopedProjection:(_scope:typeof testScope,p:Projection,domain:'agents'|'models'|'conversation')=>({...p,readinessDomain:domain,phase:fresh?'ready' as const:'initializing' as const,coverage:fresh?'complete' as const:'partial' as const})});
 const service=new Service(integration,new IDBFactory());const seen:string[]=[];
 try{
 const stop=await service.catalogObserve({},testScope,()=>[],{onSnapshot:s=>seen.push(s.projection.phase),onError:e=>{throw e;}});
 expect(execute).not.toHaveBeenCalled();
 fresh=true;integration.sink!.invalidate!(testScope);await vi.waitFor(()=>expect(seen).toEqual(['initializing','ready']));
 expect((await service.query({}, {...testScope,conversationId:'c'},()=>[])).projection.readinessDomain).toBe('conversation');
 stop.unsubscribe();
 }finally{await service.close();}
});
it('production conversation proof requires completed directory uniqueness, not a lone ready group',async()=>{
 const integration=new ProductionIntegration({authCode:'test'},{clientId:'test',readinessMode:'scoped'});
 const target={scope:testScope,target:'m',agents:[]};
 Object.assign(integration,{targets:new Map([[testScope.runtimeId,target]]),controlReady:true,catalogFacts:new WeakMap([[target,{routes:true,agents:true,models:false}]]),messages:{linkState:()=> 'syncing',listGroupSyncStates:()=>[group],listDirectoryPage:async()=>({groups:[group],hasMore:false}),syncGroup:async()=>{},getGroupSyncState:()=>group}});
 expect(integration.scopedProjection(testScope,base,'conversation','c').phase).toBe('initializing');
 await integration.groupSync.sync(testScope,'c');expect(integration.scopedProjection(testScope,base,'conversation','c').phase).toBe('ready');
 group.membershipGeneration++;expect(integration.scopedProjection(testScope,base,'conversation','c').phase).toBe('initializing');group.membershipGeneration--;
});

it('creates through Service/Operations/ProductionIntegration before any new group exists and reuses the original receipt',async()=>{
 const integration=new ProductionIntegration({authCode:'test'},{clientId:'test',readinessMode:'scoped'});
 const target={scope:testScope,target:'m',agents:[],session:'control'};
 const fresh={routes:true,agents:true,models:true};const rpc=vi.fn(async(_target:unknown,method:string,p:Record<string,unknown>)=>{expect(method).toBe('gateway.newSession');return {conversation:{id:p.conversationId}};});
 Object.assign(integration,{targets:new Map([[testScope.runtimeId,target]]),controlReady:true,catalogFacts:new WeakMap([[target,fresh]]),messages:{listGroupSyncStates:()=>[]},rpc,connectRuntime:undefined,
   ready:async()=>({principal:{tenantId:testScope.tenantId,userId:testScope.userId},scopes:[testScope]}),start:async(sink:unknown)=>{Object.assign(integration,{sink});},close:async()=>{}});
 const service=new Service(integration,new IDBFactory());
 const request={runtimeId:testScope.runtimeId,mode:'single',agentId:'a',name:'new'};
 const create=(id:string)=>service.command({},request,'conversation.create',['mode','agentId','name'],['name'],v=>v,{mutationId:id});
 try{
 const first=await create('stable');expect(first).toMatchObject({runtimeId:testScope.runtimeId});expect(rpc).toHaveBeenCalledTimes(1);
 fresh.agents=false;expect(await create('stable')).toEqual(first);expect(rpc).toHaveBeenCalledTimes(1);
 await expect(create('new-cold')).rejects.toMatchObject({code:'SYNC_NOT_READY',outcome:'not_started'});expect(rpc).toHaveBeenCalledTimes(1);
 }finally{await service.close();}
});
it('rebinds group observation to a new authorization scope and suppresses the retired target',async()=>{
 const listeners:Array<(g:GroupSyncState)=>void>=[],seen:string[]=[],disposed=vi.fn();
 const integration=Object.assign(new FixtureIntegration(),{groupSync:{list:async()=>[],sync:async()=>group,observe:(scope:typeof testScope,fn:(g:GroupSyncState)=>void)=>{seen.push(scope.authGeneration);listeners.push(fn);return disposed;}}});
 const service=new Service(integration,new IDBFactory());const events:GroupSyncState[]=[];
 try{
 const stop=await service.subscribeGroupSyncStates({},{runtimeId:testScope.runtimeId},state=>events.push(state));
 service.replica.authorize([{...testScope,authGeneration:'new-auth'}]);service.replica.bus.emit();expect(seen).toEqual(['auth','new-auth']);
 listeners[0](group);expect(events).toHaveLength(0);listeners[1](group);expect(events).toHaveLength(1);stop.unsubscribe();expect(disposed).toHaveBeenCalledTimes(2);
 }finally{await service.close();}
});
it('preserves a pending original question when scoped readiness and fresh question metadata are unavailable',async()=>{
 const execute=vi.fn(async()=>({state:'unknown' as const})),prepare=vi.fn(async()=>({conversationId:'c',interactionId:'i',expectedVersion:'1',ownerConversationId:'owner',turnId:'t',agentId:'a',nativeId:'n'}));
 const integration=Object.assign(new FixtureIntegration({execute,query:async()=>({state:'unknown' as const}),prepareQuestion:prepare}),{scopedReadiness:true,scopedProjection:(_scope:typeof testScope,p:Projection)=>({...p,phase:'initializing' as const})});
 const service=new Service(integration,new IDBFactory());const req={runtimeId:testScope.runtimeId,conversationId:'c',interactionId:'i',expectedVersion:'1',answer:{skip:true}};
 const respond=()=>service.command({timeout:1000},req,'interaction.question',['conversationId','interactionId','expectedVersion','answer'],['conversationId','interactionId','expectedVersion'],v=>v,{mutationId:'original'});
 try{
 const first=respond().catch(e=>e);await vi.waitFor(()=>expect(execute).toHaveBeenCalledTimes(1));expect(await first).toMatchObject({code:'OUTCOME_UNKNOWN',outcome:'unknown'});
 prepare.mockRejectedValueOnce(Error('fresh metadata gone'));await expect(respond()).rejects.toMatchObject({code:'OUTCOME_UNKNOWN',outcome:'unknown'});expect(execute).toHaveBeenCalledTimes(1);expect(prepare).toHaveBeenCalledTimes(1);
 expect((await service.replica.database.operations(testScope))[0].state).toBe('pending');
 }finally{await service.close();}
});

it.each(['root','controller'] as const)('moving a proven group away and back invalidates its old %s uniqueness proof',async move=>{
 const integration=new ProductionIntegration({authCode:'test'},{clientId:'test',readinessMode:'scoped'}),target={scope:testScope,target:'m',agents:[]};
 let current={...group};const directory=vi.fn(async()=>({groups:[current],hasMore:false}));
 const client={linkState:()=> 'syncing',getGroupSyncState:()=>current,listDirectoryPage:directory,syncGroup:async()=>{}};
 Object.assign(integration,{targets:new Map([[testScope.runtimeId,target]]),controlReady:true,catalogFacts:new WeakMap([[target,{routes:true,agents:true,models:true}]]),messages:client});
 await integration.groupSync.sync(testScope,'c');expect(integration.scopedProjection(testScope,base,'conversation','c').phase).toBe('ready');
 const notify=(state:GroupSyncState)=>(integration as unknown as {groupReadinessChanged(client:unknown,state:GroupSyncState):void}).groupReadinessChanged(client,state);
 current={...current,...(move==='root'?{conversationId:'other'}:{controllerUserId:'other-controller'})};notify(current);
 current={...group};notify(current);expect(integration.scopedProjection(testScope,base,'conversation','c').phase).toBe('initializing');
 await integration.groupSync.sync(testScope,'c');expect(directory).toHaveBeenCalledTimes(2);expect(integration.scopedProjection(testScope,base,'conversation','c').phase).toBe('ready');
});
it('keeps current execution cancellation independent of a failed Agent catalog while creation stays closed',async()=>{
 const {canonical}=await import('./common'),{executionSnapshot}=await import('./executions');
 const integration=new ProductionIntegration({authCode:'test'},{clientId:'test',readinessMode:'scoped'}),target={scope:testScope,target:'m',agents:[]};
 const wire={conversation:{id:'c',conversationRole:'primary'},turns:[{ConversationID:'c',ID:'t',Status:'active'}]};
 const execution=executionSnapshot(wire,{runtimeId:testScope.runtimeId,conversationId:'c'}).executions[0];
 const rpc=vi.fn(async(_target:unknown,method:string,params:Record<string,unknown>)=>{if(method==='gateway.getSession'){expect(params).toEqual({conversationId:'c',projectionOnly:true});return wire;}expect(method).toBe('gateway.cancelConversationTurn');return {cancelled:true};});
 Object.assign(integration,{targets:new Map([[testScope.runtimeId,target]]),controlReady:true,catalogFacts:new WeakMap([[target,{routes:false,agents:false,models:false}]]),bindings:new Map([[canonical([testScope,'c']),{groupId:group.groupId,membershipGeneration:group.membershipGeneration,controllerUserId:'m',conversationId:'c'}]]),messages:{getGroupSyncState:()=>group,linkState:()=> 'ready'},rpc});
 expect(integration.scopedProjection(testScope,base,'agents')).toMatchObject({phase:'initializing',controlReady:true});expect(integration.scopedProjection(testScope,base,'conversation','c')).toMatchObject({phase:'ready',controlReady:true});
 expect(await integration.command.execute({key:'cancel',traceId:'t',scope:testScope,kind:'execution.cancel',params:{conversationId:'c',executionId:execution.executionId,expectedVersion:execution.revision}})).toMatchObject({state:'succeeded'});
 expect(await integration.command.execute({key:'create',traceId:'t',scope:testScope,kind:'conversation.create',params:{conversationId:'new-id',mode:'single',agentId:'a',name:'x'}})).toMatchObject({state:'failed',code:'SYNC_NOT_READY',failureEffect:'none'});expect(rpc).toHaveBeenCalledTimes(2);
 Object.assign(integration,{controlReady:false});expect(integration.scopedProjection(testScope,base,'conversation','c')).toMatchObject({phase:'initializing',controlReady:false});
});

it('group catch-up never authorizes complete legacy detail, cached roster or inferred execution directory',async()=>{
 const {ConversationManager}=await import('../../../manager/conversation-manager');
 const integration=Object.assign(new FixtureIntegration(),{scopedReadiness:true,scopedProjection:(_scope:typeof testScope,p:Projection)=>({...p,controlReady:true,phase:'ready' as const,coverage:'complete' as const,readinessDomain:'conversation' as const})});
 const service=new Service(integration,new IDBFactory()),manager=new ConversationManager(service),ref={runtimeId:testScope.runtimeId,conversationId:'c'};
 try{
 await manager.listMessages({},ref);
 await integration.sink!.store({scope:testScope,streamId:'test',checkpoint:'1',predecessor:null,phase:{kind:'incremental'},changes:[
  {op:'upsert',row:{table:'conversations',key:'c',version:'1',data:{...ref,name:'c'}}},
  {op:'upsert',row:{table:'messages',key:'m',version:'1',data:{...ref,messageId:'m',position:'1',state:'completed',blocks:[{kind:'text',text:'summary'}]}}},
  {op:'upsert',row:{table:'items',key:'i',version:'1',data:{...ref,messageId:'m',itemId:'i',position:'1',truncated:true}}},
 ]});
 const detail=await manager.getMessageDetail({},{...ref,messageId:'m'});expect(detail.projection).toMatchObject({phase:'ready',coverage:'complete'});expect(detail.data?.complete).toBe(false);
 expect((await manager.getMemberSnapshot({},ref)).data).toMatchObject({complete:false});expect((await manager.getMemberSnapshot({},ref)).data).not.toHaveProperty('knownTotal');expect((await manager.listActiveExecutions({},ref)).complete).toBe(false);
 }finally{await service.close();}
});

it('uses an opaque public logical generation instead of exposing the relay session nonce',()=>{
 const p=new ProductionIntegration({authCode:'test'},{clientId:'test',readinessMode:'scoped'}),target={scope:{...testScope,authGeneration:'private-relay-session'},target:'m'};
 Object.assign(p,{targets:new Map([[testScope.runtimeId,target]]),controlReady:true,catalogFacts:new WeakMap([[target,{routes:true,agents:true,models:true}]]),messages:{}});
 const first=p.scopedProjection(target.scope,base,'agents');expect(first.generation).not.toContain('private-relay-session');expect(p.scopedProjection(target.scope,base,'models').generation).toBe(first.generation);
 const replacement={...target,scope:{...target.scope,authGeneration:'new-private-session'}};Object.assign(p,{targets:new Map([[testScope.runtimeId,replacement]])});expect(p.scopedProjection(replacement.scope,base,'agents').generation).not.toBe(first.generation);
});

it('group creation with explicit member models requires fresh models but model-less creation only needs Agents',async()=>{
 const p=new ProductionIntegration({authCode:'test'},{clientId:'test',readinessMode:'scoped'}),target={scope:testScope,target:'m',agents:[]};
 const rpc=vi.fn(async()=>({conversation:{id:'new'}}));Object.assign(p,{targets:new Map([[testScope.runtimeId,target]]),controlReady:true,catalogFacts:new WeakMap([[target,{routes:true,agents:true,models:false}]]),rpc});
 const request={key:'new',traceId:'t',scope:testScope,kind:'conversation.create' as const,params:{conversationId:'new',mode:'group',name:'group',members:[{agentId:'a',modelId:'explicit'}]}};
 expect(await p.command.execute(request)).toEqual({state:'failed',code:'SYNC_NOT_READY',failureEffect:'none'});expect(rpc).not.toHaveBeenCalled();
 expect(await p.command.execute({...request,params:{...request.params,members:[{agentId:'a'}]}})).toMatchObject({state:'succeeded'});expect(rpc).toHaveBeenCalledTimes(1);
});
