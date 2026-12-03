import { beforeAll, describe, expect, it, vi } from 'vitest';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import type { Interaction, PendingConversationInteraction, Snapshot } from '@aliyun/wuying-sdk';
import type { AgentChatEvent, ChatItem } from '../../.cache/shell/src/types/chat-protocol';
vi.mock('./sdk-bridge', () => ({ getSDKNativeAccess: vi.fn(), UNHANDLED: Symbol('unhandled') }));
import { NativeInteractions, nativeInteractionRequest } from './native-interactions';
import { UNHANDLED } from './sdk-bridge';

let reduceOriginal: (events: AgentChatEvent[]) => ChatItem[];
beforeAll(async () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const output = await build({ stdin: { contents: "export { reduceAgentChatEvents } from './.cache/shell/src/lib/chat-event-reducer.ts';", resolveDir: root },
    bundle: true, write: false, platform: 'node', format: 'cjs', alias: { '@': `${root}.cache/shell/src` },
    loader: { '.png': 'dataurl' }, define: { 'import.meta.env': JSON.stringify({ DEV: false, PROD: true, MODE: 'test' }), 'import.meta.webpackHot': 'undefined' } });
  const module = { exports: {} as { reduceAgentChatEvents: typeof reduceOriginal } };
  new Function('module', 'exports', 'require', output.outputFiles[0].text)(module, module.exports, createRequire(import.meta.url));
  reduceOriginal = module.exports.reduceAgentChatEvents;
});
const ref = { runtimeId: 'runtime', conversationId: 'root' };
const snapshot = <T>(data: T, extra = {}): Snapshot<T> => ({ data, projection: {
  phase: 'ready', coverage: 'complete', generation: 'fixture', viewVersion: '1', statusVersion: '1', ...extra } });
const permission = (extra: Partial<Interaction> = {}): Interaction => ({ ...ref, ownerConversationId: 'root', agentId: 'agent', turnId: 'turn',
  interactionId: 'wire-request', canonicalInteractionId: 'perm-request', identityAliases: ['wire-request', 'perm-request'],
  state: 'pending', deliveryState: 'delivered', title: 'Actual permission', revision: '1', writeVersion: 'owner-version', kind: 'permission',
  options: [{ optionId: 'approve-tool', label: 'Approve once', kind: 'allow_once' }, { optionId: 'reject-tool', label: 'Deny', kind: 'reject_once' }], ...extra } as Interaction);
const question = (extra: Partial<Interaction> = {}): Interaction => ({ ...permission(), kind: 'question', interactionId: 'wire-question',
  canonicalInteractionId: 'question-request', identityAliases: ['wire-question', 'question-request'], allowSkip: true,
  questions: [{ questionId: 'actual-q-id', title: 'Actual question', options: [{ optionId: 'choice-a', label: 'A' }, { optionId: 'choice-b', label: 'B' }],
    allowText: true, allowMultiple: false, required: true, isSecret: true }], ...extra } as Interaction);
const args = { conversationId: 'root', agentId: 'agent', turnId: 'turn', requestId: 'wire-request', interactionRequestId: 'perm-request', selectedOption: 'approve-tool' };
const answerArgs = (answers: unknown = { 'actual-q-id': 'choice-a' }) => ({ ...args, requestId: 'wire-question', interactionRequestId: 'question-request', result: { answers } });
const deferred = <T>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; };
function setup(initial: Interaction[] = [permission()]) {
  let epoch = 1, data = initial;
  const controller = new AbortController();
  const observers: { interactions?: { onSnapshot(value: Snapshot<Interaction[]>): void }; decisions?: { onSnapshot(value: Snapshot<any[]>): void } } = {};
  const stopInteractions = vi.fn(), stopDecisions = vi.fn();
  const conversations = {
    getConversationSummary: vi.fn(async (_ctx, query) => snapshot({ ...ref, conversationId: query.conversationId,
      mode: 'single', conversationRole: query.conversationId === 'child' ? 'child' : 'primary',
      ...(query.conversationId === 'child' ? { parentConversationId: 'root' } : {}) })),
    syncConversation: vi.fn(async () => ({ state: 'ready' })),
    listInteractions: vi.fn(async () => snapshot(data)),
    refreshPendingInteractions: vi.fn(async () => undefined),
    getPendingInteractionSnapshot: vi.fn(async (_ctx: unknown, query: {conversationId:string}) => snapshot({ ownerConversationId: query.conversationId, scope: 'conversation', items: [] as PendingConversationInteraction[] })),
    observeInteractions: vi.fn(async (_ctx, _query, observer) => { observers.interactions = observer; observer.onSnapshot(snapshot(data)); return { unsubscribe: stopInteractions }; }),
    observeInteractionDecisionEvents: vi.fn(async (_ctx, _query, observer) => { observers.decisions = observer; return { unsubscribe: stopDecisions }; }),
    respondPermission: vi.fn(async (_context: unknown, _request: unknown) => ({ interactionId: 'wire-request', state: 'applied', status: 'approved',
      selectedOptionId: 'approve-tool', resolvedAt: '1700000000001', isAuto: false })),
    respondQuestion: vi.fn(async (_context: unknown, _request: unknown, _options: unknown) => ({ interactionId: 'wire-question', state: 'applied', status: 'resolved', outcome: 'replied' })),
  };
  type Lease = ReturnType<typeof import('./sdk-bridge')['getSDKNativeAccess']>;
  const lease = (): Lease => ({ authEpoch: epoch, context: { signal: controller.signal }, conversations }) as unknown as Lease;
  const emit = vi.fn(), onError = vi.fn(), reference = vi.fn(async (_lease, conversationId: string) => ({ ...ref, conversationId }));
  const api = new NativeInteractions({ lease, reference, emit, onError, checked: async (current, task) => {
    const result = await task;
    if (current.authEpoch !== epoch || current.context.signal?.aborted) throw Object.assign(new Error('revoked'), { code: 'UNAUTHENTICATED', outcome: 'unknown' });
    return result;
  } });
  return { api, lease, conversations, observers, emit, onError, reference, stopInteractions, stopDecisions,
    set: (items: Interaction[]) => { data = items; }, revoke: () => { epoch++; controller.abort(); },
    events: () => emit.mock.calls.filter(([name]) => name === 'agentcore:chat-event').map(([, payload]) => payload.event as AgentChatEvent) };
}

describe('original Shell interaction commands over the public SDK owner', () => {
  it('renders SDK-owned inline detail without depending on the optional pending read', async () => {
    const s = setup([permission({ displayDetails: { id: 'wire-request', conversationId: 'root', turnId: 'turn', interactionType: 'approval',
      title: 'exec_command', permission: 'exec_command', command: 'Write-Output FIXTURE', approvalArguments: { cmd: 'Write-Output FIXTURE' }, risk: 'high' } })]);
    s.conversations.getPendingInteractionSnapshot.mockRejectedValue(Object.assign(new Error('optional lookup unavailable'), { code: 'PROTOCOL_ERROR' }));
    await s.api.watch(s.lease(), ref);
    const item = reduceOriginal(s.events()).find(i => i.kind === 'interaction');
    expect(item).toMatchObject({ request: { title: 'exec_command: Write-Output FIXTURE', context: { command: 'Write-Output FIXTURE', extra: { risk: 'high', approvalArguments: { cmd: 'Write-Output FIXTURE' } } } } });
    expect(s.conversations.getPendingInteractionSnapshot).not.toHaveBeenCalled();
    expect(s.conversations.respondPermission).not.toHaveBeenCalled();s.api.reset();
  });
  it('renews expired detail previews after success, without looping a failed recovery episode', async () => {
    const missing = permission({ options: [], unavailableReason: 'DETAIL_NOT_SYNCHRONIZED', writeVersion: undefined });
    const s = setup([missing]);await s.api.watch(s.lease(), ref);
    await vi.waitFor(() => expect(s.conversations.refreshPendingInteractions).toHaveBeenCalledTimes(1));
    for(let i=0;i<5;i++)s.observers.interactions!.onSnapshot(snapshot([missing]));
    await new Promise(resolve => setTimeout(resolve, 0));expect(s.conversations.refreshPendingInteractions).toHaveBeenCalledTimes(1);
    s.observers.interactions!.onSnapshot(snapshot([permission()]));
    await vi.waitFor(() => expect(s.events().some(e => e.type === 'interaction_requested' && e.request.options.length === 2)).toBe(true));
    s.observers.interactions!.onSnapshot(snapshot([missing]));
    await vi.waitFor(() => expect(s.conversations.refreshPendingInteractions).toHaveBeenCalledTimes(2));
    expect(s.conversations.respondPermission).not.toHaveBeenCalled();s.api.reset();
  });
  it('limits renewed detail reads to 32 per watch even across successful preview episodes', async () => {
    const missing=permission({options:[],unavailableReason:'DETAIL_NOT_SYNCHRONIZED',writeVersion:undefined});
    const s=setup([missing]);await s.api.watch(s.lease(),ref);
    await vi.waitFor(()=>expect(s.conversations.refreshPendingInteractions).toHaveBeenCalledTimes(1));
    for(let i=1;i<=32;i++){
      s.emit.mockClear();
      s.observers.interactions!.onSnapshot(snapshot([permission({revision:String(100+i)})]));
      await vi.waitFor(()=>expect(s.events().some(e=>e.type==='interaction_requested'&&e.request.options.length===2)).toBe(true));
      await new Promise(resolve=>setTimeout(resolve,0));
      s.observers.interactions!.onSnapshot(snapshot([missing]));
      if(i<32)await vi.waitFor(()=>expect(s.conversations.refreshPendingInteractions).toHaveBeenCalledTimes(i+1));
    }
    await new Promise(resolve=>setTimeout(resolve,0));expect(s.conversations.refreshPendingInteractions).toHaveBeenCalledTimes(32);s.api.reset();
  });
  it('leaves question deadlines to Gateway like desktop while keeping approval and terminal fences', async () => {
    const q = question({ expiresAt: '1' });
    expect(nativeInteractionRequest(q).expiresAt).toBeNull();
    const s = setup([q]);
    await s.api.invoke('agentcore_respond_interaction', answerArgs());
    expect(s.conversations.respondQuestion).toHaveBeenCalledOnce();
    expect(s.conversations.respondQuestion.mock.calls[0][1]).toMatchObject({ interactionId: q.interactionId, expectedVersion: q.writeVersion });
    const approval = setup([permission({ expiresAt: '1' })]);
    expect(nativeInteractionRequest(permission({ expiresAt: '1' })).expiresAt).toBe(1);
    await expect(approval.api.invoke('agentcore_respond_permission', args)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(approval.conversations.respondPermission).not.toHaveBeenCalled();
    for (const change of [{ state: 'expired' }, { state: 'resolved' }, { state: 'resolving' }, { state: 'unknown' },
      { writeVersion: undefined }, { validity: 'unknown' }, { unavailableReason: 'IDENTITY_CONFLICT' }, { expiresAt: 'invalid' }, { expiresAt: '-1' }]) {
      const blocked = setup([question({ expiresAt: '1', ...change } as Partial<Interaction>)]);
      await expect(blocked.api.invoke('agentcore_respond_interaction', answerArgs())).rejects.toMatchObject({ code: 'CONFLICT' });
      expect(blocked.conversations.respondQuestion).not.toHaveBeenCalled();
    }
    const rejected = setup([q]); rejected.conversations.respondQuestion.mockResolvedValue({ interactionId: q.interactionId, state: 'applied', status: 'expired' } as any);
    await expect(rejected.api.invoke('agentcore_respond_interaction', answerArgs())).rejects.toMatchObject({ code: 'CONFLICT', outcome: 'confirmed' });
    expect(rejected.conversations.respondQuestion).toHaveBeenCalledOnce();
  });
  it('sends exact owner-approved request/version/option and returns only actual receipt metadata', async () => {
    const s = setup(), result = await s.api.invoke('agentcore_respond_permission', args);
    expect(result).toEqual({ accepted: true, status: 'approved', selectedOptionId: 'approve-tool', resolvedAt: 1700000000001, isAuto: false });
    expect(s.conversations.respondPermission).toHaveBeenCalledWith(s.lease().context, { ...ref, interactionId: 'wire-request', expectedVersion: 'owner-version', optionId: 'approve-tool' });
    expect(s.emit).toHaveBeenCalledWith('shell:conversation-index-changed', { conversationId: 'root', runtimeGeneration: 1, change: 'updated' });
    expect(s.conversations.respondQuestion).not.toHaveBeenCalled();
  });
  it.each([
    ['another Turn', { turnId: 'other-turn' }, 'NOT_FOUND'], ['another Agent', { agentId: 'other-agent' }, 'FORBIDDEN'],
    ['guessed alias', { requestId: 'request' }, 'NOT_FOUND'], ['foreign business ID', { interactionRequestId: 'foreign' }, 'NOT_FOUND'],
    ['invented approval option', { selectedOption: 'allow' }, 'INVALID_ARGUMENT'],
  ])('rejects %s before any response', async (_label, change, code) => {
    const s = setup(); await expect(s.api.invoke('agentcore_respond_permission', { ...args, ...change })).rejects.toMatchObject({ code, outcome: 'not_started' });
    expect(s.conversations.respondPermission).not.toHaveBeenCalled();
  });
  it('resolves a delegated owner through the actual public parent summary without moving its Turn', async () => {
    const s = setup([permission({ ownerConversationId: 'child' })]);
    await s.api.invoke('agentcore_respond_permission', { ...args, conversationId: 'child' });
    expect(s.reference.mock.calls.map(call => call[1])).toEqual(['child', 'root']);
    expect(s.conversations.respondPermission.mock.calls[0][1]).toMatchObject(ref);
    await expect(s.api.invoke('agentcore_respond_permission', args)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
  it('recovers missing details once through SDK and refuses stale/expired/unknown items', async () => {
    const s = setup([permission({ unavailableReason: 'DETAIL_NOT_SYNCHRONIZED' })]);
    s.conversations.refreshPendingInteractions.mockImplementation(async () => { s.set([permission()]); });
    await s.api.invoke('agentcore_respond_permission', args); expect(s.conversations.refreshPendingInteractions).toHaveBeenCalledOnce();
    for (const change of [{ validity: 'unknown' }, { expiresAt: '0' }, { expiresAt: 'invalid' }, { writeVersion: undefined }, { state: 'resolving' }]) {
      const blocked = setup([permission(change as Partial<Interaction>)]);
      await expect(blocked.api.invoke('agentcore_respond_permission', args)).rejects.toMatchObject({ code: 'CONFLICT' });
      expect(blocked.conversations.respondPermission).not.toHaveBeenCalled();
    }
    const stale = setup(); stale.conversations.listInteractions.mockResolvedValue(snapshot([permission()], { coverage: 'partial' }));
    await expect(stale.api.invoke('agentcore_respond_permission', args)).rejects.toMatchObject({ code: 'SYNC_NOT_READY' });
  });
  it('coalesces concurrent identical clicks and never treats a pending receipt as approved', async () => {
    const s = setup(), receipt = deferred<any>(); s.conversations.respondPermission.mockImplementation(() => receipt.promise);
    const first = s.api.invoke('agentcore_respond_permission', args), second = s.api.invoke('agentcore_respond_permission', args);
    await vi.waitFor(() => expect(s.conversations.respondPermission).toHaveBeenCalledOnce());
    await expect(s.api.invoke('agentcore_respond_permission', { ...args, selectedOption: 'reject-tool' })).rejects.toMatchObject({ code: 'CONFLICT' });
    receipt.resolve({ interactionId: 'wire-request', state: 'pending' });
    expect(await first).toEqual({ accepted: false, status: 'pending' }); expect(await second).toEqual({ accepted: false, status: 'pending' });
    expect(s.events()).toEqual([]);
  });
  it('keeps unknown permission receipts under SDK ownership and rejects mismatched/late-auth receipts', async () => {
    const s = setup(); s.conversations.respondPermission.mockResolvedValue({ interactionId: 'foreign', state: 'applied' } as any);
    await expect(s.api.invoke('agentcore_respond_permission', args)).rejects.toMatchObject({ code: 'PROTOCOL_ERROR', outcome: 'unknown' });
    const late = setup(), receipt = deferred<any>(); late.conversations.respondPermission.mockImplementation(() => receipt.promise);
    const response = late.api.invoke('agentcore_respond_permission', args);
    await vi.waitFor(() => expect(late.conversations.respondPermission).toHaveBeenCalledOnce()); late.revoke();
    receipt.resolve({ interactionId: 'wire-request', state: 'applied', status: 'approved' });
    await expect(response).rejects.toMatchObject({ code: 'UNAUTHENTICATED', outcome: 'unknown' }); expect(late.emit).not.toHaveBeenCalled();
  });
  it('uses exact public question IDs/options, stable mutation identity and no Provider answer tokens', async () => {
    const s = setup([question()]);
    await expect(s.api.invoke('agentcore_respond_interaction', answerArgs())).resolves.toBeUndefined();
    const first = s.conversations.respondQuestion.mock.calls[0];
    expect(first[1]).toEqual({ ...ref, interactionId: 'wire-question', expectedVersion: 'owner-version',
      answer: { answers: [{ questionId: 'actual-q-id', optionIds: ['choice-a'] }] } });
    expect(first[2]).toEqual({ mutationId: expect.stringMatching(/^shell-question:[0-9a-f]{64}$/) });
    await s.api.invoke('agentcore_respond_interaction', answerArgs({ 'actual-q-id': 'private offline answer' }));
    expect(s.conversations.respondQuestion.mock.calls[1][2]).toEqual(first[2]);
    expect(JSON.stringify(s.emit.mock.calls)).not.toContain('private offline answer');
  });
  it.each([
    [{ foreign: 'choice-a' }, 'INVALID_ARGUMENT'], [{}, 'INVALID_ARGUMENT'],
    [{ 'actual-q-id': ['choice-a', 'choice-a'] }, 'INVALID_ARGUMENT'], [{ 'actual-q-id': ['choice-a', 'choice-b'] }, 'UNSUPPORTED'],
    [{ 'actual-q-id': ['choice-a', 'other text'] }, 'UNSUPPORTED'], [{ 'actual-q-id': 123 }, 'INVALID_ARGUMENT'],
  ])('refuses unrepresentable question answers %#', async (answer, code) => {
    const s = setup([question()]); await expect(s.api.invoke('agentcore_respond_interaction', answerArgs(answer))).rejects.toMatchObject({ code });
    expect(s.conversations.respondQuestion).not.toHaveBeenCalled();
  });
  it('handles explicitly allowed skip and never optimistically resolves an unconfirmed question', async () => {
    const s = setup([question()]); await s.api.invoke('agentcore_respond_interaction', { ...answerArgs(), result: { cancelled: true } });
    expect(s.conversations.respondQuestion.mock.calls[0][1]).toMatchObject({ answer: { skip: true } });
    const required = setup([question({ allowSkip: false } as Partial<Interaction>)]);
    await expect(required.api.invoke('agentcore_respond_interaction', { ...answerArgs(), result: { cancelled: true } })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    const pending = setup([question()]); pending.conversations.respondQuestion.mockResolvedValue({ interactionId: 'wire-question', state: 'pending' } as any);
    await expect(pending.api.invoke('agentcore_respond_interaction', answerArgs())).rejects.toMatchObject({ code: 'OUTCOME_UNKNOWN', outcome: 'unknown' });
    expect(pending.emit).not.toHaveBeenCalled();
    const expired = setup([question()]); expired.conversations.respondQuestion.mockResolvedValue({ interactionId: 'wire-question', state: 'applied', status: 'expired' } as any);
    await expect(expired.api.invoke('agentcore_respond_interaction', answerArgs())).rejects.toMatchObject({ code: 'CONFLICT', outcome: 'confirmed' });
    expect(expired.emit).not.toHaveBeenCalled();
  });
  it('preserves original frontend request identity, secret field and source owner', () => {
    const request = nativeInteractionRequest(question({ ownerConversationId: 'child' }));
    expect(request).toMatchObject({ id: 'question-request', turnId: 'turn', kind: 'user_question', context: {
      questions: [{ id: 'actual-q-id', isSecret: true, options: [{ id: 'choice-a', value: 'choice-a' }, { id: 'choice-b', value: 'choice-b' }] }],
      extra: { rpcRequestId: 'wire-question', runtimeConversationId: 'child' } } });
    expect(reduceOriginal([{ type: 'interaction_requested', turn_id: 'turn', request }])).toMatchObject([{ kind: 'interaction', request, resolution: null }]);
  });
  it('publishes actual SDK decisions to the unchanged Shell reducer, including auto-denied source evidence', async () => {
    const s = setup(); await s.api.watch(s.lease(), ref);
    const event = { ...ref, ownerConversationId: 'root', agentId: 'agent', turnId: 'turn', eventId: 'actual-source',
      name: 'agent-gateway.approval.auto-denied.v1', sequence: '1', timestamp: '1700000000001', value: { permissionId: 'perm-request', reason: 'actual-owner-policy' } };
    s.observers.decisions!.onSnapshot(snapshot([event])); s.observers.decisions!.onSnapshot(snapshot([event]));
    const items = reduceOriginal(s.events()), item = items.find(item => item.kind === 'interaction');
    expect(item).toMatchObject({ kind: 'interaction', request: { id: 'perm-request', context: { extra: { autoDeniedSourceFrame: event.name } } },
      resolution: { isAuto: true, selectedOptionId: 'reject-tool' } });
    expect(s.events().filter(event => event.type === 'custom')).toHaveLength(1);
    expect(s.events().find(event => event.type === 'custom')).toMatchObject({ turn_id: 'turn', timestamp: 1700000000001 });
    s.api.reset(); expect(s.stopInteractions).toHaveBeenCalledOnce(); expect(s.stopDecisions).toHaveBeenCalledOnce();
    const count = s.emit.mock.calls.length; s.observers.decisions!.onSnapshot(snapshot([{ ...event, eventId: 'late' }]));
    expect(s.emit).toHaveBeenCalledTimes(count);
  });
  it('does not create source evidence/time/automation from a terminal outcome alone', async () => {
    const s = setup([permission({ state: 'resolved', outcome: 'auto_denied' })]); await s.api.watch(s.lease(), ref);
    expect(s.events()).toEqual([]);
    const item = reduceOriginal(s.events()).find(item => item.kind === 'interaction');
    expect(item).toBeUndefined();
    expect(JSON.stringify(item ?? null)).not.toContain('autoDeniedSourceFrame');
    s.observers.interactions!.onSnapshot(snapshot([permission({ state: 'resolved', revision: '2', resolution: { selectedOptionId: 'reject-tool', resolvedAt: '1700000000001', isAuto: false } })]));
    expect(reduceOriginal(s.events()).find(item => item.kind === 'interaction')).toMatchObject({ resolution: { selectedOptionId: 'reject-tool', resolvedAt: 1700000000001, isAuto: false } });
  });
  it('does not publish stale snapshots, foreign scopes, or late session data', async () => {
    const s = setup(); await s.api.watch(s.lease(), ref); const count = s.emit.mock.calls.length;
    s.observers.interactions!.onSnapshot(snapshot([permission({ revision: '2' })], { phase: 'loading' })); expect(s.emit).toHaveBeenCalledTimes(count);
    expect(() => s.observers.interactions!.onSnapshot(snapshot([permission({ conversationId: 'foreign' })]))).toThrow(/scope/);
    s.revoke(); s.observers.interactions!.onSnapshot(snapshot([permission({ revision: '3' })])); expect(s.emit).toHaveBeenCalledTimes(count);
    s.api.reset();
    expect(await s.api.invoke('not-an-interaction')).toBe(UNHANDLED);
  });
  it('enriches only exact pending owner/Turn/alias details while SDK keeps response identities and offered options', async () => {
    const s = setup([permission({ ownerConversationId: 'child' })]);
    s.conversations.getPendingInteractionSnapshot.mockResolvedValue(snapshot({ ownerConversationId: 'child', scope: 'conversation', items: [{
      id: 'perm-request', conversationId: 'child', turnId: 'turn', interactionType: 'approval', description: 'Actual owner description',
      cwd: '/actual-owner-workspace', filePath: 'fixture.txt', permission: 'write', toolCallId: 'actual-tool',
      options: [{ id: 'approve-tool', kind: 'allow_once', description: 'Actual one-use scope' }, { id: 'invented-always', kind: 'allow_always', description: '' }],
      metadata: { approvalArguments: { path: 'fixture.txt' } }, context: { command: 'actual safe fixture command', extra: { rpcRequestId: 'foreign-provider-id', runtimeConversationId: 'foreign-owner' } },
    }] }));
    await s.api.watch(s.lease(), ref);
    expect(s.conversations.getPendingInteractionSnapshot.mock.calls[0][1]).toEqual({ ...ref, conversationId: 'child' });
    const item = reduceOriginal(s.events()).find(item => item.kind === 'interaction');
    expect(item).toMatchObject({ request: { id: 'perm-request', description: 'Actual owner description', context: { command: 'actual safe fixture command', cwd: '/actual-owner-workspace',
      filePath: 'fixture.txt', permission: 'write', extra: { approvalArguments: { path: 'fixture.txt' }, toolCallId: 'actual-tool', rpcRequestId: 'wire-request', runtimeConversationId: 'child' } },
      options: [{ id: 'approve-tool', description: 'Actual one-use scope' }, { id: 'reject-tool' }] } });
    expect(JSON.stringify(item)).not.toContain('invented-always'); s.api.reset();
  });
  it('does not enrich from a request in another Turn or an incorrectly scoped owner snapshot', async () => {
    const s = setup(); s.conversations.getPendingInteractionSnapshot.mockResolvedValue(snapshot({ ownerConversationId: 'root', scope: 'conversation', items: [{
      id: 'perm-request', conversationId: 'root', turnId: 'other-turn', interactionType: 'approval', context: { command: 'must not enter UI' },
    }] }));
    await s.api.watch(s.lease(), ref); expect(JSON.stringify(s.events())).not.toContain('must not enter UI'); s.api.reset();
    const foreign = setup(); foreign.conversations.getPendingInteractionSnapshot.mockResolvedValue(snapshot({ ownerConversationId: 'foreign', scope: 'conversation', items: [] }));
    await foreign.api.watch(foreign.lease(), ref); expect(foreign.onError).toHaveBeenCalledWith(expect.objectContaining({ code: 'PROTOCOL_ERROR' }));
    expect(foreign.emit).not.toHaveBeenCalled(); expect(foreign.stopInteractions).toHaveBeenCalledOnce();
  });
  it('orders a real auto-decision behind its outstanding pending-context read, preserving source attribution', async () => {
    const s = setup(), pending = deferred<any>(); s.conversations.getPendingInteractionSnapshot.mockImplementation(() => pending.promise);
    const watching = s.api.watch(s.lease(), ref);
    await vi.waitFor(() => expect(s.conversations.getPendingInteractionSnapshot).toHaveBeenCalledOnce());
    s.observers.decisions!.onSnapshot(snapshot([{ ...ref, ownerConversationId: 'root', agentId: 'agent', turnId: 'turn', eventId: 'actual-auto-source',
      name: 'agent-gateway.approval.auto-denied.v1', sequence: '1', value: { permissionId: 'perm-request', reason: 'actual-owner-policy' } }]));
    expect(s.events()).toEqual([]);
    pending.resolve(snapshot({ ownerConversationId: 'root', scope: 'conversation', items: [] })); await watching;
    expect(s.events().map(event => event.type)).toEqual(['interaction_requested', 'custom']);
    expect(reduceOriginal(s.events()).find(item => item.kind === 'interaction')).toMatchObject({ request: { context: { extra: { autoDeniedSourceFrame: 'agent-gateway.approval.auto-denied.v1' } } } });
    s.api.reset();
  });
});
