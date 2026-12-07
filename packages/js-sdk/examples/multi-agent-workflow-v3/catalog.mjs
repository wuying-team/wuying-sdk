// V1's independent skill HTTP capability, reused without a message manager.
export function creditErrorSummary(error) {
  const code = typeof error?.code === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(error.code) ? error.code : 'REQUEST_FAILED';
  const id = error?.requestId || error?.businessCode;
  const requestId = typeof id === 'string' && /^[A-Za-z0-9-]{8,80}$/.test(id) ? id : undefined;
  return `积分 HTTP 查询失败 [${code}]${requestId ? ` requestId=${requestId}` : ''}；请检查积分服务或登录授权。`;
}
export async function queryCredits(client, context, {mode, agentType, agentIds}) {
  const manager = await client.buildCreditManager(context);
  if (context.signal?.aborted) throw new Error('查询已取消');
  if (mode === 'user') return {packages: [], usage: await manager.describeCreditUsageInfo(context, {usageType:'User'})};
  if (mode !== 'agent' || !agentType.trim() || !agentIds.length) throw {code:'INVALID_ARGUMENT'};
  const packages = await manager.describeCreditPackageAgents(context, {agentType:agentType.trim(),agentIds,fillAgent:true});
  const ids = [...new Set(packages.map(p => p.agentId).filter(Boolean))];
  if (!ids.length) return {packages, usage:undefined};
  if (context.signal?.aborted) throw new Error('查询已取消');
  try { return {packages, usage:await manager.describeCreditUsageInfo(context,{usageType:'Agent',agentIds:ids})}; }
  catch (error) { return {packages, usageError:error}; }
}
export async function querySkills(client, context, runtimeId, kind) {
  if (!runtimeId) throw new Error('请选择运行环境');
  const manager = await client.buildSkillManager(context);
  if (context.signal?.aborted) throw new Error('查询已取消');
  if (kind === 'installed') return manager.listInstalledSkills(context, { runtimeId });
  if (kind === 'market') return (await manager.listAgentAuthedSkills(context, { runtimeId })).skills;
  throw new Error('未知技能范围');
}
export function filterSkills(rows, query, categoryId) {
  const key = query.trim().toLocaleLowerCase();
  return rows.filter(s => (!categoryId || s.categoryId === categoryId) &&
    (!key || [s.displayName, s.skillName, s.skillId, s.description].some(v => String(v || '').toLocaleLowerCase().includes(key))));
}
export function skillState(s, kind) {
  if (s.adminEnabled === false) return '管理员已禁用';
  if (kind === 'market') return '已授权（不代表已安装）';
  if (s.userEnabled === false) return '用户已禁用';
  return s.adminEnabled === true && s.userEnabled === true ? '已启用' : '启用状态未知';
}
