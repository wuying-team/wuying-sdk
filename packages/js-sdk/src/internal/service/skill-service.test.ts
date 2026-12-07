import {afterEach, describe, expect, it, vi} from 'vitest';
import {SkillServiceImpl} from './skill-service';
import {SkillRoutes} from '../router/skill_routes';
import {SkillManager} from '../../manager/skill-manager';
import {AuthType, PermissionLevel} from '../../model/credential';
import {NetworkError} from '../../model/errors';
import type {Container} from '../interfaces/interfaces';
import type {ServiceContainer} from '../container/container';
// Load the lazy POP implementation before fake timers control task polling.
import '../integrate/cloudapi/skill-api';

const logger={info(){},warn(){},error(){},debug(){}};
const services: SkillServiceImpl[]=[];
afterEach(()=>{for(const service of services)service.close();services.length=0;vi.useRealTimers();});

function fixture() {
  const calls: Array<{action:string,version:string,params:Record<string,string>}>=[];
  const rpc=vi.fn(async(_ctx,action:string,version:string,params:Record<string,string>)=>{
    calls.push({action,version,params});
    if(action==='BatchGetOperationTask') return {OperationTasks:[{TaskId:'task-1',SkillId:'s',SkillName:'skill',OperationStatus:'Failed'}]};
    return {OperationTasks:[{TaskId:'task-1',SkillId:'s'}],SkippedSkillIds:[]};
  });
  const container={
    config:()=>({logger:()=>logger,maxRetries:()=>3,retryBaseDelay:()=>1,retryMaxDelay:()=>1}),
    credential:()=>({type:()=>AuthType.LoginToken,permissionLevel:()=>PermissionLevel.User,waitForReady:async()=>{},getSessionId:()=> 'fixture-session',getLoginToken:()=> 'fixture-token',getLoginRegionId:()=> 'cn-fixture'}),
    skillMgmtClient:()=>({doAnonymousRPC:rpc}),
  } as unknown as Container;
  const routes=new SkillRoutes(container,logger);
  Object.assign(container,{skillRouter:()=>routes});
  const service=new SkillServiceImpl(container);services.push(service);
  Object.assign(container,{skillService:()=>service});
  return {container,service,calls,rpc};
}

describe('Skill mutation scope and outcomes',()=>{
  it.each(['installed','authorized','enable','install','uninstall'])('forwards the explicit native provider through %s without choosing a new default',async action=>{
    vi.useFakeTimers();const {container,calls}=fixture();const manager=await SkillManager.buildSkillManager({},container as unknown as ServiceContainer);
    const scope={runtimeId:'runtime-1',subAgentProvider:'MindAgent'};
    const pending=action==='installed'?manager.listInstalledSkills({},scope)
      :action==='authorized'?manager.listAgentAuthedSkills({},scope)
      :action==='enable'?manager.setSkillEnabled({},{...scope,skillNames:['skill'],enabled:false})
      :action==='install'?manager.entInstallSkills({},{...scope,skillIds:['s']})
      :manager.entUninstallSkills({},{...scope,skillInfos:[{skillId:'s',skillName:'skill'}]});
    await vi.advanceTimersByTimeAsync(2000);await pending;
    expect(calls[0].params).toMatchObject({LoginToken:'fixture-token',SessionId:'fixture-session',SubAgentProvider:'MindAgent'});
  });
  it.each(['install','uninstall'])('passes explicit Provider / Platform from Manager through %s to POP without any IM initialization',async action=>{
    vi.useFakeTimers();
    const {container,calls}=fixture();
    const manager=await SkillManager.buildSkillManager({},container as unknown as ServiceContainer);
    const req={runtimeId:'runtime-1',agentProvider:'Qoder',agentPlatform:'ENTERPRISE'};
    const pending=action==='install'
      ? manager.entInstallSkills({}, {...req,skillIds:['s']})
      : manager.entUninstallSkills({}, {...req,skillInfos:[{skillId:'s',skillName:'skill'}]});
    await vi.advanceTimersByTimeAsync(2000);
    const result=await pending;
    expect(result[0].operationStatus).toBe('Failed');
    expect(calls[0]).toEqual({action:action==='install'?'EntInstallSkills':'EntUninstallSkills',version:'2025-07-30',params:{
      LoginToken:'fixture-token',SessionId:'fixture-session',LoginRegionId:'cn-fixture',IdentityId:'runtime-1',AgentProvider:'Qoder',AgentPlatform:'ENTERPRISE',
      ...(action==='install'?{'SkillIds.1':'s'}:{'SkillInfos.1.SkillId':'s','SkillInfos.1.SkillName':'skill'}),
    }});
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['entInstallSkills','entUninstallSkills','setSkillEnabled'] as const)('does not automatically replay %s on a network error',async method=>{
    const {service,container}=fixture();
    const call=vi.fn(async()=>{throw new NetworkError('connection lost after submission');});
    const routes=container.skillRouter();Object.assign(routes,{[method]:call});
    const pending=method==='entInstallSkills' ? service.entInstallSkills({},'runtime-1',['s'])
      : method==='entUninstallSkills' ? service.entUninstallSkills({},'runtime-1',[{skillId:'s',skillName:'skill'}])
      : service.setSkillEnabled({},'runtime-1',['skill'],true);
    await expect(pending).rejects.toThrow();expect(call).toHaveBeenCalledTimes(1);
  });
});
