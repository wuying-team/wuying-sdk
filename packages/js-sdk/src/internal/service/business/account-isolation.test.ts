import { it, expect, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { Database } from '../../storage/business-database';
import { mergeSources } from './account-view';
import { type Scope, type ReplicaRow } from './ports';
import { Service } from './service';
import { AgentManager } from '../../../manager/agent-manager';
import { ConversationManager } from '../../../manager/conversation-manager';
import { Replica } from './replica';
import { NativeProjection } from './native-projection';
import { emptyView } from './view';
import { FixtureIntegration, testScope } from './test-fixture';
const row=(name:string,version='1'):ReplicaRow=>({table:'conversations',key:'same',version,data:{runtimeId:'runtime',conversationId:'same',name,mode:'group',archived:false,pinned:false,lastActivityAt:'1',updated_at:'1'}});
const put=(db:Database,scope:Scope,r:ReplicaRow,stream='store')=>db.apply({scope,streamId:stream,checkpoint:r.version,predecessor:null,phase:{kind:'incremental'},changes:[{op:'upsert',row:r}]},()=>{});
it('keeps a newer installation business row in preview when an older source archive is deleted',async()=>{
 const db=new Database(new IDBFactory()),other={...testScope,installationId:'new'};
 const exportRow=(name:string):ReplicaRow=>({table:'native_outbox',key:'conversation:c',version:'1',data:{Source:'store',DataType:'conversation',RootConversationID:'c',Payload:JSON.stringify({conversation_id:'c',name})}});
 await put(db,testScope,exportRow('old'));await put(db,other,exportRow('new'));
 let previewRows:readonly ReplicaRow[]=[];
 const replica=new Replica(db,{decode(rows){previewRows=rows;return emptyView();}});
 replica.authorize([testScope]);await replica.read('runtime','c');
 await replica.store({scope:testScope,streamId:'store',checkpoint:'2',predecessor:'1',phase:{kind:'incremental'},changes:[{op:'delete',table:'native_outbox',key:'conversation:c',version:'2'}]});
 expect(replica.readPreview('runtime','c')).toBeDefined();
 const persisted=mergeSources(await db.readAccount(testScope,'runtime','c'));
 expect(persisted).toHaveLength(1);expect(JSON.parse(String(persisted[0].data.Payload)).name).toBe('new');
 expect(previewRows.map(r=>({...r,deleted:!!r.deleted}))).toEqual(persisted.map(r=>({...r,deleted:!!r.deleted})));
 replica.close();await db.close();
});
it('replaces cached Store rows by committed business identity when archive keys differ',async()=>{
 const db=new Database(new IDBFactory());
 const exportRow=(key:string,name:string,version:string):ReplicaRow=>({table:'native_outbox',key,version,data:{Source:'store',DataType:'conversation',RootConversationID:'c',Payload:JSON.stringify({conversation_id:'c',name})}});
 await put(db,testScope,exportRow('archive:old','old','1'));
 let previewRows:readonly ReplicaRow[]=[];
 const replica=new Replica(db,{decode(rows){previewRows=rows;return emptyView();}});
 replica.authorize([testScope]);await replica.read('runtime','c');
 await replica.store({scope:testScope,streamId:'store',checkpoint:'2',predecessor:'1',phase:{kind:'incremental'},changes:[{op:'upsert',row:exportRow('archive:new','new','2')}]});
 expect(replica.readPreview('runtime','c')).toBeDefined();
 const persisted=mergeSources(await db.readAccount(testScope,'runtime','c'));
 expect(persisted).toHaveLength(1);expect(persisted[0].key).toBe('archive:new');
 expect(previewRows.map(r=>({...r,deleted:!!r.deleted}))).toEqual(persisted.map(r=>({...r,deleted:!!r.deleted})));
 replica.close();await db.close();
});
it('projects a committed Store tombstone identically from preview and IndexedDB',async()=>{
 const db=new Database(new IDBFactory());
 const exportRow=(op:string,version:string):ReplicaRow=>({table:'native_outbox',key:'conversation:c',version,data:{Source:'store',DataType:'conversation',RootConversationID:'c',Payload:JSON.stringify({conversation_id:'c',op})}});
 await put(db,testScope,exportRow('upsert','1'));
 let previewRows:readonly ReplicaRow[]=[];
 const replica=new Replica(db,{decode(rows){previewRows=rows;return emptyView();}});
 replica.authorize([testScope]);await replica.read('runtime','c');
 await replica.store({scope:testScope,streamId:'store',checkpoint:'2',predecessor:'1',phase:{kind:'incremental'},changes:[{op:'upsert',row:exportRow('delete','2')}]});
 expect(replica.readPreview('runtime','c')).toBeDefined();
 const persisted=mergeSources(await db.readAccount(testScope,'runtime','c')).filter(r=>!r.deleted);
 expect(persisted).toHaveLength(1);expect(JSON.parse(String(persisted[0].data.Payload)).op).toBe('delete');expect(previewRows).toEqual(persisted);
 replica.close();await db.close();
});
it('reads account sources across installations and devices, but never another tenant/user; checkpoints remain independent',async()=>{
 const db=new Database(new IDBFactory());const other={...testScope,installationId:'new'},device={...testScope,runtimeId:'device'};
 await put(db,testScope,row('old','99'));await put(db,other,row('new','1'));await put(db,device,row('device'));
 await put(db,{...testScope,userId:'other'},row('private'));await put(db,{...testScope,tenantId:'other'},row('private tenant'));
 const sources=await db.readAccount(testScope);expect(sources).toHaveLength(3);
 expect(mergeSources(sources.filter(s=>s.scope.runtimeId==='runtime'))[0].data.name).toBe('new');
 expect(await db.checkpoint(testScope,'store')).toBe('99');expect(await db.checkpoint(other,'store')).toBe('1');
 expect(await db.readAccount(testScope,'device')).toHaveLength(1);await db.close();
});
it('reads one conversation through user-scoped indexes without loading unrelated archived frames',async()=>{
 const db=new Database(new IDBFactory());
 const rows:ReplicaRow[]=[
  {...row('selected'),key:'selected',data:{...row('selected').data,conversationId:'selected'}},
  {...row('other'),key:'other',data:{...row('other').data,conversationId:'other'}},
  {table:'native_outbox',key:'hub:selected',version:'1',data:{Source:'hub',DataType:'hub_frame',RootConversationID:'selected',Payload:'{}'}},
  {table:'native_outbox',key:'hub:other',version:'1',data:{Source:'hub',DataType:'hub_frame',RootConversationID:'other',Payload:'{}'}},
 ];
 await db.apply({scope:testScope,streamId:'indexed',checkpoint:'1',predecessor:null,phase:{kind:'incremental'},changes:rows.map(row=>({op:'upsert',row}))},()=>{});
 const selected=(await db.readAccount(testScope,'runtime','selected')).flatMap(source=>source.rows);
 expect(selected.map(row=>row.key).sort()).toEqual(['hub:selected','selected']);
 expect((await db.readAccount(testScope,'runtime')).flatMap(source=>source.rows)).toHaveLength(4);
 await db.close();
});
it('returns a committed snapshot while a stream keeps changing the replica',async()=>{
 const integration=new FixtureIntegration(), service=new Service(integration,new IDBFactory());
 await service.query({}, {runtimeId:testScope.runtimeId}, view=>view.conversations.length);
 const database=service.replica.database;
 const original=database.readAccount.bind(database);
 let writes=0;
 vi.spyOn(database,'readAccount').mockImplementation(async (...args)=>{
  service.replica.status(testScope,{phase:++writes%2?'ready':'stale',coverage:'partial'});
  return original(...args);
 });
 const snapshot=await service.query({}, {runtimeId:testScope.runtimeId}, view=>view.conversations.length);
 expect(snapshot.data).toBe(0);
 expect(writes).toBe(1);
 await service.close();
});
it('uses business timestamps or latest arrival without comparing source-local revisions',()=>{
 const sources=[{scope:testScope,generation:'a',commit:'1',rows:[row('old','99')]},{scope:{...testScope,installationId:'new'},generation:'b',commit:'1',rows:[row('new','1')]}];
 expect(mergeSources(sources)[0].data.name).toBe('new');
 sources[1].rows[0].data.updated_at='2';expect(mergeSources(sources)[0].data.name).toBe('new');
});
it('account list/search keeps identical IDs from two devices distinct and updates subscriptions',async()=>{
 const integration=new FixtureIntegration(), service=new Service(integration,new IDBFactory()), manager=new ConversationManager(service);
 await manager.listConversations({},{});
 await put(service.replica.database,testScope,row('alpha'));
 const other={...testScope,runtimeId:'device'};service.replica.authorize([other]);await put(service.replica.database,other,{...row('beta'),data:{...row('beta').data,runtimeId:'device'}});
 expect((await manager.listConversations({},{})).items).toHaveLength(2);
 expect((await manager.listConversations({},{search:'BETA'})).items[0].runtimeId).toBe('device');
 expect((await manager.listConversations({},{runtimeId:'device'})).items).toHaveLength(1);
 const counts:number[]=[];const sub=await manager.subscribeConversations({}, {},{onSnapshot:s=>counts.push(s.data.items.length),onError:e=>{throw e}});
 await integration.sink!.store({scope:testScope,streamId:'new',checkpoint:'1',predecessor:null,phase:{kind:'incremental'},changes:[{op:'upsert',row:{...row('gamma'),key:'another',data:{...row('gamma').data,conversationId:'another'}}}]});
 await vi.waitFor(()=>expect(counts).toEqual([2,3]));sub.unsubscribe();await service.close();
});
it('materializes one user-owned business row across installations while retaining each checkpoint',async()=>{
 const db=new Database(new IDBFactory()),other={...testScope,installationId:'new'};
 const exportRow=(name:string,version:string):ReplicaRow=>({table:'native_outbox',key:'conversation:c',version,data:{Source:'store',DataType:'conversation',Payload:JSON.stringify({conversation_id:'c',name})}});
 await put(db,testScope,exportRow('old','99'));
 await put(db,other,exportRow('new','1'));
 expect(await db.readTable(testScope,'conversations')).toHaveLength(1);
 expect((await db.readTable(testScope,'conversations'))[0].name).toBe('new');
 expect(mergeSources(await db.readAccount(testScope,'runtime'))).toHaveLength(1);
 expect(await db.checkpoint(testScope,'store')).toBe('99');
 expect(await db.checkpoint(other,'store')).toBe('1');
 expect(await db.readTable({...testScope,userId:'other'},'conversations')).toHaveLength(0);
 await db.close();
});

it.each(['conversation_message','conversation'])('keeps %s deletion facts suppressing Hub in committed preview and persisted queries',async(type)=>{
 const db=new Database(new IDBFactory());
 const frame=(id:number,event:string,body:object):ReplicaRow=>({table:'native_outbox',key:'hub:'+id,version:String(id),data:{ID:id,Source:'hub',DataType:'hub_frame',EntityKey:String(id),RootConversationID:'c',Payload:JSON.stringify({frame_type:event,body:{type:event,messageId:'m',...body},sequence:id,timestamp:id,conversation_id:'c',run_id:'run',message_id:'m',agent_id:'agent',visibility:'public'})}});
 await put(db,testScope,frame(1,'TEXT_MESSAGE_START',{role:'assistant'}));
 await db.apply({scope:testScope,streamId:'store',checkpoint:'2',predecessor:'1',phase:{kind:'incremental'},changes:[{op:'upsert',row:frame(2,'TEXT_MESSAGE_CONTENT',{delta:'deleted text'})}]},()=>{});
 const replica=new Replica(db,new NativeProjection());replica.authorize([testScope]);
 expect((await replica.read('runtime','c')).view.messages).toHaveLength(1);
 const tombstone:ReplicaRow={table:'native_outbox',key:'store:delete',version:'3',data:{Source:'store',DataType:type,RootConversationID:'c',Payload:JSON.stringify({op:'delete',conversation_id:'c',id:'product',source_conversation_id:'c',turn_id:'run',start_item_id:'c:msg_m',end_item_id:'c:msg_m'})}};
 await replica.store({scope:testScope,streamId:'store',checkpoint:'3',predecessor:'2',phase:{kind:'incremental'},changes:[{op:'upsert',row:tombstone}]});
 expect(replica.readPreview('runtime','c')?.view.messages).toEqual([]);
 expect((await replica.read('runtime','c')).view.messages).toEqual([]);
 replica.close();await db.close();
});

it('coalesces only concurrent same-scope reads and releases failures without caching settled snapshots',async()=>{
 const db=new Database(new IDBFactory()),replica=new Replica(db,{decode:()=>emptyView()});replica.authorize([testScope]);
 let release!:(value:any)=>void;
 const read=vi.spyOn(db,'readAccount').mockImplementation(()=>new Promise(resolve=>{release=resolve}));
 const first=replica.read('runtime','c'),second=replica.read('runtime','c');
 expect(read).toHaveBeenCalledTimes(1);release([]);await Promise.all([first,second]);
 const later=replica.read('runtime','c');expect(read).toHaveBeenCalledTimes(2);release([]);await later;
 read.mockRejectedValueOnce(new Error('read failed'));
 await expect(replica.read('runtime','c')).rejects.toThrow('read failed');
 read.mockResolvedValue([]);await replica.read('runtime','c');expect(read).toHaveBeenCalledTimes(4);
 replica.close();await db.close();
});
it('does not coalesce different conversations, post-commit reads, or reauthorized identities',async()=>{
 const db=new Database(new IDBFactory()),replica=new Replica(db,{decode:()=>emptyView()});replica.authorize([testScope]);
 const releases:Array<(value:any)=>void>=[];
 const read=vi.spyOn(db,'readAccount').mockImplementation(()=>new Promise(resolve=>releases.push(resolve)));
 const old=replica.read('runtime','c');const oldResult=expect(old).rejects.toMatchObject({code:'FORBIDDEN'});
 const other=replica.read('runtime','other');const otherResult=expect(other).rejects.toMatchObject({code:'FORBIDDEN'});
 await replica.store({scope:testScope,streamId:'s',checkpoint:'1',predecessor:null,phase:{kind:'incremental'},changes:[]});
 const afterCommit=replica.read('runtime','c');const commitResult=expect(afterCommit).rejects.toMatchObject({code:'FORBIDDEN'});
 replica.authorize([{...testScope,authGeneration:'new'}]);
 const current=replica.read('runtime','c');expect(read).toHaveBeenCalledTimes(4);
 releases.forEach(resolve=>resolve([]));await Promise.all([oldResult,otherResult,commitResult,current]);
 replica.close();await db.close();
});

it('publishes a committed conversation update while a redundant database reread is blocked',async()=>{
 const integration=new FixtureIntegration(),service=new Service(integration,new IDBFactory());
 await service.query({}, {runtimeId:'runtime'},v=>v.conversations);
 await integration.sink!.store({scope:testScope,streamId:'s',checkpoint:'1',predecessor:null,phase:{kind:'incremental'},changes:[{op:'upsert',row:{...row('before'),data:{...row('before').data,conversationId:'c'}}}]});
 const snapshots:string[]=[];
 const sub=await service.observe({}, {runtimeId:'runtime',conversationId:'c'},v=>v.conversations[0]?.name,{onSnapshot:s=>snapshots.push(s.data),onError:e=>{throw e}});
 const db=service.replica.database,read=db.readAccount.bind(db);let release!:()=>void;
 const held=new Promise<void>(resolve=>{release=resolve});
 const blocked=vi.spyOn(db,'readAccount').mockImplementationOnce(async(...args)=>{await held;return read(...args)});
 service.replica.bus.emit();await vi.waitFor(()=>expect(blocked).toHaveBeenCalled());
 await integration.sink!.store({scope:testScope,streamId:'s',checkpoint:'2',predecessor:'1',phase:{kind:'incremental'},changes:[{op:'upsert',row:{...row('committed','2'),data:{...row('committed','2').data,conversationId:'c'}}}]});
 await vi.waitFor(()=>expect(snapshots.at(-1)).toBe('committed'));
 expect(await db.checkpoint(testScope,'s')).toBe('2');
 sub.unsubscribe();release();await service.close();
});

it('keeps runtime sidebar and agent/model directory results while excluding execution history from summary reads',async()=>{
 const integration=new FixtureIntegration();integration.recipe=new NativeProjection();
 const service=new Service(integration,new IDBFactory()),manager=new ConversationManager(service),agents=new AgentManager(service);
 await service.query({}, {runtimeId:'runtime'},v=>v.conversations);
 const wire=(key:string,type:string,p:object):ReplicaRow=>({table:'native_outbox',key,version:'1',data:{Source:'store',DataType:type,RootConversationID:'c',Payload:JSON.stringify({op:'upsert',...p})}});
 const rows:ReplicaRow[]=[
  wire('conversation','conversation',{conversation_id:'c',conversation_role:'primary',agent_id:'agent',name:'test',status:'idle'}),
  wire('member','conversation_member',{member_id:'member',conversation_id:'c',root_conversation_id:'c',agent_identity_id:'agent',role:'primary_receiver'}),
  wire('message','conversation_message',{id:'message',conversation_id:'c',member_id:'member',message_sequence:'1',created_at:'1',revision:'1',execution_status:'completed',summary_output_json:{text:'history'}}),
  {table:'agent_catalog',key:'runtime',version:'1',data:{agents:[{id:'agent',name:'Agent',enabled:true,available:true,type:'acp',routing:{role:'primary'}}]}},
  {table:'runtime_model_catalog',key:'runtime',version:'1',data:{models:[{agentId:'agent',modelId:'model',enabled:true}]}},
 ];
 await service.replica.store({scope:testScope,streamId:'s',checkpoint:'1',predecessor:null,phase:{kind:'incremental'},changes:rows.map(row=>({op:'upsert',row}))});
 const full=await service.replica.read('runtime'),decode=vi.spyOn(integration.recipe,'decode');
 expect((await manager.listConversations({}, {runtimeId:'runtime'})).items).toEqual(full.view.conversations);
 expect((await agents.listAgents({}, {runtimeId:'runtime'})).items).toEqual(full.view.agents);
 expect((await agents.listAgentModels({}, {runtimeId:'runtime',agentId:'agent'})).items).toEqual(full.view.models);
 expect(decode.mock.calls.every(([rows])=>rows.every(r=>r.data.DataType!=='conversation_message'))).toBe(true);
 expect(full.view.messages).toHaveLength(1);
 const seen:string[]=[];
 const sub=await manager.subscribeConversations({}, {runtimeId:'runtime'}, {onSnapshot:s=>seen.push(s.data.items[0].name),onError:e=>{throw e}});
 await service.replica.store({scope:testScope,streamId:'s',checkpoint:'2',predecessor:'1',phase:{kind:'incremental'},changes:[{op:'upsert',row:{...rows[0],version:'2',data:{...rows[0].data,Payload:JSON.stringify({op:'upsert',conversation_id:'c',conversation_role:'primary',name:'updated'})}}}]});
 await vi.waitFor(()=>expect(seen.at(-1)).toBe('updated'));
 sub.unsubscribe();await service.close();
});
