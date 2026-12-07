import {it,expect,vi} from 'vitest';
import {IDBFactory} from 'fake-indexeddb';
import {FixtureIntegration,testScope} from './test-fixture';
import {Service} from './service';
import {ConversationManager} from '../../../manager/conversation-manager';
import {ProductionIntegration} from '../../integrate/gateway/production-integration';
import {Client} from '../../../client';
import type {StoreBatch} from './ports';

it.each(['read','subscribe','send'] as const)('activates an existing cold conversation through public %s without a sync prerequisite',async mode=>{
 const ref={runtimeId:'runtime',conversationId:'cold'};
 let activated=false;
 const fixture=new FixtureIntegration({execute:async request=>{expect(activated).toBe(true);return {state:'succeeded',result:{...ref,messageId:'reply',clientMessageId:'user',turnId:'turn'}};},query:async()=>({state:'unknown'})});
 const activate=vi.fn(async()=>{
  if(activated)return;
  activated=true;
  const conversation={...ref,name:'Cold history',mode:'single',revision:'1',executionState:'idle',availability:'available',archived:false,pinned:false,lastActivityAt:'1'};
  const message={...ref,messageId:'old',turnId:'turn',sender:{actor:{kind:'user',userId:'u'}},blocks:[{kind:'text',text:'Existing history'}],state:'completed',position:'1',createdAt:'1',revision:'1'};
  const batch:StoreBatch={scope:testScope,streamId:'stream',checkpoint:'1',predecessor:null,phase:{kind:'incremental'},changes:[{op:'upsert',row:{table:'conversations',key:'cold',version:'1',data:conversation}},{op:'upsert',row:{table:'messages',key:'old',version:'1',data:message}}]};
  await fixture.sink!.store(batch);fixture.sink!.status(testScope,{phase:'ready',coverage:'complete'});
 });
 const integration=Object.assign(fixture,{groupSync:{activate,sync:vi.fn(),list:async()=>[],observe:()=>()=>{}}});
 const service=new Service(integration,new IDBFactory(),crypto.randomUUID()),manager=new ConversationManager(service);
 try{
  expect('syncConversation' in manager).toBe(false);
  if(mode==='send')expect((await manager.sendMessage({}, {...ref,text:'Hello'})).messageId).toBe('reply');
  else if(mode==='read')expect((await manager.getConversation({},ref)).data?.name).toBe('Cold history');
  else {const onSnapshot=vi.fn();const sub=await manager.subscribeMessages({},ref,{onSnapshot,onError:()=>{}});expect(onSnapshot.mock.calls[0][0].data.items[0].messageId).toBe('old');sub.unsubscribe();}
  expect((await manager.listMessages({},ref)).items[0].messageId).toBe('old');
 }finally{await service.close();}
});

it('reuses the production binding for warm reads and keeps offline cache reads local',async()=>{
 const integration=new ProductionIntegration({authCode:'local-only'},{clientId:'test'});
 const target={scope:testScope,target:'machine'};let ready=false,online=true;
 const group={groupId:'agv_cold',conversationId:'cold',controllerUserId:'machine',groupName:'cold',status:'ready',membershipGeneration:1};
 const list=vi.fn(async()=>({groups:[group],hasMore:false,nextCursor:null})),sync=vi.fn(async()=>{ready=true;});
 Object.assign(integration,{targets:new Map([[testScope.runtimeId,target]]),messages:{linkState:()=>online?'ready':'degraded',listDirectoryPage:list,syncGroup:sync,getGroupSyncState:()=>({...group,state:ready?'ready':'deferred',hasUpdates:false})}});
 await integration.groupSync.activate(testScope,'cold');await integration.groupSync.activate(testScope,'cold');
 expect(list).toHaveBeenCalledTimes(1);expect(sync).toHaveBeenCalledTimes(1);
 online=false;await integration.groupSync.activate(testScope,'cold');expect(sync).toHaveBeenCalledTimes(1);
});

it('rejects the removed raw stream callback configuration',()=>{
 expect(()=>Client.create({authCode:'local-only'},{streaming:{enabled:true,onEvent:()=>{}}} as never)).toThrowError(expect.objectContaining({code:'INVALID_ARGUMENT'}));
});
