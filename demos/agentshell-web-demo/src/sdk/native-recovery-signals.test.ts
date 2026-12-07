import {afterEach, describe, expect, it, vi} from 'vitest';
import {NativeRecoverySignals} from './native-recovery-signals';
const ref = {runtimeId: 'runtime', conversationId: 'conversation'};
afterEach(() => vi.useRealTimers());
function setup() {
  vi.useFakeTimers(); vi.setSystemTime(100_000);
  const readback = vi.fn(), assertEpoch = vi.fn();
  const api = new NativeRecoverySignals({readback, assertEpoch});
  return {api, readback, assertEpoch};
}
describe('read recovery signals over the original Host readback contract', () => {
  it('signals a rendering gap without claiming Agent failure, terminal state or retrying a write', () => {
    const s = setup(); s.api.report(3, ref, 'turn', 'observer', {code: 'SYNC_NOT_READY', message: 'private source text', token: 'never exposed'});
    expect(s.readback).toHaveBeenCalledExactlyOnceWith(ref.conversationId);
    expect(s.api.inspect(3)).toEqual([{...ref, turnId: 'turn', source: 'observer', errorCode: 'SYNC_NOT_READY', readbacks: 1, ageMs: 0}]);
    expect(JSON.stringify(s.api.inspect(3))).not.toContain('private');
  });
  it('bounds read-rebase storms per document and per exact Turn', () => {
    const s = setup();
    for (let i=0; i<10; i++) s.api.report(3, ref, 'turn', 'observer', {code: 'TIMEOUT'});
    expect(s.readback).toHaveBeenCalledTimes(1);
    for (let i=0; i<5; i++) {vi.advanceTimersByTime(1000); s.api.report(3, ref, 'turn', 'observer', {code: 'TIMEOUT'});}
    expect(s.readback).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(60_000); s.api.report(3, ref, 'turn', 'observer', {code: 'TIMEOUT'});
    expect(s.readback).toHaveBeenCalledTimes(4);
  });
  it('never requests recovery across revoke, cancellation, reset or invalid owner identities', () => {
    const s = setup();
    for (const code of ['UNAUTHENTICATED', 'FORBIDDEN', 'CLIENT_CLOSED', 'CANCELLED']) s.api.report(3, ref, 'turn', 'observer', {code});
    const controller = new AbortController(); controller.abort(); s.api.report(3, ref, 'turn', 'observer', {code: 'TIMEOUT'}, controller.signal);
    s.api.report(3, {...ref, conversationId: 'x'.repeat(257)}, 'turn', 'observer', {code: 'TIMEOUT'});
    expect(s.readback).not.toHaveBeenCalled();
    s.assertEpoch.mockImplementation(() => {throw new Error('Revoked epoch');});
    expect(() => s.api.report(2, ref, 'turn', 'observer', {code: 'TIMEOUT'})).toThrow();
    expect(s.readback).not.toHaveBeenCalled(); s.api.reset(); expect(s.api.inspect(3)).toEqual([]);
  });
  it('queues two different Conversation readbacks instead of losing the second failure to document throttling', () => {
    const s = setup();
    s.api.report(3, ref, 'turn', 'stream', {code: 'TIMEOUT'});
    s.api.report(3, {...ref, conversationId: 'other'}, 'other-turn', 'stream', {code: 'TIMEOUT'});
    expect(s.readback.mock.calls).toEqual([[ref.conversationId]]);
    vi.advanceTimersByTime(1000);
    expect(s.readback.mock.calls).toEqual([[ref.conversationId], ['other']]);
    expect(s.api.inspect(3).map(row => row.readbacks)).toEqual([1,1]);
  });
  it('cancels queued readbacks on explicit revoke, abort, changed epoch or reset', () => {
    for (const condition of ['FORBIDDEN','UNAUTHENTICATED','CLIENT_CLOSED','CANCELLED','abort','epoch','reset']) {
      const s = setup(), controller = new AbortController();
      s.api.report(3, ref, 'first', 'stream', {code: 'TIMEOUT'});
      s.api.report(3, {...ref, conversationId: 'queued'}, 'second', 'stream', {code: 'TIMEOUT'}, controller.signal);
      if(condition==='abort') controller.abort();
      else if(condition==='epoch') s.assertEpoch.mockImplementation(() => {throw new Error('Retired epoch');});
      else if(condition==='reset') s.api.reset();
      else s.api.report(3, {...ref, conversationId: 'queued'}, 'second', 'observer', {code: condition});
      vi.advanceTimersByTime(2000);
      expect(s.readback.mock.calls).toEqual([[ref.conversationId]]);
      s.api.reset();
    }
  });
  it('caps metadata and expires old diagnostics without caching any message bodies', () => {
    const s = setup();
    for (let i=0; i<40; i++) s.api.report(3, {...ref, conversationId: 'c'+i}, 'turn', 'stream', {code: 'foreign text'});
    expect(s.api.inspect(3)).toHaveLength(32); expect(s.api.inspect(3)[0].errorCode).toBe('UNKNOWN');
    vi.advanceTimersByTime(300_000); expect(s.api.inspect(3)).toEqual([]);
    s.api.report(3, ref, 'turn', 'observer', {code: 'TIMEOUT'}); expect(s.api.inspect(4)).toEqual([]);
  });
});
