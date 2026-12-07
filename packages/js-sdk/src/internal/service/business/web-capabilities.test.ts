import { afterEach, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { Service } from './service';
import { ConversationManager } from '../../../manager/conversation-manager';
import { AgentManager } from '../../../manager/agent-manager';
import { FixtureIntegration, testScope } from './test-fixture';
import { NativeProjection, nativeEntityKey } from './native-projection';
import { ProductionIntegration } from '../../integrate/gateway/production-integration';
import type { ReplicaRow, CommandRequest } from './ports';
const services: Service[] = [];
afterEach(async () => { for (const s of services.splice(0)) await s.close(); vi.restoreAllMocks(); });
const ref = { runtimeId: 'runtime', conversationId: 'group' };
async function setup(factory: IDBFactory, name: string, integration: FixtureIntegration) {
  const s = new Service(integration, factory, name); services.push(s);
  const manager = new ConversationManager(s); await manager.listMessages({}, ref); return { s, manager };
}
function row(type: string, key: string, payload: object): ReplicaRow {
  const wire = { ID: 1, Source: 'store', DataType: type, EntityKey: key, RootConversationID: 'group', Payload: JSON.stringify({ op: 'upsert', ...payload }) };
  return { table: 'native_outbox', key: nativeEntityKey(wire), version: '1', data: wire };
}
const facts = () => [
  row('conversation', 'group', { conversation_id: 'group', conversation_role: 'group', conversation_kind: 'standard', group_config_revision: '7', extra: JSON.stringify({ workspace: 'C:\\Work\\项目' }) }),
  row('conversation_member', 'member', { conversation_id: 'group', root_conversation_id: 'group', member_id: 'member', agent_identity_id: 'worker', role: 'participant', model: 'p/model', agent_card: { description: 'Review changes' } }),
  row('conversation_member', 'second', { conversation_id: 'group', root_conversation_id: 'group', member_id: 'second', agent_identity_id: 'worker', role: 'participant' }),
  { table: 'agent_catalog', key: 'runtime', version: '1', data: { agents: [{ id: 'worker', type: 'acp', available: true, enabled: true }] } },
];
it('persists mutation identities and exact member results across a Client reopening', async () => {
  const factory = new IDBFactory(), name = crypto.randomUUID();
  const execute = vi.fn(async (req: CommandRequest) => ({ state: 'succeeded' as const, result: { ...ref, memberId: req.params.memberId } }));
  const integration = new FixtureIntegration({ execute, query: async () => ({ state: 'unknown' }) });
  const { manager, s } = await setup(factory, name, integration);
  const req = { ...ref, agentId: 'worker', displayName: 'Reviewer' }, options = { mutationId: 'save-member-1' };
  const member = await manager.addMember({}, req, options);
  expect(await manager.addMember({}, req, options)).toEqual(member); expect(execute).toHaveBeenCalledTimes(1);
  await expect(manager.addMember({}, { ...req, displayName: 'Other' }, options)).rejects.toMatchObject({ code: 'CONFLICT' });
  await s.close();
  const reopened = await setup(factory, name, integration);
  expect((await reopened.manager.getCommandReceipt({}, { ...ref, clientCommandId:options.mutationId })).data).toMatchObject({ state: 'succeeded', result: member });
  expect(await reopened.manager.addMember({}, req, options)).toEqual(member); expect(execute).toHaveBeenCalledTimes(1);
  expect((await reopened.manager.getCommandReceipt({}, { ...ref, clientCommandId: 'never-recorded' })).data).toMatchObject({ state: 'unknown', failureEffect: 'unknown' });
});
it('recovers a lost response by querying its original key and member identity, never resending', async () => {
  const factory = new IDBFactory(), name = crypto.randomUUID();
  let sent: CommandRequest | undefined;
  const execute = vi.fn((req: CommandRequest) => { sent = req; return new Promise<any>(() => {}); });
  const first = await setup(factory, name, new FixtureIntegration({ execute, query: async () => ({ state: 'unknown' }) }));
  const controller = new AbortController();
  const work = first.manager.addMember({ signal: controller.signal }, { ...ref, agentId: 'worker' }, { mutationId: 'lost-response' });
  const outcome = work.catch(e => e);
  await vi.waitFor(() => expect(sent).toBeDefined()); controller.abort(); expect((await outcome).outcome).toBe('unknown'); await first.s.close();
  const query = vi.fn(async (_scope, key, _signal, recovery) => {
    expect(key).toBe(sent!.key); expect(recovery.params.memberId).toBe(sent!.params.memberId);
    return { state: 'succeeded' as const, result: { ...ref, memberId: recovery.params.memberId } };
  });
  const reopened = await setup(factory, name, new FixtureIntegration({ execute, query }));
  await vi.waitFor(async () => expect((await reopened.manager.getCommandReceipt({}, { ...ref, clientCommandId: 'lost-response' })).data).toMatchObject({ state: 'succeeded', result: { memberId: sent!.params.memberId } }));
  expect(execute).toHaveBeenCalledTimes(1);
});
it('projects actual workspace, responsibility, field capabilities and unknown application without guessing', () => {
  const v = new NativeProjection().decode(facts(), testScope);
  expect(v.conversations[0].header).toMatchObject({ workspace: { copyPath: 'C:\\Work\\项目', platform: 'unknown' }, actions: { pin: { supported: true } } });
  expect(v.members[0]).toMatchObject({ configuration: { responsibility: { source: 'group', text: 'Review changes' }, application: 'unknown' }, capabilities: { editResponsibility: { supported: true } } });
  expect(v.memberCandidates[0]).toMatchObject({ multipleIdentities: { supported: true } });
});
it('maps pin, responsibility inheritance and multi-member references to the existing Gateway methods', async () => {
  const p = new ProductionIntegration({ loginToken: 'test', sessionId: 'session', endUserId: 'user' }, { clientId: 'test' });
  const data = facts();
  (p as any).sink = { rows: async (_scope: unknown, table: string) => data.filter(r => r.table === table) };
  vi.spyOn(p as any, 'target').mockReturnValue({ target: 'machine', scope: testScope });
  const rpc = vi.spyOn(p as any, 'rpc').mockImplementation(async (_target, method, params) => method === 'gateway.updateConversationMember' ? { id: (params as any).memberId } : method === 'gateway.sendMessage' ? { turnId: 'turn', messageId: 'message' } : {});
  const request = (kind: CommandRequest['kind'], params: object): CommandRequest => ({ key: crypto.randomUUID(), traceId: 'trace', scope: testScope, kind, params: { conversationId: 'group', ...params } });
  expect(await p.command.execute(request('conversation.pin', { pinned: true }))).toMatchObject({ state: 'succeeded' });
  expect(rpc.mock.calls.at(-1)?.slice(1, 3)).toEqual(['gateway.updateSession', { conversationId: 'group', pinned: true }]);
  expect(await p.command.execute(request('member.update', { memberId: 'member', expectedVersion: '7', responsibility: { mode: 'inherit' } }))).toMatchObject({ state: 'succeeded' });
  expect(rpc.mock.calls.at(-1)?.[2]).toMatchObject({ agentCard: { description: '' } });
  expect(await p.command.execute(request('message.send', { text: 'Check <literal>', mentions: [{ memberId: 'member' }, { memberId: 'second' }] }))).toMatchObject({ state: 'succeeded' });
  expect(rpc.mock.calls.at(-1)?.[2]).toMatchObject({ prompt: '<member-mention member-id="member"/> <member-mention member-id="second"/> Check &lt;literal&gt;' });
  expect(await p.command.execute(request('message.send', { text: 'no', mentions: [{ memberId: 'missing' }] }))).toEqual({ state: 'failed', code: 'CONFLICT', failureEffect: 'none' });
  await p.close();
});

it('recovers missing question detail from its exact owner without fabricating Store or Hub records', async () => {
  const p = new ProductionIntegration({ loginToken: 'test', sessionId: 'session', endUserId: 'user' }, { clientId: 'test' });
  const data = [...facts(), row('turn', 'turn', { conversation_id: 'child', root_conversation_id: 'group', turn_id: 'turn', agent_id: 'worker', status: 'active' }),
    row('permission', 'question', { conversation_id: 'child', root_conversation_id: 'group', permission_id: 'question', turn_id: 'turn', agent_id: 'acp', kind: 'question', lifecycle_status: 'pending' })];
  const previews: ReplicaRow[] = [];
  (p as any).sink = { rows: async (_scope: unknown, table: string) => data.filter(r => r.table === table), preview: (_scope: unknown, rows: ReplicaRow[]) => previews.push(...rows) };
  vi.spyOn(p as any, 'target').mockReturnValue({ target: 'machine', scope: testScope });
  const rpc = vi.spyOn(p as any, 'rpc').mockResolvedValue([
    { id: 'question', interactionType: 'question', conversationId: 'child', turnId: 'turn', questions: [{ question: 'Color?', options: ['Red', 'Blue'] }] },
    { id: 'foreign', interactionType: 'question', conversationId: 'foreign', turnId: 'turn', questions: [{ question: 'Ignore' }] },
  ]);
  expect(new NativeProjection().decode(data, testScope).interactions[0].writeVersion).toBeUndefined();
  expect(await p.command.execute({ key: 'refresh', traceId: 'trace', scope: testScope, kind: 'interaction.refresh', params: { conversationId: 'group' } })).toMatchObject({ state: 'succeeded', result: { recovered: 1 } });
  expect(rpc.mock.calls[0]?.[2]).toEqual({ conversationId: 'child' });
  expect(previews[0].table).toBe('interaction_details');
  const i = new NativeProjection().decode([...data, ...previews], testScope).interactions[0];
  expect(i).toMatchObject({ ownerConversationId: 'child', agentId: 'worker', kind: 'question' }); expect(i.writeVersion).toBeTruthy();
  expect(new NativeProjection().decode(data, testScope).interactions[0].writeVersion).toBeUndefined();
  await p.close();
});

it('fences receipt queries by conversation and authorization, and never derives a zero roster from partial coverage', async () => {
  const integration = new FixtureIntegration({ execute: async req => ({ state: 'succeeded', result: { ...ref, memberId: req.params.memberId } }), query: async () => ({ state: 'unknown' }) });
  const { manager } = await setup(new IDBFactory(), crypto.randomUUID(), integration);
  await manager.addMember({}, { ...ref, agentId: 'worker' }, { mutationId: 'scoped' });
  await expect(manager.getCommandReceipt({}, { ...ref, conversationId: 'foreign', clientCommandId: 'scoped' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await integration.sink!.store({ scope: testScope, streamId: 'store', checkpoint: '1', predecessor: null, phase: { kind: 'incremental' }, changes: [{ op: 'upsert', row: { table: 'conversations', key: 'group', version: '1', data: { ...ref, mode: 'group' } } }] });
  expect((await manager.getMemberSnapshot({}, ref)).data).toEqual({ members: [], complete: false });
  integration.sink!.revoke(testScope);
  await expect(manager.getCommandReceipt({}, { ...ref, clientCommandId: 'scoped' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
});

it('recovers and submits a question through Service using the same expiring preview, without persisting details', async () => {
  const p = new ProductionIntegration({ loginToken: 'test', sessionId: 'session', endUserId: 'user' }, { clientId: 'test' });
  const integration = new FixtureIntegration(p.command); integration.recipe = new NativeProjection();
  const start = integration.start.bind(integration);
  integration.start = async sink => { await start(sink); (p as any).sink = sink; };
  vi.spyOn(p as any, 'target').mockReturnValue({ target: 'machine', scope: testScope });
  const rpc = vi.spyOn(p as any, 'rpc').mockImplementation(async (_target, method) => method === 'gateway.listPendingInteractions' ? [
    { id: 'question', interactionType: 'question', conversationId: 'child', turnId: 'turn', questions: [{ question: 'Color?', options: ['Red', 'Blue'] }] },
  ] : { interactionId: 'question', status: 'replied' });
  const { manager, s } = await setup(new IDBFactory(), crypto.randomUUID(), integration);
  const data = [...facts(), row('turn', 'turn', { conversation_id: 'child', root_conversation_id: 'group', turn_id: 'turn', agent_id: 'worker', status: 'active' }),
    row('permission', 'question', { conversation_id: 'child', root_conversation_id: 'group', permission_id: 'question', turn_id: 'turn', agent_id: 'acp', kind: 'question', lifecycle_status: 'pending' })];
  await integration.sink!.store({ scope: testScope, streamId: 'store', checkpoint: '1', predecessor: null, phase: { kind: 'incremental' }, changes: data.map(row => ({ op: 'upsert' as const, row })) });
  expect(await manager.refreshPendingInteractions({}, ref)).toMatchObject({ recovered: 1 });
  const q = (await manager.listInteractions({}, ref)).items[0];
  expect(q.writeVersion).toBeTruthy(); if (q.kind !== 'question') throw new Error('Expected recovered question');
  expect(await manager.respondQuestion({}, { ...ref, interactionId: q.interactionId, expectedVersion: q.writeVersion!, answer: { answers: [{ questionId: q.questions![0].questionId, optionIds: [q.questions![0].options[0].optionId] }] } })).toMatchObject({ interactionId: 'question' });
  expect(rpc.mock.calls.at(-1)?.slice(1, 3)).toEqual(['gateway.respondInteraction', { conversationId: 'child', agentId: 'worker', turnId: 'turn', questionId: 'question', answers: ['Red'], rejected: false }]);
  expect((await s.replica.database.read(testScope)).rows.some(r => r.table === 'interaction_details')).toBe(false);
  const now = Date.now(); vi.spyOn(Date, 'now').mockReturnValue(now + 120_001);
  expect(integration.sink!.previewRows!(testScope, 'interaction_details')).toEqual([]);
  await expect(manager.respondQuestion({}, { ...ref, interactionId: q.interactionId, expectedVersion: q.writeVersion!, answer: { skip: true } })).rejects.toMatchObject({ code: 'CONFLICT' });
  integration.sink!.revoke(testScope);
  expect(() => integration.sink!.previewRows!(testScope, 'interaction_details')).toThrow();
  await p.close();
});
it('maps Gateway isPrimary declarations to the public default model catalog without choosing a first item', async () => {
  const integration = new FixtureIntegration(); integration.recipe = new NativeProjection();
  const { s } = await setup(new IDBFactory(), crypto.randomUUID(), integration);
  const agents = new AgentManager(s);
  const models: ReplicaRow = { table: 'runtime_model_catalog', key: 'runtime', version: '1', data: { models: [
    { agentId: 'worker', modelId: 'first', provider: 'vendor', enabled: true, isPrimary: false },
    { agentId: 'worker', modelId: 'chosen', provider: 'vendor', enabled: true, isPrimary: true },
  ] } };
  await integration.sink!.store({ scope: testScope, streamId: 'store', checkpoint: '1', predecessor: null, phase: { kind: 'incremental' }, changes: [...facts(), models].map(row => ({ op: 'upsert' as const, row })) });
  expect((await agents.getAgentModelCatalog({}, { runtimeId: 'runtime', agentId: 'worker' })).data).toMatchObject({ defaultModelId: 'vendor/chosen', models: [{ providerName: 'vendor', isDefault: false }, { isDefault: true }] });
});

it.each([undefined, 'none', 'partial', 'unknown'] as const)('preserves explicit failure effects %s across reopen without replay', async failureEffect => {
  const factory = new IDBFactory(), name = crypto.randomUUID();
  const execute = vi.fn(async () => ({state:'failed' as const, code:'UNSUPPORTED' as const, ...(failureEffect ? {failureEffect} : {})}));
  const integration = new FixtureIntegration({execute, query: async()=>({state:'unknown'})});
  const first = await setup(factory,name,integration);
  const request = {...ref,memberId:'member',expectedVersion:'7',displayName:'test'}, options = {mutationId:'failed-member'};
  await expect(first.manager.updateMember({},request,options)).rejects.toMatchObject({outcome:failureEffect==='none'?'not_started':'confirmed'});
  await first.s.close();
  const second = await setup(factory,name,integration);
  expect((await second.manager.getCommandReceipt({}, {...ref,clientCommandId:options.mutationId})).data).toMatchObject({state:'failed',failureEffect:failureEffect??'unknown'});
  await expect(second.manager.updateMember({},request,options)).rejects.toMatchObject({outcome:failureEffect==='none'?'not_started':'confirmed'});
  expect(execute).toHaveBeenCalledTimes(1);
});
it('certifies only member preflight rejection as effect-free, never a remote rejection', async()=>{
  const p = new ProductionIntegration({loginToken:'test',sessionId:'session',endUserId:'user'},{clientId:'test'});
  vi.spyOn(p as any,'target').mockReturnValue({target:'machine',scope:testScope});
  const data = facts(); (p as any).sink={rows:async(_scope:unknown,table:string)=>data.filter(r=>r.table===table)};
  const rpc=vi.spyOn(p as any,'rpc');
  const req:CommandRequest={key:'preflight',traceId:'trace',scope:testScope,kind:'member.update',params:{conversationId:'group',memberId:'absent',responsibility:{mode:'inherit'}}};
  expect(await p.command.execute(req)).toEqual({state:'failed',code:'SYNC_NOT_READY',failureEffect:'none'});
  expect(rpc).not.toHaveBeenCalled();
  const {BusinessError}=await import('./common'); rpc.mockRejectedValue(new BusinessError('CONFLICT','rejected','confirmed'));
  expect(await p.command.execute({...req,key:'dispatched',params:{...req.params,memberId:'member'}})).toEqual({state:'failed',code:'CONFLICT'});
  await p.close();
});
