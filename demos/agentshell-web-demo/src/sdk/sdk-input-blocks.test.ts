import { describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import type { Message, Page, Snapshot } from '@aliyun/wuying-sdk';
import { NativeProjection, nativeEntityKey } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/service/business/native-projection';
import { FixtureIntegration, testScope } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/service/business/test-fixture';
import { Service } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/service/business/service';
import { ConversationManager } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/manager/conversation-manager';
import type { ReplicaRow } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/service/business/ports';

function store(type: string, root: string, payload: Record<string, unknown>, version = '1'): ReplicaRow {
  const wire = { ID: version, Source: 'store', DataType: type, EntityKey: String(payload.id ?? payload.msg_id ?? payload.conversation_id),
    RootConversationID: root, Payload: JSON.stringify({op: 'upsert', ...payload}) };
  return {table: 'native_outbox', key: nativeEntityKey(wire), version, data: wire};
}
const ownerParts = [{type: 'text', text: 'before'}, {type: 'attachment', attachmentId: 'opaque-owner-file', name: 'notes.txt', mime: 'text/plain', kind: 'text', size: 3},
  {type: 'text', text: 'after'}, {type: 'attachment', attachmentId: 'opaque-owner-image', name: 'image.png', mime: 'image/png', kind: 'image', size: '7'}];
const publicParts = [{kind: 'text', text: 'before'}, {kind: 'attachment', attachmentId: 'opaque-owner-file', name: 'notes.txt', mime: 'text/plain', attachmentKind: 'text', size: '3'},
  {kind: 'text', text: 'after'}, {kind: 'attachment', attachmentId: 'opaque-owner-image', name: 'image.png', mime: 'image/png', attachmentKind: 'image', size: '7'}];
const rootRow = () => store('conversation', 'root', {conversation_id: 'root', conversation_role: 'primary', name: 'Root', deleted_at: '0'});
const messageRow = (extra: Record<string, unknown> = {}) => store('conversation_message', 'root', {conversation_id: 'root', id: 'user-bubble', member_id: '__user__', turn_id: 'turn', source_conversation_id: 'child',
  start_item_id: 'canonical-input', end_item_id: 'canonical-input', message_sequence: '1', revision: '11', created_at: '100', deleted_at: '0', execution_status: 'completed',
  summary_output_json: {text: 'owner summary only'}, ...extra});
const itemRow = (extra: Record<string, unknown> = {}, body: unknown = {inputParts: ownerParts, text: 'flattened owner text', content: [{type: 'local_path', path: '/private/execution-path'}]}) => store('turn_item', 'root',
  {conversation_id: 'child', root_conversation_id: 'root', turn_id: 'turn', msg_id: 'canonical-input', position: '2', kind: 'user_message', status: 'completed', data_json: JSON.stringify(body), updated_at: '101', ...extra}, '12');
const decode = (rows: ReplicaRow[]) => new NativeProjection().decode(rows, testScope);

describe('public canonical user input projection', () => {
  it('retains the delivered control input identity only from its exact completed Store user span',()=>{
    const body={inputParts:[{type:'text',text:'Additional direction'}],messageId:'original-queue-id'};
    const read=(item=itemRow({},body),message=messageRow())=>decode([rootRow(),message,item]).messages[0];
    expect(read().controlInputMessageId).toBe('original-queue-id');
    expect(read(itemRow({status:'streaming'},body)).controlInputMessageId).toBeUndefined();
    expect(read(itemRow({conversation_id:'foreign'},body)).controlInputMessageId).toBeUndefined();
    expect(read(itemRow({}, {...body,contentRedacted:true})).controlInputMessageId).toBeUndefined();
    expect(read(itemRow({}, {...body,messageId:{id:'untrusted'}})).controlInputMessageId).toBeUndefined();
    const hub=itemRow({},body);hub.data.Source='hub';expect(read(hub).controlInputMessageId).toBeUndefined();
    expect(read(itemRow({},body),messageRow({end_item_id:'missing'})).controlInputMessageId).toBeUndefined();
  });
  it('keeps canonical text/file/image order and owner metadata without replacing summary blocks or exposing execution paths', () => {
    const rows = [rootRow(), messageRow(), itemRow()], original = JSON.stringify(rows);
    for (const ordered of [rows, [...rows].reverse()]) {
      const message = decode(ordered).messages[0];
      expect(message.inputBlocks).toEqual(publicParts);
      expect(message.blocks).toEqual([{kind: 'text', text: 'owner summary only'}]);
      expect(message.revision).toBe('11');
      expect(JSON.stringify(message.inputBlocks)).not.toContain('/private');
    }
    expect(JSON.stringify(rows)).toBe(original);
  });
  it('does not join foreign roots, turns, sources, missing endpoints or out-of-span input', () => {
    for (const foreign of [itemRow({root_conversation_id: 'other-root'}), itemRow({turn_id: 'other-turn'}), itemRow({conversation_id: 'other-child'}), itemRow({msg_id: 'outside-span'})]) {
      expect(decode([rootRow(), messageRow(), foreign]).messages[0].inputBlocks).toBeUndefined();
    }
    expect(decode([rootRow(), messageRow({end_item_id: 'missing'}), itemRow()]).messages[0].inputBlocks).toBeUndefined();
    expect(decode([rootRow(), messageRow(), itemRow({root_conversation_id: 'foreign-root'}), itemRow()]).messages[0].inputBlocks).toEqual(publicParts);
    const hub = itemRow(); hub.data.Source = 'hub';
    expect(decode([rootRow(), messageRow(), hub]).messages[0].inputBlocks).toBeUndefined();
  });
  it('never exposes redacted, non-user, tombstoned or resolved-path-only input as canonical attachment metadata', () => {
    expect(decode([rootRow(), messageRow({member_id: 'assistant-member'}), itemRow()]).messages[0].inputBlocks).toBeUndefined();
    expect(decode([rootRow(), messageRow({summary_output_json: {contentRedacted: true}}), itemRow()]).messages[0].inputBlocks).toBeUndefined();
    for (const body of [{contentRedacted: true, inputParts: ownerParts}, {text: 'legacy', parts: [{type: 'local_path', path: '/private'}]}, {inputParts: [{type: 'local_path', attachmentId: 'opaque-owner-file', path: '/private'}]}]) {
      expect(decode([rootRow(), messageRow(), itemRow({}, body)]).messages[0].inputBlocks).toBeUndefined();
    }
    expect(decode([rootRow(), messageRow({deleted_at: '9'}), itemRow()]).messages).toEqual([]);
  });
  it('sorts multiple canonical user items within their own span and retains empty canonical input as an owner fact', () => {
    const start = itemRow({msg_id: 'first', position: '1'}, {inputParts: [{type: 'text', text: 'one'}]});
    const end = itemRow({msg_id: 'last', position: '3'}, {inputParts: [{type: 'text', text: 'three'}]});
    const middle = itemRow({msg_id: 'middle', position: '2'}, {inputParts: [{type: 'text', text: 'two'}]});
    expect(decode([rootRow(), messageRow({start_item_id: 'first', end_item_id: 'last'}), end, middle, start]).messages[0].inputBlocks)
      .toEqual([{kind: 'text', text: 'one'}, {kind: 'text', text: 'two'}, {kind: 'text', text: 'three'}]);
    expect(decode([rootRow(), messageRow(), itemRow({}, {inputParts: []})]).messages[0].inputBlocks).toEqual([]);
  });
  it('publishes late canonical Item completion through the real public observer without manufacturing a Message revision', async () => {
    const integration = new FixtureIntegration(); integration.recipe = new NativeProjection();
    const service = new Service(integration, new IDBFactory(), crypto.randomUUID()), manager = new ConversationManager(service);
    const snapshots: Snapshot<Page<Message>>[] = [], errors: unknown[] = [];
    let sub: {unsubscribe(): void} | undefined;
    try {
      await manager.listMessages({}, {runtimeId: 'runtime', conversationId: 'root'});
      await integration.sink!.store({scope: testScope, streamId: 'canonical', checkpoint: '1', predecessor: null,
        phase: {kind: 'incremental'}, changes: [rootRow(), messageRow()].map(row => ({op: 'upsert', row}))});
      sub = await manager.observeMessages({}, {runtimeId: 'runtime', conversationId: 'root'}, {onSnapshot: value => snapshots.push(value), onError: error => errors.push(error)});
      expect(snapshots.at(-1)?.data.items[0]).toMatchObject({revision: '11'});
      expect(snapshots.at(-1)?.data.items[0].inputBlocks).toBeUndefined();
      expect(snapshots.at(-1)?.projection.coverage).toBe('partial');
      await integration.sink!.store({scope: testScope, streamId: 'canonical', checkpoint: '2', predecessor: '1',
        phase: {kind: 'incremental'}, changes: [{op: 'upsert', row: itemRow()}]});
      integration.sink!.status(testScope, {phase: 'ready', coverage: 'complete'});
      await vi.waitFor(() => expect(snapshots.at(-1)?.data.items[0].inputBlocks).toEqual(publicParts));
      expect(snapshots.at(-1)?.projection).toMatchObject({phase: 'ready', coverage: 'complete'});
      expect(snapshots.every(value => value.data.items[0]?.revision === '11')).toBe(true);
      expect(snapshots.at(-1)?.data.items[0].blocks).toEqual([{kind: 'text', text: 'owner summary only'}]);
      expect(errors).toEqual([]);
    } finally {sub?.unsubscribe(); await service.close();}
  });
});
