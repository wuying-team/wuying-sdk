import { expect, it } from 'vitest';
import { nativeInteractions, interactionCommand } from './native-interactions';
import { testScope } from './test-fixture';
import type { ReplicaRow } from './ports';

function rows(question: object, recovered = false): ReplicaRow[] {
  const props = { questions: [{ id: 'q', question: 'Choose', options: [{ id: 'a', value: 'wire-a', label: 'A' }], ...question }] };
  const stored = { conversation_id: 'child', root_conversation_id: 'root', turn_id: 'turn', permission_id: 'request', kind: 'question', agent_id: 'agent', lifecycle_status: 'pending' };
  return [
    { table: 'native_outbox', key: 'store', version: '1', data: { Source: 'store', DataType: 'permission', RootConversationID: 'root', Payload: JSON.stringify(stored) } },
    recovered ? { table: 'interaction_details', key: 'detail', version: '2', data: { rootConversationId: 'root', ownerConversationId: 'child', turnId: 'turn', agentId: 'agent', requestId: 'request', kind: 'question', props } }
      : { table: 'native_outbox', key: 'hub', version: '2', data: { Source: 'hub', DataType: 'hub_frame', RootConversationID: 'root', Payload: JSON.stringify({ visibility: 'public', sequence: 1, conversation_id: 'child', presentation_conversation_id: 'root', run_id: 'turn', agent_id: 'agent', frame_type: 'CUSTOM', body: { type: 'CUSTOM', name: 'interaction.requested', value: { ...props, requestId: 'request', kind: 'question' } } }) } },
  ];
}
it.each([false, true])('preserves display metadata from authorized Hub/recovered detail (%s), without changing wire answers', recovered => {
  const input = rows({ secret: true, placeholder: ' Enter value ', options: [{ id: 'a', value: 'wire-a', label: 'A', detail: '<b>Plain description</b>' }] }, recovered);
  const item = nativeInteractions(input, testScope)[0].interaction;
  expect(item).toMatchObject({ kind: 'question', questions: [{ isSecret: true, placeholder: 'Enter value', options: [{ description: '<b>Plain description</b>' }], maxSelections: 1, allowTextWithSelection: false }] });
  expect(interactionCommand(input, testScope, 'interaction.question', { conversationId: 'root', interactionId: item.interactionId, expectedVersion: item.writeVersion, answer: { answers: [{ questionId: 'q', optionIds: ['a'] }] } }).params).toEqual({ agentId: 'agent', conversationId: 'child', turnId: 'turn', questionId: 'request', answers: ['wire-a'], rejected: false });
});
it('keeps old shapes compatible and fences changes to secret/display metadata', () => {
  const old = nativeInteractions(rows({}), testScope)[0].interaction;
  expect(old).toMatchObject({ questions: [{ questionId: 'q', options: [{ optionId: 'a', label: 'A' }] }] });
  for (const patch of [{ isSecret: true }, { placeholder: 'New prompt' }, { options: [{ id: 'a', value: 'wire-a', label: 'A', description: 'Detail' }] }]) {
    const input = rows(patch);
    expect(nativeInteractions(input, testScope)[0].interaction.writeVersion).not.toBe(old.writeVersion);
    expect(() => interactionCommand(input, testScope, 'interaction.question', { conversationId: 'root', interactionId: old.interactionId, expectedVersion: old.writeVersion, answer: { skip: true } })).toThrow();
  }
  expect(JSON.stringify(nativeInteractions(rows({ isSecret: 'true', placeholder: 123 }), testScope))).not.toContain('isSecret');
});
