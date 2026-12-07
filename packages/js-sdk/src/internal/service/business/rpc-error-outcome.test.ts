import { expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { ProductionIntegration } from '../../integrate/gateway/production-integration';
import { Database } from '../../storage/business-database';
import { Lifetime } from './common';
import { Operations } from './operations';
import { testScope } from './test-fixture';
import type { CommandRequest } from './ports';
const uncertain = [[-32603,'timeout','TIMEOUT'],[-32603,'internal_error','OUTCOME_UNKNOWN'],[-32603,undefined,'OUTCOME_UNKNOWN'],[-32603,'conflict','OUTCOME_UNKNOWN'],[-32005,'timeout','TIMEOUT'],[-32005,undefined,'TIMEOUT']] as const;
const rejection=(id:string,rpcCode:number,reason?:string,message='remote private details')=>({status:'completed' as const,data:{jsonrpc:'2.0',id,result:null,error:{code:rpcCode,message,...(reason===undefined?{}:{data:{code:reason}})}}});
function setup(rpcCode:number,reason?:string){
 const p=new ProductionIntegration({loginToken:'synthetic',sessionId:'synthetic',endUserId:'synthetic'},{clientId:'synthetic'});
 const writes=vi.fn(async(r:any)=>rejection(r.requestId,rpcCode,reason));
 const lookup=vi.fn(async(key:string)=>({requestId:key,lookup:'found',result:rejection(key,rpcCode,reason)}));
 Object.assign(p,{targets:new Map([[testScope.runtimeId,{scope:testScope,target:'machine',session:'session',agents:[]}]]),messages:{relayRequest:writes,relayGetRequest:lookup,close:async()=>{}}});
 const req:CommandRequest={scope:testScope,kind:'conversation.create',key:'original-request',traceId:'original-trace',params:{mode:'group',conversationId:'original-conversation',coordinatorAgentId:'coordinator',members:[{agentId:'worker',clientMemberKey:'member-a'}]}};
 return {p,req,writes,lookup};
}
it.each(uncertain)('does not confirm a remote internal/timeout failure (%s/%s)',async(rpcCode,reason,code)=>{
 const x=setup(rpcCode,reason);try{expect(()=>(x.p as any).decodeRPC(rejection(x.req.key,rpcCode,reason),x.req.key)).toThrow(expect.objectContaining({code,outcome:'unknown',retryable:false}));}finally{await x.p.close();}
});
it.each(uncertain)('retains exact create request across terminal error and read-only lookup (%s/%s)',async(rpcCode,reason)=>{
 const x=setup(rpcCode,reason);try{
  expect(await x.p.command.execute(x.req)).toEqual({state:'unknown'});
  expect((x.p as any).requests.get(x.req.key)).toMatchObject({key:x.req.key,params:{conversationId:'original-conversation'}});
  expect(await x.p.command.query(testScope,x.req.key)).toEqual({state:'unknown'});
  expect(await x.p.command.query(testScope,x.req.key)).toEqual({state:'unknown'});
  expect(x.writes).toHaveBeenCalledTimes(1);
  expect(x.writes.mock.calls[0][0]).toMatchObject({requestId:x.req.key,data:{payload:{id:x.req.key,method:'gateway.newSession',params:{conversationId:'original-conversation'}}}});
  expect(x.lookup.mock.calls.map(a=>a[0])).toEqual([x.req.key,x.req.key]);expect((x.p as any).requests.has(x.req.key)).toBe(true);
 }finally{await x.p.close();}
});
it.each([[-32602,'invalid_param','INVALID_ARGUMENT'],[-32002,'unauthorized','FORBIDDEN'],[-32000,'conflict','CONFLICT'],[-32004,'not_found','NOT_FOUND'],[-32000,'cancelled','CANCELLED'],[-32000,'other','BUSINESS_REJECTED']] as const)('preserves explicit rejection mapping without message heuristics (%s/%s)',async(rpcCode,reason,code)=>{
 const x=setup(rpcCode,reason);try{expect(()=>(x.p as any).decodeRPC(rejection(x.req.key,rpcCode,reason,'timeout INTERNAL_ERROR private marker'),x.req.key)).toThrow(expect.objectContaining({code,outcome:'confirmed',retryable:false}));}finally{await x.p.close();}
});
it('rejects malformed and foreign envelopes before classifying an original error',async()=>{
 const x=setup(-32603,'timeout');try{const original=rejection(x.req.key,-32603,'timeout');for(const reply of [{...original,status:'pending'},{...original,data:{...original.data,id:'foreign'}},{...original,data:{...original.data,result:{ok:true}}},{...original,data:{...original.data,error:{code:'-32603',message:'timeout'}}}])expect(()=>(x.p as any).decodeRPC(reply,x.req.key)).toThrow(expect.objectContaining({code:'PROTOCOL_ERROR'}));}finally{await x.p.close();}
});
it.each([[-32603,'timeout'],[-32005,undefined]] as const)('persists original pending mutation across reopen without replay (%s)',async(rpcCode,reason)=>{
 const x=setup(rpcCode,reason),factory=new IDBFactory(),name=crypto.randomUUID(),db=new Database(factory,name),life=new Lifetime(),operations=new Operations(db,x.p.command,life),options={mutationId:'caller-original-mutation'},params={mode:'group',coordinatorAgentId:'coordinator',members:[{agentId:'worker',clientMemberKey:'member-a'}]};
 let ref:{runtimeId:string;conversationId:string;mutationId:string};
 try{
  // End the local wait only after dispatch; a 100ms wall-clock race can expire
  // during IndexedDB setup on a busy CI runner, before the write is entered.
  const caller=new AbortController();
  let dispatched!:()=>void;
  const entered=new Promise<void>(resolve=>{dispatched=resolve;});
  const write=x.writes.getMockImplementation()!;
  x.writes.mockImplementation(async r=>{const result=await write(r);dispatched();return result;});
  const waiting=operations.run({timeout:30_000,signal:caller.signal},testScope,'conversation.create',params,v=>v,options);
  const interrupted=expect(waiting).rejects.toMatchObject({code:'CANCELLED',outcome:'unknown'});
  await entered;caller.abort();await interrupted;
  expect(x.writes).toHaveBeenCalledTimes(1);const record=(await db.operations(testScope))[0];
  expect(record).toMatchObject({state:'pending',mutationId:options.mutationId,kind:'conversation.create'});expect(record.failureEffect).toBeUndefined();expect(record.errorCode).toBeUndefined();
  ref={runtimeId:testScope.runtimeId,conversationId:record.target!,mutationId:options.mutationId};expect(record.correlation?.conversationId).toBe(record.target);
  await expect(operations.run({timeout:30_000},testScope,'conversation.create',params,v=>v,options)).rejects.toMatchObject({code:'OUTCOME_UNKNOWN',outcome:'unknown'});expect(x.writes).toHaveBeenCalledTimes(1);
 }finally{life.close();operations.close();await db.close();}
 const reopened=new Database(factory,name),newLife=new Lifetime(),fresh=new Operations(reopened,x.p.command,newLife);
 try{
  expect(await fresh.lookup(testScope,ref!)).toMatchObject({state:'unknown',failureEffect:'unknown',conversationId:ref!.conversationId});
  await expect(fresh.run({timeout:30_000},testScope,'conversation.create',params,v=>v,options)).rejects.toMatchObject({code:'OUTCOME_UNKNOWN',outcome:'unknown'});expect(x.writes).toHaveBeenCalledTimes(1);
  expect(x.lookup.mock.calls.every(a=>a[0]===x.writes.mock.calls[0][0].requestId)).toBe(true);expect((await reopened.operations(testScope))[0].state).toBe('pending');
 }finally{newLife.close();fresh.close();await reopened.close();await x.p.close();}
});
it('accepts a later authoritative result only for the original request, without another write',async()=>{
 const x=setup(-32603,'timeout');try{
  expect(await x.p.command.execute(x.req)).toEqual({state:'unknown'});
  x.lookup.mockImplementation(async(key:string)=>({requestId:key,lookup:'found',result:{status:'completed',data:{jsonrpc:'2.0',id:key,result:{conversation:{id:'original-conversation'},members:[{id:'member-id',agentCard:{wuyingSdkClientMemberKey:'member-a'}},{id:'coordinator-id',memberRole:'primary_receiver'}]}}}} as any));
  expect(await x.p.command.query(testScope,x.req.key)).toEqual({state:'succeeded',result:{runtimeId:testScope.runtimeId,conversationId:'original-conversation',mappingState:'complete',memberMappings:[{clientMemberKey:'member-a',memberId:'member-id'}],coordinatorMemberId:'coordinator-id'}});
  expect(x.writes).toHaveBeenCalledTimes(1);expect(x.lookup.mock.calls[0][0]).toBe(x.req.key);expect((x.p as any).requests.has(x.req.key)).toBe(false);
 }finally{await x.p.close();}
});
it('keeps a known conflict terminal without certifying zero effects',async()=>{
 const x=setup(-32000,'conflict');try{
  expect(await x.p.command.execute(x.req)).toEqual({state:'failed',code:'CONFLICT'});
  expect((x.p as any).requests.has(x.req.key)).toBe(false);expect(x.writes).toHaveBeenCalledTimes(1);
 }finally{await x.p.close();}
});
