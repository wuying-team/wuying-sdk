import { describe, expect, it } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { NativeProjection, nativeEntityKey } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/service/business/native-projection';
import { nativeInteractions, nativeInteractionDecisionEvents, interactionCommand } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/service/business/native-interactions';
import { Service } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/service/business/service';
import { ConversationManager } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/manager/conversation-manager';
import { FixtureIntegration, testScope } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/service/business/test-fixture';
import type { ReplicaRow } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/service/business/ports';

function hub(id: number, name: string, value: Record<string, unknown>, change: Record<string, unknown> = {}): ReplicaRow {
  const wire = { ID: id, Source: 'hub', DataType: 'hub_frame', EntityKey: String(id), RootConversationID: 'root',
    Payload: JSON.stringify({ conversation_id: 'child', presentation_conversation_id: 'root', run_id: 'turn', agent_id: 'agent',
      visibility: 'public', sequence: id, timestamp: 1700000000000 + id,
      frame_type: 'CUSTOM', body: { type: 'CUSTOM', name, value }, ...change }) };
  return { table: 'native_outbox', key: nativeEntityKey(wire), version: String(id), data: wire };
}
const permission = (change: Record<string, unknown> = {}): ReplicaRow => {
  const wire = { ID: 20, Source: 'store', DataType: 'permission', EntityKey: 'perm-request', RootConversationID: 'root',
    Payload: JSON.stringify({ op: 'upsert', permission_id: 'perm-request', conversation_id: 'child', root_conversation_id: 'root', turn_id: 'turn',
      agent_id: 'agent', kind: 'permission', lifecycle_status: 'resolved', action: 'denied', delivery_status: 'delivered',
      selected_option_id: 'reject-tool', resolved_at: 1700000000020, is_auto: 0, ...change }) };
  return { table: 'native_outbox', key: nativeEntityKey(wire), version: '20', data: wire };
};
const asked = () => hub(1, 'agent-gateway.interaction.requested.v1', { id: 'perm-request', kind: 'permission',
  options: [{ id: 'approve-tool', kind: 'allow_once', label: 'Approve once' }, { id: 'reject-tool', kind: 'reject_once', label: 'Deny' }] });
const decision = (change: Record<string, unknown> = {}) => hub(30, 'agent-gateway.approval.auto-denied.v1', {
  conversationId: 'child', permissionId: 'perm-request', toolCallId: 'tool', reason: 'owner-policy', riskLevel: 'high',
  command: 'offline fixture command', detail: 'owner reason', privateGrant: 'must not cross the public boundary', ...change,
});

describe('public SDK interaction metadata extension', () => {
  it('retains bounded approval display details on the authorized SDK interaction itself', () => {
    const frame = hub(1, 'agent-gateway.interaction.requested.v1', { id: 'perm-request', kind: 'permission', title: 'exec_command',
      command: 'Write-Output FIXTURE', options: [{ id: 'approve-tool', kind: 'allow_once' }],
      metadata: { privateGrant: 'discard-me', request: { privateGrant: 'discard-me', intent: { toolName: 'exec_command',
        arguments: { cmd: 'Write-Output FIXTURE' }, accesses: [{ cwd: 'C:/fixture' }] }, evaluation: { risk: 'high' } } },
      context: { extra: { privateGrant: 'discard-me', approvalSessionScope: { zh: '同一命令' } } } });
    const item = nativeInteractions([frame, permission({ lifecycle_status: 'pending', action: '' })], testScope)[0].interaction;
    expect(item.displayDetails).toMatchObject({ id: 'perm-request', conversationId: 'child', turnId: 'turn', interactionType: 'approval', command: 'Write-Output FIXTURE',
      approvalRequest: { intent: { arguments: { cmd: 'Write-Output FIXTURE' } }, evaluation: { risk: 'high' } }, context: { extra: { approvalSessionScope: { zh: '同一命令' } } } });
    expect(JSON.stringify(item.displayDetails)).not.toContain('discard-me');
    const forged = hub(2, 'agent-gateway.interaction.requested.v1', { id: 'forged', kind: 'permission', conversationId: 'foreign', command: 'FORGED' });
    expect(nativeInteractions([forged], testScope)).toEqual([]);
  });
  it('dispatches elapsed-deadline pending questions to Gateway while retaining version, terminal and approval fences', () => {
    const frame = hub(1, 'agent-gateway.interaction.requested.v1', { id: 'question', kind: 'question', expiresAtMs: 1,
      questions: [{ id: 'q', question: 'Fixture?', allowCustom: false, options: [{ id: 'a', value: 'A' }] }] });
    const stored = permission({ permission_id: 'question', kind: 'question', lifecycle_status: 'pending', action: '', selected_option_id: undefined, resolved_at: undefined });
    const rows = [frame, stored];
    const item = nativeInteractions(rows, testScope)[0].interaction;
    const params = { conversationId: 'root', interactionId: 'question', expectedVersion: item.writeVersion,
      answer: { answers: [{ questionId: 'q', optionIds: ['a'] }] } };
    expect(item.expiresAt).toBe('1');
    expect(interactionCommand(rows, testScope, 'interaction.question', params)).toEqual({ method: 'gateway.respondInteraction',
      params: { conversationId: 'child', turnId: 'turn', agentId: 'agent', questionId: 'question', answers: ['A'], rejected: false } });
    expect(() => interactionCommand(rows, testScope, 'interaction.question', { ...params, expectedVersion: 'stale' })).toThrow();
    for (const lifecycle_status of ['resolved', 'expired', 'resolving', 'unknown']) {
      const terminal = permission({ permission_id: 'question', kind: 'question', lifecycle_status, action: '' });
      expect(() => interactionCommand([frame, terminal], testScope, 'interaction.question', params)).toThrow();
    }
    const expiredApproval = hub(1, 'agent-gateway.interaction.requested.v1', { id: 'perm-request', kind: 'permission', expiresAtMs: 1,
      options: [{ id: 'approve-tool', kind: 'allow_once' }] });
    const approvalRows = [expiredApproval, permission({ lifecycle_status: 'pending', action: '' })];
    const approval = nativeInteractions(approvalRows, testScope)[0].interaction;
    expect(() => interactionCommand(approvalRows, testScope, 'interaction.permission', { conversationId: 'root', interactionId: 'perm-request', expectedVersion: approval.writeVersion, optionId: 'approve-tool' })).toThrow();
  });
  it('retains actual terminal selection/time/automation and does not let progress replace Store facts', () => {
    const progress = hub(31, 'agent-gateway.interaction.resolved.v1', { id: 'perm-request', kind: 'permission', status: 'resolving',
      selectedOptionId: 'approve-tool', resolvedAt: 1700000000031, isAuto: true });
    expect(nativeInteractions([asked(), permission(), progress], testScope)[0].interaction.resolution).toEqual({
      selectedOptionId: 'reject-tool', resolvedAt: '1700000000020', isAuto: false,
    });
    const missing = permission({ selected_option_id: undefined, resolved_at: undefined, is_auto: undefined });
    expect(nativeInteractions([asked(), missing], testScope)[0].interaction.resolution).toBeUndefined();
  });
  it('keeps actual auto-decision notices without requiring a pending interaction', () => {
    const view = new NativeProjection().decode([decision()], testScope);
    expect(view.interactions).toEqual([]);
    expect(view.interactionDecisionEvents).toMatchObject([{ runtimeId: 'runtime', conversationId: 'root', ownerConversationId: 'child',
      turnId: 'turn', agentId: 'agent', name: 'agent-gateway.approval.auto-denied.v1', sequence: '30', timestamp: '1700000000030',
      value: { permissionId: 'perm-request', toolCallId: 'tool', reason: 'owner-policy' } }]);
    expect(view.interactionDecisionEvents[0].value).not.toHaveProperty('privateGrant');
  });
  it('does not fabricate notice source from an auto outcome or from private/unbound frames', () => {
    const rows = [permission({ action: 'auto_denied', selected_option_id: 'deny', is_auto: 1 }),
      hub(2, 'agent-gateway.approval.auto-denied.v1', { permissionId: 'perm-request' }, { visibility: 'private' }),
      hub(3, 'agent-gateway.approval.auto-denied.v1', { permissionId: 'perm-request' }, { run_id: '' }),
      hub(4, 'agent-gateway.approval.auto-denied.v1', { permissionId: 'perm-request', conversationId: 'foreign-owner' }),
      hub(5, 'agent-gateway.approval.auto-denied.v1', { permissionId: 'perm-request', turnId: 'foreign-turn' }),
      hub(6, 'agent-gateway.approval.auto-denied.v1', { reason: 'missing source identity' }),
    ];
    expect(nativeInteractionDecisionEvents(rows, testScope)).toEqual([]);
  });
  it('keeps root/owner source fences, tombstones and per-source event deduplication', () => {
    const one = decision(), duplicate = structuredClone(one);
    expect(nativeInteractionDecisionEvents([one, duplicate], testScope)).toHaveLength(1);
    const tombstone = permission();
    Object.assign(tombstone.data, { DataType: 'conversation', Payload: JSON.stringify({ op: 'delete', conversation_id: 'child' }) });
    expect(nativeInteractionDecisionEvents([one, tombstone], testScope)).toEqual([]);
    const foreignRoot = structuredClone(one); foreignRoot.data.RootConversationID = 'another-root';
    expect(nativeInteractionDecisionEvents([foreignRoot], testScope)).toEqual([]);
  });
  it('fails closed when a verified notice exceeds its payload budget', () => {
    expect(() => nativeInteractionDecisionEvents([decision({ detail: 'x'.repeat(33000) })], testScope)).toThrow(/budget/);
    expect(() => nativeInteractionDecisionEvents([decision({ approvalArguments: { secretTree: Array.from({ length: 9000 }, () => 'x') } })], testScope)).toThrow(/budget/);
  });
  it('makes public list and observe use the existing authorized replica without dispatching a command', async () => {
    const integration = new FixtureIntegration(); integration.recipe = new NativeProjection();
    const service = new Service(integration, new IDBFactory(), crypto.randomUUID()), manager = new ConversationManager(service);
    const ref = { runtimeId: 'runtime', conversationId: 'root' };
    try {
      await manager.listInteractionDecisionEvents({}, ref);
      const row = decision();
      await integration.sink!.store({ scope: testScope, streamId: 'fixture', checkpoint: '1', predecessor: null, phase: { kind: 'incremental' },
        changes: [{ op: 'upsert', row }] });
      integration.sink!.status(testScope, { phase: 'ready', coverage: 'complete' });
      const snapshot = await manager.listInteractionDecisionEvents({}, ref);
      expect(snapshot.data).toHaveLength(1); expect(snapshot.projection).toMatchObject({ phase: 'ready', coverage: 'complete' });
      expect((await manager.listInteractionDecisionEvents({}, { ...ref, conversationId: 'unrelated' })).data).toEqual([]);
      let count = 0;
      const subscription = await manager.observeInteractionDecisionEvents({}, ref, { onSnapshot: value => { count = value.data.length; }, onError: error => { throw error; } });
      expect(count).toBe(1); subscription.unsubscribe();
      await expect(manager.listInteractionDecisionEvents({}, { runtimeId: 'foreign-runtime', conversationId: 'root' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    } finally { await service.close(); }
  });
});
