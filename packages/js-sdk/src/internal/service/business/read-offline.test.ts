import {expect,it,vi} from 'vitest';
import {ProductionIntegration} from '../../integrate/gateway/production-integration';
import {RelayError} from '../../integrate/agentim/relay/errors';
import {testScope} from './test-fixture';
function setup(failure:unknown,scoped=true){
 const integration=new ProductionIntegration({authCode:'synthetic'},{clientId:'synthetic',readinessMode:scoped?'scoped':'legacy'});
 const target={scope:testScope,target:'machine',session:'session',name:'fixture',agents:[]},other={...target,scope:{...testScope,runtimeId:'other'},target:'other-machine'},targets=new Map([[testScope.runtimeId,target],['other',other]]),revoke=vi.fn();
 const relayRequest=vi.fn().mockRejectedValueOnce(failure).mockImplementation(async(request:any)=>({status:'completed',data:{jsonrpc:'2.0',id:request.data.payload.id,result:[{workspaceId:'owned'}]}}));
 Object.assign(integration,{targets,messages:{relayRequest},sink:{revoke}});return {integration,target,other,targets,revoke,relayRequest};
}
it('retires only the confirmed offline scoped target and never replays its read',async()=>{
 const f=setup(new RelayError({code:'PEER_OFFLINE',message:'private transport body'}));
 await expect(f.integration.read(testScope,'workspaces',{})).rejects.toMatchObject({code:'RUNTIME_OFFLINE',outcome:'unknown',retryable:true});
 expect(f.relayRequest).toHaveBeenCalledTimes(1);expect(f.targets.has(testScope.runtimeId)).toBe(false);expect(f.targets.get('other')).toBe(f.other);expect(f.revoke).toHaveBeenCalledExactlyOnceWith(testScope);
 // Reconnection is explicit and uses a new authorization generation, never the old target.
 const scope={...testScope,authGeneration:'replacement'},replacement={...f.target,scope,session:'new-session'};f.targets.set(scope.runtimeId,replacement);
 await expect(f.integration.read(scope,'workspaces',{})).resolves.toEqual([{workspaceId:'owned'}]);expect(f.relayRequest).toHaveBeenCalledTimes(2);expect(f.targets.get(scope.runtimeId)).toBe(replacement);
});
it.each([Object.assign(new Error('spoofed'),{code:'PEER_OFFLINE'}),new RelayError({code:'RESPONSE_TIMEOUT'}),new RelayError({code:'UNAUTHORIZED'})])('does not retire a target for an unproven peer failure: %s',async failure=>{
 const f=setup(failure);await expect(f.integration.read(testScope,'workspaces',{})).rejects.toBe(failure);expect(f.targets.get(testScope.runtimeId)).toBe(f.target);expect(f.revoke).not.toHaveBeenCalled();expect(f.relayRequest).toHaveBeenCalledTimes(1);
});
it('does not retire a replacement target when an old connection fails late',async()=>{
 const f=setup(new RelayError({code:'PEER_OFFLINE'}));let reject!:(error:unknown)=>void;f.relayRequest.mockReset().mockImplementationOnce(()=>new Promise((_,no)=>{reject=no;}));const pending=f.integration.read(testScope,'workspaces',{});
 const replacement={...f.target,scope:{...testScope,authGeneration:'replacement'},session:'replacement'};f.targets.set(testScope.runtimeId,replacement);reject(new RelayError({code:'PEER_OFFLINE'}));
 await expect(pending).rejects.toMatchObject({code:'RUNTIME_OFFLINE'});expect(f.targets.get(testScope.runtimeId)).toBe(replacement);expect(f.revoke).not.toHaveBeenCalled();
});
it('preserves legacy connection retirement policy while normalizing an authoritative read failure',async()=>{
 const f=setup(new RelayError({code:'PEER_OFFLINE'}),false);await expect(f.integration.read(testScope,'workspaces',{})).rejects.toMatchObject({code:'RUNTIME_OFFLINE'});expect(f.targets.get(testScope.runtimeId)).toBe(f.target);expect(f.revoke).not.toHaveBeenCalled();
});
it('does not mutate connection ownership after the integration closes while a read is pending',async()=>{
 const f=setup(new RelayError({code:'PEER_OFFLINE'}));let reject!:(error:unknown)=>void;f.relayRequest.mockReset().mockImplementationOnce(()=>new Promise((_,no)=>{reject=no;}));const pending=f.integration.read(testScope,'workspaces',{});Object.assign(f.integration,{closed:true});reject(new RelayError({code:'PEER_OFFLINE'}));
 await expect(pending).rejects.toMatchObject({code:'RUNTIME_OFFLINE'});expect(f.targets.get(testScope.runtimeId)).toBe(f.target);expect(f.revoke).not.toHaveBeenCalled();
});
