import { describe, expect, it, vi } from 'vitest';
vi.mock('./sdk-bridge', () => ({ getSDKNativeAccess: vi.fn(), UNHANDLED: Symbol('unhandled') }));
import { NativeConversationActions } from './native-conversation-actions';
import { UNHANDLED } from './sdk-bridge';
const ref = { runtimeId: 'runtime', conversationId: 'owner-conversation' };
const snapshot = <T>(data: T, extra = {}) => ({ data, projection: { phase: 'ready', coverage: 'complete', generation: 'fixture', viewVersion: '1', statusVersion: '1', ...extra } });
function setup() {
  let epoch = 3;
  const conversations = {
    deleteConversation:vi.fn(async()=>({...ref,deleted:true})),
    forkConversation:vi.fn(async(_ctx:unknown,r:any)=>({...ref,targetConversationId:r.targetConversationId,created:true})),
    promoteConversationToGroup:vi.fn(async()=>({...ref,targetConversationId:'owner-promoted-group',created:true})),
    buildConversationContext:vi.fn(async()=>({...ref,data:{schema_version:1,conversation_id:ref.conversationId}})),
    syncConversation: vi.fn(async () => ({ state: 'ready' })),
    renameConversation: vi.fn(async (_ctx: unknown, _request: unknown) => ref),
    setConversationPinned: vi.fn(async (_ctx: unknown, _request: unknown) => ref),
    archiveConversation: vi.fn(async (_ctx: unknown, _request: unknown) => ref),
    unarchiveConversation: vi.fn(async (_ctx: unknown, _request: unknown) => ref),
    listActiveExecutions: vi.fn(async () => snapshot({ complete: true, executions: [] as any[] })),
    cancelExecution: vi.fn(async (_ctx: unknown, _request: unknown) => ({ state: 'requested' })),
    getMemberSnapshot: vi.fn(async (_ctx: unknown, _request: unknown) => snapshot({ complete: true, members: [{ memberId: 'actual-member', status: 'active', writeVersion: 'owner-version', capabilities: { remove: { supported: true } } }] as any[] })),
    addMember: vi.fn(async (_ctx: unknown, _request: unknown, _options: unknown) => ({ ...ref, memberId: 'sdk-owner-member' })),
    updateMember: vi.fn(async (_ctx: unknown, _request: unknown) => ({ ...ref, memberId: 'actual-member' })),
    removeMember: vi.fn(async (_ctx: unknown, _request: unknown) => ({ ...ref, memberId: 'actual-member' })),
  };
  type Lease = ReturnType<typeof import('./sdk-bridge')['getSDKNativeAccess']>;
  const lease = (): Lease => ({ authEpoch: epoch, context: {}, conversations }) as unknown as Lease;
  const reference = vi.fn(async (_lease: unknown, id: string) => { expect(id).toBe(ref.conversationId); return ref; }), indexChanged = vi.fn();
  const api = new NativeConversationActions({ lease, reference, indexChanged, envelope: current => ({ runtimeId: 'host', runtimeGeneration: current.authEpoch }),
    checked: async (current, task) => { const result = await task; if (current.authEpoch !== epoch) throw Object.assign(new Error('revoked'), { code: 'UNAUTHENTICATED', outcome: 'unknown' }); return result; } });
  return { api, conversations, reference, indexChanged, revoke: () => { epoch++; }, update: (params: Record<string, unknown>) => api.invoke('agent_runtime_update_conversation', { params: { conversationId: ref.conversationId, ...params } }) };
}
describe('original conversation mutations through public SDK owner operations', () => {
  it('renames only the exact owner and returns the original Host envelope after confirmation', async () => {
    const s = setup(); expect(await s.update({ title: 'Renamed', titleSource: 'manual' })).toEqual({ runtimeId: 'host', runtimeGeneration: 3, conversationId: ref.conversationId });
    expect(s.conversations.renameConversation.mock.calls[0][1]).toEqual({ ...ref, name: 'Renamed' });
    expect(s.indexChanged).toHaveBeenCalledWith(expect.objectContaining({ authEpoch: 3 }), ref.conversationId, 'updated');
  });
  it('maps the unchanged pin extraPatch without writing renderer timestamps into SDK facts', async () => {
    const s = setup(); await s.update({ extraPatch: { pinned: true, pinned_at: 1700000000000, sort_order: null }, updatedAt: 1700000000000 });
    expect(s.conversations.setConversationPinned.mock.calls[0][1]).toEqual({ ...ref, pinned: true });
    expect(s.conversations.renameConversation).not.toHaveBeenCalled();
    await s.update({ extraPatch: { pinned: false, pinned_at: null, sort_order: null } });
    expect(s.conversations.setConversationPinned.mock.calls[1][1]).toEqual({ ...ref, pinned: false });
  });
  it('unarchives through the explicit owner operation including the original null-clear request', async () => {
    const s = setup(); await s.update({ extraPatch: { archived: null } }); await s.update({ extraPatch: { archived: false } });
    expect(s.conversations.unarchiveConversation).toHaveBeenCalledTimes(2); expect(s.conversations.archiveConversation).not.toHaveBeenCalled();
  });
  it('cancels only exact owner execution IDs before archiving and never guesses the latest Turn', async () => {
    const s = setup(), execution = { ...ref, executionId: 'opaque-owner-execution', revision: '11', ownerConversationId: 'child', turnId: 'actual-turn', cancel: { supported: true } };
    s.conversations.listActiveExecutions.mockResolvedValue(snapshot({ complete: true, executions: [execution] }));
    await s.api.invoke('agent_runtime_archive_conversation', { params: { conversationId: ref.conversationId } });
    expect(s.conversations.cancelExecution.mock.calls[0][1]).toEqual({ ...ref, executionId: execution.executionId, expectedVersion: '11' });
    expect(s.conversations.cancelExecution.mock.invocationCallOrder[0]).toBeLessThan(s.conversations.archiveConversation.mock.invocationCallOrder[0]);
    expect(s.conversations.archiveConversation).toHaveBeenCalledOnce();
  });
  it('does not archive on incomplete ownership or advertise pre-dispatch safety after a prior cancel', async () => {
    const s = setup(); s.conversations.listActiveExecutions.mockResolvedValue(snapshot({ complete: false, executions: [] }));
    await expect(s.update({ extraPatch: { archived: true } })).rejects.toMatchObject({ code: 'SYNC_NOT_READY' }); expect(s.conversations.archiveConversation).not.toHaveBeenCalled();
    s.conversations.listActiveExecutions.mockResolvedValue(snapshot({ complete: true, executions: [1, 2].map(id => ({ ...ref, executionId: `execution-${id}`, revision: '11', cancel: { supported: true } })) }));
    s.conversations.cancelExecution.mockResolvedValueOnce({ state: 'requested' }).mockRejectedValueOnce(Object.assign(new Error('conflict'), { code: 'CONFLICT', outcome: 'not_started' }));
    await expect(s.update({ extraPatch: { archived: true } })).rejects.toMatchObject({ code: 'OUTCOME_UNKNOWN', outcome: 'unknown' });
    expect(s.conversations.archiveConversation).not.toHaveBeenCalled(); expect(s.indexChanged).not.toHaveBeenCalled();
  });
  it('maps a new UI draft identity to SDK idempotency and reads the actual member identity from its receipt', async () => {
    const s = setup(); const result = await s.update({ groupMember: { action: 'add', memberId: 'cm_draft', agentId: 'selected-agent', identityName: 'Reviewer', model: 'selected-model', agentCard: { description: 'Review only' } } });
    expect(s.conversations.addMember.mock.calls[0][1]).toEqual({ ...ref, agentId: 'selected-agent', displayName: 'Reviewer', modelId: 'selected-model', responsibility: { mode: 'override', text: 'Review only' } });
    expect(s.conversations.addMember.mock.calls[0][2]).toEqual({ mutationId: 'shell-member-add:cm_draft' });
    expect(result).toMatchObject({ conversationId: ref.conversationId, memberId: 'sdk-owner-member' });
  });
  it('refreshes the exact member write version and preserves explicit empty resets', async () => {
    const s = setup(); await s.update({ groupMember: { memberId: 'actual-member', identityName: '', model: '', agentCard: { description: '' } } });
    expect(s.conversations.getMemberSnapshot.mock.calls[0][1]).toEqual({ ...ref, consistency: 'refresh' });
    expect(s.conversations.updateMember.mock.calls[0][1]).toEqual({ ...ref, memberId: 'actual-member', expectedVersion: 'owner-version', displayName: '', modelId: '', responsibility: { mode: 'inherit' } });
    await s.update({ groupMember: { action: 'remove', memberId: 'actual-member' } });
    expect(s.conversations.removeMember.mock.calls[0][1]).toEqual({ ...ref, memberId: 'actual-member', expectedVersion: 'owner-version' });
  });
  it('prevents stale/absent/forbidden member mutations before dispatch', async () => {
    const s = setup(); await expect(s.update({ groupMember: { action: 'remove', memberId: 'foreign-member' } })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    s.conversations.getMemberSnapshot.mockResolvedValue(snapshot({ complete: true, members: [{ memberId: 'actual-member', status: 'active', writeVersion: 'owner-version', capabilities: { remove: { supported: false } } }] }));
    await expect(s.update({ groupMember: { action: 'remove', memberId: 'actual-member' } })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    s.conversations.getMemberSnapshot.mockResolvedValue(snapshot({ complete: false, members: [] }));
    await expect(s.update({ groupMember: { action: 'remove', memberId: 'actual-member' } })).rejects.toMatchObject({ code: 'SYNC_NOT_READY' });
    expect(s.conversations.removeMember).not.toHaveBeenCalled();
  });
  it.each([
    { title: 'Auto', titleSource: 'auto' }, { status: 'finished' }, { agentId: 'other' }, { extraPatch: { workspace: '/foreign' } },
    { title: 'Cannot atomically combine', extraPatch: { pinned: true } }, { updatedAt: 1700000000000 },
  ])('refuses unsupported or nonatomic mutation %# without partial writes', async params => {
    const s = setup(); await expect(s.update(params)).rejects.toMatchObject({ code: 'UNSUPPORTED', outcome: 'not_started' });
    expect(s.conversations.syncConversation).not.toHaveBeenCalled(); expect(s.conversations.renameConversation).not.toHaveBeenCalled(); expect(s.indexChanged).not.toHaveBeenCalled();
  });
  it('maps the four original lifecycle/context commands onto exact public SDK owners', async()=>{
    const s=setup(), params={conversationId:ref.conversationId};
    expect(await s.api.invoke('agent_runtime_delete_conversation',{params})).toMatchObject({conversationId:ref.conversationId});
    expect(await s.api.invoke('agent_runtime_fork_conversation',{params:{...params,turnId:'actual-closed-turn',targetConversationId:'requested-target'}})).toMatchObject({conversationId:'requested-target',created:true});
    expect(await s.api.invoke('agent_runtime_promote_conversation_to_group',{params})).toMatchObject({conversationId:'owner-promoted-group'});
    expect(await s.api.invoke('agent_runtime_build_conversation_context',{params:{...params,sourceMode:'text',targetMode:'voice',trigger:'session_switch'}})).toMatchObject({conversationId:ref.conversationId,data:{schema_version:1}});
    expect(s.conversations.forkConversation).toHaveBeenCalledWith(expect.anything(),{...ref,turnId:'actual-closed-turn',targetConversationId:'requested-target'},{mutationId:'shell-fork:requested-target'});
  });
  it('never confirms an unproven delete or a derived target with a mismatching source',async()=>{
    const s=setup();s.conversations.deleteConversation.mockResolvedValue({...ref,deleted:false});
    await expect(s.api.invoke('agent_runtime_delete_conversation',{params:{conversationId:ref.conversationId}})).rejects.toMatchObject({code:'PROTOCOL_ERROR',outcome:'unknown'});
    s.conversations.promoteConversationToGroup.mockResolvedValue({...ref,conversationId:'foreign',targetConversationId:'target',created:true});
    await expect(s.api.invoke('agent_runtime_promote_conversation_to_group',{params:{conversationId:ref.conversationId}})).rejects.toMatchObject({code:'PROTOCOL_ERROR'});
    expect(s.indexChanged).not.toHaveBeenCalled();
  });
  it('rejects receipt identity mismatch or revoked writes and never invalidates the wrong owner', async () => {
    const s = setup(); s.conversations.renameConversation.mockResolvedValue({ ...ref, conversationId: 'foreign' });
    await expect(s.update({ title: 'Title' })).rejects.toMatchObject({ code: 'PROTOCOL_ERROR', outcome: 'unknown' }); expect(s.indexChanged).not.toHaveBeenCalled();
    const late = setup(); late.conversations.renameConversation.mockImplementation(async () => { late.revoke(); return ref; });
    await expect(late.update({ title: 'Title' })).rejects.toMatchObject({ code: 'UNAUTHENTICATED', outcome: 'unknown' }); expect(late.indexChanged).not.toHaveBeenCalled();
    expect(await late.api.invoke('unrelated-command')).toBe(UNHANDLED);
  });
});
