import { describe, expect, it } from 'vitest';
import { FakeAgmsgServer } from './testing/fake-agmsg-server';
import { group, GROUP_A, makeHarness } from './testing/test-harness';

// 只验证最终关闭的引用回收，不让周期对账干扰消息处理任务的完成边界。
describe('消息客户端关闭后的引用回收', () => {
  it('保留已关闭Client对象也不再持有1500条临时消息正文', async () => {
    const server = new FakeAgmsgServer({ groups: [group('a')] });
    const { client, errors } = makeHarness(server, undefined, { timing: { reconcileIntervalMs: 0 } });
    try {
      await client.connect();
      for (let i = 0; i < 1500; i++) {
        server.pushDelivery('u1', server.makeTransientDelivery({
          groupId: GROUP_A, messageId: `m-${i}`, senderUserId: 'u2',
          data: { type: 'opaque', text: 'x'.repeat(4096) },
        }));
      }
      const state = client as unknown as {
        inboundTasks: Set<Promise<void>>;
        transientQueue: Map<string, unknown[]>;
        transientSeen: Map<string, unknown>;
        publishByClient: Map<string, unknown>;
        transientDedupOrder: Map<string, unknown>;
      };
      // 假传输逐帧通过微任务投递；先确认全部进入真实处理链，再等待存储事务完成。
      // 这不是吞吐测试，不能要求1500次事务在固定3秒内提交才允许验证关闭清理。
      await new Promise<void>(resolve => queueMicrotask(resolve));
      const pending = [...state.inboundTasks];
      expect(pending).toHaveLength(1500);
      await Promise.all(pending);
      expect(state.inboundTasks.size).toBe(0);
      expect(errors).toEqual([]);
      expect(state.transientQueue.get(GROUP_A)).toHaveLength(1500);
      await client.close();
      expect(state.transientQueue.size).toBe(0);
      expect(state.transientSeen.size).toBe(0);
      expect(state.transientDedupOrder.size).toBe(0);
      expect(state.publishByClient.size).toBe(0);
    } finally {
      await client.close();
    }
  }, 15000);
});
