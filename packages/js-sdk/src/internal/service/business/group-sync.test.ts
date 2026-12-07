import {it,expect,vi} from 'vitest';
import {IDBFactory} from 'fake-indexeddb';
import {FixtureIntegration,testScope} from './test-fixture';
import {Service} from './service';
import {ProductionIntegration} from '../../integrate/gateway/production-integration';
import type {GroupSyncState} from '../../../model/business';

const state=(machine='machine-a',id='agv_a'):GroupSyncState=>({groupId:id,conversationId:'same-business-id',controllerUserId:machine,groupName:'test',membershipGeneration:1,state:'deferred',targetSeq:'0',receivedSeq:'0',appliedSeq:'0',hasUpdates:false});

it('internal service retains demand sync and replays state without waiting for global Ready',async()=>{
 const fixture=new FixtureIntegration();let disposed=false;const calls:string[]=[];
 const integration=Object.assign(fixture,{groupSync:{list:async(scope:typeof testScope)=>{expect(scope).toEqual(testScope);return[state()];},sync:async(scope:typeof testScope,id:string)=>{expect(scope).toEqual(testScope);calls.push(id);return{...state(),state:'ready' as const};},observe:(_scope:typeof testScope,fn:(v:GroupSyncState)=>void)=>{fn(state());return()=>{disposed=true;};}}});
 const service=new Service(integration,new IDBFactory());
 try{
  expect(await service.listGroupSyncStates({}, {runtimeId:testScope.runtimeId})).toHaveLength(1);
  const events:GroupSyncState[]=[];const subscription=await service.subscribeGroupSyncStates({}, {runtimeId:testScope.runtimeId},s=>events.push(s));
  expect(events[0].state).toBe('deferred');expect(await service.syncConversation({}, {runtimeId:testScope.runtimeId,conversationId:'same-business-id'})).toMatchObject({state:'ready'});
  expect(calls).toEqual(['same-business-id']);subscription.unsubscribe();expect(disposed).toBe(true);
 }finally{await service.close();}
});

it('production adapter resolves the same conversation ID only within the requested AG',async()=>{
 const integration=new ProductionIntegration({authCode:'local-only'},{clientId:'test'});
 const target={scope:testScope,target:'machine-a'};const states=[state(),state('machine-b','agv_b')];const calls:string[]=[];
 Object.assign(integration,{targets:new Map([[testScope.runtimeId,target]]),messages:{listDirectoryPage:async(query:{controllerUserId:string;conversationId:string})=>({groups:states.filter(s=>s.controllerUserId===query.controllerUserId&&s.conversationId===query.conversationId),hasMore:false,nextCursor:null}),listGroupSyncStates:()=>states,syncGroup:async(id:string)=>{calls.push(id);},getGroupSyncState:(id:string)=>({...states.find(s=>s.groupId===id)!,state:'ready'})}});
 expect((await integration.groupSync.list(testScope)).map(s=>s.groupId)).toEqual(['agv_a']);
 await integration.groupSync.sync(testScope,'same-business-id');expect(calls).toEqual(['agv_a']);
 states.push(state('machine-a','agv_duplicate'));
 await expect(integration.groupSync.sync(testScope,'same-business-id')).rejects.toMatchObject({code:'CONFLICT'});
});

it.each(['owner','foreign','unavailable','member','unsupported'] as const)('bounds exact scoped activation (%s)',async scenario=>{
 const integration=new ProductionIntegration({authCode:'local-only'},{clientId:'test',readinessMode:'scoped'});
 const target={scope:testScope,target:'machine-a'};
 const binding={...state(),status:'ready'};
 const resolve=vi.fn(async()=>{
  if(scenario==='member')throw Object.assign(Error('missing owner binding'),{code:'NOT_FOUND'});
  if(scenario==='unsupported')throw Object.assign(Error('unsupported operation: resolve_virtual_group_v1'),{code:'INTERNAL'});
  if(scenario==='unavailable')throw Object.assign(Error('busy'),{code:'OVERLOADED'});
  return scenario==='foreign'?{...binding,controllerUserId:'machine-b'}:binding;
 });
 const list=vi.fn(async()=>({groups:[binding],hasMore:false,nextCursor:null}));
 const syncGroup=vi.fn(async()=>{});
 Object.assign(integration,{targets:new Map([[testScope.runtimeId,target]]),messages:{resolveConversationGroup:resolve,listDirectoryPage:list,syncGroup,getGroupSyncState:()=>({...binding,state:'ready'})}});
 const result=integration.groupSync.sync(testScope,'same-business-id');
 if(scenario==='foreign'||scenario==='unavailable'){
  await expect(result).rejects.toMatchObject({code:scenario==='foreign'?'CONFLICT':'SYNC_NOT_READY'});
  expect(syncGroup).not.toHaveBeenCalled();
 }else{
  await expect(result).resolves.toMatchObject({groupId:'agv_a',state:'ready'});
  expect(syncGroup).toHaveBeenCalledExactlyOnceWith('agv_a');
 }
 expect(resolve).toHaveBeenCalledExactlyOnceWith('same-business-id','machine-a');
 expect(list).toHaveBeenCalledTimes(scenario==='member'||scenario==='unsupported'?1:0);
});

it('internal directory supports an unfiltered page without activating a Runtime',async()=>{
 const fixture=new FixtureIntegration();const calls:Array<{runtimeId:string|undefined;cursor?:string}>=[];
 const integration=Object.assign(fixture,{groupDirectory:{list:async(runtimeId:string|undefined,q:{cursor?:string})=>{calls.push({runtimeId,cursor:q.cursor});return{groups:[],hasMore:true,nextCursor:'page-2'};}}});
 const service=new Service(integration,new IDBFactory());
 try{
  expect(await service.listGroups({}, {limit:1})).toEqual({groups:[],hasMore:true,nextCursor:'page-2'});
  expect(calls).toEqual([{runtimeId:undefined,cursor:undefined}]);
  await expect(service.listGroups({}, {conversationId:'raw-ag-id'})).rejects.toMatchObject({code:'INVALID_ARGUMENT'});
  expect(calls).toHaveLength(1);
 }finally{await service.close();}
});

it('explicit group synchronization rejects another AG before downloading history',async()=>{
 const integration=new ProductionIntegration({authCode:'local-only'},{clientId:'test'}),target={scope:testScope,target:'machine-a'};
 let downloads=0;
 Object.assign(integration,{targets:new Map([[testScope.runtimeId,target]]),messages:{getDirectoryGroups:async()=>({groups:[{groupId:'agv_b',controllerUserId:'machine-b'}],unavailable:[]}),syncGroup:async()=>{downloads++;}}});
 await expect(integration.groupSync.syncGroup(testScope,'agv_b')).rejects.toMatchObject({code:'FORBIDDEN'});
 expect(downloads).toBe(0);
});
