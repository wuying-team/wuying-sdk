import {describe, expect, it, vi} from 'vitest';
import {batchGetOperationTask, listIdentityAuthedSkills, listInstalledSkills} from './skill-api';
import type {AnonymousClient} from './anonymous-client';
import {APIError} from '../../../model/errors';

describe('Skill POP flag decoding',()=>{
  it('rejects malformed native owner input before dispatch',async()=>{
    const rpc=vi.fn();await expect(listInstalledSkills({doAnonymousRPC:rpc} as unknown as AnonymousClient,{}, {loginToken:'fixture-token',sessionId:'fixture-session',desktopId:'runtime',subAgentProvider:'../other'})).rejects.toThrow('subAgentProvider');expect(rpc).not.toHaveBeenCalled();
  });
  it('does not treat string false as installed or enabled',async()=>{
    const doAnonymousRPC=vi.fn(async()=>({
      Skills:[{SkillId:'s',SkillName:'skill',Installed:'false',AdminEnabled:'true',UserEnabled:'0',AutoInstall:'false'}],
      InstalledSkills:[{SkillId:'s',SkillName:'skill',UserEnabled:'false',AdminEnabled:'1',AutoInstall:'false'}],
    }));
    const client={doAnonymousRPC} as unknown as AnonymousClient;
    const auth={loginToken:'fixture-token',sessionId:'fixture-session'};
    const market=await listIdentityAuthedSkills(client,{}, {...auth,identityId:'runtime-1'});
    const installed=await listInstalledSkills(client,{}, {...auth,desktopId:'runtime-1'});
    expect(market.skills[0]).toMatchObject({installed:false,adminEnabled:true,userEnabled:false,autoInstall:false});
    expect(installed.installedSkills[0]).toMatchObject({adminEnabled:true,userEnabled:false,autoInstall:false});
  });
});

describe('Skill task read compatibility',()=>{
  const auth={loginToken:'fixture-token',sessionId:'fixture-session',loginRegionId:'region'};
  it('uses exact single-task reads only after the deployed nonempty-list metadata rejection',async()=>{
    const rpc=vi.fn(async(_ctx,action:string,_version,params)=>{
      if(action==='BatchGetOperationTask')throw new APIError('rejected',400,JSON.stringify({Code:'Missing.TaskIds'}));
      return {RequestId:'read-'+params.TaskId,OperationTask:{TaskId:params.TaskId,OperationStatus:'SUCCESS'}};
    });
    const result=await batchGetOperationTask({doAnonymousRPC:rpc} as unknown as AnonymousClient,{}, {...auth,taskIds:['task-b','task-a']});
    expect(result.operationTasks.map(x=>[x.taskId,x.operationStatus])).toEqual([['task-b','SUCCESS'],['task-a','SUCCESS']]);
    expect(rpc.mock.calls.map(x=>x[1])).toEqual(['BatchGetOperationTask','GetOperationTask','GetOperationTask']);
    for(const call of rpc.mock.calls.slice(1))expect(call[3]).toMatchObject({LoginToken:auth.loginToken,SessionId:auth.sessionId,LoginRegionId:'region'});
  });
  it.each(['Forbidden','InvalidTaskIds'])('preserves %s rather than attempting a different read',async code=>{
    const error=new APIError('rejected',400,JSON.stringify({Code:code}));const rpc=vi.fn(async()=>{throw error;});
    await expect(batchGetOperationTask({doAnonymousRPC:rpc} as unknown as AnonymousClient,{}, {...auth,taskIds:['task-a']})).rejects.toBe(error);expect(rpc).toHaveBeenCalledTimes(1);
  });
  it('never accepts a single-task result bound to a different ID',async()=>{
    const rpc=vi.fn(async(_ctx,action:string)=>{if(action==='BatchGetOperationTask')throw new APIError('rejected',400,JSON.stringify({Code:'Missing.TaskIds'}));return {OperationTask:{TaskId:'other',OperationStatus:'SUCCESS'}};});
    await expect(batchGetOperationTask({doAnonymousRPC:rpc} as unknown as AnonymousClient,{}, {...auth,taskIds:['task-a']})).rejects.toThrow('identity mismatch');
  });
  it('returns the authoritative failed task and error without converting the operation to success',async()=>{
    const rpc=vi.fn(async(_ctx,action:string)=>{if(action==='BatchGetOperationTask')throw new APIError('rejected',400,JSON.stringify({Code:'Missing.TaskIds'}));return {OperationTask:{TaskId:'task-a',OperationStatus:'FAILED',ErrorMsg:'TIMEOUT, timed out after 1 minutes',OperationType:'UNINSTALL'}};});
    const result=await batchGetOperationTask({doAnonymousRPC:rpc} as unknown as AnonymousClient,{}, {...auth,taskIds:['task-a']});
    expect(result.operationTasks[0]).toMatchObject({taskId:'task-a',operationStatus:'FAILED',errorMsg:'TIMEOUT, timed out after 1 minutes',operationType:'UNINSTALL'});
  });
  it.each([
    {status:400,taskIds:[]}, {status:400,taskIds:['']},
    {status:400,taskIds:Array.from({length:101},(_,i)=>'task-'+i)},
    {status:403,taskIds:['task-a']}, {status:500,taskIds:['task-a']},
  ])('does not recover invalid scope or nonmatching HTTP status $status',async({status,taskIds})=>{
    const error=new APIError('rejected',status,JSON.stringify({Code:'Missing.TaskIds'}));const rpc=vi.fn(async()=>{throw error;});
    await expect(batchGetOperationTask({doAnonymousRPC:rpc} as unknown as AnonymousClient,{}, {...auth,taskIds})).rejects.toBe(error);expect(rpc).toHaveBeenCalledTimes(1);
  });
});
