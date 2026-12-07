import {expect,it,vi} from 'vitest';
import {IDBFactory} from 'fake-indexeddb';
import {ProductionIntegration} from '../../integrate/gateway/production-integration';
import {AgentManager} from '../../../manager/agent-manager';
import {Service} from './service';
import {FixtureIntegration,testScope} from './test-fixture';
const ref={runtimeId:'runtime',primaryAgentId:'primary'};
const primary={id:'primary',type:'native',catalogId:'catalog',envType:'local',envId:''};
const inventory=[primary,{...primary,id:'expert',subAgentId:'profile',name:'Expert'}];
const resolution={schemaVersion:1,primaryAgentId:'primary',catalogId:'catalog',envType:'local',envId:'',profiles:[{subAgentId:'profile',agentId:'expert',status:'available'}]};
function production(){
 const p=new ProductionIntegration({loginToken:'fixture',sessionId:'fixture',endUserId:'fixture'},{clientId:'fixture'});
 vi.spyOn(p as any,'target').mockReturnValue({target:'machine',scope:testScope});
 const rpc=vi.spyOn(p as any,'rpc').mockImplementation(async(_t,_m,params)=>(params as any).profileResolution?structuredClone(resolution):structuredClone(inventory));
 return {p,rpc};
}
it('certifies the production read while preserving global partial and legacy array semantics',async()=>{
 const {p}=production(),integration=Object.assign(new FixtureIntegration(),{read:p.read.bind(p)});
 const service=new Service(integration,new IDBFactory(),crypto.randomUUID());
 try{const manager=new AgentManager(service),result=await manager.getExpertDirectory({},ref);
 expect(result.data).toMatchObject({...ref,complete:true,experts:[{expertId:'profile',agentId:'expert',capabilities:{privateChat:{supported:true}}}]});
 expect(result.projection.coverage).toBe('partial');const old=await manager.listExperts({},ref);expect(Array.isArray(old.items)).toBe(true);expect(old.projection.coverage).toBe('partial');
 }finally{await service.close();await p.close();vi.restoreAllMocks();}
});
it.each(['omitted','duplicate','foreign','scope','schema','route','status'])('fails closed on %s resolution',async mode=>{
 const {p,rpc}=production(),value=structuredClone(resolution);
 if(mode==='omitted')value.profiles=[];
 if(mode==='duplicate')value.profiles.push(value.profiles[0]);
 if(mode==='foreign')value.profiles[0].subAgentId='other';
 if(mode==='scope')value.envId='foreign';
 if(mode==='schema')value.schemaVersion=2;
 if(mode==='route')value.profiles[0].agentId='other';
 if(mode==='status')value.profiles[0].status='future';
 rpc.mockResolvedValueOnce(inventory).mockResolvedValueOnce(value);
 try{const result=p.read(testScope,'expertDirectory',{primaryAgentId:'primary'});if(mode==='omitted')expect(await result).toMatchObject({complete:false});else await expect(result).rejects.toMatchObject({code:'PROTOCOL_ERROR'});}
 finally{await p.close();vi.restoreAllMocks();}
});
it('keeps disabled profiles complete but not executable',async()=>{
 const {p,rpc}=production();rpc.mockResolvedValueOnce(inventory).mockResolvedValueOnce({...resolution,profiles:[{subAgentId:'profile',status:'disabled'}]});
 try{expect(await p.read(testScope,'expertDirectory',{primaryAgentId:'primary'})).toMatchObject({complete:true,experts:[{status:'disabled',capabilities:{privateChat:{supported:false},groupMember:{supported:false}}}]});}
 finally{await p.close();vi.restoreAllMocks();}
});
it('fences revocation during the read',async()=>{
 let finish!:(v:unknown)=>void;const integration=Object.assign(new FixtureIntegration(),{read:vi.fn(()=>new Promise(resolve=>{finish=resolve;}))});
 const service=new Service(integration,new IDBFactory(),crypto.randomUUID());
 try{const pending=new AgentManager(service).getExpertDirectory({},ref),rejected=expect(pending).rejects.toMatchObject({code:'FORBIDDEN'});await vi.waitFor(()=>expect(integration.read).toHaveBeenCalled());integration.sink!.revoke(testScope);finish({...ref,experts:[],complete:true});await rejected;}
 finally{await service.close();}
});
