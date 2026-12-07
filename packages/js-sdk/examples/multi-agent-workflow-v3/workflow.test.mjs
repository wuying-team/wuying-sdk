import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { availableAgents, coordinators, createRequest, errorSummary, ViewScope, mergePage, waitForConversation, agentChoices, agentState, messageState, messageSections, changeArchive } from './workflow.mjs';
import { manualLoginOptions } from './workflow.mjs';

test('manual login preserves the login region in both supported credential modes without inferring one', () => {
  const login = { loginToken: 'test-login', sessionId: 'test-session', endUserId: 'test-user' };
  assert.deepEqual(manualLoginOptions('login', login), login);
  assert.deepEqual(manualLoginOptions('login', { ...login, loginRegionId: '  ' }), login);
  assert.deepEqual(manualLoginOptions('login', { ...login, loginRegionId: ' cn-hangzhou ' }), { ...login, loginRegionId: 'cn-hangzhou' });
  assert.deepEqual(manualLoginOptions('code', { authCode: 'test-code', loginRegionId: 'cn-beijing' }), { authCode: 'test-code', loginRegionId: 'cn-beijing' });
  assert.deepEqual(manualLoginOptions('code', { authCode: 'test-code' }), { authCode: 'test-code' });
  assert.throws(() => manualLoginOptions('desktop', login), error => error.code === 'INVALID_ARGUMENT');
});

test('archive and restore call explicit public operations without optimistic mutation', async () => {
  const calls = [];
  const api = {archiveConversation:async (_c,r)=>calls.push(['archive',r]),unarchiveConversation:async (_c,r)=>calls.push(['restore',r])};
  const conversation = {runtimeId:'r',conversationId:'c',archived:false};
  await changeArchive(api, {}, conversation);
  assert.equal(conversation.archived, false);
  await changeArchive(api, {}, {...conversation,archived:true});
  assert.deepEqual(calls, [['archive',{runtimeId:'r',conversationId:'c'}],['restore',{runtimeId:'r',conversationId:'c'}]]);
  await assert.rejects(changeArchive({archiveConversation:async()=>{throw new Error('unknown');}}, {}, conversation), /unknown/);
});

const agent = (agentId, group, availability = 'available') => ({ agentId, name: agentId, enabled: true, availability, capabilities: { group: { supported: group } } });
const agents = [agent('codex', false), agent('qoder', false), agent('auto', true), agent('offline', true, 'unavailable')];
test('business entry points stay visible independently of conversation settings', async () => {
  const html = await fs.readFile(new URL('./index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /primary-agents|主控入口/);
  for (const key of ['skills','files','knowledge','credits']) assert.ok(html.includes(`data-business="${key}"`));
  assert.match(html, /id="business-dialog"/);
});
test('Agent picker scopes before availability; diagnostic mode does not leak other runtimes', () => {
  const rows = [...agents.map(a => ({ ...a, runtimeId: 'r1' })), { ...agent('other', true), runtimeId: 'r2' }, { ...agent('disabled', false), runtimeId: 'r1', enabled: false }];
  assert.deepEqual(agentChoices(rows, 'r1').map(a => a.agentId), ['codex', 'qoder', 'auto']);
  assert.equal(agentChoices(rows, 'r1', { all: true }).length, 5);
  assert.deepEqual(agentChoices(rows, 'r1', { all: false }).map(a => a.agentId), ['codex', 'qoder', 'auto']);
  assert.deepEqual(agentChoices(rows, 'r1', { query: ' QODER ' }).map(a => a.agentId), ['qoder']);
  assert.deepEqual(agentChoices(rows, undefined), []);
  assert.equal(agentState(rows.at(-1)), '已停用');
  assert.equal(agentState(agent('unknown', false, 'unknown')), '状态未知');
  assert.equal(agentState({ ...agent('missing', false, 'unavailable'), probeStatus: 'not_installed' }), '未安装');
  assert.deepEqual(agentChoices([{ ...agent('auto', true), runtimeId: 'r1', category: 'primary' }], 'r1', { all: true }), []);
});
test('tool presentation preserves text order and does not infer thinking or approval', () => {
  const blocks = [{ kind: 'text', text: '思考中' }, { kind: 'tool', toolCallId: 'a' }, { kind: 'tool', toolCallId: 'b' }, { kind: 'text', text: '结果' }, { kind: 'tool', toolCallId: 'c' }, { kind: 'interaction', interactionId: 'i' }];
  const before = JSON.stringify(blocks);
  const sections = messageSections(blocks);
  assert.deepEqual(sections.map(s => s.kind), ['block', 'tools', 'block', 'tools', 'block']);
  assert.deepEqual(sections.flatMap(s => s.kind === 'tools' ? s.blocks : [s.block]), blocks);
  assert.equal(JSON.stringify(blocks), before);
  assert.equal(messageState('cancelled'), '已取消');
  assert.equal(messageState('new-state'), '状态未知');
});
test('confirmed creation waits for delayed replica data without replaying writes', async () => {
  let reads = 0; const ref = { runtimeId: 'r', conversationId: 'confirmed' };
  const api = { getConversation: async (_ctx, actual) => { assert.deepEqual(actual, ref); return { data: ++reads === 3 ? ref : undefined }; } };
  assert.deepEqual(await waitForConversation(api, ref, { interval: 1 }), ref); assert.equal(reads, 3);
});
test('sync wait is bounded and abort discards late data', async () => {
  assert.equal(await waitForConversation({ getConversation: async () => ({}) }, {}, { timeout: 5, interval: 1 }), undefined);
  const controller = new AbortController();
  assert.equal(await waitForConversation({ getConversation: async () => { controller.abort(); return { data: { id: 'stale' } }; } }, {}, { signal: controller.signal }), undefined);
});
test('single accepts Codex/Qoder without coordinator capability', () => {
  assert.equal(availableAgents(agents).length, 3);
  for (const agentId of ['codex', 'qoder']) assert.deepEqual(createRequest({ runtimeId: 'runtime', mode: 'single', name: ' Test ', agentId }, agents), { runtimeId: 'runtime', mode: 'single', name: 'Test', agentId });
});
test('group distinguishes coordinator from participating agents and deduplicates', () => {
  assert.deepEqual(coordinators(agents).map(a => a.agentId), ['auto']);
  assert.deepEqual(createRequest({ runtimeId: 'r', name: 'g', mode: 'group', agentId: 'auto', memberIds: ['codex', 'qoder', 'auto'] }, agents).members, [{ agentId: 'auto' }, { agentId: 'codex' }, { agentId: 'qoder' }]);
  assert.throws(() => createRequest({ runtimeId: 'r', name: 'g', mode: 'group', agentId: 'codex' }, agents));
  assert.throws(() => createRequest({ runtimeId: 'r', name: 'g', mode: 'group', agentId: 'auto', memberIds: ['offline'] }, agents));
});
test('invalid mode, blank name and missing runtime are rejected', () => {
  for (const patch of [{ mode: 'other' }, { name: ' ' }, { runtimeId: '' }]) assert.throws(() => createRequest({ runtimeId: 'r', mode: 'single', name: 'n', agentId: 'codex', ...patch }, agents));
});
test('late subscription is released and stale snapshots suppressed', async () => {
  const scope = new ViewScope(); let listener, resolve, renders = 0, closed = 0;
  const pending = scope.subscribe(o => { listener = o; return new Promise(r => { resolve = r; }); }, () => renders++, () => renders++);
  scope.close(); listener.onSnapshot({}); listener.onError({}); resolve({ unsubscribe: () => closed++ }); await pending;
  assert.equal(renders, 0); assert.equal(closed, 1);
});
test('close releases subscriptions once', async () => {
  const scope = new ViewScope(); let closed = 0;
  await scope.subscribe(async () => ({ unsubscribe: () => closed++ }), () => {}, () => {});
  scope.close(); scope.close(); assert.equal(closed, 1);
});
test('error rendering includes safe correlation, excludes server body', () => {
  const text = errorSummary({ code: 'BUSINESS_REJECTED', traceId: 'trace-123', message: 'secret-token' });
  assert.match(text, /trace-123/); assert.doesNotMatch(text, /secret-token/);
  assert.doesNotMatch(errorSummary({ code: 'unexpected-secret', traceId: 'bad value' }), /unexpected-secret|bad value/);
  const forbidden = errorSummary({code: 'FORBIDDEN', traceId: 'trace-denied', message: 'secret-token'});
  assert.match(forbidden, /会话归属/);
  assert.match(forbidden, /trace-denied/);
  assert.doesNotMatch(forbidden, /请退出后重新连接|secret-token/);
});
test('pagination uses stable message identity', () => {
  assert.deepEqual(mergePage([{ id: 'a', v: 1 }], [{ id: 'a', v: 2 }, { id: 'b', v: 1 }], 'id'), [{ id: 'a', v: 2 }, { id: 'b', v: 1 }]);
});
test('V3 loads only the new SDK entry and has no legacy message dependencies', async () => {
  for (const name of ['index.html', 'page.mjs', 'workflow.mjs', 'server.mjs']) {
    const text = await fs.readFile(new URL(name, import.meta.url), 'utf8');
    assert.doesNotMatch(text, /openim|ListAgentsOld|buildSessionManager|sendTextMessage|subscribeEvent|localStorage|sessionStorage/i);
  }
  const page = await fs.readFile(new URL('page.mjs', import.meta.url), 'utf8');
  const html = await fs.readFile(new URL('index.html', import.meta.url), 'utf8');
  const backend = await fs.readFile(new URL('sdk-backend.mjs', import.meta.url), 'utf8');
  assert.match(page, /createDemoClient/);
  assert.match(backend, /dist-browser\/v3\/index.mjs/);
  assert.match(html, /id="sdk-backend"/);
  assert.match(html, /<select id="credits-runtime">/);
  assert.doesNotMatch(html, /id="credits-ids"/);
  assert.match(page, /options\('credits-runtime', snapshot\.data/);
  assert.match(page, /conversationAPI\.setConversationConfigOption\(/);
  assert.doesNotMatch(page, /conversationAPI\.updateConversationConfig\(/);
  assert.match(html, /<button id="agent-filter"[^>]*aria-pressed="false"[^>]*>显示全部<\/button>/);
  assert.doesNotMatch(html, /<select id="agent-filter"/);
  for (const [, id] of page.matchAll(/\$\('([^']+)'\)/g)) assert.ok(html.includes(`id="${id}"`), `Missing element ${id}`);
});


test('directory rejection is not mislabeled as a Gateway model configuration problem',()=>{
 const rejected=errorSummary({code:'BUSINESS_REJECTED',traceId:'cloud-request'});
 assert.doesNotMatch(rejected,/Gateway|模型配置/);assert.match(rejected,/服务拒绝/);
 const notLogin=errorSummary({code:'UNAUTHENTICATED',traceId:'login-request'});
 assert.match(notLogin,/重新登录/);assert.match(notLogin,/login-request/);
});
