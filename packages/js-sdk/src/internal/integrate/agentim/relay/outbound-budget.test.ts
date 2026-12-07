import { describe, expect, it } from 'vitest';
import type { RelayMode } from './types';
import { OutboundBudget, OUTBOUND_BUDGET_LIMITS as limits } from './outbound-budget';

const empty = { pendingSyncAdmission: 0, pendingAsyncAdmission: 0, replyWaiters: 0, retainedReplyBytes: 0, targets: 0 };

describe('发送窗口与回包预算', () => {
  it('同步和异步各有 64 个未确认名额，ACK 只释放原发送窗口', () => {
    const budget = new OutboundBudget();
    const sync = Array.from({ length: 64 }, () => ({}));
    const async = Array.from({ length: 64 }, () => ({}));
    for (const key of sync) budget.reserve(key, 'sync', 'target', 1, 1024);
    for (const key of async) budget.reserve(key, 'async', 'target', 1, 1024);
    expect(() => budget.reserve({}, 'sync', 'target', 1, 1024)).toThrowError(/unacknowledged/);
    expect(() => budget.reserve({}, 'async', 'target', 1, 1024)).toThrowError(/unacknowledged/);
    budget.releaseAdmission(sync[0]);
    budget.releaseAdmission(sync[0]);
    expect(budget.snapshot()).toMatchObject({ pendingSyncAdmission: 63, pendingAsyncAdmission: 64, replyWaiters: 128 });
    const next = {};
    budget.reserve(next, 'sync', 'target', 1, 1024);
    for (const key of [...sync, ...async, next]) { budget.release(key); budget.release(key); }
    expect(budget.snapshot()).toEqual(empty);
  });

  it('旧连接断开不释放业务等待预算，旧结果也不能归还新连接名额', () => {
    const budget = new OutboundBudget();
    const old = {}, next = {};
    budget.reserve(old, 'sync', 'target', 1, 2048);
    budget.disconnect(1);
    expect(budget.snapshot()).toMatchObject({ pendingSyncAdmission: 0, replyWaiters: 1, retainedReplyBytes: 2048 });
    budget.reserve(next, 'sync', 'target', 3, 1024);
    budget.disconnect(1);
    budget.release(old);
    expect(budget.snapshot()).toMatchObject({ pendingSyncAdmission: 1, replyWaiters: 1, retainedReplyBytes: 1024 });
    budget.release(next);
    expect(budget.snapshot()).toEqual(empty);
  });

  it('每目标 1024 个等待不阻挡其他目标，客户端总等待最多 4096 个', () => {
    const budget = new OutboundBudget();
    const keys: object[] = [];
    for (let target = 0; target < 4; target += 1) {
      for (let i = 0; i < 1024; i += 1) {
        const key = {}; keys.push(key);
        budget.reserve(key, 'sync', `target-${target}`, 1, 1024);
        budget.releaseAdmission(key);
      }
      expect(() => budget.reserve({}, 'sync', `target-${target}`, 1, 1024)).toThrowError(/target reply waiter/);
    }
    const before = budget.snapshot();
    expect(() => budget.reserve({}, 'sync', 'new-target', 1, 1024)).toThrowError(/client reply waiter/);
    expect(budget.snapshot()).toEqual(before);
    for (const key of keys) budget.release(key);
    expect(budget.snapshot()).toEqual(empty);
  });

  it('严格执行目标 32MiB 与总量 64MiB，失败预留无副作用', () => {
    const budget = new OutboundBudget();
    const first = {}, second = {};
    budget.reserve(first, 'sync', 'a', 1, limits.bytesPerTarget);
    budget.releaseAdmission(first);
    const before = budget.snapshot();
    expect(() => budget.reserve({}, 'sync', 'a', 1, 1)).toThrowError(/target reply memory/);
    expect(budget.snapshot()).toEqual(before);
    budget.reserve(second, 'async', 'b', 1, limits.bytesPerTarget);
    const full = budget.snapshot();
    expect(full.retainedReplyBytes).toBe(limits.bytesPerClient);
    expect(() => budget.reserve({}, 'sync', 'c', 1, 1)).toThrowError(/client reply memory/);
    expect(budget.snapshot()).toEqual(full);
    budget.release(first); budget.release(second);
    expect(budget.snapshot()).toEqual(empty);
  });
  it('运行时非法模式不能覆盖连接代次字段或改变已有预算', () => {
    const budget = new OutboundBudget(); const key = {};
    budget.reserve(key, 'sync', 'target', 1, 1024);
    const before = budget.snapshot();
    for (const mode of ['closed', '__proto__', 'unknown']) {
      expect(() => budget.reserve({}, mode as RelayMode, 'target', 1, 1024)).toThrowError(/invalid outbound mode/);
      expect(budget.snapshot()).toEqual(before);
    }
    budget.release(key); expect(budget.snapshot()).toEqual(empty);
  });

});
