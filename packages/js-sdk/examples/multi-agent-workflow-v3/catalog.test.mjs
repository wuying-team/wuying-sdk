import { test } from 'node:test';
import assert from 'node:assert/strict';
import { querySkills, filterSkills, skillState } from './catalog.mjs';

test('skill reads use only the shared public SkillManager and preserve runtime identity', async () => {
  const calls = [];
  const manager = {
    listInstalledSkills: async (ctx, req) => { calls.push(req); return [{skillId:'i'}]; },
    listAgentAuthedSkills: async (ctx, req) => { calls.push(req); return {skills:[{skillId:'m'}]}; },
  };
  const client = {buildSkillManager: async () => manager};
  assert.deepEqual(await querySkills(client, {}, 'runtime-1', 'installed'), [{skillId:'i'}]);
  assert.deepEqual(await querySkills(client, {}, 'runtime-1', 'market'), [{skillId:'m'}]);
  assert.deepEqual(calls, [{runtimeId:'runtime-1'}, {runtimeId:'runtime-1'}]);
  await assert.rejects(querySkills(client, {}, '', 'market'));
  await assert.rejects(querySkills(client, {signal:AbortSignal.abort()}, 'runtime-1', 'market'));
  await assert.rejects(querySkills({buildSkillManager:async()=>{throw new Error('denied');}}, {}, 'runtime-1', 'market'), /denied/);
});
test('skill search and categories do not invent install or enabled state', () => {
  const rows = [{skillId:'1',displayName:'Review',categoryId:'a'}, {skillId:'2',description:'review',categoryId:'b'}];
  assert.deepEqual(filterSkills(rows, ' REVIEW ', 'a'), [rows[0]]);
  assert.equal(skillState({}, 'installed'), '启用状态未知');
  assert.equal(skillState({adminEnabled:false,userEnabled:true}, 'installed'), '管理员已禁用');
  assert.equal(skillState({adminEnabled:true,userEnabled:true}, 'installed'), '已启用');
  assert.equal(skillState({}, 'market'), '已授权（不代表已安装）');
});
