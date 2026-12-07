import {afterEach,expect,it,vi} from 'vitest';
import {IDBFactory} from 'fake-indexeddb';
import {Service} from './service';
import {FixtureIntegration,testScope} from './test-fixture';
import {ProductionIntegration} from '../../integrate/gateway/production-integration';
import type {Message} from '../../../model/business';
const services:Service[]=[];
afterEach(async()=>{vi.useRealTimers();for(const s of services.splice(0))await s.close();vi.restoreAllMocks();});
const ref={runtimeId:'runtime',conversationId:'root'};
const message:Message={...ref,messageId:'m',turnId:'run',position:'1',createdAt:'1',revision:'1',state:'completed',sender:{actor:{kind:'agent',runtimeId:'runtime',agentId:'agent'}},blocks:[{kind:'text',text:'final'}]};
const detail=()=>({message,authoritative:true,detail:{messageId:'m',conversationId:'child',turnId:'run',items:[{id:'child:msg_progress',conversationId:'child',turnId:'run',visibility:'customer_visible',kind:'assistant_message',status:'completed',position:'1',data:{text:'intermediate'}},{id:'child:msg_final',conversationId:'child',turnId:'run',visibility:'customer_visible',kind:'assistant_message',status:'completed',position:'2',data:{text:'final'}}]}});
const packet=(n:number,type:string)=>({table:'native_outbox',key:'h'+n,version:String(n),data:{Source:'hub',DataType:'hub_frame',RootConversationID:'root',Payload:JSON.stringify({visibility:'public',presentation_conversation_id:'root',conversation_id:'child',run_id:'run',message_id:'progress',sequence:String(n),frame_type:type,body:{type,role:'assistant',delta:'intermediate'}})}});
async function setup(read:()=>Promise<unknown>){const integration=new FixtureIntegration();Object.assign(integration,{read});const s=new Service(integration,new IDBFactory(),crypto.randomUUID());services.push(s);await s.query({},ref,()=>undefined);await integration.sink!.store({scope:testScope,streamId:'s',checkpoint:'1',predecessor:null,phase:{kind:'incremental'},changes:[{op:'upsert',row:{table:'messages',key:'m',version:'1',data:{...message}}},{op:'upsert',row:{table:'turns',key:'run',version:'1',data:{...ref,turnId:'run',messageIds:['m'],state:'completed',revision:'1'}}}]});const sub=await s.subscribeLiveProcess({},ref,{onSnapshot:()=>{},onError:()=>{}});integration.sink!.process!(testScope,{conversationId:'root',source:'stream',rows:[packet(1,'TEXT_MESSAGE_START'),packet(2,'TEXT_MESSAGE_CONTENT')]});return {s,integration,sub};}
it('does not poll identical completed detail when revision/reconnect/terminal reasons alternate',async()=>{
 const read=vi.fn(async()=>detail());const {s,sub}=await setup(read);await vi.waitFor(()=>expect(read).toHaveBeenCalledTimes(1),{timeout:2000});await new Promise(r=>setTimeout(r,80));
 vi.useFakeTimers();for(let i=0;i<12;i++){s.replica.status(testScope,{phase:i%2?'ready':'stale',coverage:'partial'});await vi.advanceTimersByTimeAsync(5500);}expect(read).toHaveBeenCalledTimes(1);sub.unsubscribe();
});
it('a genuinely new frame can refresh the same message after detail was verified',async()=>{
 const read=vi.fn(async()=>detail());const {integration,sub}=await setup(read);await vi.waitFor(()=>expect(read).toHaveBeenCalledTimes(1),{timeout:2000});await new Promise(r=>setTimeout(r,80));vi.useFakeTimers();
 const fresh=[packet(3,'TEXT_MESSAGE_START'),packet(4,'TEXT_MESSAGE_CONTENT')].map(row=>{const f=JSON.parse(row.data.Payload);f.message_id='new-progress';return {...row,data:{...row.data,Payload:JSON.stringify(f)}};});integration.sink!.process!(testScope,{conversationId:'root',source:'stream',rows:fresh});await vi.advanceTimersByTimeAsync(6000);expect(read).toHaveBeenCalledTimes(2);await vi.advanceTimersByTimeAsync(30000);expect(read).toHaveBeenCalledTimes(2);sub.unsubscribe();
});
it.each(['revoked','generation'])('reclaims a parked delivery when group membership changes: %s',async mode=>{
 const p=new ProductionIntegration({loginToken:'test',sessionId:'s',endUserId:'u'},{clientId:'c'}),state={groupId:'g',controllerUserId:'machine',conversationId:'root',membershipGeneration:1,state:'ready',targetSeq:'1',receivedSeq:'1',appliedSeq:'1'},client={getGroupSyncState:()=>state,close:async()=>{}};
 Object.assign(p,{messages:client});const pending=(p as any).waitForSelectedTarget('machine',client,'g');const rejected=expect(pending).rejects.toMatchObject({code:'FORBIDDEN'});
 (p as any).groupReadinessChanged(client,{...state,state:mode==='revoked'?'revoked':'ready',membershipGeneration:mode==='generation'?2:1});await rejected;expect((p as any).targetWaiters.size).toBe(0);expect((p as any).groupTargetWaiters.size).toBe(0);await p.close();
});
it('bounds repeated failed detail reads without failure-generated gap feedback',async()=>{
 const read=vi.fn(async()=>{throw Error('temporary');});const {sub}=await setup(read);await vi.waitFor(()=>expect(read).toHaveBeenCalledTimes(1),{timeout:2000});await new Promise(r=>setTimeout(r,80));vi.useFakeTimers();await vi.advanceTimersByTimeAsync(90000);expect(read.mock.calls.length).toBeLessThanOrEqual(3);sub.unsubscribe();
});
