import {afterEach,expect,it,vi} from 'vitest';
import {IDBFactory} from 'fake-indexeddb';
import {Database} from '../../storage/business-database';
import {Operations} from './operations';
import {BusinessError,Lifetime} from './common';
import {testScope} from './test-fixture';
import {ProductionIntegration} from '../../integrate/gateway/production-integration';
import {RelayError} from '../../integrate/agentim/relay/errors';
import type {CommandRequest,CommandResult} from './ports';
const cleanups:(()=>Promise<unknown>)[]=[];afterEach(async()=>{vi.restoreAllMocks();for(const run of cleanups.splice(0))await run();});
function setup(authorize:()=>void=()=>{}){
 const db=new Database(new IDBFactory(),crypto.randomUUID()),life=new Lifetime();let resolve!:(v:CommandResult)=>void,request:CommandRequest|undefined;
 const execute=vi.fn((req:CommandRequest)=>{request=req;return new Promise<CommandResult>(yes=>{resolve=yes;});}),query=vi.fn(async()=>({state:'unknown'} as CommandResult)),operations=new Operations(db,{execute,query},life,authorize);
 cleanups.push(async()=>{operations.close();life.close();await db.close();});
 const start=()=>operations.run({timeout:1000,traceId:'original-trace'},testScope,'message.send',{conversationId:'conversation',text:'owned'},x=>x,{mutationId:'original-operation'});
 return {db,life,operations,execute,query,start,get request(){return request!;},finish:(v:CommandResult)=>resolve(v)};
}
it.each(['revoke','close','authorize'] as const)('keeps an already dispatched write unknown after %s and never replays it',async mode=>{
 let allowed=true;const f=setup(()=>{if(!allowed)throw new BusinessError('FORBIDDEN','Authorization changed');}),pending=f.start();void pending.catch(()=>{});await vi.waitFor(()=>expect(f.execute).toHaveBeenCalledTimes(1));
 if(mode==='revoke')f.operations.revoke(testScope);else if(mode==='close')f.life.close();else{allowed=false;f.finish({state:'succeeded',result:{private:'must not return'}});}
 await expect(pending).rejects.toMatchObject({code:mode==='close'?'CLIENT_CLOSED':'FORBIDDEN',outcome:'unknown',retryable:false,traceId:'original-trace'});expect(f.query).not.toHaveBeenCalled();
 const record=await f.db.operation(f.request.key);expect(record).toMatchObject({state:'pending',traceId:'original-trace'});expect(record!.failureEffect).not.toBe('none');expect(record!.result).toBeUndefined();if(mode!=='authorize')f.finish({state:'succeeded',result:{private:'late result'}});
});
it('preserves not_started and zero dispatch when authorization is unavailable before the call',async()=>{
 const f=setup(()=>{throw new BusinessError('FORBIDDEN','Not authorized');});await expect(f.start()).rejects.toMatchObject({code:'FORBIDDEN',outcome:'not_started'});expect(f.execute).not.toHaveBeenCalled();expect(f.query).not.toHaveBeenCalled();
});
it('preserves not_started when revocation happens while journaling before command dispatch',async()=>{
 const f=setup(),claim=f.db.claimOperation.bind(f.db);vi.spyOn(f.db,'claimOperation').mockImplementation(async record=>{const value=await claim(record);f.operations.revoke(testScope);return value;});
 await expect(f.start()).rejects.toMatchObject({code:'FORBIDDEN',outcome:'not_started'});expect(f.execute).not.toHaveBeenCalled();
});
it('a confirmed offline read retires its concurrent write as unknown, then recovery only queries the original key',async()=>{
 const f=setup(),target={scope:testScope,target:'machine',session:'session',name:'fixture',agents:[]},production=new ProductionIntegration({authCode:'synthetic'},{clientId:'synthetic',readinessMode:'scoped'});
 Object.assign(production,{targets:new Map([[testScope.runtimeId,target]]),messages:{relayRequest:vi.fn().mockRejectedValue(new RelayError({code:'PEER_OFFLINE'}))},sink:{revoke:(scope:typeof testScope)=>f.operations.revoke(scope)}});
 const pending=f.start();void pending.catch(()=>{});await vi.waitFor(()=>expect(f.execute).toHaveBeenCalledTimes(1));await expect(production.read(testScope,'modelCatalog',{agentId:'owned-agent'})).rejects.toMatchObject({code:'RUNTIME_OFFLINE',outcome:'unknown'});
 await expect(pending).rejects.toMatchObject({code:'FORBIDDEN',outcome:'unknown',retryable:false});const originalKey=f.request.key;expect((await f.db.operation(originalKey))!.state).toBe('pending');f.finish({state:'succeeded',result:{private:'late'}});
 const scope={...testScope,authGeneration:'new-connection'};f.query.mockResolvedValue({state:'succeeded',result:{runtimeId:scope.runtimeId,conversationId:'conversation',messageId:'actual-message',turnId:'actual-turn',clientMessageId:originalKey}});
 const receipt=await f.operations.lookup(scope,{runtimeId:scope.runtimeId,conversationId:'conversation',mutationId:'original-operation'});expect(receipt).toMatchObject({state:'succeeded',clientCommandId:'original-operation',result:{messageId:'actual-message',turnId:'actual-turn'}});expect(f.execute).toHaveBeenCalledTimes(1);expect(f.query).toHaveBeenCalledExactlyOnceWith(scope,originalKey,expect.any(AbortSignal),expect.objectContaining({kind:'message.send'}));
});
