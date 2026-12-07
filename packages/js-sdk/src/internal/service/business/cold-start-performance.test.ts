import { afterEach, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { Service } from './service';
import { Database } from '../../storage/business-database';
import { Replica } from './replica';
import { emptyView } from './view';
import { NativeProjection } from './native-projection';
import { FixtureIntegration, fixtureRecipe, testScope } from './test-fixture';
import type { ReplicaRow } from './ports';
const services:Service[]=[];
afterEach(async()=>{for(const service of services.splice(0))await service.close();vi.restoreAllMocks();});
const message=(id:string,conversationId='c',version='1'):ReplicaRow=>({table:'messages',key:id,version,data:{runtimeId:'runtime',conversationId,messageId:id,position:'1',createdAt:'1',revision:version,blocks:[{kind:'text',text:id}],sender:{actor:{kind:'system'},displayName:'system'},state:'completed'}});
async function setup(){const integration=new FixtureIntegration();const decode=vi.fn(fixtureRecipe.decode);integration.recipe={decode};const service=new Service(integration,new IDBFactory(),crypto.randomUUID());services.push(service);await service.query({}, {runtimeId:'runtime',conversationId:'c'},v=>v.messages);return {service,decode};}
it('shares one decode for simultaneous selectors but gives callers independent results',async()=>{
 const {service,decode}=await setup();
 await service.replica.store({scope:testScope,streamId:'store',checkpoint:'1',predecessor:null,phase:{kind:'incremental'},changes:[{op:'upsert',row:message('one')}]});
 decode.mockClear();const read=vi.spyOn(service.replica.database,'readAccount');
 const values=await Promise.all(Array.from({length:6},()=>service.query({}, {runtimeId:'runtime',conversationId:'c'},v=>v.messages)));
 expect(read).toHaveBeenCalledTimes(1);expect(decode).toHaveBeenCalledTimes(1);
 values[0].data[0].blocks[0]={kind:'text',text:'caller mutation'};
 expect(values[1].data[0].blocks).toEqual([{kind:'text',text:'one'}]);
});
it('re-reads independent queries and sees another tab commit without a local notification',async()=>{
 const {service}=await setup(),db=service.replica.database;
 const first=await service.query({}, {runtimeId:'runtime',conversationId:'c'},v=>v.messages.length);expect(first.data).toBe(0);
 // 绕过Replica写入，模拟另一标签页在相同账户数据库中的独立提交。
 await db.apply({scope:testScope,streamId:'other-tab',checkpoint:'1',predecessor:null,phase:{kind:'incremental'},changes:[{op:'upsert',row:message('external')}]},()=>{});
 expect((await service.query({}, {runtimeId:'runtime',conversationId:'c'},v=>v.messages.map(m=>m.messageId))).data).toEqual(['external']);
});
it('notifies only the affected conversation while authorization changes still revoke every reader',async()=>{
 const {service}=await setup();const selectA=vi.fn(v=>v.messages.length),selectB=vi.fn(v=>v.messages.length),errorA=vi.fn();
 const a=await service.observe({}, {runtimeId:'runtime',conversationId:'a'},selectA,{onSnapshot:()=>{},onError:errorA});
 const b=await service.observe({}, {runtimeId:'runtime',conversationId:'b'},selectB,{onSnapshot:()=>{},onError:()=>{}});
 selectA.mockClear();selectB.mockClear();for(let i=0;i<10000;i++)service.replica.invalidate(testScope,['background-'+i]);service.replica.invalidate(testScope,['b']);
 await vi.waitFor(()=>expect(selectB).toHaveBeenCalledTimes(1));expect(selectA).not.toHaveBeenCalled();
 service.replica.revoke(testScope);await vi.waitFor(()=>expect(errorA).toHaveBeenCalled());
 expect(()=>service.replica.readPreview('runtime','a')).toThrow();a.unsubscribe();b.unsubscribe();
});
it('a runtime notification does not requery another runtime',async()=>{
 const {service}=await setup(),other={...testScope,runtimeId:'other'};service.replica.authorize([other]);
 const select=vi.fn(v=>v.messages.length),otherSelect=vi.fn(v=>v.messages.length);
 const a=await service.observe({}, {runtimeId:'runtime',conversationId:'a'},select,{onSnapshot:()=>{},onError:()=>{}});
 const b=await service.observe({}, {runtimeId:'other',conversationId:'a'},otherSelect,{onSnapshot:()=>{},onError:()=>{}});
 select.mockClear();otherSelect.mockClear();service.replica.invalidate(other);
 await vi.waitFor(()=>expect(otherSelect).toHaveBeenCalledTimes(1));expect(select).not.toHaveBeenCalled();a.unsubscribe();b.unsubscribe();
});
it('expires a shared preview even if no new packet or store version arrives',async()=>{
 let now=1000;vi.spyOn(Date,'now').mockImplementation(()=>now);
 const db=new Database(new IDBFactory(),crypto.randomUUID());
 const decode=vi.fn((rows:readonly ReplicaRow[])=>{const v=emptyView();v.messages=rows.map(row=>({...message(row.key).data} as any));return v;});
 const replica=new Replica(db,{decode});replica.authorize([testScope]);
 await replica.read('runtime','c');replica.preview(testScope,[{table:'native_outbox',key:'preview',version:'1',data:{Source:'hub',DataType:'hub_frame',RootConversationID:'c',Payload:'{}'}}]);
 expect(replica.readPreview('runtime','c',true)?.view.messages).toHaveLength(1);
 const calls=decode.mock.calls.length;expect(replica.readPreview('runtime','c',true)?.view.messages).toHaveLength(1);expect(decode).toHaveBeenCalledTimes(calls);
 now+=120001;expect(replica.readPreview('runtime','c',true)?.view.messages).toHaveLength(0);expect(decode).toHaveBeenCalledTimes(calls+1);
 replica.close();await db.close();
});
it('never shares a view across authorization generations',async()=>{
 const {service,decode}=await setup();await service.replica.read('runtime','c', 'all',true);const before=decode.mock.calls.length;
 service.replica.authorize([{...testScope,authGeneration:'next'}]);
 await expect(service.replica.read('runtime','c','all',true)).resolves.toHaveProperty('view');expect(decode.mock.calls.length).toBeGreaterThan(before);
 expect(()=>service.replica.invalidate(testScope,['c'])).toThrow();
});

it('invalidates the old and new Runtime when a user-owned Store entity moves devices',async()=>{
 const integration=new FixtureIntegration();integration.recipe=new NativeProjection();
 const service=new Service(integration,new IDBFactory(),crypto.randomUUID());services.push(service);
 await service.query({}, {runtimeId:'runtime',conversationId:'c'},v=>v.conversations);
 const other={...testScope,runtimeId:'other'};service.replica.authorize([other]);
 await service.query({}, {runtimeId:'other',conversationId:'c'},v=>v.conversations);
 const write=(scope:typeof testScope,name:string)=>service.replica.store({scope,streamId:'store',checkpoint:'1',predecessor:null,phase:{kind:'incremental'},changes:[{op:'upsert',row:{table:'native_outbox',key:'conversation:c',version:'1',data:{ID:1,Source:'store',DataType:'conversation',EntityKey:'c',RootConversationID:'c',Payload:JSON.stringify({op:'upsert',conversation_id:'c',conversation_role:'primary',name})}}}]});
 await write(testScope,'before-move');const oldSnapshots:string[][]=[],newSnapshots:string[][]=[];
 const a=await service.observe({}, {runtimeId:'runtime',conversationId:'c'},v=>v.conversations.map(c=>c.name),{onSnapshot:v=>oldSnapshots.push(v.data),onError:e=>{throw e;}});
 const b=await service.observe({}, {runtimeId:'other',conversationId:'c'},v=>v.conversations.map(c=>c.name),{onSnapshot:v=>newSnapshots.push(v.data),onError:e=>{throw e;}});
 expect(oldSnapshots).toEqual([['before-move']]);await write(other,'after-move');
 await vi.waitFor(()=>{expect(oldSnapshots.at(-1)).toEqual([]);expect(newSnapshots.at(-1)).toEqual(['after-move']);});
 expect(service.replica.readPreview('runtime','c')?.view.conversations??[]).toEqual([]);a.unsubscribe();b.unsubscribe();
});

it('notifies the previous conversation when another group evicts its last preview',async()=>{
 const integration=new FixtureIntegration();integration.recipe=new NativeProjection();
 const service=new Service(integration,new IDBFactory(),crypto.randomUUID());services.push(service);
 await service.query({}, {runtimeId:'runtime',conversationId:'c'},v=>v.messages.length);
 const preview=(id:number,root:string,type:string):ReplicaRow=>({table:'native_outbox',key:'hub:'+id,version:String(id),data:{Source:'hub',DataType:'hub_frame',RootConversationID:root,Payload:JSON.stringify({visibility:'public',conversation_id:root,presentation_conversation_id:root,run_id:'run',message_id:'reply',sequence:String(id),timestamp:'1',frame_type:type,body:{type,role:'assistant',delta:'preview'}})}});
 service.replica.preview(testScope,[preview(1,'c','TEXT_MESSAGE_START'),preview(2,'c','TEXT_MESSAGE_CONTENT')]);
 const seen:number[]=[];const subscription=await service.observe({}, {runtimeId:'runtime',conversationId:'c'},v=>v.messages.length,{onSnapshot:v=>seen.push(v.data),onError:e=>{throw e;}});
 expect(seen).toEqual([1]);service.replica.preview(testScope,Array.from({length:2048},(_,i)=>preview(i+3,'other','INTERNAL')));
 await vi.waitFor(()=>expect(seen.at(-1)).toBe(0));expect((await service.query({}, {runtimeId:'runtime',conversationId:'c'},v=>v.messages.length)).data).toBe(0);subscription.unsubscribe();
});
