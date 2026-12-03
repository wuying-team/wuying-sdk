import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error The reviewed overlay generator is an ES module, not a browser API.
import { applyCompatibilityTransform, transforms, transformSourceFiles } from '../../sdk-compat/caller-identities.mjs';

const root = path.resolve(import.meta.dirname, '../..');
// Tests derive the overlay themselves; the untouched upstream snapshot remains the baseline.
execFileSync(process.execPath, [path.join(root, 'scripts/prepare-sdk-compat.mjs')], { stdio: 'pipe' });
const source = '../../.cache/sdk-compat/wuying-sdk-nodejs/src';
const [{ Service }, { ConversationManager }, { FixtureIntegration, testScope }, { ProductionIntegration }, { Database }, { Operations }, { Lifetime, BusinessError }, { NativeProjection }, { summaryConversation, summarySidebar }, { AgentManager }, { selectGroups, selectSidebarRows, sidebarFilter }, { emptyView }] = await Promise.all([
  import(/* @vite-ignore */ `${source}/internal/service/business/service.ts`),
  import(/* @vite-ignore */ `${source}/manager/conversation-manager.ts`),
  import(/* @vite-ignore */ `${source}/internal/service/business/test-fixture.ts`),
  import(/* @vite-ignore */ `${source}/internal/integrate/gateway/production-integration.ts`),
  import(/* @vite-ignore */ `${source}/internal/storage/business-database.ts`),
  import(/* @vite-ignore */ `${source}/internal/service/business/operations.ts`),
  import(/* @vite-ignore */ `${source}/internal/service/business/common.ts`),
  import(/* @vite-ignore */ `${source}/internal/service/business/native-projection.ts`),
  import(/* @vite-ignore */ `${source}/internal/service/business/summary-sidebar.ts`),
  import(/* @vite-ignore */ `${source}/manager/agent-manager.ts`),
  import(/* @vite-ignore */ `${source}/internal/service/business/sidebar.ts`),
  import(/* @vite-ignore */ `${source}/internal/service/business/view.ts`),
]);

const closes: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of closes.splice(0)) await close(); vi.restoreAllMocks(); });
const hash = (text: string | Uint8Array) => createHash('sha256').update(text).digest('hex');
async function setup() {
  const production = new ProductionIntegration({ authCode: 'offline-fixture' }, { clientId: 'offline-fixture' });
  const target = { target: 'authorized-machine-fixture', scope: testScope, agents: [] };
  vi.spyOn(production, 'target').mockReturnValue(target);
  const rpc = vi.spyOn(production, 'rpc').mockImplementation(async (...args: unknown[]) => {
    const [, method, input] = args, params = input as Record<string, unknown>;
    if (method === 'gateway.newSession') return { conversation: { id: params.conversationId } };
    if (method === 'gateway.sendMessage') return { turnId: params.turnId ?? 'server-generated-turn', messageId: 'accepted-message' };
    throw new Error('Unexpected fixture RPC');
  });
  const integration = new FixtureIntegration(production.command);
  Object.assign(integration, { read: production.read.bind(production) });
  const service = new Service(integration, new IDBFactory(), crypto.randomUUID());
  const manager = new ConversationManager(service);
  closes.push(async () => { await service.close(); await production.close(); });
  return { manager, agents: new AgentManager(service), service, rpc };
}
const historyMethods = ['gateway.getSession', 'gateway.getArtifacts', 'gateway.getFileSnapshots'];
const historyWire = (conversationId = 'conversation') => ({
  session: { conversation: { id: conversationId }, turns: [
    { ID: 'latest', ConversationID: conversationId, AgentID: 'owner-agent', Status: 'active', StartedAt: 1710000000002, FinishedAt: 0, environmentType: 'cloud_desktop', environmentId: 'owner-environment', PrivatePrincipal: 'discard' },
    { id: 'older', conversationId, agentId: 'owner-agent', status: 'error', startedAt: 1710000000000, finishedAt: 1710000000001, resultJson: '{"owner":true}' },
  ] },
  artifacts: { artifacts: [{ id: 'artifact', conversationId: 'actual-child-owner', kind: 'document', data: '{"path":"/owner/file.txt"}', createdAt: 1710000000000, updatedAt: 1710000000001, runId: 'older', privateGrant: 'discard' }] },
  fileSnapshots: { fileSnapshots: [{ id: 'snapshot', conversationId, msgId: 'owner-message', toolCallId: 'owner-tool', filePath: '/owner/file.txt', beforeHash: '', afterHash: 'reported-hash', beforeBlob: '', afterBlob: 'owner-bytes', createdAt: 1710000000001, privateGrant: 'discard' }] },
});
function installHistoryRPC(s: Awaited<ReturnType<typeof setup>>, wire = historyWire()) {
  s.rpc.mockImplementation(async (...args: unknown[]) => {
    const [, method, params] = args;
    if (method === 'initialize') { expect(params).toEqual({ protocol: 'agui' }); return { methods: historyMethods }; }
    expect(params).toEqual({ conversationId: 'conversation', ...(method === 'gateway.getSession' ? { projectionOnly: true } : {}) });
    if (method === 'gateway.getSession') return wire.session;
    if (method === 'gateway.getArtifacts') return wire.artifacts;
    if (method === 'gateway.getFileSnapshots') return wire.fileSnapshots;
    throw new Error('Unexpected history fixture method');
  });
}
const pendingWire = (conversationId = 'conversation') => ({ id: 'owner-request', conversationId, turnId: 'owner-turn', interactionType: 'approval', sessionID: conversationId,
  title: 'Offline fixture', permission: 'tool', cwd: '/owner/path', patterns: ['fixture'], metadata: { command: 'offline fixture' },
  context: { cwd: '/owner/path' }, options: [{ id: 'owner-option', label: 'Owner option' }], expiresAtMs: 1710000000000, privateGrant: 'discard' });
function installPendingRPC(s: Awaited<ReturnType<typeof setup>>, items: unknown, owner = 'conversation') {
  s.rpc.mockImplementation(async (...args: unknown[]) => {
    if (args[1] === 'initialize') { expect(args[2]).toEqual({ protocol: 'agui' }); return { methods: ['gateway.listPendingInteractions'] }; }
    expect(args[1]).toBe('gateway.listPendingInteractions'); expect(args[2]).toEqual({ conversationId: owner });
    return items;
  });
}

describe('additive SDK caller identities', () => {
  it('preserves standard deterministic IDs and cached receipts when callers omit the extension', async () => {
    const s = await setup();
    const request = { runtimeId: 'runtime', mode: 'single', name: 'fixture', agentId: 'agent' };
    const first = await s.manager.createConversation({}, request, { mutationId: 'legacy-create' });
    const key = 'mutation:' + hash(JSON.stringify([testScope.tenantId, testScope.userId, testScope.runtimeId, 'legacy-create']));
    const h = hash(key), expected = `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
    expect(first.conversationId).toBe(expected);
    expect(await s.manager.createConversation({}, request, { mutationId: 'legacy-create' })).toEqual(first);
    expect(s.rpc).toHaveBeenCalledTimes(1);
    const accepted = await s.manager.sendMessage({}, { ...first, text: 'fixture', clientCommandId: 'legacy-send' });
    const call = s.rpc.mock.calls.at(-1)!;
    expect(call[1]).toBe('gateway.sendMessage');
    expect(call[2]).not.toHaveProperty('turnId');
    expect(accepted.clientMessageId).toBe((call[2] as Record<string, unknown>).clientUserMessageId);
    expect(accepted.turnId).toBe('server-generated-turn');
  });

  it('preserves Shell Conversation, Turn and user-message identities on the existing Gateway wire', async () => {
    const s = await setup();
    const conversationId = crypto.randomUUID(), turnId = crypto.randomUUID(), clientMessageId = `user:${turnId}`;
    const created = await s.manager.createConversation({}, { runtimeId: 'runtime', mode: 'single', name: 'fixture', agentId: 'agent', conversationId }, { mutationId: 'shell-create' });
    expect(created).toMatchObject({ runtimeId: 'runtime', conversationId });
    expect(s.rpc.mock.calls[0].slice(1, 3)).toEqual(['gateway.newSession', { schemaVersion: 1, conversationId, title: 'fixture', conversationMode: 'single', agentId: 'agent' }]);
    const request = { ...created, text: 'fixture', clientCommandId: 'shell-send', turnId, clientMessageId };
    const accepted = await s.manager.sendMessage({}, request);
    expect(s.rpc.mock.calls.at(-1)!.slice(1, 3)).toEqual(['gateway.sendMessage', { conversationId, prompt: 'fixture', turnId, idempotencyKey: clientMessageId, clientUserMessageId: clientMessageId }]);
    expect(accepted).toMatchObject({ conversationId, turnId, clientMessageId });
    expect(await s.manager.sendMessage({}, request)).toEqual(accepted);
    expect(s.rpc).toHaveBeenCalledTimes(2);
  });

  it('keeps the original persistent mutation claim and rejects changed IDs or input without another dispatch', async () => {
    const s = await setup();
    const base = { runtimeId: 'runtime', mode: 'single', name: 'fixture', agentId: 'agent', conversationId: crypto.randomUUID() };
    await s.manager.createConversation({}, base, { mutationId: 'bound-create' });
    for (const delta of [{ conversationId: crypto.randomUUID() }, { name: 'other' }, { agentId: 'other' }]) {
      await expect(s.manager.createConversation({}, { ...base, ...delta }, { mutationId: 'bound-create' })).rejects.toMatchObject({ code: 'CONFLICT' });
    }
    const send = { runtimeId: 'runtime', conversationId: base.conversationId, text: 'fixture', turnId: crypto.randomUUID(), clientMessageId: 'user-message', clientCommandId: 'bound-send' };
    await s.manager.sendMessage({}, send);
    for (const delta of [{ turnId: crypto.randomUUID() }, { clientMessageId: 'other-message' }, { text: 'other' }]) {
      await expect(s.manager.sendMessage({}, { ...send, ...delta })).rejects.toMatchObject({ code: 'CONFLICT' });
    }
    expect(s.rpc).toHaveBeenCalledTimes(2);
  });

  it('keeps a server binding conflict as a confirmed failure rather than retrying with another identity', async () => {
    const s = await setup();
    s.rpc.mockRejectedValueOnce(new BusinessError('CONFLICT', 'Fixture owner rejected the existing binding', 'confirmed'));
    await expect(s.manager.createConversation({}, { runtimeId: 'runtime', mode: 'single', name: 'fixture', agentId: 'other-agent', conversationId: crypto.randomUUID() }, { mutationId: 'new-key-existing-id' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(s.rpc).toHaveBeenCalledTimes(1);
  });

  it('rejects arbitrary fields, native authority and invalid caller IDs before transport', async () => {
    const s = await setup();
    const create = { runtimeId: 'runtime', mode: 'single', name: 'fixture', agentId: 'agent' };
    for (const delta of [{ principal: 'fake' }, { createdAt: 1 }, { agentName: 'caller display claim' }, { conversationId: 'acp:reserved' }, { conversationId: '../path' }, { conversationId: '' }]) {
      await expect(Promise.resolve().then(() => s.manager.createConversation({}, { ...create, ...delta }))).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    }
    for (const delta of [{ turnId: '/bad' }, { clientMessageId: ' ' }, { hostMcpServers: [] }]) {
      await expect(Promise.resolve().then(() => s.manager.sendMessage({}, { runtimeId: 'runtime', conversationId: 'conversation', text: 'fixture', ...delta }))).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    }
    expect(s.rpc).not.toHaveBeenCalled();
  });

  it('fences mismatched accepted and recovered identities across the original Database reopening', async () => {
    const factory = new IDBFactory(), name = crypto.randomUUID(), life = new Lifetime();
    const db = new Database(factory, name);
    const params = { conversationId: 'conversation', text: 'fixture', turnId: 'caller-turn', clientMessageId: 'caller-message' };
    const response = { runtimeId: 'runtime', conversationId: params.conversationId, messageId: 'accepted-message', clientMessageId: params.clientMessageId, turnId: 'wrong-turn' };
    const port = { execute: vi.fn(async () => ({ state: 'succeeded', result: response })), query: vi.fn(async () => ({ state: 'succeeded', result: response })) };
    const operations = new Operations(db, port, life);
    await expect(operations.run({}, testScope, 'message.send', params, (value: unknown) => value, { mutationId: 'persisted' })).rejects.toMatchObject({ code: 'PROTOCOL_ERROR', outcome: 'unknown' });
    life.close(); await db.close();
    const reopened = new Database(factory, name), nextLife = new Lifetime(), recovered = new Operations(reopened, port, nextLife);
    closes.push(async () => { nextLife.close(); await reopened.close(); });
    expect(await recovered.lookup(testScope, { runtimeId: 'runtime', conversationId: params.conversationId, mutationId: 'persisted' })).toMatchObject({ state: 'unknown' });
    expect(port.execute).toHaveBeenCalledTimes(1);
    response.turnId = params.turnId;
    expect(await recovered.lookup(testScope, { runtimeId: 'runtime', conversationId: params.conversationId, mutationId: 'persisted' })).toMatchObject({ state: 'succeeded', result: { turnId: params.turnId, clientMessageId: params.clientMessageId } });
  });

  it('pins every transform to exact source anchors and leaves the verified SDK export unchanged', async () => {
    const manifest = JSON.parse(await readFile(path.join(root, '.cache/source-manifest.json'), 'utf8'));
    for (const [name, digest] of manifest.files.sdk) expect(hash(await readFile(path.join(root, '.cache/sdk', name)))).toBe(digest);
    for (const transform of transforms) {
      const base = await readFile(path.join(root, '.cache/sdk/wuying-sdk-nodejs', transform.file), 'utf8');
      expect(await readFile(path.join(root, '.cache/sdk-compat/wuying-sdk-nodejs', transform.file), 'utf8')).toBe(applyCompatibilityTransform(transform, base));
      expect(() => applyCompatibilityTransform(transform, '')).toThrow('anchor changed');
    }
  });

  it('preserves only owner-reported metadata from outbox and sidebar summaries', () => {
    const payload = { op: 'upsert', conversation_id: 'conversation', conversation_role: 'primary', conversation_kind: 'standard', agent_id: 'profile-child', name: 'fixture', created_at: 1710000000001, updated_at: '1710000000002', runtime_agent_id: 'reported-carrier' };
    const decode = (value: Record<string, unknown>) => new NativeProjection().decode([{ table: 'native_outbox', key: 'owner-fact', version: '19', data: { ID: '1', Source: 'store', DataType: 'conversation', EntityKey: 'conversation', RootConversationID: 'conversation', Payload: JSON.stringify(value) } }], testScope).conversations[0];
    expect(decode(payload)).toMatchObject({ createdAt: '1710000000001', updatedAt: '1710000000002', runtimeAgentId: 'reported-carrier', agentId: 'profile-child' });
    const { created_at: _created, updated_at: _updated, runtime_agent_id: _carrier, ...missing } = payload;
    const incomplete = decode(missing);
    expect(incomplete).not.toHaveProperty('createdAt'); expect(incomplete).not.toHaveProperty('updatedAt'); expect(incomplete).not.toHaveProperty('runtimeAgentId');
    const summary = { id: 'conversation', name: 'fixture', conversationRole: 'primary', agentId: 'profile-child', createdAt: 1710000000001, updatedAt: '1710000000002', runtimeAgentId: 'reported-carrier' };
    expect(summaryConversation(summary, 'runtime')).toMatchObject({ createdAt: '1710000000001', updatedAt: '1710000000002', runtimeAgentId: 'reported-carrier' });
    const { createdAt: _c, updatedAt: _u, runtimeAgentId: _r, ...oldSummary } = summary;
    const old = summaryConversation(oldSummary, 'runtime');
    expect(old).not.toHaveProperty('createdAt'); expect(old).not.toHaveProperty('updatedAt'); expect(old).not.toHaveProperty('runtimeAgentId');
    expect(() => summaryConversation({ ...summary, createdAt: Number.MAX_SAFE_INTEGER + 1 }, 'runtime')).toThrow();
    expect(() => decode({ ...payload, updated_at: '-1' })).toThrow();
  });

  it('reads the advertised owner primary without selecting or caching a local route', async () => {
    const s = await setup();
    let primary = { instanceId: 'owner-primary', catalogId: 'owner-catalog', slug: 'owner-product' };
    s.rpc.mockImplementation(async (...args: unknown[]) => {
      const [, method, params] = args;
      if (method === 'initialize') { expect(params).toEqual({ protocol: 'agui' }); return { methods: ['gateway.getAgentRoutingConfig'] }; }
      expect(method).toBe('gateway.getAgentRoutingConfig'); expect(params).toEqual({});
      return { primaryAgent: primary };
    });
    expect((await s.agents.getAgentRoutingConfig({}, { runtimeId: 'runtime' })).data).toEqual({ primaryAgent: primary });
    primary = { instanceId: 'new-owner-primary', catalogId: 'new-owner-catalog', slug: 'new-owner-product' };
    expect((await s.agents.getAgentRoutingConfig({}, { runtimeId: 'runtime' })).data).toEqual({ primaryAgent: primary });
    expect(s.rpc.mock.calls.map(call => call[1])).toEqual(['initialize', 'gateway.getAgentRoutingConfig', 'initialize', 'gateway.getAgentRoutingConfig']);
  });

  it('rejects unadvertised primary queries and malformed owner identities without a fallback', async () => {
    const s = await setup();
    s.rpc.mockResolvedValueOnce({ methods: [] });
    await expect(s.agents.getAgentRoutingConfig({}, { runtimeId: 'runtime' })).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    expect(s.rpc).toHaveBeenCalledTimes(1);
    const valid = { instanceId: 'owner-primary', catalogId: 'owner-catalog', slug: 'owner-product' };
    for (const result of [{ primaryAgent: { ...valid, slug: '' } }, { primaryAgent: { ...valid, privileged: true } }, { primaryAgent: valid, selected: 'local' }, {}]) {
      s.rpc.mockResolvedValueOnce({ methods: ['gateway.getAgentRoutingConfig'] }).mockResolvedValueOnce(result);
      await expect(s.agents.getAgentRoutingConfig({}, { runtimeId: 'runtime' })).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' });
    }
  });

  it('suppresses a late owner primary after the SDK authorization scope changes', async () => {
    const s = await setup();
    let complete!: (value: unknown) => void;
    s.rpc.mockImplementation(async (...args: unknown[]) => args[1] === 'initialize'
      ? { methods: ['gateway.getAgentRoutingConfig'] } : new Promise(resolve => { complete = resolve; }));
    const work = s.agents.getAgentRoutingConfig({}, { runtimeId: 'runtime' });
    await vi.waitFor(() => expect(complete).toBeDefined());
    s.service.replica.authorize([{ ...testScope, authGeneration: 'new-auth-generation' }]);
    complete({ primaryAgent: { instanceId: 'retired-primary', catalogId: 'catalog', slug: 'product' } });
    await expect(work).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('copies canonical Agent routing fields while leaving inventory fallback and missing facts unknown', () => {
    const entry = { id: 'owner-primary', name: 'Owner', type: 'acp', enabled: true, available: true,
      catalogId: 'owner-catalog', slug: 'owner-product', routing: { role: 'primary', mode: 'direct', primaryAgentId: 'owner-primary', privateGrant: 'drop' } };
    const view = new NativeProjection().decode([{ table: 'agent_catalog', key: 'runtime', version: '1', data: { agents: [entry] } }], testScope);
    expect(view.agents[0]).toMatchObject({ adapterType: 'acp', catalogId: entry.catalogId, slug: entry.slug, routing: { role: 'primary', mode: 'direct', primaryAgentId: entry.id } });
    expect(view.agents[0].routing).not.toHaveProperty('privateGrant');
    const incomplete = new NativeProjection().decode([{ table: 'agent_catalog', key: 'runtime', version: '1', data: { agents: [{ ...entry, catalogId: undefined, slug: undefined, routing: undefined }] } }], testScope).agents[0];
    expect(incomplete).not.toHaveProperty('catalogId'); expect(incomplete).not.toHaveProperty('slug'); expect(incomplete).not.toHaveProperty('routing');
    const inventory = new NativeProjection().decode([{ table: 'runtime_agent_catalog', key: 'runtime', version: '1', data: { agents: [{ ...entry, agentInstanceId: entry.id, adapterType: 'acp', bizType: 'standard', probeStatus: 'available' }] } }], testScope).agents[0];
    expect(inventory.category).toBe('agent');
    expect(inventory.adapterType).toBe('acp');
    expect(inventory).not.toHaveProperty('catalogId'); expect(inventory).not.toHaveProperty('slug'); expect(inventory).not.toHaveProperty('routing');
  });

  it('retains only explicit product-directory source scopes, without inventory or hostname guesses', () => {
    const entry = {id: 'owner-agent', name: 'Owner', type: 'acp', enabled: true, available: true, envType: 'local', envId: 'owner-hostname'};
    const decode = (value: any, table = 'agent_catalog') => new NativeProjection().decode([{table, key: 'runtime', version: '1', data: {agents: [value]}}], testScope).agents[0];
    expect(decode(entry).sourceEnvironment).toEqual({type: 'local', id: 'owner-hostname'});
    expect(decode({...entry, envType: 'cloud_desktop', envId: 'runtime'}).sourceEnvironment).toEqual({type: 'cloud_desktop', id: 'runtime'});
    for (const change of [{envId: undefined}, {envType: undefined}, {envId: ''}, {envId: ' '}, {envId: 123}, {envId: 'x'.repeat(257)}, {envType: 'other', envId: 'runtime'}]) {
      expect(decode({...entry, ...change})).not.toHaveProperty('sourceEnvironment');
    }
    expect(decode({...entry, agentInstanceId: entry.id, adapterType: 'acp', bizType: 'standard'}, 'runtime_agent_catalog')).not.toHaveProperty('sourceEnvironment');
  });
  it('passes caller visibility to owner sidebar indexes, preserves exact totals and fences changed-filter cursors', async () => {
    const appConversationOnlyAgentIds = [' TOOL ', 'tool-hook'];
    const request = { runtimeId: testScope.runtimeId, dimension: 'agent', limit: 1, appConversationOnlyAgentIds };
    const rpc = vi.fn(async () => ({ groups: [{ key: 'owner-group', kind: 'agent', name: 'Tool', count: 98765, lastActivityAt: 7 }], nextCursor: 'owner-next' }));
    const first = await summarySidebar(testScope, 'sidebarGroups', request, rpc);
    expect(rpc).toHaveBeenCalledExactlyOnceWith('gateway.listSidebarGroups', { dataScope: 'local_root', dimension: 'agent', limit: 1, appConversationOnlyAgentIds });
    expect(first.items).toMatchObject([{ count: 98765, countAccuracy: 'exact' }]);
    const cursor = first.nextCursor!;
    await expect(summarySidebar(testScope, 'sidebarGroups', { ...request, appConversationOnlyAgentIds: [], cursor }, rpc)).rejects.toMatchObject({ code: 'CURSOR_EXPIRED' });
    expect(rpc).toHaveBeenCalledTimes(1);
    const rows = vi.fn(async () => ({ conversations: [] }));
    await summarySidebar(testScope, 'sidebarRows', { runtimeId: testScope.runtimeId, appConversationOnlyAgentIds }, rows);
    expect(rows).toHaveBeenCalledExactlyOnceWith('gateway.listSidebarConversations', { dataScope: 'local_root', limit: 5, appConversationOnlyAgentIds });
    await summarySidebar(testScope, 'sidebarRows', { runtimeId: testScope.runtimeId }, rows);
    expect(rows.mock.calls.at(-1)).toEqual(['gateway.listSidebarConversations', { dataScope: 'local_root', limit: 5 }]);
  });

  it('applies the generic Agent/UUID predicate before cached group counts and row pagination', () => {
    const row = (id: string, agentId: string, activity: number, product: string) => summaryConversation({ id, name: id, agentId, conversationRole: 'primary', updatedAt: 1, lastActivityAt: activity, agentProductId: product }, 'runtime');
    const view = emptyView();
    view.conversations = [
      row('external-tool-session', ' TOOL ', 100, 'tool-product'),
      row('AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA', 'tool', 20, 'tool-product'),
      row('00000000-0000-0000-0000-000000000000', 'Tool', 19, 'tool-product'),
      row('other-provider-native-id', 'other', 10, 'other-product'),
    ];
    const projection = { phase: 'ready', coverage: 'complete', generation: 'fixture', viewVersion: '1', statusVersion: '1' };
    const filter = { appConversationOnlyAgentIds: [' TOOL ', 'tool'] };
    const groups = selectGroups({ ...filter, dimension: 'agent', limit: 1 })(view, projection);
    expect(groups.items).toMatchObject([{ productId: 'tool-product', count: 2, countAccuracy: 'exact', lastActivityAt: '20000' }]);
    const grouped = selectSidebarRows({ ...filter, group: { dimension: 'agent', groupKey: groups.items[0].groupKey } })(view, projection);
    expect(grouped.items.map((row: { conversationId: string }) => row.conversationId)).toEqual(['AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA', '00000000-0000-0000-0000-000000000000']);
    const first = selectSidebarRows({ ...filter, limit: 1 })(view, projection);
    const second = selectSidebarRows({ ...filter, limit: 1, cursor: first.nextCursor! })(view, projection);
    expect(first.items[0].conversationId).toBe('AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA');
    expect(second.items[0].conversationId).toBe('00000000-0000-0000-0000-000000000000');
    expect(() => selectSidebarRows({ appConversationOnlyAgentIds: [], limit: 1, cursor: first.nextCursor! })(view, projection)).toThrow();
    expect(selectSidebarRows({})(view, projection).items).toHaveLength(4);
    expect(selectSidebarRows({ appConversationOnlyAgentIds: [] })(view, projection).items).toHaveLength(4);
  });

  it('validates bounded generic Agent filters and applies them to complete pinned sets before paging', async () => {
    const invalid = [null, 'tool', [''], ['\t'], ['tool\n'], ['\u0085tool'], ['x'.repeat(257)], ['é'.repeat(129)], Array(65).fill('tool'), [12]];
    for (const appConversationOnlyAgentIds of invalid) {
      const rpc = vi.fn();
      await expect(summarySidebar(testScope, 'sidebarRows', { runtimeId: testScope.runtimeId, appConversationOnlyAgentIds }, rpc)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
      expect(rpc).not.toHaveBeenCalled();
    }
    // Go's Unicode trim and simple lowercase are per codepoint, including non-contextual sigma.
    const predicate = sidebarFilter({ appConversationOnlyAgentIds: ['\u00a0ΟΣ\u00a0', 'İ'] });
    expect(predicate({ conversationId: 'native-id', agentId: 'οσ' })).toBe(false);
    expect(predicate({ conversationId: 'native-id', agentId: 'i' })).toBe(false);
    expect(predicate({ conversationId: 'native-id', agentId: 'unconfigured' })).toBe(true);
    const row = (id: string, agentId: string, pinnedOrder: number) => ({ id, name: id, agentId, conversationRole: 'primary', conversationKind: 'standard', originType: 'shell', pinned: 1, archived: 0, pinnedOrder, lastActivityAt: 7, updatedAt: 8 });
    const rpc = vi.fn(async () => ({ conversations: [row('native-tool-id', 'tool', 0), row('AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA', 'tool', 1), row('other-native-id', 'other', 2)] }));
    const page = await summarySidebar(testScope, 'sidebarRows', { runtimeId: testScope.runtimeId, pin: 'pinned', order: 'pinned', limit: 1, appConversationOnlyAgentIds: ['tool'] }, rpc);
    expect(page.items).toMatchObject([{ conversationId: 'AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA' }]);
    expect(page.nextCursor).toBeTruthy();
    expect(rpc.mock.calls[0]).toEqual(['gateway.listSessions', { pinned: true, archived: false, conversationKind: 'standard', dataScope: 'local_root', limit: 100 }]);
  });

  it('reads exact owner history methods and preserves lifecycle, artifact owners and file snapshot fields', async () => {
    const s = await setup(); installHistoryRPC(s);
    const snapshot = await s.manager.getConversationHistorySnapshot({}, { runtimeId: 'runtime', conversationId: 'conversation' });
    expect(snapshot.data.requested).toEqual({ turnResults: true, artifacts: true, fileSnapshots: true });
    expect(snapshot.data.turns).toEqual([
      { id: 'older', conversationId: 'conversation', agentId: 'owner-agent', status: 'error', startedAt: 1710000000000, finishedAt: 1710000000001, resultJson: '{"owner":true}' },
      { id: 'latest', conversationId: 'conversation', agentId: 'owner-agent', status: 'active', startedAt: 1710000000002, environmentType: 'cloud_desktop', environmentId: 'owner-environment' },
    ]);
    expect(snapshot.data.artifacts).toEqual([{ id: 'artifact', conversationId: 'actual-child-owner', turnId: 'older', kind: 'document', data: { path: '/owner/file.txt' }, createdAt: 1710000000000, updatedAt: 1710000000001 }]);
    expect(snapshot.data.fileSnapshots).toEqual([{ id: 'snapshot', conversationId: 'conversation', messageId: 'owner-message', toolCallId: 'owner-tool', filePath: '/owner/file.txt', afterHash: 'reported-hash', afterBlob: 'owner-bytes', createdAt: 1710000000001 }]);
    expect(s.rpc.mock.calls.map(call => call[1])).toEqual(['initialize', ...historyMethods]);
    expect(JSON.stringify(snapshot.data)).not.toContain('privateGrant'); expect(JSON.stringify(snapshot.data)).not.toContain('PrivatePrincipal');
  });

  it('distinguishes excluded history sections from authoritative empty arrays and preserves arbitrary JSON values', async () => {
    const s = await setup(); installHistoryRPC(s);
    s.rpc.mockImplementation(async (...args: unknown[]) => args[1] === 'initialize' ? { methods: ['gateway.getSession'] } : historyWire().session);
    const request = { runtimeId: 'runtime', conversationId: 'conversation', includeTurnResults: false, includeArtifacts: false, includeFileSnapshots: false };
    const excluded = (await s.manager.getConversationHistorySnapshot({}, request)).data;
    expect(excluded.requested).toEqual({ turnResults: false, artifacts: false, fileSnapshots: false });
    expect(excluded).not.toHaveProperty('artifacts'); expect(excluded).not.toHaveProperty('fileSnapshots');
    expect(excluded.turns[0]).not.toHaveProperty('resultJson');
    expect(s.rpc.mock.calls.map(call => call[1])).toEqual(['initialize', 'gateway.getSession']);
    const wire = historyWire(); wire.session.turns = [];
    wire.artifacts.artifacts = []; wire.fileSnapshots.fileSnapshots = [];
    installHistoryRPC(s, wire);
    const empty = (await s.manager.getConversationHistorySnapshot({}, { runtimeId: 'runtime', conversationId: 'conversation' })).data;
    expect(empty).toMatchObject({ turns: [], artifacts: [], fileSnapshots: [] });
    for (const [encoded, decoded] of [['[1,true,null]', [1, true, null]], ['"scalar"', 'scalar'], ['legacy invalid JSON', 'legacy invalid JSON']] as const) {
      const changed = historyWire(); changed.artifacts.artifacts[0].data = encoded;
      installHistoryRPC(s, changed);
      expect((await s.manager.getConversationHistorySnapshot({}, { runtimeId: 'runtime', conversationId: 'conversation' })).data.artifacts![0].data).toEqual(decoded);
    }
  });

  it('rejects missing history methods, stale projections and malformed owner facts instead of returning empty history', async () => {
    const s = await setup(), request = { runtimeId: 'runtime', conversationId: 'conversation' };
    for (const methods of [[], ['gateway.getSession'], 'gateway.getSession']) {
      s.rpc.mockResolvedValueOnce({ methods });
      await expect(s.manager.getConversationHistorySnapshot({}, request)).rejects.toMatchObject({ code: typeof methods === 'string' ? 'PROTOCOL_ERROR' : 'UNSUPPORTED' });
    }
    expect(s.rpc).toHaveBeenCalledTimes(3);
    const invalid: Array<(wire: ReturnType<typeof historyWire>) => void> = [
      wire => { delete (wire.session as Record<string, unknown>).turns; },
      wire => { (wire.artifacts as Record<string, unknown>).artifacts = null; },
      wire => { wire.session.conversation.id = 'other-conversation'; },
      wire => { wire.session.turns[0].ConversationID = 'other-conversation'; },
      wire => { wire.session.turns[0].StartedAt = Number.MAX_SAFE_INTEGER + 1; },
      wire => { (wire.session.turns[0] as Record<string, unknown>).Status = undefined; },
      wire => { (wire.session.turns[0] as Record<string, unknown>).id = 'conflicting-id'; },
      wire => { wire.fileSnapshots.fileSnapshots[0].conversationId = 'other-conversation'; },
      wire => { delete (wire.artifacts.artifacts[0] as Record<string, unknown>).data; },
    ];
    for (const change of invalid) {
      const wire = historyWire(); change(wire); installHistoryRPC(s, wire);
      await expect(s.manager.getConversationHistorySnapshot({}, request)).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' });
    }
    const stale = historyWire(); Object.assign(stale.session, { readProjection: { schemaVersion: 1, stale: true } });
    installHistoryRPC(s, stale);
    await expect(s.manager.getConversationHistorySnapshot({}, request)).rejects.toMatchObject({ code: 'SYNC_NOT_READY' });
  });

  it('keeps history input validation, bounded snapshots and cancellation/authorization fences', async () => {
    const s = await setup(), request = { runtimeId: 'runtime', conversationId: 'conversation' };
    for (const delta of [{ includeArtifacts: null }, { includeTurnResults: 'false' }, { privateGrant: true }]) {
      await expect(Promise.resolve().then(() => s.manager.getConversationHistorySnapshot({}, { ...request, ...delta }))).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    }
    expect(s.rpc).not.toHaveBeenCalled();
    const many = historyWire(); many.session.turns = Array.from({ length: 10001 }, () => historyWire().session.turns[0]);
    installHistoryRPC(s, many);
    await expect(s.manager.getConversationHistorySnapshot({}, request)).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    const huge = historyWire(); huge.fileSnapshots.fileSnapshots[0].afterBlob = 'x'.repeat(16 * 1024 * 1024);
    installHistoryRPC(s, huge);
    await expect(s.manager.getConversationHistorySnapshot({}, request)).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    let finish!: (value: unknown) => void;
    s.rpc.mockImplementation(async (...args: unknown[]) => args[1] === 'initialize' ? { methods: historyMethods } : args[1] === 'gateway.getSession'
      ? new Promise(resolve => { finish = resolve; }) : args[1] === 'gateway.getArtifacts' ? historyWire().artifacts : historyWire().fileSnapshots);
    const abort = new AbortController(), cancelled = s.manager.getConversationHistorySnapshot({ signal: abort.signal }, request);
    await vi.waitFor(() => expect(finish).toBeDefined()); abort.abort();
    await expect(cancelled).rejects.toMatchObject({ code: 'CANCELLED' });
    finish(historyWire().session);
    finish = undefined as unknown as typeof finish;
    const late = s.manager.getConversationHistorySnapshot({}, request);
    await vi.waitFor(() => expect(finish).toBeDefined());
    s.service.replica.authorize([{ ...testScope, authGeneration: 'new-history-generation' }]);
    finish(historyWire().session);
    await expect(late).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('preserves owner workspace paths and selections independently of transcript synchronization', async () => {
    const s = await setup(), wire = historyWire();
    Object.assign(wire.session.conversation, { directory: '/owner/resolved/path', extra: JSON.stringify({ workspace: '/old/bootstrap/path', workspace_mode: 'isolated', remoteWorkspaceSelection: { workspaceRef: 'opaque:owner-token', displayPath: '/owner/display/path', privateGrant: 'discard' }, secret: 'discard' }) });
    installHistoryRPC(s, wire);
    // Owner metadata is fresh even while the separate message replica domain is initializing.
    const domain = vi.spyOn(s.service, 'domainProjection').mockReturnValue({ phase: 'initializing', coverage: 'partial', generation: 'not-synced', viewVersion: '0', statusVersion: '0' });
    const value = await s.manager.getConversationHistorySnapshot({}, { runtimeId: 'runtime', conversationId: 'conversation', includeArtifacts: false, includeFileSnapshots: false });
    expect(value.projection).toMatchObject({ phase: 'ready', coverage: 'complete', readinessDomain: 'summaries' });
    expect(domain).not.toHaveBeenCalled();
    expect(value.data.workspace).toEqual({ directory: '/owner/resolved/path', workspaceMode: 'isolated', remoteSelection: { workspaceRef: 'opaque:owner-token', displayPath: '/owner/display/path' } });
    expect(value.data.workspace!.directory).not.toBe(value.data.workspace!.remoteSelection!.workspaceRef);
    expect(JSON.stringify(value.data.workspace)).not.toContain('privateGrant');
    const missing = historyWire(); installHistoryRPC(s, missing);
    expect((await s.manager.getConversationHistorySnapshot({}, { runtimeId: 'runtime', conversationId: 'conversation' })).data).not.toHaveProperty('workspace');
    Object.assign(missing.session.conversation, { directory: '' }); installHistoryRPC(s, missing);
    expect((await s.manager.getConversationHistorySnapshot({}, { runtimeId: 'runtime', conversationId: 'conversation' })).data.workspace).toEqual({ directory: '' });
    Object.assign(missing.session.conversation, { extra: JSON.stringify({ remoteWorkspaceSelection: { displayPath: '/not-an-owner-token' } }) }); installHistoryRPC(s, missing);
    await expect(s.manager.getConversationHistorySnapshot({}, { runtimeId: 'runtime', conversationId: 'conversation' })).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' });
  });

  it('reads pending interactions for one exact owner and keeps authoritative empty and child scopes distinct', async () => {
    const s = await setup(); installPendingRPC(s, [pendingWire()]);
    const domain = vi.spyOn(s.service, 'domainProjection').mockReturnValue({ phase: 'initializing', coverage: 'partial', generation: 'not-synced', viewVersion: '0', statusVersion: '0' });
    const result = await s.manager.getPendingInteractionSnapshot({}, { runtimeId: 'runtime', conversationId: 'conversation' });
    expect(result.projection).toMatchObject({ phase: 'ready', coverage: 'complete', readinessDomain: 'summaries' });
    expect(domain).not.toHaveBeenCalled();
    expect(result.data).toMatchObject({ ownerConversationId: 'conversation', scope: 'conversation', items: [{ id: 'owner-request', conversationId: 'conversation', turnId: 'owner-turn', interactionType: 'approval', permission: 'tool', metadata: { command: 'offline fixture' }, expiresAtMs: 1710000000000 }] });
    expect(result.data.items[0]).not.toHaveProperty('privateGrant'); expect(result.data.items[0]).not.toHaveProperty('sessionID');
    expect(result.data).not.toHaveProperty('groupComplete');
    expect(s.rpc.mock.calls.map(call => call[1])).toEqual(['initialize', 'gateway.listPendingInteractions']);
    installPendingRPC(s, []);
    expect((await s.manager.getPendingInteractionSnapshot({}, { runtimeId: 'runtime', conversationId: 'conversation' })).data.items).toEqual([]);
    installPendingRPC(s, [{ ...pendingWire('actual-child'), interactionType: 'question', questions: [{ question: 'Offline fixture', options: [{ label: 'Owner option' }] }] }], 'actual-child');
    expect((await s.manager.getPendingInteractionSnapshot({}, { runtimeId: 'runtime', conversationId: 'actual-child' })).data).toMatchObject({ ownerConversationId: 'actual-child', scope: 'conversation', items: [{ conversationId: 'actual-child', turnId: 'owner-turn', interactionType: 'question' }] });
  });
  it('retains bounded approval display fields and only the permission request display sections', async () => {
    const s = await setup();
    installPendingRPC(s, [{ ...pendingWire(), command: 'Write-Output FIXTURE', message: 'Owner display title',
      approvalArguments: { cmd: 'Write-Output FIXTURE' }, approvalAccesses: [{ cwd: 'C:/fixture' }], approvalSessionScope: { zh: '相同命令与目录' },
      lookup: { review: { decision: 'ask' }, escalation: { code: 'scope-check' }, privateGrant: 'discard', request: { privateGrant: 'discard', intent: { toolName: 'exec_command', arguments: { cmd: 'Write-Output FIXTURE' },
        sessionScope: { description: { zh: '同一范围' }, privateGrant: 'discard' }, privateGrant: 'discard' }, evaluation: { risk: 'medium', reasons: [], privateGrant: 'discard' } } } }]);
    const { data } = await s.manager.getPendingInteractionSnapshot({}, { runtimeId: 'runtime', conversationId: 'conversation' });
    expect(data.items[0]).toMatchObject({ command: 'Write-Output FIXTURE', message: 'Owner display title', approvalArguments: { cmd: 'Write-Output FIXTURE' },
      approvalReview: { decision: 'ask' }, approvalEscalation: { code: 'scope-check' }, approvalRequest: { intent: { toolName: 'exec_command', sessionScope: { description: { zh: '同一范围' } } }, evaluation: { risk: 'medium', reasons: [] } } });
    expect(data.items[0]).not.toHaveProperty('lookup'); expect(JSON.stringify(data.items[0].approvalRequest)).not.toContain('privateGrant');
  });

  it('refuses unsupported, unbound, malformed or oversized pending snapshots without inventing empty success', async () => {
    const s = await setup(), req = { runtimeId: 'runtime', conversationId: 'conversation' };
    s.rpc.mockResolvedValueOnce({ methods: [] });
    await expect(s.manager.getPendingInteractionSnapshot({}, req)).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    expect(s.rpc).toHaveBeenCalledTimes(1);
    for (const items of [null, {}, [{ ...pendingWire(), conversationId: 'other-owner' }], [{ ...pendingWire(), sessionID: 'native-session' }], [{ ...pendingWire(), expiresAtMs: -1 }], [pendingWire(), pendingWire()]]) {
      installPendingRPC(s, items);
      await expect(s.manager.getPendingInteractionSnapshot({}, req)).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' });
    }
    const missing = pendingWire(); delete (missing as Record<string, unknown>).turnId;
    for (const items of [[missing], [{ ...pendingWire(), interactionType: 'unsupported-kind' }], Array(513).fill(pendingWire()), [{ ...pendingWire(), pushContent: 'x'.repeat(32768) }], Array.from({ length: 45 }, (_, i) => ({ ...pendingWire(), id: `owner-${i}`, pushContent: 'x'.repeat(25000) }))]) {
      installPendingRPC(s, items);
      await expect(s.manager.getPendingInteractionSnapshot({}, req)).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    }
  });

  it('retains context and authorization fences on pending owner reads with no extra request authority', async () => {
    const s = await setup(), request = { runtimeId: 'runtime', conversationId: 'conversation' };
    await expect(Promise.resolve().then(() => s.manager.getPendingInteractionSnapshot({}, { ...request, nativePrincipal: 'untrusted' }))).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    expect(s.rpc).not.toHaveBeenCalled();
    let finish!: (value: unknown) => void;
    s.rpc.mockImplementation(async (...args: unknown[]) => args[1] === 'initialize' ? { methods: ['gateway.listPendingInteractions'] } : new Promise(resolve => { finish = resolve; }));
    const controller = new AbortController(), cancelled = s.manager.getPendingInteractionSnapshot({ signal: controller.signal }, request);
    await vi.waitFor(() => expect(finish).toBeDefined()); controller.abort();
    await expect(cancelled).rejects.toMatchObject({ code: 'CANCELLED' }); finish([]);
    finish = undefined as unknown as typeof finish;
    const late = s.manager.getPendingInteractionSnapshot({}, request);
    await vi.waitFor(() => expect(finish).toBeDefined());
    s.service.replica.authorize([{ ...testScope, authGeneration: 'new-pending-generation' }]); finish([pendingWire()]);
    await expect(late).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('preserves known child topology in owner summary/history reads without granting execution or sidebar visibility', async () => {
    const s = await setup();
    for (const conversationRole of ['child', 'child_delegated']) {
      const child = { id: 'conversation', name: 'Child fixture', agentId: 'owner-child-agent', conversationRole, parentConversationId: 'actual-parent-owner', createdAt: 1, updatedAt: 2, lastActivityAt: 3 };
      s.rpc.mockImplementation(async (...args: unknown[]) => { expect(args[1]).toBe('gateway.getSession'); expect(args[2]).toEqual({ conversationId: 'conversation', projectionOnly: true }); return { conversation: child, turns: [] }; });
      const summary = (await s.manager.getConversationSummary({}, { runtimeId: 'runtime', conversationId: 'conversation' })).data;
      expect(summary).toMatchObject({ mode: 'single', conversationRole, parentConversationId: 'actual-parent-owner', presentation: { visibleInSidebar: false }, capabilities: { send: { supported: false }, configure: { supported: false } } });
      const wire = historyWire(); Object.assign(wire.session.conversation, child); installHistoryRPC(s, wire);
      expect((await s.manager.getConversationHistorySnapshot({}, { runtimeId: 'runtime', conversationId: 'conversation' })).data.conversationMetadata).toEqual({ conversationRole, parentConversationId: 'actual-parent-owner' });
    }
    for (const conversationRole of [undefined, 'future-role']) expect(() => summaryConversation({ id: 'conversation', name: 'fixture', conversationRole }, 'runtime')).toThrow();
    expect(() => summaryConversation({ id: 'conversation', name: 'fixture', conversationRole: 'child', parentConversationId: 1 }, 'runtime')).toThrow();
    const missing = historyWire(); installHistoryRPC(s, missing);
    expect((await s.manager.getConversationHistorySnapshot({}, { runtimeId: 'runtime', conversationId: 'conversation' })).data).not.toHaveProperty('conversationMetadata');
    Object.assign(missing.session.conversation, { conversationRole: 'primary', parentConversationId: '' }); installHistoryRPC(s, missing);
    expect((await s.manager.getConversationHistorySnapshot({}, { runtimeId: 'runtime', conversationId: 'conversation' })).data.conversationMetadata).toEqual({ conversationRole: 'primary', parentConversationId: '' });
  });

  it('keeps native outbox child topology read-only and excluded before sidebar aggregation', () => {
    const decode = (role: string) => new NativeProjection().decode([{ table: 'native_outbox', key: 'child-owner-fact', version: '19', data: { ID: '1', Source: 'store', DataType: 'conversation', EntityKey: 'child', RootConversationID: 'actual-parent-owner', Payload: JSON.stringify({ op: 'upsert', conversation_id: 'child', conversation_role: role, conversation_kind: 'standard', parent_conversation_id: 'actual-parent-owner', agent_id: 'owner-child-agent', name: 'fixture', created_at: 1, updated_at: 2, last_activity_at: 3 }) } }], testScope);
    const projection = { phase: 'ready', coverage: 'complete', generation: 'fixture', viewVersion: '1', statusVersion: '1' };
    for (const role of ['child', 'child_delegated']) {
      const view = decode(role);
      expect(view.conversations).toMatchObject([{ mode: 'single', conversationRole: role, parentConversationId: 'actual-parent-owner', presentation: { visibleInSidebar: false }, capabilities: { send: { supported: false }, configure: { supported: false } } }]);
      expect(selectGroups({ dimension: 'agent' })(view, projection).items).toEqual([]);
      expect(selectSidebarRows({})(view, projection).items).toEqual([]);
    }
    expect(decode('future-role').conversations).toEqual([]);
  });

  it('preserves exact group control targets and absent/null/empty plan semantics from the owner SessionResult', async () => {
    const s = await setup(), wire = historyWire();
    Object.assign(wire.session.conversation, { conversationRole: 'group' });
    const child = { conversationId: 'actual-child', parentConversationId: 'conversation', conversationRole: 'child', memberId: 'owner-member', label: 'Owner label', turnId: 'owner-turn', startedAt: 1710000000000 };
    Object.assign(wire.session, { coordinatorConversationId: 'actual-coordinator-child', groupActiveChildren: [
      { ...child, plan: { itemId: 'owner-plan', position: 17, content: { todos: [{ id: 'owner-todo', title: 'Offline fixture', status: 'in_progress', privateGrant: 'discard' }] } } },
      { ...child, conversationId: 'null-plan-child', turnId: 'null-plan-turn', plan: null, planUnavailable: 'size_limit' },
      { ...child, conversationId: 'unknown-plan-child', turnId: 'unknown-plan-turn' },
      { ...child, conversationId: 'empty-plan-child', turnId: 'empty-plan-turn', plan: { itemId: 'empty-plan', position: 19, content: { todos: [] } } },
    ] });
    installHistoryRPC(s, wire);
    const result = await s.manager.getConversationHistorySnapshot({}, { runtimeId: 'runtime', conversationId: 'conversation', includeArtifacts: false, includeFileSnapshots: false });
    expect(result.data.conversationMetadata).toMatchObject({ conversationRole: 'group', coordinatorConversationId: 'actual-coordinator-child', groupActiveChildren: [
      { ...child, plan: { itemId: 'owner-plan', position: 17, content: { todos: [{ id: 'owner-todo', title: 'Offline fixture', status: 'in_progress' }] } } },
      { conversationId: 'null-plan-child', plan: null, planUnavailable: 'size_limit' },
      { conversationId: 'unknown-plan-child' },
      { conversationId: 'empty-plan-child', plan: { content: { todos: [] } } },
    ] });
    expect(result.data.conversationMetadata!.groupActiveChildren![2]).not.toHaveProperty('plan');
    expect(JSON.stringify(result.data.conversationMetadata)).not.toContain('privateGrant');
    for (const groupActiveChildren of [undefined, null]) {
      Object.assign(wire.session, { groupActiveChildren }); installHistoryRPC(s, wire);
      expect((await s.manager.getConversationHistorySnapshot({}, { runtimeId: 'runtime', conversationId: 'conversation' })).data.conversationMetadata).not.toHaveProperty('groupActiveChildren');
    }
    Object.assign(wire.session, { groupActiveChildren: [] }); installHistoryRPC(s, wire);
    expect((await s.manager.getConversationHistorySnapshot({}, { runtimeId: 'runtime', conversationId: 'conversation' })).data.conversationMetadata!.groupActiveChildren).toEqual([]);
  });

  it('rejects mismatched group control bindings and oversized plans without clearing active targets', async () => {
    const s = await setup(), req = { runtimeId: 'runtime', conversationId: 'conversation' };
    const child = { conversationId: 'actual-child', parentConversationId: 'conversation', conversationRole: 'child', memberId: 'owner-member', label: '', turnId: 'owner-turn', startedAt: 1710000000000 };
    for (const bad of [{ ...child, parentConversationId: 'other-group' }, { ...child, conversationId: 'conversation' }, { ...child, conversationRole: 'primary' }, { ...child, memberId: undefined }, { ...child, startedAt: Number.MAX_SAFE_INTEGER + 1 }, { ...child, plan: { itemId: 'plan', position: 1, content: {} } }]) {
      const wire = historyWire(); Object.assign(wire.session.conversation, { conversationRole: 'group' }); Object.assign(wire.session, { groupActiveChildren: [bad] }); installHistoryRPC(s, wire);
      await expect(s.manager.getConversationHistorySnapshot({}, req)).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' });
    }
    for (const children of [[{ ...child, plan: { itemId: 'plan', position: 1, content: { todos: [{ title: 'x'.repeat(131072) }] } } }], Array.from({ length: 5 }, (_, i) => ({ ...child, conversationId: `child-${i}`, plan: { itemId: `plan-${i}`, position: 1, content: { todos: [{ title: 'x'.repeat(120000) }] } } }))]) {
      const wire = historyWire(); Object.assign(wire.session.conversation, { conversationRole: 'group' }); Object.assign(wire.session, { groupActiveChildren: children }); installHistoryRPC(s, wire);
      await expect(s.manager.getConversationHistorySnapshot({}, req)).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    }
  });

  it('copies only the owner display name without replacing execution or product identities', async () => {
    const raw = { id: 'conversation', name: 'fixture', conversationRole: 'primary', agentId: 'ag_owner_identity', agentProductId: 'owner-product', agentName: 'Owner display name' };
    expect(summaryConversation(raw, 'runtime')).toMatchObject({ agentId: 'ag_owner_identity', agentName: 'Owner display name', presentation: { productId: 'owner-product' } });
    for (const agentName of [undefined, '', '   ']) expect(summaryConversation({ ...raw, agentName }, 'runtime')).not.toHaveProperty('agentName');
    expect(() => summaryConversation({ ...raw, agentName: 123 }, 'runtime')).toThrow();
    const s = await setup(), wire = historyWire(); Object.assign(wire.session.conversation, raw); installHistoryRPC(s, wire);
    expect((await s.manager.getConversationHistorySnapshot({}, { runtimeId: 'runtime', conversationId: 'conversation' })).data.conversationMetadata).toMatchObject({ agentName: 'Owner display name' });
    for (const agentName of [undefined, '', '   ']) {
      Object.assign(wire.session.conversation, { agentName }); installHistoryRPC(s, wire);
      expect((await s.manager.getConversationHistorySnapshot({}, { runtimeId: 'runtime', conversationId: 'conversation' })).data.conversationMetadata).not.toHaveProperty('agentName');
    }
  });

  it('verifies without rewriting and serializes a staged cache repair in an isolated build fixture', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'agentshell-sdk-compat-test-'));
    try {
      const sourceRoot = path.join(directory, '.cache/sdk/wuying-sdk-nodejs');
      const recorded = [];
      for (const transform of transforms) {
        const original = path.join(root, '.cache/sdk/wuying-sdk-nodejs', transform.file);
        const destination = path.join(sourceRoot, transform.file);
        await mkdir(path.dirname(destination), { recursive: true }); await copyFile(original, destination);
        recorded.push([`wuying-sdk-nodejs/${transform.file}`, hash(await readFile(original))]);
      }
      for (const name of ['scripts/prepare-sdk-compat.mjs', ...transformSourceFiles, 'upstream.lock.json']) {
        const destination = path.join(directory, name); await mkdir(path.dirname(destination), { recursive: true });
        await copyFile(path.join(root, name), destination);
      }
      const lock = JSON.parse(await readFile(path.join(directory, 'upstream.lock.json'), 'utf8'));
      await writeFile(path.join(directory, '.cache/source-manifest.json'), JSON.stringify({ commits: { sdk: lock.sdkCommit }, files: { sdk: recorded } }));
      const script = path.join(directory, 'scripts/prepare-sdk-compat.mjs');
      const run = (args: string[] = []) => execFileSync(process.execPath, [script, ...args], { encoding: 'utf8', stdio: 'pipe', timeout: 30_000 });
      expect(run()).toContain('Prepared');
      const manifest = path.join(directory, '.cache/sdk-compat/manifest.json'), time = (await stat(manifest)).mtimeMs;
      expect(run(['--verify'])).toContain('Verified and reused');
      expect((await stat(manifest)).mtimeMs).toBe(time);
      const changed = path.join(directory, '.cache/sdk-compat/wuying-sdk-nodejs', transforms[0].file);
      await writeFile(changed, 'corrupt cache');
      expect(() => run(['--verify'])).toThrow();
      expect(await readFile(changed, 'utf8')).toBe('corrupt cache');
      const concurrent = () => new Promise<string>((resolve, reject) => {
        execFile(process.execPath, [script], { timeout: 30_000 }, (error, stdout) => error ? reject(error) : resolve(stdout));
      });
      const results = await Promise.all([concurrent(), concurrent()]);
      expect(results.some(result => result.includes('Prepared'))).toBe(true);
      expect(results.some(result => result.includes('Verified and reused'))).toBe(true);
      expect(run(['--verify'])).toContain('Verified and reused');
      for (const [name, digest] of recorded) expect(hash(await readFile(path.join(directory, '.cache/sdk', name)))).toBe(digest);
    } finally { await rm(directory, { recursive: true, force: true }); }
  }, 45_000);
});
