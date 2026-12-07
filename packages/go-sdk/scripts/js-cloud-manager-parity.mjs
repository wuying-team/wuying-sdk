// Runs the current Node managers as the behavioral oracle. Never contacts a cloud service.
import {createRequire} from 'node:module';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const js = path.resolve(root, '../js-sdk');
const require = createRequire(path.join(js, 'package.json'));
const temp = mkdtempSync(path.join(tmpdir(), 'cloud-manager-parity-'));
try {
  const managers = ['Skill', 'Runtime', 'Credit'];
  const entry = managers.map(name => `export {${name}Manager} from ${JSON.stringify(path.join(js, 'src/manager', name.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase() + '-manager.ts'))};`).join('\n');
  await require('esbuild').build({stdin: {contents: entry, resolveDir: js, loader: 'ts'}, bundle: true, platform: 'node', format: 'esm', outfile: path.join(temp, 'entry.mjs'), logLevel: 'silent'});
  const lib = await import('file://' + path.join(temp, 'entry.mjs'));
  const calls = [];
  const record = (name, result) => async (_ctx, ...args) => { calls.push([name, ...args]); return result; };
  const container = {
    skillService: () => Object.fromEntries(['listCategories', 'listInstalledSkills', 'listAgentAuthedSkills', 'setSkillEnabledAndWait', 'entInstallSkillsAndWait', 'entUninstallSkillsAndWait'].map(n => [n, record(n, n === 'listAgentAuthedSkills' ? {skills:[],totalCount:0} : [])])),
    creditService: () => ({describeCreditPackageAgents: record('creditPackage', []), describeCreditUsageInfo: record('creditUsage', {})}),
    agentService: () => ({getAgentList: record('listAgents', {agents:[{id:'MATCH-id',name:'agent'},{id:'other',name:'other'}], totalCount:2})}),
    desktopService: () => ({approveFotaUpdate: record('fota', undefined),
      describeUserResourceFeatures: record('features', {data:[{resourceFeatures:[{featureList:[{featureId:'bad'},{featureId:'good',featureName:'terminal',icon:'icon'}]}]}]}),
      generateSceneUrl: async (_ctx, desktopId, region, scene) => { calls.push(['scene',desktopId,region,scene]); if(scene==='bad') throw Error('fixture'); return {requestId:'scene-request',url:'https://fixture.invalid/scene'}; }}),
    config: () => ({logger: () => ({debug() {}})}),
  };
  const skill = await lib.SkillManager.buildSkillManager({},container);
  const cloud = new lib.RuntimeManager(container,()=>{});
  assert.equal('listAgentInstances' in cloud, false);
  const credit = new lib.CreditManager(container);
  let count=0;
  async function check(action, expected, result) { calls.length=0; const got=await action(); assert.deepEqual(calls,expected); if(result!==undefined) assert.deepEqual(got,result); count++; }
  await check(()=>skill.listCategories({},{}),[['listCategories']]);
  await check(()=>skill.listInstalledSkills({},{desktopID:'desktop',categoryID:'cat',skillName:'name'}),[['listInstalledSkills','desktop','cat','name',undefined]]);
  await check(()=>skill.listAgentAuthedSkills({},{runtimeId:'desktop',agentPlatform:'platform',agentProvider:'p'}),[['listAgentAuthedSkills','desktop','platform','p',undefined]]);
  await check(()=>skill.setSkillEnabled({},{runtimeId:'desktop',skillNames:['name'],enabled:false}),[['setSkillEnabledAndWait','desktop',['name'],false,undefined]]);
  await check(()=>skill.entInstallSkills({},{runtimeId:'desktop',skillIds:['s'],agentProvider:'p',agentPlatform:'platform'}),[['entInstallSkillsAndWait','desktop',['s'],'p','platform',undefined]]);
  await check(()=>skill.entUninstallSkills({},{runtimeId:'desktop',skillInfos:[{skillId:'s',skillName:'name'}],agentProvider:'p',agentPlatform:'platform'}),[['entUninstallSkillsAndWait','desktop',[{skillId:'s',skillName:'name'}],'p','platform',undefined]]);
  await check(()=>cloud.approveFotaUpdate({},{resourceId:'desktop',appVersion:'2'}),[['fota','desktop','2','','','']]);
  await check(()=>cloud.generateSceneUrl({},{desktopId:'desktop'}),[['features','desktop',''],['scene','desktop','','bad'],['scene','desktop','','good']],{items:[{requestId:'scene-request',url:'https://fixture.invalid/scene',feature:{featureId:'good',featureName:'terminal',icon:'icon'}}]});
  await check(()=>cloud.describeCreditPackageAgents({},{}),[['creditPackage','',[],false]]);
  await check(()=>cloud.describeCreditUsageInfo({},{}),[['creditUsage',{usageType:undefined,agentIds:undefined,fillAgent:undefined}]]);
  await check(()=>credit.describeCreditPackageAgents({},{agentType:'desktop',agentIds:['a']}),[['creditPackage','desktop',['a'],true]]);
  await check(()=>credit.describeCreditPackageAgents({},{agentType:'desktop',agentIds:['a'],fillAgent:false}),[['creditPackage','desktop',['a'],false]]);
  await check(()=>credit.describeCreditUsageInfo({},{usageType:'Agent',agentIds:['a'],fillAgent:true}),[['creditUsage',{usageType:'Agent',agentIds:['a'],fillAgent:true}]]);
  for (const action of [()=>credit.describeCreditPackageAgents({},{}),()=>credit.describeCreditUsageInfo({},{usageType:'Agent',agentIds:[]}),()=>skill.listInstalledSkills({},{})]) {
    calls.length=0; await assert.rejects(async()=>action()); assert.deepEqual(calls,[]); count++;
  }
  console.log(`PASS: ${count} current Node cloud-manager behavior assertions`);
} finally { rmSync(temp, {recursive:true,force:true}); }
