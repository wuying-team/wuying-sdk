/** UI policy only. All transport and persistence belong to the public SDK. */
export function manualLoginOptions(mode, { authCode, loginToken, sessionId, endUserId, loginRegionId = '' }) {
  if (mode !== 'code' && mode !== 'login') throw { code: 'INVALID_ARGUMENT' };
  const options = mode === 'code' ? { authCode } : { loginToken, sessionId, endUserId };
  if (loginRegionId.trim()) options.loginRegionId = loginRegionId.trim();
  return options;
}

export const availableAgents = agents => agents.filter(a => a.enabled && a.availability === 'available');
export const coordinators = agents => availableAgents(agents).filter(a => a.capabilities.group.supported);

/** Scope first, then availability, like AgentShell's composer. No name-based identity guesses. */
export function agentChoices(agents, runtimeId, { all = false, query = '' } = {}) {
  const scoped = agents.filter(a => a.runtimeId === runtimeId && a.category !== 'primary');
  const candidates = all ? scoped : availableAgents(scoped);
  const search = query.trim().toLowerCase();
  return candidates.filter(a => `${a.name} ${a.agentId}`.toLowerCase().includes(search));
}

export function agentState(agent) {
  return !agent.enabled ? '已停用' : agent.probeStatus === 'not_installed' ? '未安装' : agent.probeStatus === 'error' ? '探测异常' : agent.availability === 'available' ? '可用' : agent.availability === 'unavailable' ? '不可用' : '状态未知';
}

export function messageState(state) {
  return ({ pending: '等待中', streaming: '生成中', folded: '已合并', completed: '已完成', cancelled: '已取消', failed: '失败', interrupted: '已中断', unknown: '状态未知', running: '运行中' })[state] || '状态未知';
}

/** Only adjacent tool blocks are grouped: never move tools across assistant text. */
export function messageSections(blocks) {
  const sections = [];
  for (const block of blocks) {
    if (block.kind === 'tool') {
      const last = sections.at(-1);
      if (last?.kind === 'tools') last.blocks.push(block);
      else sections.push({ kind: 'tools', blocks: [block] });
    } else sections.push({ kind: 'block', block });
  }
  return sections;
}

export function createRequest({ runtimeId, name, mode, agentId, memberIds = [] }, agents) {
  if (!runtimeId || !name.trim()) throw new Error('请选择运行环境并填写会话名称。');
  const candidates = mode === 'group' ? coordinators(agents) : availableAgents(agents);
  if (!candidates.some(a => a.agentId === agentId)) throw new Error('所选 Agent 不可用，或不能担任群聊协调者。');
  if (mode === 'single') return { runtimeId, name: name.trim(), mode, agentId };
  if (mode !== 'group') throw new Error('未知会话类型。');
  const ids = [...new Set([agentId, ...memberIds])];
  if (ids.some(id => !availableAgents(agents).some(a => a.agentId === id))) throw new Error('群聊中包含不可用成员。');
  return { runtimeId, name: name.trim(), mode, coordinatorAgentId: agentId, members: ids.map(agentId => ({ agentId })) };
}

const errors = {
  SDK_UNAVAILABLE: 'Node SDK 浏览器模块不可用，请运行 npm run build:demo:v3 后刷新页面；也可选择已启用的 Go SDK。',
  BUSINESS_REJECTED: '请求被服务拒绝，请核对登录授权、目标资源及服务配置。',
  UNAUTHENTICATED: '登录态无效，请重新登录。', FORBIDDEN: '操作被权限校验拒绝，请核对目标设备、会话归属及调用接口；重新连接不一定能解决。',
  SYNC_NOT_READY: '服务连接或数据同步尚未就绪，请稍后重试。', RUNTIME_OFFLINE: '目标 Gateway 未连接。',
  TIMEOUT: '等待超时；请先核对会话列表，不要重复提交。',
  OUTCOME_UNKNOWN: '执行结果待确认；请核对同步数据，不要重复提交。',
  UNSUPPORTED: '当前下游尚不支持此操作。', PROTOCOL_ERROR: '返回数据不符合 SDK 合同。',
  CONFLICT: '数据发生变化，请刷新后重试。', CANCELLED: '已停止等待。',
  INVALID_ARGUMENT: '请检查操作参数。', STORAGE_UNAVAILABLE: '浏览器存储不可用。',
};
export function errorSummary(error) {
  // Do not expose raw server errors: they can contain credentials or request bodies.
  const code = Object.hasOwn(errors, error?.code) ? error.code : 'REQUEST_FAILED';
  const trace = typeof error?.traceId === 'string' && /^[\w-]{1,128}$/.test(error.traceId) ? error.traceId : '';
  return `${errors[code] || '请求失败，请检查当前操作及浏览器、Demo 服务日志。'} [${code}]${trace ? ` traceId=${trace}` : ''}`;
}

/** Never silently rebase a member edit onto a newer synchronized version. */
export async function mutateMember(api, ctx, target, { name, agentId, members, agents }) {
  if (ctx.signal?.aborted) return;
  if (target.kind === 'add') {
    if (!agents.some(agent => agent.agentId === agentId && agent.runtimeId === target.ref.runtimeId && agent.enabled && agent.availability === 'available')) throw {code:'INVALID_ARGUMENT'};
    return api.addMember(ctx, {...target.ref,agentId,...(name ? {displayName:name} : {})});
  }
  const latest = members.find(member => member.memberId === target.member.memberId);
  if (!latest?.writeVersion || latest.writeVersion !== target.member.writeVersion) throw {code:'CONFLICT'};
  const request = {...target.ref,memberId:latest.memberId,expectedVersion:latest.writeVersion};
  if (target.kind === 'remove') return api.removeMember(ctx, request);
  if (target.kind !== 'edit' || !name) throw {code:'INVALID_ARGUMENT'};
  return api.updateMember(ctx, {...request,displayName:name});
}

export function changeArchive(manager, context, conversation) {
  const ref = { runtimeId: conversation.runtimeId, conversationId: conversation.conversationId };
  return conversation.archived ? manager.unarchiveConversation(context, ref) : manager.archiveConversation(context, ref);
}

/** Epoch-scoped subscriptions: late results from a previous device never reach the UI. */
export class ViewScope {
  controller = new AbortController();
  subscriptions = new Set();
  get signal() { return this.controller.signal; }
  async subscribe(factory, render, onError) {
    const sub = await factory({
      onSnapshot: value => { if (!this.signal.aborted) render(value); },
      onError: error => { if (!this.signal.aborted) onError(error); },
    });
    if (this.signal.aborted) sub.unsubscribe();
    else this.subscriptions.add(sub);
  }
  close() {
    this.controller.abort();
    for (const sub of this.subscriptions) sub.unsubscribe();
    this.subscriptions.clear();
  }
}

export function mergePage(previous, page, key) {
  return [...new Map([...previous, ...page].map(row => [row[key], row])).values()];
}

/** Wait only by reading an already confirmed identity; never replay creation. */
export async function waitForConversation(api, ref, { signal, timeout = 60000, interval = 1000 } = {}) {
  const deadline = Date.now() + timeout;
  while (!signal?.aborted && Date.now() < deadline) {
    const result = await api.getConversation({ signal, timeout: Math.max(1000, Math.min(5000, deadline - Date.now())) }, ref);
    if (signal?.aborted) return undefined;
    if (result.data) return result.data;
    await new Promise(resolve => {
      const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); };
      const timer = setTimeout(done, Math.min(interval, Math.max(0, deadline - Date.now())));
      signal?.addEventListener('abort', done, { once: true });
    });
  }
  return undefined;
}
