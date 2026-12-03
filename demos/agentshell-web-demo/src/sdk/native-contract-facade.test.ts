import {expect,it,vi} from 'vitest';
import {attachNativeContracts} from './native-contract-facade';
import {runtimeSessionControlCapabilitiesForNewConversation} from '../../.cache/shell/src/lib/runtime-session-controls';

it('preserves exact native catalog carrier identity so original approval controls use owner capabilities',async()=>{
 const agent={listAgents:vi.fn(async(_ctx:unknown,_request:unknown)=>({data:[{agentId:'open',name:'OpenCode'}],projection:{phase:'ready'}})),readNativeContract:vi.fn(async()=>({data:[{id:'open',adapterType:'acp'}]})),callNativeCloud:vi.fn(),listNativeCloudAgentInstances:vi.fn()};
 await attachNativeContracts({buildAgentManager:async()=>agent,buildConversationManager:async()=>({}),buildResourceManager:async()=>({})});
 const result=await agent.listAgents({},{runtimeId:'runtime'});
 expect(result.data[0]).toMatchObject({agentId:'open',adapterType:'acp'});
 expect(runtimeSessionControlCapabilitiesForNewConversation({id:'open',name:'OpenCode',agentType:(result.data[0] as any).adapterType} as any,false)).toMatchObject({approval:true,approvalAuthority:'gateway'});
});
