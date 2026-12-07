import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConfigSave } from './config-save.mjs';
const snapshot = value => ({ desired: { modelId: value } });
test('acknowledgement does not treat stale replica as confirmed', () => {
  const s = new ConfigSave(); s.begin('modelId', 'efficient'); s.acknowledge();
  assert.equal(s.snapshot(snapshot('old')), false); assert.ok(s.pending);
  assert.equal(s.snapshot(snapshot('efficient')), true); assert.equal(s.pending, undefined);
  assert.match(s.status, /已同步确认/);
});
test('snapshot before acknowledgement is retained and not an external conflict', () => {
  const s = new ConfigSave(); s.begin('modelId', 'efficient');
  assert.equal(s.snapshot(snapshot('efficient')), false);
  assert.equal(s.acknowledge(), true);
});
test('latest mismatched snapshot cannot confirm an earlier transient match', () => {
  const s = new ConfigSave(); s.begin('modelId', 'efficient');
  s.snapshot(snapshot('efficient')); s.snapshot(snapshot('other'));
  assert.equal(s.acknowledge(), false); assert.ok(s.pending);
});
test('timeout retains target without resend and a late match recovers', () => {
  const s = new ConfigSave(); s.begin('modelId', 'efficient'); s.acknowledge(); s.expire();
  assert.match(s.status, /同步尚未确认/); assert.ok(s.pending);
  assert.equal(s.snapshot(snapshot('efficient')), true);
});
test('confirmed failure permits editing; unknown outcome remains scoped and blocked', () => {
  const s = new ConfigSave(); s.begin('modelId', 'efficient');
  s.fail({ outcome: 'confirmed' }, 'rejected'); assert.equal(s.pending, undefined);
  s.begin('modelId', 'efficient'); s.fail({ outcome: 'unknown' }, 'timeout');
  assert.ok(s.pending); assert.equal(s.snapshot(snapshot('efficient')), false);
});
