/**
 * Inbound registry rules: per-sender keying, bounded local dedup, credit
 * accounting and cancellation signalling. No business code runs here.
 */

import { describe, expect, it } from 'vitest';
import { InboundRegistry, type InboundDecision, type InboundDeliveryInput, type InboundRecord } from './inbound';
import type { DeliveryFrame } from './protocol';
import type { ResponseFrame } from './protocol';

let clock = 1000;

// The registry reports an overwhelmed queue as `overloaded`, which by design has
// no record. Tests that assert on record fields narrow it explicitly so a
// regression to 'overloaded' fails loudly instead of being read as undefined.
function recordOf(decision: InboundDecision): InboundRecord {
  if (decision.kind === 'overloaded') {
    throw new Error('expected a record-bearing decision, got overloaded');
  }
  if (decision.record === null) {
    throw new Error('expected a record-bearing decision, got a null record');
  }
  return decision.record;
}
const monotonicNow = (): number => clock;

function deliveryFrame(overrides: Partial<DeliveryFrame> = {}): DeliveryFrame {
  return {
    version: 1,
    type: 'delivery',
    requestId: 'req-1',
    senderUserId: 'human-1',
    targetUserId: 'agi-1',
    groupId: 'rlg_x',
    deliveryId: 'd-1',
    acceptedAt: 1_790_000_000_000,
    deadlineAt: 1_790_000_030_000,
    mode: 'sync',
    timeoutMs: 30000,
    timeoutPolicy: 'continue',
    persist: false,
    allowHistoryPull: false,
    issuedAt: 1_790_000_000_000,
    dedupEpoch: 'epoch-1',
    data: null,
    ...overrides,
  };
}

function input(
  overrides: Partial<InboundDeliveryInput> & { senderUserId?: string } = {},
  frameOverrides: Partial<DeliveryFrame> = {},
): InboundDeliveryInput {
  const frame = deliveryFrame(frameOverrides);
  // senderUserId is the wire name on the delivery frame; the registry keys on
  // requesterUserId. Accepting the wire name keeps the test readable.
  const { senderUserId, ...rest } = overrides;
  return {
    deliveryId: frame.deliveryId,
    requestId: frame.requestId,
    requesterUserId: senderUserId ?? frame.senderUserId,
    groupId: frame.groupId,
    mode: frame.mode,
    timeoutPolicy: frame.timeoutPolicy ?? null,
    deadlineAt: frame.deadlineAt ?? null,
    persist: frame.persist ?? false,
    allowHistoryPull: frame.allowHistoryPull ?? false,
    payloadHash: `hash:${frame.requestId}:${frame.senderUserId}:${JSON.stringify(frame.data)}`,
    acceptedAt: frame.acceptedAt,
    receivedAtMono: clock,
    sourceFrame: frame,
    ...rest,
  };
}

function response(deliveryId: string, data: unknown = 'ok'): ResponseFrame {
  return {
    version: 1,
    type: 'response',
    requestId: 'req-1',
    deliveryId,
    groupId: 'rlg_x',
    senderUserId: 'agi-1',
    status: 'completed',
    persisted: false,
    data: data as ResponseFrame['data'],
  };
}

function makeRegistry(options: { concurrency?: number; capacity?: number; dedupMax?: number; dedupTtlMs?: number } = {}) {
  return new InboundRegistry({
    concurrency: options.concurrency ?? 8,
    capacity: options.capacity ?? 64,
    dedupMax: options.dedupMax ?? 1024,
    dedupTtlMs: options.dedupTtlMs ?? 86_400_000,
    monotonicNow,
  });
}

describe('InboundRegistry', () => {
  it('starts the first delivery and queues the rest above the concurrency bound', () => {
    clock = 1000;
    const registry = makeRegistry({ concurrency: 1, capacity: 4 });
    const first = registry.begin(input({ deliveryId: 'd-1' }));
    expect(first.kind).toBe('start');
    if (first.kind !== 'start') throw new Error('unreachable');
    expect(registry.runningCount).toBe(1);
    expect(registry.begin(input({ deliveryId: 'd-2', requestId: 'req-2' })).kind).toBe('queued');
    expect(registry.begin(input({ deliveryId: 'd-3', requestId: 'req-3' })).kind).toBe('queued');
    expect(registry.queuedCount).toBe(2);
    const next = registry.complete(recordOf(first), response('d-1'));
    expect(next).not.toBeNull();
    expect(registry.runningCount).toBe(1);
    expect(registry.queuedCount).toBe(1);
    registry.complete(next as NonNullable<typeof next>, response('d-2'));
    expect(registry.queuedCount).toBe(0);
  });

  it('refuses new handlers when the inbound capacity is exhausted', () => {
    const registry = makeRegistry({ concurrency: 1, capacity: 1 });
    expect(registry.begin(input({ deliveryId: 'd-1' })).kind).toBe('start');
    expect(registry.begin(input({ deliveryId: 'd-2', requestId: 'req-2' })).kind).toBe('overloaded');
  });

  it('refuses new handlers when the bounded dedup cache is full instead of evicting live entries', () => {
    const registry = makeRegistry({ concurrency: 1, dedupMax: 2 });
    const first = registry.begin(input({ deliveryId: 'd-1' }));
    registry.complete(recordOf(first), response('d-1'));
    const second = registry.begin(input({ deliveryId: 'd-2', requestId: 'req-2' }));
    registry.complete(recordOf(second), response('d-2'));
    expect(registry.begin(input({ deliveryId: 'd-3', requestId: 'req-3' })).kind).toBe('overloaded');
    // Pruning after the dedup window frees the cache again.
    clock += 86_400_001;
    registry.prune();
    expect(registry.begin(input({ deliveryId: 'd-4', requestId: 'req-4' })).kind).toBe('start');
  });

  it('never re-enters a running handler for a duplicate delivery', () => {
    const registry = makeRegistry();
    const first = registry.begin(input({ deliveryId: 'd-1' }));
    expect(first.kind).toBe('start');
    const duplicate = registry.begin(input({ deliveryId: 'd-1' }));
    expect(duplicate.kind).toBe('duplicate-running');
    expect(registry.runningCount).toBe(1);
  });

  it('replays the stored response for a completed duplicate, including under a new deliveryId', () => {
    const registry = makeRegistry();
    const first = registry.begin(input({ deliveryId: 'd-1' }));
    registry.complete(recordOf(first), response('d-1', { kept: true }));
    const sameDelivery = registry.begin(input({ deliveryId: 'd-1' }));
    expect(sameDelivery.kind).toBe('duplicate-completed');
    expect(recordOf(sameDelivery).response?.data).toStrictEqual({ kept: true });
    // A redelivery of the same content under a new deliveryId is the same work.
    const otherSession = registry.begin(input({ deliveryId: 'd-9' }));
    expect(otherSession.kind).toBe('duplicate-completed');
    expect(recordOf(otherSession).deliveryId).toBe('d-1');
    expect(recordOf(otherSession).aliases.has('d-9')).toBe(true);
    expect(registry.runningCount).toBe(0);
  });

  it('reports a conflict when the same delivery carries different immutable content', () => {
    const registry = makeRegistry();
    registry.begin(input({ deliveryId: 'd-1', payloadHash: 'hash:content-one' }));
    const conflict = registry.begin(input({ deliveryId: 'd-1', payloadHash: 'hash:content-two' }));
    expect(conflict.kind).toBe('conflict');
    // A different sender using the same requestId is an independent request, never a conflict.
    const crossSender = registry.begin(input({
      deliveryId: 'd-2', senderUserId: 'human-2', payloadHash: 'hash:content-two',
    }));
    expect(crossSender.kind).toBe('start');
    // A redelivery under a new deliveryId with different content is a conflict too.
    const crossDelivery = registry.begin(input({ deliveryId: 'd-3', payloadHash: 'hash:content-three' }));
    expect(crossDelivery.kind).toBe('conflict');
  });

  it('keeps the same requestId from two different senders independent', () => {
    const registry = makeRegistry();
    const fromHuman = registry.begin(input({ deliveryId: 'd-1', senderUserId: 'human-1', requestId: 'shared-1' }));
    const fromDesktop = registry.begin(input({ deliveryId: 'd-2', senderUserId: 'agi-1', requestId: 'shared-1' }));
    expect(fromHuman.kind).toBe('start');
    expect(fromDesktop.kind).toBe('start');
    expect(registry.runningCount).toBe(2);
  });

  it('releases the local slot exactly once per record', () => {
    const registry = makeRegistry();
    const first = registry.begin(input({ deliveryId: 'd-1' }));
    expect(registry.releaseSlot(recordOf(first))).toBe(true);
    expect(registry.releaseSlot(recordOf(first))).toBe(false);
    expect(recordOf(first).slotReleased).toBe(true);
  });

  it('aborts the running handler signal on a cancel intent and ignores unknown deliveries', () => {
    const registry = makeRegistry();
    const first = registry.begin(input({ deliveryId: 'd-1' }));
    expect(recordOf(first).controller?.signal.aborted).toBe(false);
    expect(registry.requestCancel('d-1')?.cancelRequested).toBe(true);
    expect(recordOf(first).controller?.signal.aborted).toBe(true);
    expect(recordOf(first).cancelRequested).toBe(true);
    expect(registry.requestCancel('d-unknown')).toBeNull();
  });

  it('keeps the dedup window tied to the record lifetime', () => {
    clock = 5000;
    const registry = makeRegistry({ dedupTtlMs: 10 });
    const first = registry.begin(input({ deliveryId: 'd-1' }));
    registry.complete(recordOf(first), response('d-1'));
    clock += 9;
    registry.prune();
    expect(registry.begin(input({ deliveryId: 'd-1' })).kind).toBe('duplicate-completed');
    clock += 2;
    registry.prune();
    // The window has passed: the same deliveryId is a fresh delivery again.
    expect(registry.begin(input({ deliveryId: 'd-1' })).kind).toBe('start');
  });
});


describe('接收端两阶段额度回收', () => {
  it('业务结束只腾出执行槽，总在途到确认结束才归还且不可双重归还', () => {
    const registry=makeRegistry({concurrency:1,capacity:2});
    const first=recordOf(registry.begin(input({deliveryId:'release-1',requestId:'release-1'})));
    const second=recordOf(registry.begin(input({deliveryId:'release-2',requestId:'release-2'})));
    expect(registry.finishHandler(first)).toBe(second);
    expect(registry.finishHandler(first)).toBeNull();
    expect(registry.runningCount).toBe(1);expect(registry.activeCount).toBe(2);
    expect(registry.begin(input({deliveryId:'release-3',requestId:'release-3'})).kind).toBe('overloaded');
    registry.complete(first,null);registry.complete(first,null);
    expect(registry.runningCount).toBe(1);expect(registry.activeCount).toBe(1);
    registry.finishHandler(second);registry.complete(second,null);
    expect(registry.activeCount).toBe(0);expect(registry.runningCount).toBe(0);
  });
});
