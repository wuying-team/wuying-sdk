import test from 'node:test';
import assert from 'node:assert/strict';
import { AttachmentDraft } from './attachments.mjs';
const file = (name = 'file.txt') => Object.assign(new Blob(['abc']), { name });
test('only ready IDs are submitted, and the accepted batch is removed without losing later selections', async () => {
  let count = 0;
  const manager = { stageAttachment: async (_ctx, req) => ({ attachmentId: String(++count), name: req.name }) };
  const draft = new AttachmentDraft(manager, {}, { runtimeId: 'r', conversationId: 'c' });
  await draft.add([file()]); const submitted = draft.readyIds;
  await draft.add([file('later.txt')]); draft.accepted(submitted);
  assert.deepEqual(draft.readyIds, ['2']);
});
test('an unknown upload outcome blocks submission and is not retried or discarded', async () => {
  let calls = 0;
  const draft = new AttachmentDraft({ stageAttachment: async () => { calls++; throw { code: 'OUTCOME_UNKNOWN', outcome: 'unknown' }; }, discardAttachment: async () => assert.fail('discard unknown') }, {}, { runtimeId: 'r', conversationId: 'c' });
  await draft.add([file()]); await draft.remove(draft.entries[0].key);
  assert.equal(draft.pending, true); assert.deepEqual(draft.readyIds, []); assert.equal(calls, 1);
});
test('switching conversation prevents a late upload from modifying the new view', async () => {
  let finish; let notifications = 0;
  const draft = new AttachmentDraft({ stageAttachment: () => new Promise(resolve => { finish = resolve; }) }, {}, { runtimeId: 'r', conversationId: 'c' }, () => notifications++);
  const work = draft.add([file()]); draft.close(); finish({ attachmentId: 'a' }); await work;
  assert.deepEqual(draft.entries, []); assert.equal(notifications, 1);
});
test('removal waits for authoritative draft discard; a failure preserves the ready reference', async () => {
  const calls = [];
  const manager = { stageAttachment: async () => ({ attachmentId: 'a' }), discardAttachment: async (_ctx, req) => { calls.push(req); throw { code: 'CONFLICT' }; } };
  const draft = new AttachmentDraft(manager, {}, { runtimeId: 'r', conversationId: 'c' }); await draft.add([file()]); await draft.remove(draft.entries[0].key);
  assert.deepEqual(calls, [{ runtimeId: 'r', conversationId: 'c', attachmentId: 'a' }]); assert.deepEqual(draft.readyIds, ['a']);
});
test('oversized and empty files never reach the SDK', async () => {
  const draft = new AttachmentDraft({ stageAttachment: async () => assert.fail('invalid upload') }, {}, { runtimeId: 'r', conversationId: 'c' });
  await draft.add([Object.assign(new Blob(), { name: 'empty' })]); assert.equal(draft.entries[0].state, 'failed');
});
