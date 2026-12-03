import {afterEach,expect,it,vi} from 'vitest';
import {ProductionIntegration} from '../../integrate/gateway/production-integration';
import {RelayError} from '../../integrate/agentim/relay/errors';
import {testScope} from './test-fixture';
const active:ProductionIntegration[]=[];
afterEach(async()=>{for(const p of active.splice(0))await p.close();vi.useRealTimers();});
async function setup(error:unknown){
 vi.useFakeTimers();const p=new ProductionIntegration({loginToken:'fixture',sessionId:'fixture',endUserId:'fixture'},{clientId:'fixture'},undefined,{debug(){},info(){},warn(){},error(){}});active.push(p);
 const target={scope:testScope,target:'machine',session:'original-session',agents:[]},revoke=vi.fn();
 Object.assign(p,{targets:new Map([[testScope.runtimeId,target]]),messages:{relayRequest:vi.fn(async()=>{throw error;}),close:async()=>{} }});
 await p.start({revoke} as any,new AbortController().signal);await vi.advanceTimersByTimeAsync(15001);return {p,target,revoke};
}
it.each(['RESPONSE_TIMEOUT','ACCEPT_TIMEOUT','BUSY','REQUEST_IN_PROGRESS'] as const)('does not revoke an otherwise current Runtime merely because its heartbeat returned %s',async code=>{
 const {p,target,revoke}=await setup(new RelayError({code,acceptance:code==='RESPONSE_TIMEOUT'?'accepted':'unknown',execution:'unknown'}));
 expect((p as any).targets.get(testScope.runtimeId)).toBe(target);expect(revoke).not.toHaveBeenCalled();expect((p as any).messages.relayRequest).toHaveBeenCalledOnce();
});
it('does not trust an arbitrary exception with an in-progress code',async()=>{
 const {p,revoke}=await setup(Object.assign(new Error('untrusted'),{code:'REQUEST_IN_PROGRESS'}));expect((p as any).targets.has(testScope.runtimeId)).toBe(false);expect(revoke).toHaveBeenCalledOnce();
});
it.each(['PEER_OFFLINE','REMOTE_ERROR'] as const)('still retires an exact current Target on %s',async code=>{
 const {p,revoke}=await setup(new RelayError({code}));expect((p as any).targets.has(testScope.runtimeId)).toBe(false);expect(revoke).toHaveBeenCalledExactlyOnceWith(testScope);
});
it.each(['UNAUTHORIZED','FORBIDDEN'] as const)('still retires on explicit %s rather than treating authorization as temporary',async code=>{
 const {p,revoke}=await setup(new RelayError({code}));expect((p as any).targets.has(testScope.runtimeId)).toBe(false);expect(revoke).toHaveBeenCalledOnce();
});
it('an old failed heartbeat cannot retire its replacement Target',async()=>{
 vi.useFakeTimers();const p=new ProductionIntegration({loginToken:'fixture',sessionId:'fixture',endUserId:'fixture'},{clientId:'fixture'},undefined,{debug(){},info(){},warn(){},error(){}});active.push(p);
 const original={scope:testScope,target:'machine',session:'original',agents:[]},replacement={...original,session:'replacement'},revoke=vi.fn();let reject!:(error:unknown)=>void;
 Object.assign(p,{targets:new Map([[testScope.runtimeId,original]]),messages:{relayRequest:()=>new Promise((_yes,no)=>{reject=no;}),close:async()=>{}}});
 await p.start({revoke} as any,new AbortController().signal);await vi.advanceTimersByTimeAsync(15001);(p as any).targets.set(testScope.runtimeId,replacement);reject(new RelayError({code:'PEER_OFFLINE'}));await Promise.resolve();await Promise.resolve();
 expect((p as any).targets.get(testScope.runtimeId)).toBe(replacement);expect(revoke).not.toHaveBeenCalled();
});
it.each(['RESPONSE_TIMEOUT','REQUEST_IN_PROGRESS'] as const)('heartbeat %s does not revoke the actual pending Operations waiter or replay its create',async code=>{
 const {Database}=await import('../../storage/business-database'),{IDBFactory}=await import('fake-indexeddb'),{Operations}=await import('./operations'),{Lifetime}=await import('./common');
 const db=new Database(new IDBFactory(),crypto.randomUUID()),life=new Lifetime();let finish!:(v:any)=>void;
 const execute=vi.fn((_request:any)=>new Promise<any>(yes=>{finish=yes;})),operations=new Operations(db,{execute,query:async()=>({state:'unknown'})},life);
 const p=new ProductionIntegration({loginToken:'fixture',sessionId:'fixture',endUserId:'fixture'},{clientId:'fixture'},undefined,{debug(){},info(){},warn(){},error(){}});active.push(p);
 const target={scope:testScope,target:'machine',session:'original',agents:[]};Object.assign(p,{targets:new Map([[testScope.runtimeId,target]]),messages:{relayRequest:async()=>{throw new RelayError({code,acceptance:'accepted',execution:'unknown'});},close:async()=>{}}});
 const pending=operations.run({timeout:60000},testScope,'conversation.create',{conversationId:'new-conversation',mode:'single'},x=>x);void pending.catch(()=>{});
 try{
  await vi.waitFor(()=>expect(execute).toHaveBeenCalledOnce());const dispatched=execute.mock.calls[0][0] as any;
  vi.useFakeTimers();await p.start({revoke:(scope:any)=>operations.revoke(scope)} as any,new AbortController().signal);await vi.advanceTimersByTimeAsync(15001);vi.useRealTimers();
  expect((p as any).targets.get(testScope.runtimeId)).toBe(target);finish({state:'succeeded',result:{runtimeId:testScope.runtimeId,conversationId:dispatched.params.conversationId}});
  await expect(pending).resolves.toMatchObject({runtimeId:testScope.runtimeId,conversationId:dispatched.params.conversationId});expect(execute).toHaveBeenCalledOnce();expect((await db.operation(dispatched.key))?.state).toBe('succeeded');
 }finally{vi.useRealTimers();operations.close();life.close();await db.close();}
});
it('a correlated real ErrorFrame retains only the current Target and a later unauthorized frame still revokes it',async()=>{
 const {RelayClient}=await import('../../integrate/agentim/relay/client'),{FakeRelayServer}=await import('../../integrate/agentim/relay/testing/fake-relay-server');
 vi.useFakeTimers();const server=new FakeRelayServer({routeDeliveries:false});
 const make=(userId:string)=>new RelayClient({url:'wss://relay.test/relay/v1/ws',peerKind:userId==='human-1'?'human':'desktop',clientInstanceId:'heartbeat-'+userId,credentials:async()=>({userId,platformId:5,token:'fixture-token'}),advanced:{webSocketFactory:server.factory,timing:{heartbeatMs:60000}}});
 const relay=make('human-1'),peer=make('agi-1');
 const one=relay.connect(),two=peer.connect();await vi.advanceTimersByTimeAsync(1);await Promise.all([one,two]);
 const p=new ProductionIntegration({loginToken:'fixture',sessionId:'fixture',endUserId:'fixture'},{clientId:'fixture'},undefined,{debug(){},info(){},warn(){},error(){}});active.push(p);
 const target={scope:testScope,target:'agi-1',session:'original',agents:[]},revoke=vi.fn();
 Object.assign(p,{targets:new Map([[testScope.runtimeId,target]]),messages:{relayRequest:relay.request.bind(relay),close:async()=>{await relay.close();await peer.close();}}});
 try{
  await p.start({revoke} as any,new AbortController().signal);await vi.advanceTimersByTimeAsync(15001);
  const requests=server.framesOfType<any>('request');expect(requests).toHaveLength(1);expect(requests[0].data.op).toBe('ping');
  const fail=(requestId:string,code:'REQUEST_IN_PROGRESS'|'UNAUTHORIZED')=>server.connectionFor('human-1')!.send({version:1,type:'error',requestId,data:null,error:{code,message:null,remoteCode:null,acceptance:'unknown',execution:'unknown',data:null}});
  fail(requests[0].requestId,'REQUEST_IN_PROGRESS');await vi.advanceTimersByTimeAsync(1);
  expect((p as any).targets.get(testScope.runtimeId)).toBe(target);expect(revoke).not.toHaveBeenCalled();expect(server.framesOfType('request')).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(15000);const next=server.framesOfType<any>('request');expect(next).toHaveLength(2);expect(next[1].requestId).not.toBe(requests[0].requestId);
  fail(next[1].requestId,'UNAUTHORIZED');await vi.advanceTimersByTimeAsync(1);expect((p as any).targets.has(testScope.runtimeId)).toBe(false);expect(revoke).toHaveBeenCalledExactlyOnceWith(testScope);
 }finally{await relay.close();await peer.close();}
});
