import { describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { NativeProjection, nativeEntityKey } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/service/business/native-projection';
import { NativeProjection as OriginalProjection } from '../../.cache/sdk/wuying-sdk-nodejs/src/internal/service/business/native-projection';
import { messagePresentation } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/service/business/message-presentation';
import { Service } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/service/business/service';
import { FixtureIntegration, testScope } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/service/business/test-fixture';
import { ConversationManager } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/manager/conversation-manager';
import type { ReplicaRow } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/service/business/ports';
import { nativeMessageSummary, nativeMessageSummaryArtifacts } from './native-message-summary';

const file = { path: 'Welcome.java', preview_path: 'C:\\owner\\project\\Welcome.java', summary: 'Owner file', artifact_id: 'owner-artifact', source_conversation_id: 'child', privateGrant: 'discard' };
function row(type: string, payload: Record<string, unknown>, version = '1'): ReplicaRow {
  const wire = { ID: version, Source: 'store', DataType: type, EntityKey: String(payload.id ?? payload.msg_id ?? payload.conversation_id), RootConversationID: 'root', Payload: JSON.stringify({ op: 'upsert', ...payload }) };
  return { table: 'native_outbox', key: nativeEntityKey(wire), version, data: wire };
}
const root = () => row('conversation', { conversation_id: 'root', conversation_role: 'primary', name: 'Fixture', deleted_at: '0' });
const message = (summary: unknown = { text: 'Owner text', artifacts: [file] }, patch: Record<string, unknown> = {}, version = '1') => row('conversation_message', {
  conversation_id: 'root', id: 'owner-message', member_id: 'owner-member', turn_id: 'owner-turn', source_conversation_id: 'child',
  message_sequence: '2', revision: version, created_at: '100', deleted_at: '0', execution_status: 'completed', summary_output_json: summary, ...patch,
}, version);
const decode = (m = message(), rows: ReplicaRow[] = []) => new NativeProjection().decode([root(), m, ...rows], testScope).messages[0];

describe('committed owner summary files through the SDK and unchanged Shell reader', () => {
  it('retains the owner file reference that the pinned SDK discarded, without parsing prose', () => {
    expect(new OriginalProjection().decode([root(), message()], testScope).messages[0]).not.toHaveProperty('committedSummary');
    const value = decode();
    expect(value.blocks).toEqual([{ kind: 'text', text: 'Owner text' }]);
    expect(value.committedSummary).toEqual({ sourceConversationId: 'child', artifacts: [{ path: 'Welcome.java', previewPath: file.preview_path,
      sourceConversationId: 'child', summary: 'Owner file', artifactId: 'owner-artifact' }] });
    expect(JSON.stringify(value.committedSummary)).not.toContain('privateGrant');
    expect(nativeMessageSummary(value)).toMatchObject({ id: 'owner-message', revision: 1, executionStatus: 'completed',
      summaryOutput: { artifacts: [{ path: 'Welcome.java', preview_path: file.preview_path, source_conversation_id: 'child' }] } });
    expect(nativeMessageSummaryArtifacts(value)).toMatchObject([{ kind: 'present_files', conversationId: 'child', content: file.preview_path,
      metadata: { presentation: 'file', previewUnavailable: false } }]);
    expect(decode(message({ text: 'See C:\\owner\\Welcome.java' })).committedSummary).toBeUndefined();
  });
  it('keeps distinct same-name files and original disabled preview behavior for unlocated files', () => {
    const values = nativeMessageSummaryArtifacts(decode(message({ artifacts: [file, { ...file, preview_path: 'C:\\owner\\other\\Welcome.java' }] })));
    expect(values).toHaveLength(2);
    const basenameOnly = nativeMessageSummaryArtifacts(decode(message({ artifacts: [{ path: 'Welcome.java' }] })));
    expect(basenameOnly).toMatchObject([{ conversationId: 'child', content: 'Welcome.java', metadata: { previewUnavailable: true } }]);
  });
  it('does not promote user, system, Hub or tombstoned messages to committed file output', () => {
    for (const member_id of ['__user__', '__system__']) expect(decode(message(undefined, { member_id })).committedSummary).toBeUndefined();
    const hub = message(); hub.data.Source = 'hub'; expect(decode(hub)?.committedSummary).toBeUndefined();
    expect(new NativeProjection().decode([root(), message(undefined, { deleted_at: '9' })], testScope).messages).toEqual([]);
    expect(decode(message(undefined, { source_conversation_id: '' })).committedSummary?.artifacts[0].sourceConversationId).toBe('child');
    expect(decode(message({ artifacts: [{ path: 'file.java' }] }, { source_conversation_id: '' })).committedSummary).toBeUndefined();
    expect(decode(message({artifacts: [{...file, source_conversation_id: 'foreign'}]})).committedSummary).toBeUndefined();
  });
  it.each([null, {}, { artifacts: null }, { artifacts: [null] }, { artifacts: [{ path: 'x', source_conversation_id: 7 }] },
    { artifacts: [{ path: 'x'.repeat(8193) }] }, { artifacts: [{ path: 'x', preview_path: 'bad\npath' }] },
    { artifacts: [{ path: 'x', summary: 'x'.repeat(4097) }] }, { artifacts: Array(21).fill(file) }])
  ('keeps malformed/over-budget summary metadata unavailable, never an authoritative empty list: %j', summary => {
    expect(decode(message(summary)).committedSummary).toBeUndefined();
  });
  it('honors summary redaction and redacted exact Item spans in both public projections', () => {
    expect(decode(message({ text: 'hidden', contentRedacted: true, artifacts: [file] })).committedSummary).toEqual({ artifacts: [], contentRedacted: true });
    expect(nativeMessageSummaryArtifacts(decode(message({ contentRedacted: true, artifacts: [file] })))).toEqual([]);
    const m = decode(), detail = { conversationId: 'child', messageId: m.messageId, turnId: m.turnId,
      items: [{ id: 'redacted-item', conversationId: 'child', turnId: m.turnId, position: '1', kind: 'assistant_message', status: 'completed', visibility: 'customer_visible', data: { contentRedacted: true } }] };
    expect(messagePresentation({ message: m, detail, authoritative: true }).message.committedSummary).toEqual({ artifacts: [], contentRedacted: true });
    const hidden = row('turn_item', { conversation_id: 'child', root_conversation_id: 'root', turn_id: 'owner-turn', msg_id: 'redacted-item', position: '1', kind: 'assistant_message', status: 'completed', data_json: JSON.stringify({ contentRedacted: true }), updated_at: '101' });
    const redacted = decode(message(undefined, { start_item_id: 'redacted-item', end_item_id: 'redacted-item' }), [hidden]);
    expect(redacted.committedSummary).toEqual({ artifacts: [], contentRedacted: true });
    expect(redacted.blocks).toEqual([]);
  });
  it('never restores a redacted committed summary from older full-detail Items during refresh', () => {
    const m = decode(message({contentRedacted: true, artifacts: [file]}));
    const detail = {conversationId: 'child', messageId: m.messageId, turnId: m.turnId,
      items: [{id: 'old-answer', conversationId: 'child', turnId: m.turnId, position: '1', kind: 'assistant_message',
        status: 'completed', visibility: 'customer_visible', data: {text: 'Previously visible answer'}}]};
    const value = messagePresentation({message: m, detail, authoritative: true});
    expect(value.answer).toMatchObject({state: 'none', blocks: [], coverage: {reasonCode: 'CONTENT_REDACTED'}});
    expect(value.process.items).toEqual([]);
    expect(value.message.blocks).toEqual([]);
    expect(nativeMessageSummaryArtifacts(value.message)).toEqual([]);
  });
  it('publishes owner summary updates and explicit removal through the real SDK observer', async () => {
    const integration = new FixtureIntegration(); integration.recipe = new NativeProjection();
    const service = new Service(integration, new IDBFactory(), crypto.randomUUID()), manager = new ConversationManager(service);
    const seen: unknown[] = []; let subscription: { unsubscribe(): void } | undefined;
    try {
      await manager.listMessages({}, { runtimeId: 'runtime', conversationId: 'root' });
      await integration.sink!.store({ scope: testScope, streamId: 'summary', checkpoint: '1', predecessor: null, phase: { kind: 'incremental' },
        changes: [root(), message()].map(row => ({ op: 'upsert', row })) });
      subscription = await manager.observeMessages({}, { runtimeId: 'runtime', conversationId: 'root' }, { onSnapshot: v => seen.push(v.data.items[0]?.committedSummary), onError: e => { throw e; } });
      await vi.waitFor(() => expect(seen.at(-1)).toMatchObject({ artifacts: [{ path: 'Welcome.java' }] }));
      await integration.sink!.store({ scope: testScope, streamId: 'summary', checkpoint: '2', predecessor: '1', phase: { kind: 'incremental' },
        changes: [{ op: 'upsert', row: message({ text: 'Owner text', artifacts: [] }, {}, '2') }] });
      await vi.waitFor(() => expect(seen.at(-1)).toEqual({ sourceConversationId: 'child', artifacts: [] }));
    } finally { subscription?.unsubscribe(); await service.close(); }
  });
});
