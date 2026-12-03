import {Service} from './service';
import {ConversationManager} from '../../../manager/conversation-manager';
import {FixtureIntegration} from './test-fixture';
import {describe,it,expect,vi} from 'vitest';
import {IDBFactory} from 'fake-indexeddb';
import {Database} from '../../storage/business-database';
import {Operations} from './operations';
import {Lifetime, BusinessError} from './common';
import {testScope} from './test-fixture';
import {ProductionIntegration} from '../../integrate/gateway/production-integration';
import type {QuestionResponseRef} from '../../../model/business';
const metadata={conversationId:'root',interactionId:'ques_native',ownerConversationId:'child',turnId:'turn',agentId:'agent',expectedVersion:'v1',nativeId:'ques_native'};
const ref:QuestionResponseRef={runtimeId:testScope.runtimeId,conversationId:'root',interactionId:metadata.interactionId,ownerConversationId:'child',turnId:'turn',expectedVersion:'v1',clientCommandId:'attempt'};
const lookup={runtimeId:testScope.runtimeId,conversationId:'root',mutationId:'attempt'};
describe('durable question receipts',()=>{
 it('reopens a lost-ACK attempt using the original key without persisting or replaying the answer',async()=>{
  const factory=new IDBFactory(),name=crypto.randomUUID(),db=new Database(factory,name),life=new Lifetime();
  const execute=vi.fn(async()=>({state:'unknown' as const}));
  const operations=new Operations(db,{execute,query:async()=>({state:'unknown'})},life);
  const controller=new AbortController();
  const task=operations.run({signal:controller.signal},testScope,'interaction.question',{conversationId:'root',interactionId:'ques_native',expectedVersion:'v1',answer:{answers:[{questionId:'q',optionIds:[],text:'secret-answer'}]}},v=>v,{mutationId:'attempt'},metadata).catch(e=>e);
  await vi.waitFor(()=>expect(execute).toHaveBeenCalledTimes(1));controller.abort();expect(await task).toMatchObject({outcome:'unknown'});
  const records=await db.operations(testScope);expect(records).toHaveLength(1);expect(JSON.stringify(records)).not.toContain('secret-answer');
  const original=records[0].id;life.close();operations.close();await db.close();
  const integration=new ProductionIntegration({loginToken:'unused',sessionId:'unused',endUserId:'unused'},{clientId:'test'}),instance=integration as any;
  instance.targets.set(testScope.runtimeId,{scope:testScope,target:'device',session:'relay',agents:[]});
  const relayGetRequest=vi.fn(async()=>({lookup:'found',result:{status:'completed',data:{jsonrpc:'2.0',id:original,result:{interactionId:'ques_native',status:'replied',answers:['must-not-persist']}}}}));
  instance.messages={relayGetRequest,close:async()=>{}};
  const freshDb=new Database(factory,name),freshLife=new Lifetime(),fresh=new Operations(freshDb,integration.command,freshLife);
  try {
   expect(await fresh.lookup(testScope,lookup,ref)).toMatchObject({state:'succeeded',result:{interactionId:'ques_native',state:'applied',outcome:'replied'}});
   expect(relayGetRequest).toHaveBeenCalledExactlyOnceWith(original);expect(execute).toHaveBeenCalledTimes(1);
   expect(JSON.stringify(await freshDb.operations(testScope))).not.toContain('must-not-persist');
   for(const patch of [{ownerConversationId:'other'},{turnId:'other'},{interactionId:'other'},{expectedVersion:'v2'}])await expect(fresh.lookup(testScope,lookup,{...ref,...patch})).rejects.toMatchObject({code:'FORBIDDEN'});
   await expect(fresh.lookup({...testScope,installationId:'other'},lookup,ref)).rejects.toMatchObject({code:'FORBIDDEN'});
  } finally {freshLife.close();fresh.close();await freshDb.close();await integration.close();}
 });
 it('never resolves absent/mismatched receipts, and only an explicit admission rejection releases the fence',async()=>{
  const p=new ProductionIntegration({loginToken:'unused',sessionId:'unused',endUserId:'unused'},{clientId:'test'}),instance=p as any;
  instance.targets.set(testScope.runtimeId,{scope:testScope,target:'device',session:'relay',agents:[]});
  const relayGetRequest=vi.fn();instance.messages={relayGetRequest,close:async()=>{}};
  try {
   for(const state of [{lookup:'not_found'},{lookup:'found',result:{status:'completed',data:{jsonrpc:'2.0',id:'key',result:{interactionId:'foreign',status:'replied'}}}}]) {
    relayGetRequest.mockResolvedValue(state);expect(await p.command.query(testScope,'key',undefined,{kind:'interaction.question',params:metadata})).toEqual({state:'unknown'});
   }
   vi.spyOn(instance,'decodeRPC').mockImplementation(()=>{throw new BusinessError('INVALID_ARGUMENT','rejected','confirmed');});
   expect(await p.command.query(testScope,'key',undefined,{kind:'interaction.question',params:metadata})).toEqual({state:'failed',code:'INVALID_ARGUMENT',failureEffect:'none'});
  } finally {await p.close();}
 });
});

it('exposes exact readback through the public manager after a Service/Client lifetime ends',async()=>{
 const factory=new IDBFactory(),name=crypto.randomUUID();let sent:any;
 const execute=vi.fn((req:any)=>{sent=req;return new Promise<any>(()=>{});});
 const first=new Service(new FixtureIntegration({prepareQuestion:async()=>metadata,execute,query:async()=>({state:'unknown'})}),factory,name);
 const manager=new ConversationManager(first),controller=new AbortController();
 const task=manager.respondQuestion({signal:controller.signal},{runtimeId:testScope.runtimeId,conversationId:'root',interactionId:'ques_native',expectedVersion:'v1',answer:{answers:[{questionId:'q',optionIds:[],text:'secret'}]}},{mutationId:'attempt'}).catch(e=>e);
 await vi.waitFor(()=>expect(sent).toBeDefined());controller.abort();expect(await task).toMatchObject({outcome:'unknown'});await first.close();
 const query=vi.fn(async(_scope:any,key:string,_signal:any,recovery:any)=>{
  expect(key).toBe(sent.key);expect(recovery.params).toEqual(metadata);return {state:'succeeded' as const,result:{interactionId:'ques_native',state:'applied',outcome:'replied'}};
 });
 const fresh=new Service(new FixtureIntegration({execute,query}),factory,name);
 try {
  const reopened=new ConversationManager(fresh);
  await vi.waitFor(async()=>expect((await reopened.getQuestionResponseReceipt({},ref)).data).toMatchObject({state:'succeeded',result:{outcome:'replied'}}));
  expect(execute).toHaveBeenCalledTimes(1);
  await expect(reopened.getQuestionResponseReceipt({},{...ref,turnId:'foreign'})).rejects.toMatchObject({code:'FORBIDDEN'});
 }finally{await fresh.close();}
});
