import { afterEach, describe, expect, it } from 'vitest';
import type { DeliveryMessage, StreamEvent } from './types';
import { FakeAgmsgServer } from './testing/fake-agmsg-server';
import { createFakeIndexedDb } from './testing/fake-indexeddb';
import { GROUP_A, group, makeHarness, waitFor, type Harness } from './testing/test-harness';

const clients: Harness['client'][] = [];
afterEach(async () => {
  for (const client of clients.splice(0)) await client.close();
});

function harness(server: FakeAgmsgServer, reconcileIntervalMs = 0): Harness {
  // 默认隔离无关周期任务；需要覆盖对账与断线重叠的用例显式开启。
  const built = makeHarness(server, createFakeIndexedDb(), {
    streaming: true, timing: { reconcileIntervalMs },
  });
  clients.push(built.client);
  return built;
}

describe('流目录查询不挤占实时接收游标', () => {
  it.each([
    { status: 'closing', pendingReconcile: false },
    { status: 'closed', pendingReconcile: false },
    { status: 'closing', pendingReconcile: true },
    { status: 'closed', pendingReconcile: true },
  ] as const)('分页列出2048条陌生$status流后保持实时及重连增量，对账未完成=$pendingReconcile', async ({ status, pendingReconcile }) => {
    const server = new FakeAgmsgServer({ groups: [group('a')] });
    const live = server.registerStream({ groupId: GROUP_A, senderUserId: 'u2', streamId: 'live' });
    const first = server.appendStreamPacket({ groupId: GROUP_A, senderUserId: 'u2', streamId: 'live', phase: 'start', data: { type: 'opaque', n: 1 } });
    const built = harness(server, pendingReconcile ? 120 : 0);
    const delivered: DeliveryMessage[] = [];
    const events: StreamEvent[] = [];
    built.client.onDelivery(message => { delivered.push(message); });
    built.client.subscribeStreamEvents(event => { events.push(event); });
    await built.client.connect();
    server.pushDelivery('u1', first);
    await waitFor(() => delivered.length === 1, '实时首包');

    let listed = 0;
    // Fake每次仅投影一页数据；跨21次真实client.streamList响应列出2048个不同ID。
    // 不改服务端测试设施，单页仍保持100条以内，避免用超大假帧掩盖游标问题。
    for (let begin = 0; begin < 2048; begin += 100) {
      server.streams.clear();
      const count = Math.min(100, 2048 - begin);
      for (let index = 0; index < count; index += 1) {
        const entry = server.registerStream({ groupId: GROUP_A, senderUserId: 'u2', streamId: `old-${begin + index}` });
        entry.status = status;
      }
      const page = await built.client.streamList({ groupId: GROUP_A, limit: 100 });
      expect(page.streams).toHaveLength(count);
      listed += page.streams.length;
    }
    expect(listed).toBe(2048);
    expect(server.callFrames.filter(frame => frame.operation === 'stream_history')).toHaveLength(0);
    expect(delivered.map(message => message.stream?.seq)).toEqual(['1']);
    expect(events.filter(event => event.type === 'lifecycle')).toEqual([]);

    // 恢复真实流的服务端条目；如果原游标被目录挤出，seq2会从头补拉并重复交付seq1。
    server.streams.clear();
    server.streams.set(`${GROUP_A}\u0000u2\u0000live`, live);
    const second = server.appendStreamPacket({ groupId: GROUP_A, senderUserId: 'u2', streamId: 'live', data: { type: 'opaque', n: 2 } });
    server.pushDelivery('u1', second);
    await waitFor(() => delivered.length >= 2, '实时第二包');
    expect(delivered.map(message => message.stream?.seq)).toEqual(['1', '2']);
    expect(server.callFrames.filter(frame => frame.operation === 'stream_history')).toHaveLength(0);

    expect(built.errors).toEqual([]);

    if (pendingReconcile) {
      // 通过服务端收帧证明对账确已发起，不依赖机器速度猜测定时器是否触发。
      const before = server.callFrames.filter(frame => frame.operation === 'list_virtual_groups').length;
      server.options.suppressListResult = true;
      await new Promise<void>(resolve => {
        server.latestAgmsg.onClientFrame(frame => {
          if (frame.operation === 'list_virtual_groups') resolve();
        });
      });
      expect(server.callFrames.filter(frame => frame.operation === 'list_virtual_groups')).toHaveLength(before + 1);
    }
    server.latestAgmsg.drop();
    server.options.suppressListResult = false;
    server.appendStreamPacket({ groupId: GROUP_A, senderUserId: 'u2', streamId: 'live', data: { type: 'opaque', n: 3 } });
    await waitFor(() => delivered.length >= 3, '重连补回第三包');
    expect(delivered.map(message => message.stream?.seq)).toEqual(['1', '2', '3']);
    const packets = events.filter((event): event is Extract<StreamEvent, { type: 'packet' }> => event.type === 'packet');
    expect(packets.map(event => event.packet.replayed)).toEqual([false, false, true]);
    const calls = server.callFrames.filter(frame => frame.operation === 'stream_history');
    expect(calls).toHaveLength(1);
    expect(calls[0].request).toMatchObject({ streamId: 'live', afterSeq: '2' });
    // 断线会关闭连接，并取消当时未完成的对账；除此之外不允许协议或回放错误。
    const expectedErrors = [{ code: 'INTERNAL', message: 'wss://gateway.test/agmsg/v1/ws socket closed' }];
    if (pendingReconcile) expectedErrors.push({ code: 'INTERNAL', message: 'periodic reconciliation failed' });
    expect(built.errors.map(({ code, message }) => ({ code, message }))).toEqual(expectedErrors);
  });

  it.each(['state', 'history'] as const)('主动%s查询仍观察陌生流状态并报告not_found', async kind => {
    const server = new FakeAgmsgServer({ groups: [group('a')] });
    const built = harness(server);
    const events: StreamEvent[] = [];
    built.client.onDelivery(() => undefined);
    built.client.subscribeStreamEvents(event => { events.push(event); });
    await built.client.connect();
    const query = { groupId: GROUP_A, senderUserId: 'u2', streamId: 'explicit-missing' };
    if (kind === 'state') {
      const state = await built.client.streamState(query);
      expect(state.status).toBe('not_found');
    } else {
      const page = await built.client.streamHistory({ ...query, afterSeq: '0', maxRecords: 20 });
      expect(page.state.status).toBe('not_found');
    }
    await waitFor(() => events.some(event => event.type === 'lifecycle' && event.status === 'not_found'), '主动查询状态通知');
    expect(server.callFrames.filter(frame => frame.operation === 'stream_history')).toHaveLength(kind === 'history' ? 1 : 0);
    expect(built.errors).toEqual([]);
  });
});
