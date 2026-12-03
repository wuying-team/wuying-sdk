/** Demo-scoped Gateway JSON-RPC adapter over the public Web SDK RelayClient.
 * Experimental envelope; not a published ConversationManager replacement.
 * No OpenIM, persistent cache, credentials, or Gateway routing state here.
 */
export class GatewayRelayDemoClient {
  constructor(relay, targetUserId) {
    if (!targetUserId?.trim()) throw new Error('请输入目标 AG 的中继身份');
    this.relay = relay;
    this.targetUserId = targetUserId.trim();
  }
  async call(method, params = {}, { signal, requestId = crypto.randomUUID() } = {}) {
    const reply = await this.relay.request({
      requestId, targetUserId: this.targetUserId,
      data: { jsonrpc: '2.0', id: requestId, method, params },
      timeoutMs: 30000, timeoutPolicy: 'continue', persist: false, allowHistoryPull: false,
    }, { signal });
    const rpc = reply.data;
    if (reply.status !== 'completed' || !rpc || rpc.jsonrpc !== '2.0' || rpc.id !== requestId ||
        (Object.hasOwn(rpc, 'result') === Object.hasOwn(rpc, 'error'))) {
      throw new Error('AG 返回不符合 Demo JSON-RPC 约定；请检查目标业务处理器');
    }
    if (Object.hasOwn(rpc, 'error')) {
      const error = new Error(`AG RPC 错误 (${rpc.error?.code ?? 'unknown'})`);
      error.code = rpc.error?.code;
      throw error;
    }
    return rpc.result;
  }
  async listAgents(options) {
    const rows = await this.call('gateway.listAgents', {}, options);
    if (!Array.isArray(rows) || rows.some(row => !row || typeof row.id !== 'string')) throw new Error('Agent 列表格式错误');
    return rows;
  }
  async listConversations(agentId, offset = 0, options) {
    const page = await this.call('gateway.listSessions', { agentId, limit: 50, offset }, options);
    if (!page || !Array.isArray(page.conversations) || page.conversations.some(row => !row || typeof row.id !== 'string')) throw new Error('会话列表格式错误');
    return page;
  }
  createConversation(agentId, title, conversationId, options) {
    return this.call('gateway.newSession', { agentId, title, conversationId, conversationMode: 'group', schemaVersion: 1, group: { coordinatorAgentId: agentId, members: [{ agentId }] } }, options);
  }
  getConversation(conversationId, options) {
    return this.call('gateway.getSession', { conversationId, projectionOnly: true }, options);
  }
  renameConversation(conversationId, title, options) {
    if (!title.trim()) throw new Error('会话名称不能为空');
    return this.call('gateway.updateSession', { conversationId, title: title.trim() }, options);
  }
  listMessages(conversationId, cursor, options) {
    return this.call('gateway.listConversationMessages', { conversationId, limit: 50, ...(cursor ? { cursor } : {}) }, options);
  }
  sendMessage(conversationId, prompt, clientMessageId, options) {
    if (!prompt.trim()) throw new Error('消息不能为空');
    return this.call('gateway.sendMessage', { conversationId, prompt,
      idempotencyKey: clientMessageId, clientUserMessageId: clientMessageId }, options);
  }
}

/** The initial AG page is the newest window; older pages use prevCursor. */
export function olderMessageCursor(page) { return page?.pageInfo?.prevCursor || undefined; }
export async function continueInEpoch(version, currentEpoch, operation, next) {
  await operation();
  if (version === currentEpoch()) await next();
}
export function isConfirmedOperation(state, requestId) {
  const result = state?.result, rpc = result?.data;
  return state?.lookup === 'found' && state.requestId === requestId && state.execution === 'succeeded' &&
    result?.requestId === requestId && result.status === 'completed' &&
    rpc?.jsonrpc === '2.0' && rpc.id === requestId && Object.hasOwn(rpc, 'result') && !Object.hasOwn(rpc, 'error');
}
