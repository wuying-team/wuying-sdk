import {test} from 'node:test';
import assert from 'node:assert/strict';
import {querySkills, runSkillAction, skillActionAvailability, summarizeSkillTasks, createSkillController, skillErrorSummary} from './skills.mjs';

const success = {taskId:'task-1', operationStatus:'Success'};
const skill = {skillId:'skill-1', skillName:'review', installed:false, adminEnabled:true};
const deferred = () => { let resolve; const promise = new Promise(r => {resolve=r;}); return {promise, resolve}; };

test('provider queries preserve service values and use Installed instead of a runtime-wide installed list', async () => {
  const calls=[];
  const manager={
    listInstalledSkills: async (_, req) => {calls.push(req);return [skill];},
    listAgentAuthedSkills: async (_, req) => {calls.push(req);return {skills:[skill, {...skill, skillId:'installed', installed:true}]};},
  };
  const client={buildSkillManager:async()=>manager};
  assert.deepEqual(await querySkills(client, {}, 'runtime-1', 'installed'), [skill]);
  assert.deepEqual(await querySkills(client, {}, 'runtime-1', 'installed', {agentProvider:' Qoder ',agentPlatform:'ENTERPRISE'}), [{...skill, skillId:'installed', installed:true}]);
  assert.deepEqual(calls, [{runtimeId:'runtime-1'}, {runtimeId:'runtime-1', agentProvider:'Qoder',agentPlatform:'ENTERPRISE'}]);
  await assert.rejects(querySkills(client, {signal:AbortSignal.abort()}, 'runtime-1', 'market'), {name:'AbortError'});
});

test('mutations carry the same explicit provider scope and invoke only public managers', async () => {
  const calls=[];
  const manager={
    entInstallSkills:async(_,req)=>{calls.push(req);return [success];},
    entUninstallSkills:async(_,req)=>{calls.push(req);return [success];},
    setSkillEnabled:async(_,req)=>{calls.push(req);return [success];},
  };
  const client={buildSkillManager:async()=>manager};
  const scope={runtimeId:'runtime-1',agentProvider:'Qoder',agentPlatform:'ENTERPRISE',skill};
  assert.equal((await runSkillAction(client, {}, {...scope,action:'install'})).status,'success');
  assert.equal((await runSkillAction(client, {}, {...scope,action:'uninstall'})).status,'success');
  assert.deepEqual(calls,[
    {runtimeId:'runtime-1',skillIds:['skill-1'],agentProvider:'Qoder',agentPlatform:'ENTERPRISE'},
    {runtimeId:'runtime-1',skillInfos:[{skillId:'skill-1',skillName:'review'}],agentProvider:'Qoder',agentPlatform:'ENTERPRISE'},
  ]);
  await assert.rejects(runSkillAction(client, {}, {...scope,action:'toggle',enabled:true}), /不支持技能启停/);
  assert.equal(calls.length,2);
  await runSkillAction(client, {}, {runtimeId:'runtime-1',skill,action:'toggle',enabled:false});
  assert.deepEqual(calls[2],{runtimeId:'runtime-1',skillNames:['review'],enabled:false});
});

test('failed tasks, missing tasks, partial terminal results and timeouts are never reported as completed success', async () => {
  assert.equal(summarizeSkillTasks([]).status,'outcome-unknown');
  assert.equal(summarizeSkillTasks([{...success,operationStatus:'Failed'}]).status,'failed');
  assert.equal(summarizeSkillTasks([{...success,operationStatus:'Failed'},{...success,operationStatus:'Running'}]).status,'pending');
  let calls=0;
  const client={buildSkillManager:async()=>({entInstallSkills:async()=>{calls++;throw Object.assign(new Error('token must not be displayed'),{code:'TIMEOUT',taskIds:['task-1']});}})};
  const result=await runSkillAction(client, {}, {runtimeId:'runtime-1',skill,action:'install'});
  assert.equal(calls,1);assert.equal(result.status,'outcome-unknown');assert.deepEqual(result.taskIds,['task-1']);
  assert.doesNotMatch(result.message,/token/);
  assert.doesNotMatch(skillErrorSummary({code:'invalid\ntoken',message:'secret'}),/secret|token/);
});

test('availability distinguishes runtime enable/disable from provider install scope', () => {
  const installed={...skill,installed:true,userEnabled:false};
  assert.equal(skillActionAvailability(installed,'installed').toggle,true);
  assert.equal(skillActionAvailability(installed,'installed',{agentProvider:'Qoder'}).toggle,false);
  assert.equal(skillActionAvailability(installed,'installed',{agentProvider:'Qoder'}).uninstall,true);
  assert.equal(skillActionAvailability({...skill,operationStatus:'Running'},'market').install,false);
  assert.equal(skillActionAvailability({...skill,adminEnabled:false},'market').install,false);
});

test('unknown outcome blocks repeat submission until authoritative refresh confirms the requested state', async () => {
  let rows=[skill],writes=0;
  const client={buildSkillManager:async()=>({
    listAgentAuthedSkills:async()=>({skills:rows}),
    entInstallSkills:async()=>{writes++;throw Object.assign(new Error('timeout'),{code:'TIMEOUT'});},
  })};
  const session={client,runtimeId:'runtime-1'};
  const controller=createSkillController({getSession:()=>session});
  await controller.load();
  assert.equal((await controller.mutate('install',skill)).status,'outcome-unknown');
  assert.equal(controller.blocked(skill),true);
  await assert.rejects(controller.mutate('install',skill),/结果待确认/);
  assert.equal(writes,1);
  rows=[{...skill,installed:true}];await controller.load();
  assert.equal(controller.blocked(skill),false);
});

test('duplicate in-flight clicks and stale callbacks after a runtime switch cannot update the new scope', async () => {
  const write=deferred();let rows=[skill];
  const client={buildSkillManager:async()=>({listAgentAuthedSkills:async()=>({skills:rows}),entInstallSkills:async()=>write.promise})};
  let session={client,runtimeId:'runtime-1'};
  const updates=[];
  const controller=createSkillController({getSession:()=>session,onChange:s=>updates.push(s)});
  await controller.load();const pending=controller.mutate('install',skill);
  await assert.rejects(controller.mutate('install',skill),/先查询/);
  session={client,runtimeId:'runtime-2'};rows=[];controller.reset();await controller.load();
  const count=updates.length;write.resolve([success]);await pending;
  assert.equal(updates.length,count);assert.deepEqual(controller.snapshot().rows,[]);
});

test('provider and platform keys remain distinct even when values match', async () => {
  const client={buildSkillManager:async()=>({listAgentAuthedSkills:async()=>({skills:[skill]}),entInstallSkills:async()=>[]})};
  let session={client,runtimeId:'runtime-1',agentProvider:'same'};
  const controller=createSkillController({getSession:()=>session});await controller.load();await controller.mutate('install',skill);
  assert.equal(controller.blocked(skill),true);
  session={client,runtimeId:'runtime-1',agentPlatform:'same'};controller.reset();await controller.load();
  assert.equal(controller.blocked(skill),false);
});

test('unknown outcomes remain isolated between authenticated Client instances', async () => {
  const manager={listAgentAuthedSkills:async()=>({skills:[skill]}),entInstallSkills:async()=>[]};
  const first={buildSkillManager:async()=>manager}, second={buildSkillManager:async()=>manager};
  let session={client:first,runtimeId:'runtime-1'};
  const controller=createSkillController({getSession:()=>session});
  await controller.load();await controller.mutate('install',skill);assert.equal(controller.blocked(skill),true);
  session={client:second,runtimeId:'runtime-1'};controller.reset();await controller.load();
  assert.equal(controller.blocked(skill),false);
  session={client:first,runtimeId:'runtime-1'};controller.reset();await controller.load();
  assert.equal(controller.blocked(skill),true);
});

test('a missing row in the provider-filtered installed subset does not prove an uninstall', async () => {
  const installed={...skill,installed:true};let rows=[installed];
  const client={buildSkillManager:async()=>({
    listAgentAuthedSkills:async()=>({skills:rows,totalCount:100}),
    entUninstallSkills:async()=>{rows=[];return [];},
  })};
  const session={client,runtimeId:'runtime-1',agentProvider:'Qoder'};
  const controller=createSkillController({getSession:()=>session});
  await controller.load('installed');
  assert.equal((await controller.mutate('uninstall',installed)).status,'outcome-unknown');
  assert.equal(controller.blocked(installed),true);
  rows=[{...installed,installed:false}];await controller.load('market');
  assert.equal(controller.blocked(installed),false);
});
