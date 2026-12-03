import {afterEach, describe, expect, it} from 'vitest';
import {createServer, type Server} from 'node:http';
import {SkillServiceImpl} from './skill-service';
import {SkillRoutes} from '../router/skill_routes';
import {SkillManager} from '../../manager/skill-manager';
import {AnonymousClient} from '../integrate/cloudapi/anonymous-client';
import {AuthType, PermissionLevel} from '../../model/credential';
import type {Container} from '../interfaces/interfaces';
import type {ServiceContainer} from '../container/container';

const quiet={info(){},warn(){},error(){},debug(){}};
const owned:Array<{server:Server;client:AnonymousClient;service:SkillServiceImpl}>=[];
afterEach(async()=>{for(const f of owned.splice(0)){f.service.close();f.client.close();f.server.closeAllConnections();await new Promise<void>(r=>f.server.close(()=>r()));}});
async function fixture(response:Record<string,unknown>){
 const actions:string[]=[];
 const server=createServer(async(req,res)=>{
  let body='';for await(const part of req)body+=part.toString();
  const params=new URLSearchParams(body),action=params.get('Action')!;actions.push(action);
  const value=action==='BatchGetOperationTask'
   ?{OperationTasks:[{TaskId:'task-known',SkillId:'skill',OperationStatus:'SUCCESS'}]}
   :response;
  res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(value));
 });
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const port=(server.address() as {port:number}).port;
 const client=new AnonymousClient({endpoint:'http://127.0.0.1:'+port,version:'2025-07-30',timeout:4000,logger:quiet,resourceOperations:true});
 const container={config:()=>({logger:()=>quiet,maxRetries:()=>3,retryBaseDelay:()=>1,retryMaxDelay:()=>1}),
  credential:()=>({type:()=>AuthType.LoginToken,permissionLevel:()=>PermissionLevel.User,waitForReady:async()=>{},getSessionId:()=> 'fixture-session',getLoginToken:()=> 'fixture-token',getLoginRegionId:()=> 'fixture-region'}),
  skillMgmtClient:()=>client} as unknown as Container;
 const router=new SkillRoutes(container,quiet);Object.assign(container,{skillRouter:()=>router});
 const service=new SkillServiceImpl(container);Object.assign(container,{skillService:()=>service});owned.push({server,client,service});
 const manager=await SkillManager.buildSkillManager({},container as unknown as ServiceContainer);
 return {manager,actions};
}
type Action='install'|'uninstall'|'enable';
const methods:Record<Action,string>={install:'EntInstallSkills',uninstall:'EntUninstallSkills',enable:'SetSkillEnabled'};
function invoke(f:Awaited<ReturnType<typeof fixture>>,action:Action,subAgentProvider?:string){
 const ctx={timeout:4000},scope={runtimeId:'runtime',subAgentProvider};
 return action==='install'?f.manager.entInstallSkills(ctx,{...scope,skillIds:['skill']})
  :action==='uninstall'?f.manager.entUninstallSkills(ctx,{...scope,skillInfos:[{skillId:'skill',skillName:'skill'}]})
  :f.manager.setSkillEnabled(ctx,{...scope,skillNames:['skill'],enabled:false});
}
function wire(action:Action,ids:unknown){return action==='enable'?{Data:{TaskIds:ids}}:{OperationTasks:ids,SkippedSkillIds:['skipped']};}
describe('original skill task-group receipt integrity over actual HTTP',()=>{
 it('does not return a completed valid subset when a nonempty original group contains an empty task ID',async()=>{
  const f=await fixture({OperationTasks:[{SkillId:'skill',TaskId:'task-known'},{SkillId:'other',TaskId:''}],SkippedSkillIds:[]});
  await expect(f.manager.entInstallSkills({timeout:4000},{runtimeId:'runtime',skillIds:['skill']})).rejects.toMatchObject({code:'PROTOCOL_ERROR',outcome:'unknown',retryable:false});
  expect(f.actions).toEqual(['EntInstallSkills']);
 });
 it('preserves an explicitly empty task group and separately declared skipped skills as a legitimate no-op',async()=>{
  const f=await fixture({OperationTasks:[],SkippedSkillIds:['skill']});
  await expect(f.manager.entInstallSkills({timeout:4000},{runtimeId:'runtime',skillIds:['skill']})).resolves.toEqual([]);
  expect(f.actions).toEqual(['EntInstallSkills']);
 });
 const badRows: Array<[string,unknown]>=[['missing',{}],['null-ID',{TaskId:null}],['blank',{TaskId:' \t '}],['number',{TaskId:1}],['zero',{TaskId:0}],['boolean',{TaskId:false}],['object',{TaskId:{}}],['array',{TaskId:[]}],['null-row',null]];
 for(const action of ['install','uninstall','enable'] as const){
  it.each(badRows)(action+' rejects a whole nonempty declared group containing %s without polling or repeating the write',async(_name,row)=>{
   const ids=action==='enable'?['task-known',row===null?null:(row as Record<string,unknown>).TaskId]:[{TaskId:'task-known',SkillId:'skill'},row];
   const f=await fixture(wire(action,ids));
   let error:unknown;try{await invoke(f,action);}catch(e){error=e;}
   expect(error).toMatchObject({code:'PROTOCOL_ERROR',outcome:'unknown',retryable:false});
   expect(error).not.toHaveProperty('taskIds');
   expect(f.actions).toEqual([methods[action]]);
  });
  it.each([{},'invalid',17]) (action+' rejects a present non-array task container %j after one original write',async value=>{
   const f=await fixture(wire(action,value));
   await expect(invoke(f,action)).rejects.toMatchObject({code:'PROTOCOL_ERROR',outcome:'unknown'});
   expect(f.actions).toEqual([methods[action]]);
  });
  it.each([[],null,undefined])(action+' keeps legacy empty, null or missing task collections as no-op (%j)',async value=>{
   const f=await fixture(wire(action,value));
   await expect(invoke(f,action)).resolves.toEqual([]);expect(f.actions).toEqual([methods[action]]);
  });
  it(action+' observes the complete valid original group and preserves its exact identity',async()=>{
   const f=await fixture(wire(action,action==='enable'?['task-known']:[{TaskId:'task-known',SkillId:'skill'}]));
   const result=await invoke(f,action);expect(result).toHaveLength(1);expect(result[0]).toMatchObject({taskId:'task-known',operationStatus:'SUCCESS'});
   expect(f.actions).toEqual([methods[action],'BatchGetOperationTask']);
  });
  it(action+' leaves pre-dispatch argument rejection outside the post-write protocol classification',async()=>{
   const f=await fixture(wire(action,[]));
   let error:unknown;try{await invoke(f,action,'../invalid');}catch(e){error=e;}
   expect(error).toBeInstanceOf(Error);expect((error as {outcome?:string}).outcome).not.toBe('unknown');expect(f.actions).toEqual([]);
  });
 }
});
