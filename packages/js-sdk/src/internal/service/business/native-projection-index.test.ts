import { describe, expect, it } from 'vitest';
import { NativeProjection, nativeEntityKey } from './native-projection';
import type { ReplicaRow } from './ports';
import { testScope } from './test-fixture';

// 这些用例验证业务结果，不能依赖临时 Map 的名字或实现方式。
function store(type: string, root: string, payload: Record<string, unknown>, version = '1'): ReplicaRow {
  const wire = { ID: version, Source: 'store', DataType: type, EntityKey: String(payload.id ?? payload.msg_id ?? payload.member_id ?? payload.turn_id ?? payload.conversation_id), RootConversationID: root, Payload: JSON.stringify({ op: 'upsert', ...payload }) };
  return { table: 'native_outbox', key: nativeEntityKey(wire), version, data: wire };
}
function conversation(root: string): ReplicaRow {
  return store('conversation', root, { conversation_id: root, conversation_role: 'group', name: root, deleted_at: '0', group_config_revision: '1' });
}
function member(root: string, name: string): ReplicaRow {
  return store('conversation_member', root, { conversation_id: root, root_conversation_id: root, member_id: 'same-member', agent_identity_id: 'agent-' + name, identity_name: name, role: 'participant', removed_at: '0', status: 'active' });
}
function message(root: string, child: string, turn: string, id: string, start: string, end: string, summary: string, position = '1'): ReplicaRow {
  return store('conversation_message', root, { conversation_id: root, id, member_id: 'same-member', turn_id: turn, source_conversation_id: child, start_item_id: start, end_item_id: end, message_sequence: position, revision: '1', created_at: '1', deleted_at: '0', execution_status: 'completed', summary_output_json: { text: summary } });
}
function item(root: string, child: string, turn: string, id: string, position: string, kind: string, text: string): ReplicaRow {
  return store('turn_item', root, { conversation_id: child, root_conversation_id: root, turn_id: turn, msg_id: id, position, kind, status: 'completed', data_json: JSON.stringify({ text }), updated_at: '1' });
}
function hub(root: string, child: string, turn: string, seq: string, frameType: string, body: Record<string, unknown>): ReplicaRow {
  const wire = { ID: seq, Source: 'hub', DataType: 'hub_frame', EntityKey: seq, RootConversationID: root, Payload: JSON.stringify({ conversation_id: child, presentation_conversation_id: root, run_id: turn, message_id: 'answer', sequence: seq, timestamp: seq, visibility: 'public', frame_type: frameType, body: { type: frameType, messageId: 'answer', ...body } }) };
  return { table: 'native_outbox', key: nativeEntityKey(wire), version: seq, data: wire };
}
const decode = (rows: ReplicaRow[]) => new NativeProjection().decode(rows, testScope);

// 两个根会话可以携带相同的业务消息ID、成员ID和turn ID，不能取全局第一条。
describe('NativeProjection 精确关联索引的业务边界', () => {
  it('retains removed member identity as read-only history without reviving its actions', () => {
    for (const payload of [
      {op:'delete',member_id:'removed',conversation_id:'root',root_conversation_id:'root',agent_identity_id:'agent',identity_name:'Former',role:'participant',status:'removed',removed_at:'2',deleted_at:'2'},
      {op:'delete',member_id:'removed',conversation_id:'root'},
      {op:'upsert',member_id:'removed',conversation_id:'root',status:'removed'},
    ]) {
      const row=store('conversation_member','root',payload,'2');
      const view=decode([conversation('root'),row]);
      expect(view.members).toHaveLength(1);
      expect(view.members[0]).toMatchObject({memberId:'removed',status:'removed'});
      for(const capability of Object.values(view.members[0].capabilities!)) expect(capability).toMatchObject({supported:false,reasonCode:'MEMBER_REMOVED'});
      expect(view.members.filter(m=>m.status!=='removed')).toEqual([]);
    }
  });

  it('hides removed members under a deleted root and never fabricates a missing member ID', () => {
    const tombstone=store('conversation_member','root',{op:'delete',conversation_id:'root',member_id:'removed'},'2');
    expect(decode([store('conversation','root',{op:'delete',conversation_id:'root'},'3'),tombstone]).members).toEqual([]);
    expect(decode([conversation('root'),store('conversation_member','root',{op:'delete',conversation_id:'root'},'2')]).members).toEqual([]);
  });

  it('keeps the same message/member/turn IDs isolated between root conversations', () => {
    const rows = ['left', 'right'].flatMap((side) => {
      const root = 'root-' + side, child = 'child-' + side;
      return [conversation(root), member(root, side), store('turn', root, { conversation_id: root, turn_id: 'same-turn', status: 'completed' }), message(root, child, 'same-turn', 'same-message', child + ':answer', child + ':answer', side + ' summary'), item(root, child, 'same-turn', child + ':answer', '1', 'assistant_message', side + ' answer')];
    });
    const view = decode(rows);
    for (const side of ['left', 'right']) {
      const root = 'root-' + side;
      expect(view.messages.find(row => row.conversationId === root)).toMatchObject({ messageId: 'same-message', sender: { displayName: side, actor: { agentId: 'agent-' + side } }, blocks: [{ kind: 'text', text: side + ' summary' }] });
      expect(view.items.filter(row => row.conversationId === root)).toMatchObject([{ itemId: 'child-' + side + ':answer', blocks: [{ kind: 'text', text: side + ' answer' }] }]);
      const presentation = view.presentations.find(row => row.message.conversationId === root);
      expect(presentation?.answer.blocks).toEqual([{ kind: 'text', text: side + ' answer' }]);
      expect(presentation?.answer.itemIds).toEqual(['child-' + side + ':answer']);
      expect(view.turns.find(row => row.conversationId === root)?.messageIds).toEqual(['same-message']);
    }
  });

  it('does not mix identically named item spans from different turns in one child conversation', () => {
    const rows = [conversation('root'), member('root', 'receiver')];
    for (const turn of ['one', 'two']) rows.push(message('root', 'child', turn, 'bubble-' + turn, 'same-start', 'same-end', turn + ' summary'), item('root', 'child', turn, 'same-start', '1', 'reasoning', turn + ' reasoning'), item('root', 'child', turn, 'same-end', '2', 'assistant_message', turn + ' answer'));
    const view = decode(rows);
    for (const turn of ['one', 'two']) {
      const presentation = view.presentations.find(row => row.message.messageId === 'bubble-' + turn)!;
      expect(presentation.answer.blocks).toEqual([{ kind: 'text', text: turn + ' answer' }]);
      expect(presentation.process.items).toMatchObject([{ itemId: 'same-start', turnId: turn, kind: 'reasoning', payload: { kind: 'reasoning', text: turn + ' reasoning' } }]);
      expect(view.items.filter(row => row.messageId === 'bubble-' + turn)).toMatchObject([{ turnId: turn, blocks: [{ kind: 'text', text: turn + ' answer' }] }]);
    }
  });

  it('keeps each bubble bounded by its referenced span and preserves reasoning/tool presentation', () => {
    const rows = [conversation('root'), member('root', 'receiver'), message('root', 'child', 'turn', 'bubble', 'reason', 'answer', 'summary'), item('root', 'child', 'turn', 'before', '0', 'assistant_message', 'before span'), item('root', 'child', 'turn', 'reason', '1', 'reasoning', 'reasoning inside span'), item('root', 'child', 'turn', 'tool', '2', 'tool_call', 'tool inside span'), item('root', 'child', 'turn', 'answer', '3', 'assistant_message', 'canonical answer'), item('root', 'child', 'turn', 'after', '4', 'assistant_message', 'after span')];
    const before = JSON.stringify(rows);
    const view = decode(rows);
    expect(view.items).toMatchObject([{ itemId: 'answer', blocks: [{ kind: 'text', text: 'canonical answer' }] }]);
    const presentation = view.presentations[0];
    expect(presentation.answer).toMatchObject({ state: 'final', itemIds: ['answer'], blocks: [{ kind: 'text', text: 'canonical answer' }] });
    expect(presentation.process.items.map(row => [row.itemId, row.kind])).toEqual([['reason', 'reasoning'], ['tool', 'tool']]);
    expect(JSON.stringify(presentation)).not.toContain('before span');
    expect(JSON.stringify(presentation)).not.toContain('after span');
    expect(JSON.stringify(rows)).toBe(before);
  });

  it('does not revive a deleted Store message through matching Hub start/content/end replay', () => {
    const tombstone = store('conversation_message', 'root', { op: 'delete', conversation_id: 'root', id: 'deleted-bubble', source_conversation_id: 'child', turn_id: 'turn', start_item_id: 'child:msg_answer', end_item_id: 'child:msg_answer' }, '9');
    const frames = [hub('root', 'child', 'turn', '1', 'TEXT_MESSAGE_START', { role: 'assistant' }), hub('root', 'child', 'turn', '2', 'TEXT_MESSAGE_CONTENT', { delta: 'must remain hidden' }), hub('root', 'child', 'turn', '3', 'TEXT_MESSAGE_END', {})];
    for (const rows of [[conversation('root'), tombstone, ...frames], [...frames].reverse().concat(tombstone, conversation('root'))]) {
      expect(decode(rows).messages).toEqual([]);
      expect(decode(rows).items).toEqual([]);
    }
  });

  it('keeps a conversation tombstone authoritative over Store and Hub dependent rows', () => {
    const rows = [store('conversation', 'root', { op: 'delete', conversation_id: 'root' }, '9'), member('root', 'receiver'), message('root', 'child', 'turn', 'bubble', 'answer', 'answer', 'must remain hidden'), item('root', 'child', 'turn', 'answer', '1', 'assistant_message', 'must remain hidden'), hub('root', 'child', 'turn', '1', 'TEXT_MESSAGE_START', { role: 'assistant' }), hub('root', 'child', 'turn', '2', 'TEXT_MESSAGE_CONTENT', { delta: 'must remain hidden' })];
    const view = decode(rows);
    expect(view.conversations).toEqual([]);
    expect(view.messages).toEqual([]);
    expect(view.items).toEqual([]);
    expect(view.presentations).toEqual([]);
    expect(view.activities).toEqual([]);
  });

  it('resolves references independently of Store row arrival order and orders Hub packets by sequence', () => {
    const rows = [conversation('root'), member('root', 'receiver'), message('root', 'child', 'turn', 'bubble', 'reason', 'answer', 'stored summary'), item('root', 'child', 'turn', 'reason', '1', 'reasoning', 'ordered reasoning'), item('root', 'child', 'turn', 'answer', '2', 'assistant_message', 'ordered answer')];
    for (const ordered of [rows, [...rows].reverse(), [rows[4], rows[1], rows[3], rows[0], rows[2]]]) {
      const view = decode(ordered);
      expect(view.messages).toMatchObject([{ messageId: 'bubble', sender: { displayName: 'receiver' }, blocks: [{ kind: 'text', text: 'stored summary' }] }]);
      expect(view.presentations[0].answer.blocks).toEqual([{ kind: 'text', text: 'ordered answer' }]);
      expect(view.presentations[0].process.items).toMatchObject([{ itemId: 'reason', payload: { text: 'ordered reasoning' } }]);
    }
    const frames = [hub('live-root', 'live-child', 'run', '1', 'TEXT_MESSAGE_START', { role: 'assistant' }), hub('live-root', 'live-child', 'run', '2', 'TEXT_MESSAGE_CONTENT', { delta: 'first' }), hub('live-root', 'live-child', 'run', '3', 'TEXT_MESSAGE_CONTENT', { delta: ' second' }), hub('live-root', 'live-child', 'run', '4', 'TEXT_MESSAGE_END', {})];
    for (const ordered of [frames, [...frames].reverse(), [frames[2], frames[0], frames[3], frames[1]]]) {
      expect(decode(ordered).messages).toMatchObject([{ messageId: 'live:live-child:run:answer', conversationId: 'live-root', state: 'completed', blocks: [{ kind: 'text', text: 'first second' }] }]);
    }
  });
});
