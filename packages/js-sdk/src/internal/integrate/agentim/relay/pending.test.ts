/**
 * Outbound pending registry: single-settle semantics, bounded late-response
 * memory and retry envelope shape.
 */

import { describe, expect, it } from 'vitest';
import { PendingOutboundRegistry, type PendingOutboundRecord } from './pending';
import type { RequestFrame } from './protocol';

function record(requestId: string, extra: Partial<PendingOutboundRecord> = {}): PendingOutboundRecord {
  const frame: RequestFrame = {
    version: 1,
    type: 'request',
    requestId,
    targetUserId: 'agi-1',
    mode: 'sync',
    issuedAt: 1_790_000_000_000,
    dedupEpoch: 'epoch-1',
    timeoutMs: 30000,
    timeoutPolicy: 'cancel',
    persist: false,
    allowHistoryPull: false,
    data: null,
  };
  return {
    requestId,
    frame,
    retryEnvelope: {
      requestId,
      issuedAt: frame.issuedAt,
      dedupEpoch: frame.dedupEpoch,
      targetUserId: frame.targetUserId,
      mode: 'sync',
      timeoutMs: 30000,
      timeoutPolicy: 'cancel',
      persist: false,
      allowHistoryPull: false,
      data: null,
    },
    mode: 'sync',
    timeoutMs: 30000,
    timeoutPolicy: 'cancel',
    sentAtMono: 10,
    acceptance: 'unknown',
    cancelState: 'none',
    cancelAckState: null,
    groupId: null,
    deliveryId: null,
    dedupExpiresAt: null,
    deadlineMono: null,
    settled: false,
    settleReason: null,
    resolve: null,
    reject: null,
    ...extra,
  };
}

describe('PendingOutboundRegistry', () => {
  it('keeps one winner when several frames try to settle the same request', () => {
    const registry = new PendingOutboundRegistry();
    registry.add(record('req-1'));
    expect(registry.size).toBe(1);
    expect(registry.settle('req-1', 'response')).toBe(true);
    expect(registry.settle('req-1', 'ack')).toBe(false);
    expect(registry.settle('req-1', 'late-response')).toBe(false);
    expect(registry.size).toBe(0);
    expect(registry.settledSize).toBe(1);
    expect(registry.get('req-1')).toBeUndefined();
    expect(registry.find('req-1')?.settleReason).toBe('response');
  });

  it('rejects a duplicate requestId from the same client', () => {
    const registry = new PendingOutboundRegistry();
    registry.add(record('req-1'));
    expect(() => registry.add(record('req-1'))).toThrowError(/already used/);
  });

  it('bounds the late-response memory and drops the oldest settled records first', () => {
    const registry = new PendingOutboundRegistry(2);
    for (const id of ['a', 'b', 'c']) {
      registry.add(record(id));
      registry.settle(id, 'response');
    }
    expect(registry.settledSize).toBe(2);
    expect(registry.find('a')).toBeUndefined();
    expect(registry.find('b')).toBeDefined();
    expect(registry.find('c')).toBeDefined();
  });

  it('discards a record that never reached the wire', () => {
    const registry = new PendingOutboundRegistry();
    registry.add(record('req-x'));
    registry.discard('req-x');
    expect(registry.get('req-x')).toBeUndefined();
    expect(registry.settledSize).toBe(0);
    // The id can be reused after a local failure that never sent anything.
    registry.add(record('req-x'));
    expect(registry.size).toBe(1);
  });

  it('returns all active records on clear (close path)', () => {
    const registry = new PendingOutboundRegistry();
    registry.add(record('req-1'));
    registry.add(record('req-2'));
    const cleared = registry.clear();
    expect(cleared.map((entry) => entry.requestId).sort()).toEqual(['req-1', 'req-2']);
    expect(registry.size).toBe(0);
  });

  it('never carries a token in the retry envelope', () => {
    const registry = new PendingOutboundRegistry();
    const entry = record('req-secret');
    registry.add(entry);
    const serialized = JSON.stringify(entry.retryEnvelope);
    expect(serialized).not.toContain('token');
    expect(serialized).toContain('req-secret');
    expect(serialized).toContain('epoch-1');
  });
  it('按两份 UTF-8 正文计费，ACK 保留回包预算，结算历史不持有正文', () => {
    const registry = new PendingOutboundRegistry();
    const entry = record('utf8');
    entry.frame.data = '中😀'; entry.retryEnvelope.data = '中😀';
    registry.add(entry, 1);
    expect(registry.budgetSnapshot()).toMatchObject({ pendingSyncAdmission: 1, replyWaiters: 1, retainedReplyBytes: 1042 });
    registry.acknowledge('utf8');
    expect(registry.budgetSnapshot()).toMatchObject({ pendingSyncAdmission: 0, replyWaiters: 1, retainedReplyBytes: 1042 });
    registry.settle('utf8', 'error');
    expect(entry.retryEnvelope.data).toBe('中😀');
    expect(registry.find('utf8')?.retryEnvelope.data).toBeNull();
    expect(registry.budgetSnapshot()).toMatchObject({ replyWaiters: 0, retainedReplyBytes: 0, targets: 0 });
  });

  it.each(['中😀', '\ud800', '\n"\\'])('按实际 JSON 转义后的 UTF-8 字节计量 %j', data => {
    const registry = new PendingOutboundRegistry(); const entry = record('encoded-size');
    entry.frame.data = data; entry.retryEnvelope.data = data;
    registry.add(entry, 1);
    expect(registry.budgetSnapshot().retainedReplyBytes).toBe(new TextEncoder().encode(JSON.stringify(data)).byteLength * 2 + 1024);
    registry.clear();
    expect(registry.budgetSnapshot().retainedReplyBytes).toBe(0);
  });

});
