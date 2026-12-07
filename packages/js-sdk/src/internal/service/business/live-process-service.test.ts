import {IDBFactory} from 'fake-indexeddb';
import {afterEach,expect,it,vi} from 'vitest';
import {Service} from './service';
import {ConversationManager} from '../../../manager/conversation-manager';
import {FixtureIntegration,testScope} from './test-fixture';
import type {LiveProcessSnapshot} from '../../../model/business';
import {ProductionIntegration} from '../../integrate/gateway/production-integration';
import type {LiveProcessProjection,LiveProcessRegistry} from './live-process';
const services:Service[]=[];
afterEach(async()=>{try{for(const service of services.splice(0))await service.close();}finally{vi.useRealTimers();vi.restoreAllMocks();}});
async function finishProcessSeed(service:Service){
 const internals=service as unknown as {liveProcesses:LiveProcessRegistry;processSeeds:WeakMap<LiveProcessProjection,Promise<void>>};
 const process=internals.liveProcesses.get(testScope,ref);expect(process).toBeDefined();
 const seed=internals.processSeeds.get(process!);expect(seed).toBeDefined();await seed;
}
const ref={runtimeId:'runtime',conversationId:'root'};
const hub=(n:number,type:string,body:Record<string,unknown>={})=>({table:'native_outbox',key:'hub:'+n,version:String(n),data:{ID:n,Source:'hub',DataType:'hub_frame',EntityKey:'h'+n,RootConversationID:'root',Payload:JSON.stringify({visibility:'public',presentation_conversation_id:'root',conversation_id:'child',run_id:'run',message_id:'thought',sequence:String(n),frame_type:type,body:{type,...body}})}});
it('hands the exact source-prefixed final answer from a real presentation read to the observer',async()=>{
 const integration=new FixtureIntegration();
 const message={...ref,messageId:'message',turnId:'run',sender:{actor:{kind:'agent',runtimeId:'runtime',agentId:'a'}},blocks:[{kind:'text',text:'answer'}],state:'completed',position:'1',createdAt:'1',revision:'1'};
 Object.assign(integration,{read:async()=>({message,authoritative:true,detail:{messageId:'message',conversationId:'child',turnId:'run',items:[{id:'child:msg_answer',conversationId:'child',turnId:'run',visibility:'customer_visible',kind:'assistant_message',status:'completed',position:'1',data:{text:'answer'}}]}})});
 const service=new Service(integration,new IDBFactory());services.push(service);const seen:LiveProcessSnapshot[]=[];
 await service.subscribeLiveProcess({},ref,{onSnapshot:s=>seen.push(s.data),onError:()=>{}});
 const text=(n:number,type:string,body:Record<string,unknown>)=>{const row=hub(n,type,body),f=JSON.parse(row.data.Payload);f.message_id='answer';row.data.Payload=JSON.stringify(f);return row;};
 integration.sink!.process!(testScope,{conversationId:'root',source:'stream',rows:[text(1,'TEXT_MESSAGE_START',{role:'assistant'}),text(2,'TEXT_MESSAGE_CONTENT',{delta:'answer'})]});
 await vi.waitFor(()=>expect(seen.at(-1)?.items).toHaveLength(1));
 await service.remoteRead({},ref,'presentation',{conversationId:'root',messageId:'message'},v=>v);
 await vi.waitFor(()=>expect(seen.at(-1)?.items).toHaveLength(0));
 integration.sink!.process!(testScope,{conversationId:'root',source:'stream',rows:[text(3,'TEXT_MESSAGE_END',{content:'answer'})]});
 await new Promise(r=>setTimeout(r,70));expect(seen.at(-1)?.items).toHaveLength(0);
});
it('automatically refreshes terminal detail when its live text arrives after the cached message',async()=>{
 const integration=new FixtureIntegration();
 const message={...ref,messageId:'message',turnId:'run',sender:{actor:{kind:'agent',runtimeId:'runtime',agentId:'a'}},blocks:[{kind:'text',text:'answer'}],state:'completed',position:'1',createdAt:'1',revision:'1'};
 const read=vi.fn(async()=>({message,authoritative:true,detail:{messageId:'message',conversationId:'child',turnId:'run',items:[{id:'child:msg_answer',conversationId:'child',turnId:'run',visibility:'customer_visible',kind:'assistant_message',status:'completed',position:'1',data:{text:'answer'}}]}}));Object.assign(integration,{read});
 const service=new Service(integration,new IDBFactory());services.push(service);const seen:LiveProcessSnapshot[]=[];
 await service.subscribeLiveProcess({},ref,{onSnapshot:s=>seen.push(s.data),onError:()=>{}});
 await integration.sink!.store({scope:testScope,streamId:'message',checkpoint:'1',predecessor:null,phase:{kind:'incremental'},changes:[{op:'upsert',row:{table:'messages',key:'message',version:'1',data:message}},{op:'upsert',row:{table:'turns',key:'run',version:'1',data:{...ref,turnId:'run',messageIds:['message'],state:'completed',revision:'1'}}}]});
 const text=(n:number,type:string,body:Record<string,unknown>)=>{const row=hub(n,type,body),f=JSON.parse(row.data.Payload);f.message_id='answer';row.data.Payload=JSON.stringify(f);return row;};
 integration.sink!.process!(testScope,{conversationId:'root',source:'stream',rows:[text(1,'TEXT_MESSAGE_START',{role:'assistant'}),text(2,'TEXT_MESSAGE_CONTENT',{delta:'answer'})]});
 await vi.waitFor(()=>expect(read).toHaveBeenCalled(),{timeout:8000});
 await vi.waitFor(()=>expect(seen.at(-1)?.items).toHaveLength(0),{timeout:8000});
},12000);
it('exposes process through the public manager before any sealed MessagePresentation',async()=>{
 const integration=new FixtureIntegration(),service=new Service(integration,new IDBFactory());services.push(service);
 const manager=new ConversationManager(service),seen:LiveProcessSnapshot[]=[];
 const sub=await manager.subscribeLiveProcess({},ref,{onSnapshot:s=>seen.push(s.data),onError:()=>{}});
 integration.sink!.process!(testScope,{conversationId:'root',source:'stream',rows:[hub(1,'REASONING_MESSAGE_START'),hub(2,'REASONING_MESSAGE_CONTENT',{delta:'live thought'})]});
 await vi.waitFor(()=>expect(seen.at(-1)?.items).toMatchObject([{kind:'reasoning',payload:{text:'live thought'}}]));
 expect(seen.at(-1)?.items[0].messageId).toBeUndefined();
 sub.unsubscribe();const before=seen.length;
 integration.sink!.process!(testScope,{conversationId:'root',source:'stream',rows:[hub(3,'REASONING_MESSAGE_CONTENT',{delta:'late'})]});
 await new Promise(r=>setTimeout(r,70));expect(seen).toHaveLength(before);
});
it('clears an observed root synchronously on authorization revocation',async()=>{
 const integration=new FixtureIntegration(),service=new Service(integration,new IDBFactory());services.push(service);
 const seen:LiveProcessSnapshot[]=[];await service.subscribeLiveProcess({},ref,{onSnapshot:s=>seen.push(s.data),onError:()=>{}});
 integration.sink!.process!(testScope,{conversationId:'root',source:'stream',rows:[hub(1,'REASONING_MESSAGE_CONTENT',{delta:'visible'})]});
 await vi.waitFor(()=>expect(seen.at(-1)?.items.length).toBe(1));integration.sink!.revoke(testScope);
 expect(seen.at(-1)?.items).toEqual([]);expect(seen.at(-1)?.coverage.reasonCode).toBe('CONTENT_UNAVAILABLE');
});
it('does not seed cached public frames without current visible-group admission',async()=>{
 class Integration extends FixtureIntegration {processAccess=async()=>undefined;}
 const integration=new Integration(),service=new Service(integration,new IDBFactory());services.push(service);
 await service.query({},ref,()=>undefined);
 await integration.sink!.store({scope:testScope,streamId:'hub',checkpoint:'1',predecessor:null,phase:{kind:'incremental'},changes:[{op:'upsert',row:hub(1,'REASONING_MESSAGE_CONTENT',{delta:'cached'})}]});
 const seen:LiveProcessSnapshot[]=[];await service.subscribeLiveProcess({},ref,{onSnapshot:s=>seen.push(s.data),onError:()=>{}});
 await vi.waitFor(()=>expect(seen.at(-1)?.coverage.reasonCode).toBe('ACCESS_UNCONFIRMED'));expect(seen.at(-1)?.items).toEqual([]);
});
it('routes tool packets without a message ID only after exact current group/controller checks',()=>{
 const integration=new ProductionIntegration({loginToken:'test',sessionId:'s',endUserId:'u'},{clientId:'client'}),process=vi.fn();
 const group={groupId:'group',conversationId:'root',controllerUserId:'controller',state:'ready',membershipGeneration:3};
 const client={getGroupSyncState:()=>group};const target={scope:testScope,target:'controller'};
 Object.assign(integration,{messages:client,targets:new Map([['runtime',target]]),sink:{process}});
 const row=hub(1,'TOOL_CALL_START',{toolCallId:'call',toolCallName:'shell'}).data;
 const payload=JSON.parse(row.Payload);delete payload.message_id;row.Payload=JSON.stringify(payload);
 const packet={groupId:'group',senderUserId:'controller',streamId:'stream',seq:'1',phase:'start',data:{type:'gateway.outbox.agmessage.v1',machineId:'controller',rootConversationId:'root',row}};
 const accept=(integration as any).previewProcessStream.bind(integration);
 accept(client,{type:'packet',packet});expect(process).toHaveBeenCalledWith(testScope,expect.objectContaining({conversationId:'root',membershipGeneration:3,rows:[expect.objectContaining({data:row})]}));
 process.mockClear();accept(client,{type:'packet',packet:{...packet,senderUserId:'foreign'}});group.state='revoked';accept(client,{type:'packet',packet});expect(process).not.toHaveBeenCalled();
});
it('ignores rejected stale Store facts and uncommitted snapshot facts, then applies cutover redaction',async()=>{
 const integration=new FixtureIntegration(),service=new Service(integration,new IDBFactory());services.push(service);const seen:LiveProcessSnapshot[]=[];
 await service.subscribeLiveProcess({},ref,{onSnapshot:s=>seen.push(s.data),onError:()=>{}});
 const anchor=(version:string,redacted=false)=>({table:'native_outbox',key:'anchor',version,data:{Source:'store',DataType:'conversation_message',Payload:JSON.stringify({id:'m',conversation_id:'root',source_conversation_id:'child',turn_id:'run',revision:version,summary_output_json:{contentRedacted:redacted}})}});
 const put=(checkpoint:string,predecessor:string|null,row:ReturnType<typeof anchor>)=>integration.sink!.store({scope:testScope,streamId:'s',checkpoint,predecessor,phase:{kind:'incremental'},changes:[{op:'upsert',row}]});
 await put('1',null,anchor('2'));integration.sink!.process!(testScope,{conversationId:'root',source:'stream',rows:[hub(1,'REASONING_MESSAGE_CONTENT',{delta:'visible'})]});await vi.waitFor(()=>expect(seen.at(-1)?.items.length).toBe(1));
 await put('2','1',anchor('1',true));await new Promise(r=>setTimeout(r,70));expect(seen.at(-1)?.items).toHaveLength(1);
 await integration.sink!.store({scope:testScope,streamId:'snap',checkpoint:'a',predecessor:null,phase:{kind:'snapshot',id:'snapshot',stage:'begin'},changes:[{op:'upsert',row:anchor('3',true)}]});await new Promise(r=>setTimeout(r,70));expect(seen.at(-1)?.items).toHaveLength(1);
 await integration.sink!.store({scope:testScope,streamId:'snap',checkpoint:'b',predecessor:'a',phase:{kind:'snapshot',id:'snapshot',stage:'end',cutoverCheckpoint:null},changes:[]});expect(seen.at(-1)?.items).toEqual([]);
});
it('assembles actual hashed chunk envelopes for a large live tool result under current membership',async()=>{
 const {sha256Hex}=await import('../../integrate/agentim/message/canonical');
 const integration=new ProductionIntegration({loginToken:'test',sessionId:'s',endUserId:'u'},{clientId:'client'}),events:any[]=[];
 const group={groupId:'group',conversationId:'root',controllerUserId:'controller',state:'ready',membershipGeneration:3},client={getGroupSyncState:()=>group};
 Object.assign(integration,{messages:client,targets:new Map([['runtime',{scope:testScope,target:'controller'}]]),sink:{process:(_s:unknown,p:unknown)=>events.push(p)}});
 const row=hub(1,'TOOL_CALL_RESULT',{toolCallId:'call',content:'x'.repeat(50000)}).data;
 const envelope={type:'gateway.outbox.agmessage.v1',machineId:'controller',rootConversationId:'root',row};
 const bytes=new TextEncoder().encode(JSON.stringify(envelope)),count=Math.ceil(bytes.length/16000),hash=sha256Hex(bytes);
 const accept=(integration as any).previewProcessStream.bind(integration);
 for(let index=0;index<count;index++){
  const part=bytes.slice(index*16000,(index+1)*16000),data={type:'gateway.outbox.agmessage.v1.chunk',machineId:'controller',rootConversationId:'root',source:'hub',outboxId:'1',sha256:hash,index,count,encoding:'base64',data:btoa(String.fromCharCode(...part))};
  accept(client,{type:'packet',packet:{groupId:'group',senderUserId:'controller',streamId:'large',seq:String(index+1),phase:index===count-1?'end':'start',data}});
 }
 expect(events.flatMap(e=>e.rows)).toHaveLength(1);expect(events.at(-1).rows[0].data).toEqual(row);
 const service=new Service(new FixtureIntegration(),new IDBFactory());services.push(service);const seen:LiveProcessSnapshot[]=[];await service.subscribeLiveProcess({},ref,{onSnapshot:s=>seen.push(s.data),onError:()=>{}});
 for(const event of events)(service as any).liveProcesses.consume(testScope,event);
 await vi.waitFor(()=>expect(seen.at(-1)?.items[0]).toMatchObject({state:'completed',payload:{output:'x'.repeat(50000)}}));
 expect((integration as any).processChunks.size).toBe(0);
});
it('fences an old membership lifecycle before it can gap a new live stream',()=>{
 const integration=new ProductionIntegration({loginToken:'test',sessionId:'s',endUserId:'u'},{clientId:'client'}),process=vi.fn();
 const group={groupId:'group',conversationId:'root',controllerUserId:'controller',state:'ready',membershipGeneration:1},client={getGroupSyncState:()=>group};Object.assign(integration,{messages:client,targets:new Map([['runtime',{scope:testScope,target:'controller'}]]),sink:{process}});
 const accept=(integration as any).previewProcessStream.bind(integration),packet=(streamId:string,n:number)=>({type:'packet',packet:{groupId:'group',senderUserId:'controller',streamId,seq:'1',phase:'start',data:{type:'gateway.outbox.agmessage.v1',machineId:'controller',rootConversationId:'root',row:hub(n,'TOOL_CALL_START',{toolCallId:streamId}).data}}});
 accept(client,packet('old',1));group.membershipGeneration=2;accept(client,packet('new',2));process.mockClear();accept(client,{type:'lifecycle',streamId:'old',status:'expired'});expect(process).not.toHaveBeenCalled();
});
it('holds real detail permits across caller timeout and rejects an old authorization before queued dispatch',async()=>{
 const integration=new FixtureIntegration(),release:Array<(value:unknown)=>void>=[];const read=vi.fn(()=>new Promise(r=>release.push(r)));Object.assign(integration,{read});const service=new Service(integration,new IDBFactory());services.push(service);
 const aborts=Array.from({length:5},()=>new AbortController());const calls=aborts.map((c,i)=>service.remoteRead({signal:c.signal},ref,'presentation',{conversationId:'root',messageId:String(i)},v=>v).catch(e=>e));await vi.waitFor(()=>expect(read).toHaveBeenCalledTimes(4));aborts.slice(0,4).forEach(c=>c.abort());await Promise.all(calls.slice(0,4));expect(read).toHaveBeenCalledTimes(4);
 integration.sink!.revoke(testScope);release[0]({});await vi.waitFor(()=>expect(release).toHaveLength(4));await calls[4];expect(read).toHaveBeenCalledTimes(4);release.slice(1).forEach(r=>r({}));
});
it.each([0,70])('withdraws old redacted content synchronously without turning new Run updates into per-delta notifications (Store read delayed %i ms)',async delay=>{
 // 只控制订阅调度，IndexedDB 事务仍使用真实异步队列。
 vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});
 const integration=new FixtureIntegration(),service=new Service(integration,new IDBFactory());services.push(service);const seen:LiveProcessSnapshot[]=[],errors=vi.fn();
 await service.subscribeLiveProcess({},ref,{onSnapshot:s=>seen.push(s.data),onError:errors});
 await finishProcessSeed(service);await vi.advanceTimersByTimeAsync(50);
 integration.sink!.process!(testScope,{conversationId:'root',source:'stream',rows:[hub(1,'REASONING_MESSAGE_CONTENT',{delta:'old'})]});
 await vi.advanceTimersByTimeAsync(50);expect(seen.at(-1)?.items[0].payload).toMatchObject({text:'old'});
 const read=service.replica.read.bind(service.replica);let release!:()=>void,started!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;}),reading=new Promise<void>(resolve=>{started=resolve;});
 vi.spyOn(service.replica,'read').mockImplementationOnce(async(...args)=>{started();await gate;return read(...args);});
 const queries=vi.spyOn(service,'query');
 try{
  const anchor={table:'native_outbox',key:'anchor',version:'1',data:{Source:'store',DataType:'conversation_message',Payload:JSON.stringify({id:'m',conversation_id:'root',source_conversation_id:'child',turn_id:'run',summary_output_json:{contentRedacted:true}})}};
  const beforeWithdrawal=seen.length;
  await integration.sink!.store({scope:testScope,streamId:'s',checkpoint:'1',predecessor:null,phase:{kind:'incremental'},changes:[{op:'upsert',row:anchor}]});
  expect(seen).toHaveLength(beforeWithdrawal+1);expect(seen.at(-1)?.items).toEqual([]);
  expect(seen.at(-1)?.coverage.reasonCode).toBe('CONTENT_UNAVAILABLE');
  // 等待 Store 引起的真实视图查询，而非用固定 sleep 假设它已结束。
  await vi.advanceTimersByTimeAsync(40);await reading;expect(queries).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(delay);release();await queries.mock.results[0].value;
  await vi.advanceTimersByTimeAsync(50);expect(vi.getTimerCount()).toBe(0);const before=seen.length;
  for(let n=1;n<=20;n++){const row=hub(n+1,'REASONING_MESSAGE_CONTENT',{delta:'x'}),f=JSON.parse(row.data.Payload);f.run_id='new';row.data.Payload=JSON.stringify(f);integration.sink!.process!(testScope,{conversationId:'root',source:'stream',rows:[row]});}
  expect(seen).toHaveLength(before);await vi.advanceTimersByTimeAsync(49);expect(seen).toHaveLength(before);
  await vi.advanceTimersByTimeAsync(1);expect(seen.at(-1)?.items[0].payload).toMatchObject({text:'x'.repeat(20)});expect(seen.length-before).toBe(1);
  await vi.advanceTimersByTimeAsync(50);expect(seen.length-before).toBe(1);expect(errors).not.toHaveBeenCalled();
 }finally{release();}
});
it.each(['hash','conflict','missing','generation','revoke','budget'])('rejects incomplete/conflicting chunk bodies and fences retained buffers: %s',async mode=>{
 const {sha256Hex}=await import('../../integrate/agentim/message/canonical');const integration=new ProductionIntegration({loginToken:'test',sessionId:'s',endUserId:'u'},{clientId:'client'}),events:any[]=[],revoke=vi.fn();
 const group={groupId:'group',conversationId:'root',controllerUserId:'controller',state:'ready',membershipGeneration:1},client={getGroupSyncState:()=>group};Object.assign(integration,{messages:client,targets:new Map([['runtime',{scope:testScope,target:'controller'}]]),sink:{process:(_s:unknown,p:unknown)=>events.push(p),revoke}});
 const row=hub(1,'TOOL_CALL_RESULT',{toolCallId:'call',content:'x'.repeat(33000)}).data,bytes=new TextEncoder().encode(JSON.stringify({type:'gateway.outbox.agmessage.v1',machineId:'controller',rootConversationId:'root',row})),count=Math.ceil(bytes.length/16000),hash=mode==='hash'?'0'.repeat(64):sha256Hex(bytes);
 const chunks=Array.from({length:count},(_,index)=>({type:'gateway.outbox.agmessage.v1.chunk',machineId:'controller',rootConversationId:'root',source:'hub',outboxId:'1',sha256:hash,index,count,encoding:'base64',data:btoa(String.fromCharCode(...bytes.slice(index*16000,(index+1)*16000)))}));
 const accept=(integration as any).previewProcessStream.bind(integration),send=(index:number,data=chunks[index],phase='start',streamId='stream')=>accept(client,{type:'packet',packet:{groupId:'group',senderUserId:'controller',streamId,seq:String(index+1),phase,data}});
 send(0);
 if(mode==='hash')for(let i=1;i<count;i++)send(i,chunks[i],i===count-1?'end':'start');
 if(mode==='conflict')send(1,{...chunks[0],data:btoa('different')});
 if(mode==='missing')send(count-1,chunks[count-1],'end');
 if(mode==='generation'){group.membershipGeneration=2;send(count-1,chunks[count-1],'end');}
 if(mode==='revoke'){(integration as any).revokeProcessScope(testScope);expect((integration as any).processChunks.size).toBe(0);expect(revoke).toHaveBeenCalledWith(testScope);}
 if(mode==='budget'){for(let i=0;i<17;i++)send(0,chunks[0],'start','s'+i);expect((integration as any).processChunks.size).toBeLessThanOrEqual(16);}
 expect(events.flatMap(e=>e.rows)).toHaveLength(0);if(mode!=='revoke')expect(events.some(e=>e.stream?.gap)).toBe(true);
});
