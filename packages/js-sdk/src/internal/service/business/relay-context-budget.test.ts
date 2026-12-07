import {afterEach, expect, it, vi} from 'vitest';
import {setTimeout as realPause} from 'node:timers/promises';
import {IDBFactory} from 'fake-indexeddb';
import {ProductionIntegration} from '../../integrate/gateway/production-integration';
import {Database} from '../../storage/business-database';
import {Lifetime} from './common';
import {Operations} from './operations';
import {testScope} from './test-fixture';
import type {CommandRequest} from './ports';

const cleanup: (()=>Promise<void>)[] = [];
afterEach(async()=>{ for (const close of cleanup.splice(0)) await close(); vi.useRealTimers(); });
function fixture(delay = 0) {
  const integration = new ProductionIntegration({loginToken:'synthetic',sessionId:'synthetic',endUserId:'synthetic'},{clientId:'synthetic'});
  const requests: any[] = [];
  const relayRequest = vi.fn((request: any) => {
    requests.push(request);
    return new Promise<any>((resolve, reject) => {
      const timeout = setTimeout(()=>reject(new Error('synthetic relay deadline')), request.timeoutMs);
      setTimeout(()=>{
        clearTimeout(timeout);
        resolve({status:'completed',data:{jsonrpc:'2.0',id:request.requestId,result:{conversation:{id:request.data.payload.params.conversationId},members:[]}}});
      },delay);
    });
  });
  Object.assign(integration,{targets:new Map([[testScope.runtimeId,{scope:testScope,target:'machine',session:'session',agents:[]}]]),messages:{relayRequest,relayGetRequest:vi.fn(async()=>({lookup:'unknown_or_expired'})),close:async()=>{}}});
  cleanup.push(()=>integration.close());
  const request: CommandRequest = {key:'original',traceId:'trace',scope:testScope,kind:'conversation.create',params:{mode:'single',agentId:'agent',conversationId:'conversation'}};
  return {integration,requests,relayRequest,request};
}

it('keeps the initial original-request wait beyond both the former 15s relay and 30s owned wait',async()=>{
  vi.useFakeTimers({toFake:['Date','setTimeout','clearTimeout']});
  const f=fixture(45000),db=new Database(new IDBFactory(),crypto.randomUUID()),life=new Lifetime();
  const operations=new Operations(db,f.integration.command,life);
  cleanup.push(async()=>{operations.close();life.close();await db.close();});
  const pending=operations.run({timeout:90000},testScope,'conversation.create',{mode:'single',agentId:'agent'},x=>x);
  void pending.catch(()=>{});
  // IndexedDB and WebCrypto retain real task queues; drain them before advancing virtual time.
  for(let n=0;n<100&&f.requests.length===0;n++) await realPause(2);
  expect(f.requests).toHaveLength(1);
  expect(f.requests[0]).toMatchObject({timeoutMs:90000,timeoutPolicy:'continue',persist:false,allowHistoryPull:false});
  await vi.advanceTimersByTimeAsync(45001);
  await expect(pending).resolves.toMatchObject({runtimeId:testScope.runtimeId,conversationId:f.requests[0].data.payload.params.conversationId});
  expect(f.relayRequest).toHaveBeenCalledTimes(1);
  expect((f.integration as any).messages.relayGetRequest).not.toHaveBeenCalled();
  const saved=await db.operation(f.requests[0].requestId);
  expect(saved).not.toHaveProperty('deadlineAt');
  expect(f.requests[0].data.payload.params).not.toHaveProperty('deadlineAt');
});

it('uses the remaining deadline at dispatch and refuses dispatch after it has elapsed',async()=>{
  vi.useFakeTimers({toFake:['Date','setTimeout','clearTimeout']});
  const f=fixture(),deadlineAt=Date.now()+90000;
  await vi.advanceTimersByTimeAsync(5000);
  const result=f.integration.command.execute({...f.request,deadlineAt});
  await vi.advanceTimersByTimeAsync(1);
  await expect(result).resolves.toMatchObject({state:'succeeded'});
  expect(f.requests[0].timeoutMs).toBe(85000);
  expect(()=>(f.integration as any).envelope('machine','session','rpc',{},'expired',Date.now()-1)).toThrow(expect.objectContaining({code:'TIMEOUT',outcome:'not_started'}));
  expect(f.relayRequest).toHaveBeenCalledTimes(1);
});

it('local cancellation keeps one original in-flight write and its eventual receipt',async()=>{
  const f=fixture(30),db=new Database(new IDBFactory(),crypto.randomUUID()),life=new Lifetime(),controller=new AbortController();
  const operations=new Operations(db,f.integration.command,life);
  cleanup.push(async()=>{operations.close();life.close();await db.close();});
  const pending=operations.run({timeout:90000,signal:controller.signal},testScope,'conversation.create',{mode:'single',agentId:'agent'},x=>x);
  void pending.catch(()=>{});
  await vi.waitFor(()=>expect(f.relayRequest).toHaveBeenCalledTimes(1),{interval:1});
  controller.abort();
  await expect(pending).rejects.toMatchObject({code:'CANCELLED',outcome:'unknown'});
  await vi.waitFor(async()=>expect(await db.operation(f.requests[0].requestId)).toMatchObject({state:'succeeded'}),{interval:5});
  await expect(operations.run({timeout:90000,signal:controller.signal},testScope,'conversation.create',{mode:'single',agentId:'agent'},x=>x)).rejects.toMatchObject({code:'CANCELLED',outcome:'not_started'});
  expect(f.relayRequest).toHaveBeenCalledTimes(1);
});

it.each([[undefined,15000],[500,1000],[200000,120000]] as const)('preserves the independent default and Relay wire bounds (%s)',async(budget,expected)=>{
  vi.useFakeTimers({toFake:['Date','setTimeout','clearTimeout']});
  const f=fixture();
  const pending=f.integration.command.execute({...f.request,...(budget===undefined?{}:{deadlineAt:Date.now()+budget})});
  await vi.advanceTimersByTimeAsync(1);
  await expect(pending).resolves.toMatchObject({state:'succeeded'});
  expect(f.requests[0]).toMatchObject({timeoutMs:expected,timeoutPolicy:'continue',requestId:f.request.key});
});
