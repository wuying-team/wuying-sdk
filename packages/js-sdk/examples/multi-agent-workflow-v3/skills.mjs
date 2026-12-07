// Skills use the existing HTTP manager and the authenticated V3 Client.
// Cloud installation is runtime scoped. Provider values must come from the
// service or an explicit selection; a Gateway instance UUID is not a provider.
// `runtimeId` preserves the public SkillManager parameter name. Its value is
// the cloud skill service's confirmed target identity (Shell uses desktopId),
// not automatically the selected IM runtime's r-... identifier.
function argument(message) { return Object.assign(new Error(message), {code:'INVALID_ARGUMENT'}); }
function aborted() { return Object.assign(new Error('操作已取消'), {name:'AbortError'}); }
function scopeFields(scope = {}) {
  const fields = {};
  for (const name of ['agentProvider', 'agentPlatform']) {
    if (scope[name] !== undefined && typeof scope[name] !== 'string') throw argument('技能范围参数无效');
    if (scope[name]?.trim()) fields[name] = scope[name].trim();
  }
  return fields;
}
function requireRuntime(runtimeId) {
  if (typeof runtimeId !== 'string' || !runtimeId.trim()) throw argument('请选择运行环境');
  return runtimeId.trim();
}
function checkContext(context) { if (context.signal?.aborted) throw aborted(); }

export async function querySkills(client, context, runtimeId, kind, scope = {}) {
  runtimeId = requireRuntime(runtimeId);
  const fields = scopeFields(scope);
  if (kind !== 'installed' && kind !== 'market') throw argument('未知技能范围');
  checkContext(context);
  const manager = await client.buildSkillManager(context);
  checkContext(context);
  // ListInstalledSkills has no provider contract. For a provider selection use
  // the scoped authorization list's explicit Installed flag instead.
  if (kind === 'installed' && !Object.keys(fields).length) {
    return manager.listInstalledSkills(context, {runtimeId});
  }
  const result = await manager.listAgentAuthedSkills(context, {runtimeId, ...fields});
  return kind === 'installed' ? result.skills.filter(row => row.installed === true) : result.skills;
}

export function skillActionAvailability(row, kind, scope = {}) {
  const busy = row.operationStatus && !['success', 'failed'].includes(String(row.operationStatus).toLowerCase());
  const installed = kind === 'installed' || row.installed === true;
  const providerScoped = Object.keys(scopeFields(scope)).length > 0;
  return {
    install: !installed && row.adminEnabled !== false && Boolean(row.skillId) && !busy,
    uninstall: installed && Boolean(row.skillId && row.skillName) && !busy,
    toggle: installed && row.adminEnabled !== false && typeof row.userEnabled === 'boolean' && Boolean(row.skillName) && !providerScoped && !busy,
    reason: busy ? '技能任务执行中，请刷新状态。' : providerScoped ? '此范围的启停接口尚未提供；安装、卸载保留相同 Provider / Platform。' : row.adminEnabled === false ? '管理员已禁用此技能。' : '',
  };
}

export function summarizeSkillTasks(tasks) {
  if (!Array.isArray(tasks) || !tasks.length) {
    return {status:'outcome-unknown', tasks:[], message:'服务未返回可确认的操作任务，请刷新目录核对结果，不要重复提交。'};
  }
  const failed = tasks.filter(task => String(task.operationStatus).toLowerCase() === 'failed');
  const pending = tasks.filter(task => !['success', 'failed'].includes(String(task.operationStatus).toLowerCase()));
  if (pending.length) return {status:'pending', tasks, message:`${pending.length} / ${tasks.length} 个技能任务仍在执行，请刷新目录核对结果。`};
  if (failed.length) return {status:'failed', tasks, message:`${failed.length} / ${tasks.length} 个技能任务失败，请查看任务详情并刷新目录。`};
  return {status:'success', tasks, message:'技能任务已完成。'};
}

export function skillErrorSummary(error) {
  const code = typeof error?.code === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(error.code) ? error.code : 'REQUEST_FAILED';
  const requestId = typeof error?.requestId === 'string' && /^[A-Za-z0-9-]{8,80}$/.test(error.requestId) ? ` requestId=${error.requestId}` : '';
  return `技能请求失败 [${code}]${requestId}；请检查服务支持范围和登录授权。`;
}

export async function runSkillAction(client, context, {runtimeId, action, skill, enabled, agentProvider, agentPlatform}) {
  runtimeId = requireRuntime(runtimeId);
  const fields = scopeFields({agentProvider, agentPlatform});
  if (!skill || typeof skill.skillId !== 'string' || !skill.skillId.trim()) throw argument('缺少技能 ID');
  if (!['install', 'uninstall', 'toggle'].includes(action)) throw argument('未知技能操作');
  if (action !== 'install' && (typeof skill.skillName !== 'string' || !skill.skillName.trim())) throw argument('缺少技能名称');
  if (action === 'toggle' && (Object.keys(fields).length || typeof enabled !== 'boolean')) throw argument('当前范围不支持技能启停');
  checkContext(context);
  const manager = await client.buildSkillManager(context);
  checkContext(context);
  try {
    let tasks;
    if (action === 'install') tasks = await manager.entInstallSkills(context, {runtimeId, skillIds:[skill.skillId], ...fields});
    if (action === 'uninstall') tasks = await manager.entUninstallSkills(context, {runtimeId, skillInfos:[{skillId:skill.skillId, skillName:skill.skillName}], ...fields});
    if (action === 'toggle') tasks = await manager.setSkillEnabled(context, {runtimeId, skillNames:[skill.skillName], enabled});
    return summarizeSkillTasks(tasks);
  } catch (error) {
    const definitive = ['INVALID_ARGUMENT', 'INVALID_PARAMETER', 'PERMISSION_DENIED', 'PERMISSION_ERROR', 'AUTH_ERROR', 'BUSINESS_ERROR'].includes(error?.code);
    return {
      status: definitive ? 'failed' : 'outcome-unknown',
      tasks: Array.isArray(error?.completedTasks) ? error.completedTasks : [],
      taskIds: Array.isArray(error?.taskIds) ? error.taskIds : [],
      message: definitive ? skillErrorSummary(error) : '技能操作结果待确认；请刷新目录核对，不要重复提交。',
      errorCode: typeof error?.code === 'string' ? error.code : undefined,
    };
  }
}

const clientIdentities = new WeakMap();
let nextClientIdentity = 1;
function scopeKey(session) {
  const fields = scopeFields(session);
  if (!clientIdentities.has(session.client)) clientIdentities.set(session.client, nextClientIdentity++);
  return JSON.stringify([clientIdentities.get(session.client), session.runtimeId, fields.agentProvider || '', fields.agentPlatform || '']);
}
function rowKey(row) { return JSON.stringify([row.skillId, row.skillName || '']); }
function observed(action, row, enabled, rows, kind, scope) {
  const found = rows.find(candidate => candidate.skillId === row.skillId);
  if (action === 'install') return Boolean(found && (kind === 'installed' || found.installed === true));
  // A provider's installed view is filtered from an authorization response.
  // Absence in that subset is insufficient evidence of an uninstall.
  if (action === 'uninstall') return kind === 'installed' && !Object.keys(scopeFields(scope)).length ? !found : found?.installed === false;
  return found?.userEnabled === enabled;
}

/**
 * getSession: () => {client,runtimeId,signal,agentProvider?,agentPlatform?}.
 * runtimeId must be the confirmed cloud skill target; leave it empty until
 * a desktop identity is supplied or an authoritative mapping is available.
 */
export function createSkillController({getSession, onChange = () => {}}) {
  let generation = 0;
  let state = {phase:'idle', kind:'market', rows:[], result:undefined};
  let loaded;
  const uncertain = new Map();
  function publish(next) { state = {...state, ...next}; onChange({...state, rows:[...state.rows]}); }
  function capture() {
    const session = getSession();
    if (!session?.client) throw argument('请先连接账号');
    requireRuntime(session.runtimeId);
    return {...session, key:scopeKey(session)};
  }
  function valid(session, id) {
    const current = getSession();
    return id === generation && !session.signal?.aborted && current?.client === session.client && scopeKey(current) === session.key;
  }
  function pendingKey(session, row) { return `${session.key}:${rowKey(row)}`; }
  function reconcile(session, rows, kind) {
    for (const [key, record] of uncertain) {
      if (record.scope === session.key && observed(record.action, record.row, record.enabled, rows, kind, session)) uncertain.delete(key);
    }
  }
  return {
    snapshot: () => ({...state, rows:[...state.rows]}),
    reset() { generation++; loaded = undefined; publish({phase:'idle', rows:[], result:undefined}); },
    blocked(row) {
      const session = getSession();
      return Boolean(session?.client && uncertain.has(pendingKey({...session, key:scopeKey(session)}, row)));
    },
    async load(kind = state.kind) {
      if (state.phase === 'mutating') return;
      const session = capture(), id = ++generation;
      loaded = undefined;
      publish({phase:'loading', rows:[], kind, error:undefined});
      try {
        const rows = await querySkills(session.client, {signal:session.signal, timeout:30000}, session.runtimeId, kind, session);
        if (!valid(session, id)) return;
        loaded = session;
        reconcile(session, rows, kind);
        publish({phase:'ready', rows});
        return rows;
      } catch (error) {
        if (valid(session, id)) publish({phase:'error', error:skillErrorSummary(error)});
      }
    },
    async mutate(action, row, {enabled} = {}) {
      const session = capture();
      if (state.phase !== 'ready' || !loaded || loaded.client !== session.client || loaded.key !== session.key) throw argument('请先查询当前范围的技能');
      const current = state.rows.find(candidate => rowKey(candidate) === rowKey(row));
      if (!current || !skillActionAvailability(current, state.kind, session)[action]) throw argument('此技能当前不支持该操作');
      const key = pendingKey(session, current);
      if (uncertain.has(key)) throw argument('上次操作结果待确认，请刷新目录核对');
      const id = generation, kind = state.kind;
      uncertain.set(key, {scope:session.key, action, row:current, enabled});
      publish({phase:'mutating', result:{status:'pending', message:'正在提交技能操作并等待任务结果。'}});
      let result;
      try {
        result = await runSkillAction(session.client, {signal:session.signal, timeout:60000}, {runtimeId:session.runtimeId, ...scopeFields(session), action, skill:current, enabled});
      } catch (error) {
        // The preflight helper rejected before any mutation was dispatched.
        uncertain.delete(key);
        if (valid(session, id)) publish({phase:'ready', result:{status:'failed', message:skillErrorSummary(error)}});
        throw error;
      }
      if (result.status === 'success' || result.status === 'failed') uncertain.delete(key);
      if (!valid(session, id)) return result;
      try {
        const rows = await querySkills(session.client, {signal:session.signal, timeout:30000}, session.runtimeId, kind, session);
        if (!valid(session, id)) return result;
        reconcile(session, rows, kind);
        if (uncertain.has(key)) result = {...result, message:result.message + ' 目录尚未确认变更。'};
        else if (result.status !== 'success' && result.status !== 'failed') result = {...result, status:'success', message:'目录已确认技能状态变更。'};
        publish({phase:'ready', rows, result});
      } catch {
        if (valid(session, id)) publish({phase:'ready', result:{...result, message:result.message + ' 目录刷新失败，请稍后手动刷新。'}});
      }
      return result;
    },
  };
}
