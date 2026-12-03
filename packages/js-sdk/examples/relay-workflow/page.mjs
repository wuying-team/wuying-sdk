import { RelayClient } from '../../src/internal/integrate/agentim/relay/index.ts';
import { GatewayRelayDemoClient, olderMessageCursor, continueInEpoch, isConfirmedOperation } from './client.mjs';
const $ = id => document.getElementById(id);
let relay, api, epoch = 0, selection = 0, selectedAgent, selectedSession;
let sessions = [], cursor, busy = false, lastOperation;
const logs = [];
function log(type, fields = {}) {
  logs.push(`${new Date().toLocaleTimeString()} ${type} ${JSON.stringify(fields)}`);
  if (logs.length > 100) logs.shift();
  $('logs').textContent = logs.join('\n');
}
function notice(text = '') { $('notice').textContent = text; }
function controls() {
  const connected = relay?.isConnected && !busy;
  $('connect').disabled = !!relay || busy;
  $('disconnect').disabled = !relay;
  for (const id of ['url','target','token']) $(id).disabled = !!relay;
  $('agents-refresh').disabled = !connected;
  for (const id of ['sessions-refresh','sessions-more']) $(id).disabled = !connected || !selectedAgent;
  $('create').disabled = !connected || !selectedAgent || selectedAgent.available !== true || selectedAgent.enabled !== true || !!lastOperation?.uncertain;
  for (const id of ['messages-refresh','rename','send','prompt']) $(id).disabled = !connected || !selectedSession || (['rename','send'].includes(id) && !!lastOperation?.uncertain);
  $('messages-more').disabled = !connected || !selectedSession || !cursor;
  $('reconcile').disabled = !connected || !lastOperation;
}
async function run(work) {
  if (busy) return;
  const version = epoch; busy = true; notice(); controls();
  try { await work(version); }
  catch (e) {
    if (epoch !== version) return;
    // Do not expose server-controlled errors, which can contain payloads or credentials.
    const code = typeof e.code === 'string' && /^[A-Z_]{1,64}$/.test(e.code) ? e.code : 'REQUEST_FAILED';
    notice(`操作未完成：${code}。请检查目标 AG 处理器、身份及接口约定。写入结果不确定时先查询上次操作状态。`);
    log('error', { code });
  } finally { if (epoch === version) { busy = false; controls(); } }
}
function rows(id, values, active, name, choose) {
  $(id).replaceChildren();
  if (!values.length) { const empty = document.createElement('p'); empty.className = 'empty'; empty.textContent = '查询成功，暂无数据'; $(id).append(empty); }
  for (const value of values) {
    const button = document.createElement('button'); button.className = 'row' + (value.id === active ? ' active' : '');
    button.textContent = name(value);
    const sub = document.createElement('small'); sub.textContent = value.id; button.append(sub);
    button.onclick = () => { if (!busy) run(() => choose(value)); }; $(id).append(button);
  }
}
function clearConversation() {
  selection++; selectedSession = undefined; cursor = undefined;
  $('conversation-title').textContent = '选择会话'; $('messages').replaceChildren(); $('detail').textContent = '未选择'; $('prompt').value = '';
}
async function loadAgents() {
  const version = epoch, result = await api.listAgents(); if (version !== epoch) return;
  selectedAgent = undefined; clearConversation(); sessions = []; $('sessions').replaceChildren();
  rows('agents', result, null, a => `${a.displayName || a.name || a.id} · ${a.available === true && a.enabled === true ? '可用' : '不可用/未知'}`, async a => {
    selectedAgent = a; clearConversation(); await loadSessions();
    for (const el of $('agents').children) el.classList.toggle('active', el.lastChild?.textContent === a.id);
  });
  log('agents.loaded', { count: result.length });
}
async function loadSessions(more = false) {
  const version = epoch, agent = selectedAgent;
  const page = await api.listConversations(agent.id, more ? sessions.length : 0);
  if (version !== epoch || agent !== selectedAgent) return;
  sessions = more ? [...new Map([...sessions, ...page.conversations].map(s => [s.id, s])).values()] : page.conversations;
  rows('sessions', sessions, selectedSession?.id, s => s.name || s.id, selectSession);
}
async function selectSession(session) {
  clearConversation(); selectedSession = session;
  const version = epoch, current = selection;
  $('conversation-title').textContent = session.name || session.id;
  const detail = await api.getConversation(session.id);
  if (version !== epoch || current !== selection) return;
  $('detail').textContent = JSON.stringify(detail, null, 2);
  await loadMessages();
}
async function loadMessages(more = false) {
  const version = epoch, current = selection;
  const page = await api.listMessages(selectedSession.id, more ? cursor : undefined);
  if (version !== epoch || current !== selection) return;
  if (!Array.isArray(page?.messages)) throw new Error('Invalid messages');
  if (!more) $('messages').replaceChildren();
  const elements = [];
  for (const message of page.messages) {
    const el = document.createElement('div'); el.className = 'message';
    // Preserve AG's identity/projection fields without guessing memberId is an agentId.
    el.textContent = JSON.stringify(message, null, 2); elements.push(el);
  }
  if (more) $('messages').prepend(...elements); else $('messages').append(...elements);
  cursor = olderMessageCursor(page);
  log('messages.loaded', { count: page.messages.length });
}
async function mutate(method, work) {
  const requestId = crypto.randomUUID(); const version = epoch;
  lastOperation = { requestId, method, uncertain: true }; log('request', { requestId, method });
  try {
    const result = await work({ requestId });
    if (version !== epoch) return;
    lastOperation.uncertain = false; log('rpc.completed', { requestId, method }); return result;
  } catch (e) {
    // Retain unknown outcomes: never automatically regenerate a side-effect request.
    throw e;
  }
}
$('connect').onclick = () => run(async version => {
  const token = $('token').value; const url = $('url').value.trim(); const target = $('target').value.trim();
  if (!token || !target) { notice('请填写用户 IM Token 和目标 AG 身份。'); return; }
  const connection = new RelayClient({ url, peerKind: 'human', credentials: () => ({ token }) });
  relay = connection; api = new GatewayRelayDemoClient(connection, target);
  connection.onConnectionState(state => { if (version === epoch) { $('status').textContent = state; log('connection', { state }); controls(); } });
  connection.onError(error => { if (version === epoch) log('relay.error', { code: error.code }); });
  connection.onMessage(message => { if (version === epoch && message.senderUserId === target) log('peer.event', { requestId: message.requestId }); });
  await connection.connect();
  if (version !== epoch) return;
  $('token').value = ''; notice('中继已连接，正在检查 AG 业务接口…'); await loadAgents(); notice('AG 目录查询成功。');
});
$('disconnect').onclick = async () => {
  const old = relay; epoch++; busy = false; relay = undefined; api = undefined; selectedAgent = undefined; lastOperation = undefined;
  clearConversation(); $('agents').replaceChildren(); $('sessions').replaceChildren(); $('token').value = ''; $('status').textContent = '未连接'; controls();
  if (old) await old.close(); notice('已断开，凭据已释放；重新连接需重新填写 Token。');
};
$('agents-refresh').onclick = () => run(loadAgents);
$('sessions-refresh').onclick = () => run(() => loadSessions());
$('sessions-more').onclick = () => run(() => loadSessions(true));
$('messages-refresh').onclick = () => run(() => loadMessages());
$('messages-more').onclick = () => run(() => loadMessages(true));
$('create').onclick = () => run(async version => {
  const title = $('new-title').value.trim() || '中继测试会话'; const id = crypto.randomUUID();
  await mutate('gateway.newSession', options => api.createConversation(selectedAgent.id, title, id, options));
  if (version !== epoch) return;
  await continueInEpoch(version, () => epoch, () => loadSessions(), () => selectSession({ id, name: title }));
});
$('rename').onclick = () => {
  const title = prompt('新的会话名称', selectedSession?.name || ''); if (!title?.trim()) return;
  run(async version => { await mutate('gateway.updateSession', options => api.renameConversation(selectedSession.id, title, options));
    if (version !== epoch) return; selectedSession.name = title; $('conversation-title').textContent = title; await loadSessions(); });
};
$('send').onclick = () => run(async version => {
  const content = $('prompt').value; if (!content.trim()) return;
  await mutate('gateway.sendMessage', options => api.sendMessage(selectedSession.id, content, options.requestId, options));
  if (version !== epoch) return; $('prompt').value = ''; notice('AG 已返回提交结果；请刷新消息查看 Agent 执行结果。'); await loadMessages();
});
$('reconcile').onclick = () => run(async version => {
  const operation = lastOperation; const state = await relay.getRequest(operation.requestId);
  if (version !== epoch) return;
  log('request.state', { requestId: operation.requestId, lookup: state.lookup, execution: state.execution });
  // A relay execution success must also have a successful JSON-RPC business response.
  if (isConfirmedOperation(state, operation.requestId)) operation.uncertain = false;
  notice(operation.uncertain ? '操作结果仍需核对，请检查 AG；不要重复创建或发送。' : '已确认 AG 返回业务结果，请刷新列表或消息。');
});
controls();
