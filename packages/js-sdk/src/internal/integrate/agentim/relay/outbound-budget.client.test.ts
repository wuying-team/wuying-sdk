import { afterEach, describe, expect, it, vi } from 'vitest';
import { RelayClient } from './client';
import { PendingOutboundRegistry } from './pending';
import { FakeRelayServer } from './testing/fake-relay-server';
import { RelayError } from './errors';
import type { RetryEnvelope } from './types';

const clients: RelayClient[] = [];
afterEach(async () => { await Promise.all(clients.splice(0).map(client => client.close())); });
const registry = (client: RelayClient) => (client as unknown as { pending: PendingOutboundRegistry }).pending;
const snapshot = (client: RelayClient) => registry(client).budgetSnapshot();
async function waitFor(predicate: () => boolean) {
  const deadline = Date.now() + 3000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('等待协议事件超时');
    await new Promise(resolve => setTimeout(resolve, 2));
  }
}
async function fixture(ackOrder: 'before-response' | 'never' = 'never', acceptTimeoutMs = 10000) {
  const server = new FakeRelayServer({ ackOrder, routeDeliveries: false, serverTime: Date.now() });
  const oldMessages: Array<(event: unknown) => void> = [];
  const oldCloses: Array<(event: unknown) => void> = [];
  const source = new RelayClient({ url: 'wss://relay.test/relay/v1/ws', peerKind: 'human', acceptTimeoutMs,
    credentials: async () => ({ userId: 'human-1', token: 'fixture', platformId: 5 }),
    advanced: { random: () => 0, webSocketFactory: url => {
      const socket = server.factory(url); const add = socket.addEventListener!.bind(socket);
      socket.addEventListener = (type, handler) => {
        if (type === 'message') oldMessages.push(handler);
        if (type === 'close') oldCloses.push(handler);
        add(type, handler);
      };
      return socket;
    } },
  });
  const target = new RelayClient({ url: 'wss://relay.test/relay/v1/ws', peerKind: 'desktop',
    credentials: async () => ({ userId: 'agi-1', token: 'fixture', platformId: 7 }),
    advanced: { webSocketFactory: server.factory } });
  clients.push(source, target);
  await source.connect(); await target.connect();
  return { server, source, target, oldMessages, oldCloses };
}
function request(client: RelayClient, id: string, signal?: AbortSignal) {
  const promise = client.request({ requestId: id, targetUserId: 'agi-1', data: { id }, timeoutPolicy: 'continue' }, { signal });
  void promise.catch(() => undefined);
  return promise;
}
const ack = (requestId: string) => ({ version: 1, type: 'ack', requestId, groupId: 'rlg_budget', status: 'accepted',
  acceptedAt: Date.now(), dedupExpiresAt: Date.now() + 60000, persisted: false, data: null });
const response = (requestId: string) => ({ version: 1, type: 'response', requestId, groupId: 'rlg_budget',
  senderUserId: 'agi-1', deliveryId: 'delivery-' + requestId, status: 'completed', persisted: false, acceptedAt: Date.now(), data: 'done' });

describe('RelayClient 独立预算协议回归', () => {
  it('64 个未确认请求满后不再写第 65 个；重复 ACK 不重复腾出名额', async () => {
    const { source, server } = await fixture();
    for (let i = 0; i < 64; i += 1) request(source, `held-${i}`);
    await waitFor(() => server.framesOfType('request').length === 64);
    await expect(request(source, 'rejected')).rejects.toMatchObject({ code: 'BUSY', acceptance: 'not_accepted', execution: 'not_started' });
    expect(server.framesOfType('request')).toHaveLength(64);
    server.connectionFor('human-1')!.send(ack('held-0'));
    server.connectionFor('human-1')!.send(ack('held-0'));
    await waitFor(() => snapshot(source).pendingSyncAdmission === 63);
    request(source, 'one-more');
    await expect(request(source, 'still-full')).rejects.toMatchObject({ code: 'BUSY' });
    expect(snapshot(source)).toMatchObject({ pendingSyncAdmission: 64, replyWaiters: 65 });
    await source.close();
    expect(snapshot(source)).toEqual({ pendingSyncAdmission: 0, pendingAsyncAdmission: 0, replyWaiters: 0, retainedReplyBytes: 0, targets: 0 });
  });

  it('ACK 后仍等真实回包，但超过 64 个已受理调用不占发送窗口，1024 个目标等待才触顶', async () => {
    const { source, server } = await fixture('before-response');
    let completed = 0;
    for (let i = 0; i < 1024; i += 1) {
      void request(source, `accepted-${i}`).then(() => { completed += 1; }, () => undefined);
      if (i % 32 === 31) await waitFor(() => snapshot(source).pendingSyncAdmission === 0);
    }
    expect(completed).toBe(0);
    expect(snapshot(source)).toMatchObject({ pendingSyncAdmission: 0, replyWaiters: 1024 });
    await expect(request(source, 'too-many-replies')).rejects.toMatchObject({ code: 'BUSY', message: 'target reply waiter budget exhausted' });
    expect(server.framesOfType('request')).toHaveLength(1024);
    server.connectionFor('human-1')!.send(response('accepted-0'));
    await waitFor(() => completed === 1);
    request(source, 'recycled');
    await waitFor(() => server.framesOfType('request').length === 1025);
    expect(snapshot(source).replyWaiters).toBe(1024);
  });

  it('结果先于 ACK、晚 ACK、重复结果及取消竞争不双重归还', async () => {
    const { source, server } = await fixture();
    const abort = new AbortController(); const pending = request(source, 'race', abort.signal);
    await waitFor(() => server.framesOfType('request').length === 1);
    const conn = server.connectionFor('human-1')!;
    conn.send(response('race'));
    await expect(pending).resolves.toMatchObject({ requestId: 'race', data: 'done' });
    abort.abort(); conn.send(ack('race')); conn.send(response('race'));
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(snapshot(source)).toMatchObject({ pendingSyncAdmission: 0, replyWaiters: 0, retainedReplyBytes: 0 });
    // 结算历史不再持有正文和 Promise 闭包，正常的晚结果关联仍存在。
    const remembered = registry(source).find('race')!;
    expect(remembered.frame.data).toBeNull(); expect(remembered.retryEnvelope.data).toBeNull();
    expect(remembered.resolve).toBeNull(); expect(remembered.reject).toBeNull();
  });

  it('超时和取消释放全部预算，返回的原重试信封仍保留正文', async () => {
    const { source } = await fixture('never', 30);
    const error = await request(source, 'timeout').catch(error => error as RelayError);
    expect(error).toMatchObject({ code: 'ACCEPT_TIMEOUT', acceptance: 'unknown', retryEnvelope: { data: { id: 'timeout' } } });
    expect(snapshot(source).replyWaiters).toBe(0);
    const controller = new AbortController(); const pending = request(source, 'abort', controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'CANCELLED', retryEnvelope: { data: { id: 'abort' } } });
    expect(snapshot(source)).toMatchObject({ pendingSyncAdmission: 0, replyWaiters: 0, retainedReplyBytes: 0 });
  });

  it('重连获得新发送窗口，旧调用仍等待，旧 socket 回调和旧终态不释放新名额', async () => {
    const { source, server, oldMessages, oldCloses } = await fixture();
    for (let i = 0; i < 64; i += 1) request(source, `old-${i}`);
    await waitFor(() => server.framesOfType('request').length === 64);
    const session = source.connectionInfo!.sessionId;
    server.connectionFor('human-1')!.drop();
    await waitFor(() => source.isConnected && source.connectionInfo!.sessionId !== session);
    expect(snapshot(source)).toMatchObject({ pendingSyncAdmission: 0, replyWaiters: 64 });
    expect(server.framesOfType('request')).toHaveLength(64);
    for (let i = 0; i < 64; i += 1) request(source, `new-${i}`);
    await waitFor(() => server.framesOfType('request').length === 128);
    oldMessages[0]({ data: JSON.stringify(ack('new-0')) }); oldCloses[0]({});
    expect(source.isConnected).toBe(true);
    expect(snapshot(source).pendingSyncAdmission).toBe(64);
    const current = server.connectionFor('human-1')!;
    current.send(ack('old-0'));
    current.send({ version: 1, type: 'error', requestId: 'old-0', error: { code: 'REQUEST_STATE_LOST', message: 'gone', acceptance: 'unknown', execution: 'unknown' }, data: null });
    await waitFor(() => snapshot(source).replyWaiters === 127);
    expect(snapshot(source).pendingSyncAdmission).toBe(64);
  });

  it('显式重试额度不足仍保持原受理未知事实，释放额度后可发送原信封', async () => {
    const { source, server, target } = await fixture();
    for (let i = 0; i < 64; i += 1) request(source, `hold-${i}`);
    await waitFor(() => server.framesOfType('request').length === 64);
    const envelope: RetryEnvelope = { requestId: 'explicit-retry', targetUserId: 'agi-1', data: 'original',
      mode: 'sync', issuedAt: Date.now() - 1000, dedupEpoch: source.connectionInfo!.dedupEpoch,
      timeoutMs: 30000, timeoutPolicy: 'continue', persist: false, allowHistoryPull: false };
    await expect(source.retry(envelope)).rejects.toMatchObject({ code: 'BUSY', acceptance: 'unknown', execution: 'unknown', retryEnvelope: envelope });
    expect(server.framesOfType('request')).toHaveLength(64);
    server.connectionFor('human-1')!.send(ack('hold-0'));
    await waitFor(() => snapshot(source).pendingSyncAdmission === 63);
    server.options.ackOrder = 'before-response'; server.options.routeDeliveries = true;
    target.onRequest(request => request.data);
    await expect(source.retry(envelope)).resolves.toMatchObject({ data: 'original' });
    expect(server.framesOfType('request').at(-1)).toMatchObject({ requestId: envelope.requestId, issuedAt: envelope.issuedAt, data: envelope.data });
  });
  it('同步和异步的未确认窗口互不挤占，异步 ACK 同时结束自己的等待', async () => {
    const { source, server } = await fixture();
    const asyncCalls = [];
    for (let i = 0; i < 64; i += 1) {
      const task = source.send({ requestId: `async-${i}`, targetUserId: 'agi-1', data: null });
      void task.catch(() => undefined); asyncCalls.push(task);
    }
    for (let i = 0; i < 64; i += 1) request(source, `sync-${i}`);
    await waitFor(() => server.framesOfType('request').length === 128);
    expect(snapshot(source)).toMatchObject({ pendingSyncAdmission: 64, pendingAsyncAdmission: 64, replyWaiters: 128 });
    await expect(source.send({ requestId: 'async-full', targetUserId: 'agi-1', data: null })).rejects.toMatchObject({ code: 'BUSY' });
    server.connectionFor('human-1')!.send(ack('async-0'));
    await expect(asyncCalls[0]).resolves.toMatchObject({ requestId: 'async-0' });
    expect(snapshot(source)).toMatchObject({ pendingSyncAdmission: 64, pendingAsyncAdmission: 63, replyWaiters: 127 });
    // 控制请求不占业务发送窗口；cancel_ack 只表达意图，不能提前释放业务等待。
    await source.cancel('sync-0');
    expect(snapshot(source)).toMatchObject({ pendingSyncAdmission: 64, pendingAsyncAdmission: 63, replyWaiters: 127 });
  });

  it('ACK 后取消只终结本地等待，保留受理事实和晚回包通知', async () => {
    const { source, server } = await fixture('before-response');
    const late: unknown[] = []; source.onLateResponse(value => late.push(value));
    const controller = new AbortController();
    const pending = request(source, 'accepted-abort', controller.signal);
    await waitFor(() => snapshot(source).pendingSyncAdmission === 0 && snapshot(source).replyWaiters === 1);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'CANCELLED', acceptance: 'accepted', execution: 'unknown',
      retryEnvelope: { data: { id: 'accepted-abort' } } });
    expect(snapshot(source)).toMatchObject({ replyWaiters: 0, retainedReplyBytes: 0 });
    // 近期 ID 的显式重试仍按原逻辑冲突，不能因预算归还自动再执行。
    const remembered = registry(source).find('accepted-abort')!;
    await expect(source.retry({ ...remembered.retryEnvelope, data: { id: 'accepted-abort' } }))
      .rejects.toMatchObject({ code: 'REQUEST_CONFLICT' });
    server.connectionFor('human-1')!.send(response('accepted-abort'));
    await waitFor(() => late.length === 1);
    expect(snapshot(source)).toMatchObject({ pendingSyncAdmission: 0, replyWaiters: 0, retainedReplyBytes: 0 });
  });

  it('已受理调用断线后按原截止时间收敛，回包预算与计时器归零', async () => {
    const { source, server } = await fixture('before-response');
    const pending = source.request({ requestId: 'deadline-reconnect', targetUserId: 'agi-1', data: 'original',
      timeoutMs: 1000, timeoutPolicy: 'continue' });
    void pending.catch(() => undefined);
    await waitFor(() => snapshot(source).pendingSyncAdmission === 0 && snapshot(source).replyWaiters === 1);
    const deadline = registry(source).get('deadline-reconnect')!.deadlineMono;
    const session = source.connectionInfo!.sessionId;
    server.connectionFor('human-1')!.drop();
    await waitFor(() => source.isConnected && source.connectionInfo!.sessionId !== session);
    expect(registry(source).get('deadline-reconnect')!.deadlineMono).toBe(deadline);
    await expect(pending).rejects.toMatchObject({ code: 'RESPONSE_TIMEOUT', acceptance: 'accepted', execution: 'unknown',
      retryEnvelope: { data: 'original' } });
    expect(snapshot(source)).toMatchObject({ pendingSyncAdmission: 0, replyWaiters: 0, retainedReplyBytes: 0, targets: 0 });
    expect((source as unknown as { outboundTimers: Map<string, unknown> }).outboundTimers.size).toBe(0);
    expect(server.framesOfType('request')).toHaveLength(1);
  });

  it('传输队列拒绝后回滚预算与登记，原 ID 可按现有规则重试', async () => {
    const { source, server } = await fixture('before-response');
    const transport = (source as unknown as { transport: { send: (text: string) => void } }).transport;
    const before = snapshot(source);
    const send = vi.spyOn(transport, 'send').mockImplementationOnce(() => {
      throw new RelayError({ code: 'BUSY', message: 'relay outbound queue is full' });
    });
    await expect(request(source, 'queue-rejected')).rejects.toMatchObject({ code: 'BUSY', acceptance: 'unknown' });
    expect(snapshot(source)).toEqual(before);
    expect(registry(source).find('queue-rejected')).toBeUndefined();
    expect(server.framesOfType('request')).toHaveLength(0);
    send.mockRestore();
    request(source, 'queue-rejected');
    await waitFor(() => server.framesOfType('request').length === 1 && snapshot(source).pendingSyncAdmission === 0);
    expect(snapshot(source).replyWaiters).toBe(1);
  });

});
