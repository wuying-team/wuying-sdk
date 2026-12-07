/**
 * 机器 durable 有序批量（durable_batch_publish_v1）本地集成测试。
 *
 * 本文件自带一个只实现所需帧的内存 WebSocket 服务，不改动共享的
 * fake-agmsg-server；IndexedDB 使用 fake-indexeddb，全程不访问真实网络。
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { canonicalByteLength, canonicalHash } from './canonical';
import { AgMessageClient } from './client';
import { AgMessageError } from './errors';
import { AG_MESSAGE_DB_NAME, IndexedDbAgMessageStore, type IndexedDbFactoryLike } from './store';
import { resolveGatewayUrls, type WebSocketFactory, type WebSocketLike } from './transport/websocket';
import type {
  AgMessageErrorCode, AgMessageTiming, DurableBatchOptions, JSONValue,
} from './types';
import { FakeAgmsgServer } from './testing/fake-agmsg-server';
import { group, makeHarness } from './testing/test-harness';

const WS_OPEN = 1;
const WS_CLOSED = 3;
const SERVER_TIME_MS = 1_790_000_000_000;
const GROUP_URL = resolveGatewayUrls('wss://gateway.test', {}).groupMessageUrl;
const GROUP_A = `agv_${'a'.repeat(64)}`;
const GROUP_B = `agv_${'b'.repeat(64)}`;
const GROUP_C = `agv_${'c'.repeat(64)}`;

type Json = { [key: string]: unknown };

/* -------------------------------------------------------------------------- */
/* 内存 WebSocket                                                              */
/* -------------------------------------------------------------------------- */

class FakeEndpoint implements WebSocketLike {
  readyState = 0;
  peer: FakeEndpoint | null = null;
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

  send(data: string): void {
    if (this.readyState !== WS_OPEN) throw new Error('fake socket is not open');
    const peer = this.peer;
    if (!peer) return;
    queueMicrotask(() => peer.dispatch('message', { data }));
  }

  close(): void {
    if (this.readyState === WS_CLOSED) return;
    this.readyState = WS_CLOSED;
    const peer = this.peer;
    queueMicrotask(() => {
      this.dispatch('close', {});
      if (peer && peer.readyState === WS_OPEN) {
        peer.readyState = WS_CLOSED;
        peer.dispatch('close', {});
      }
    });
  }

  /** 无关闭握手的硬断线，模拟网络丢失。 */
  abort(): void {
    this.readyState = WS_CLOSED;
    const peer = this.peer;
    queueMicrotask(() => {
      this.dispatch('close', {});
      if (peer) {
        peer.readyState = WS_CLOSED;
        peer.dispatch('close', {});
      }
    });
  }

  open(): void {
    if (this.readyState !== 0) return;
    this.readyState = WS_OPEN;
    queueMicrotask(() => this.dispatch('open', {}));
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  private dispatch(type: string, event: unknown): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
  }
}

/* -------------------------------------------------------------------------- */
/* 假服务端                                                                    */
/* -------------------------------------------------------------------------- */

type BatchBehavior =
  | { kind: 'accept' }
  | { kind: 'hold' }
  | { kind: 'drop' }
  | { kind: 'silent' }
  | { kind: 'partial' }
  | { kind: 'reorder' }
  | { kind: 'duplicate' }
  | { kind: 'wrongHash' }
  | { kind: 'error'; code: AgMessageErrorCode; retryable?: boolean };

class FakeBatchConnection {
  userId = '';
  closed = false;
  readonly frames: Json[] = [];

  constructor(
    readonly id: string,
    readonly dialect: 'agmsg' | 'relay',
    private readonly endpoint: FakeEndpoint,
  ) {}

  send(frame: Json): void {
    if (this.closed) return;
    this.endpoint.send(JSON.stringify(frame));
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.endpoint.close();
  }

  drop(): void {
    if (this.closed) return;
    this.closed = true;
    this.endpoint.abort();
  }

  onClientFrame(handler: (frame: Json) => void): void {
    this.endpoint.addEventListener('message', (event) => {
      const data = (event as { data?: unknown }).data;
      if (typeof data !== 'string') return;
      try {
        handler(JSON.parse(data) as Json);
      } catch {
        // 客户端发出的坏帧不属于服务端断言范围。
      }
    });
  }

  framesOfType<T = Json>(type: string): T[] {
    return this.frames.filter((frame) => frame.t === type) as T[];
  }
}

interface RecordedBatchCall {
  connection: FakeBatchConnection;
  frameId: string;
  request: Json;
  batchId: string;
  groupId: string;
  batchHash: string;
  itemIds: string[];
  requestBytes: number;
}

class BatchFakeServer {
  readonly connections: FakeBatchConnection[] = [];
  readonly calls: RecordedBatchCall[] = [];
  readonly held: RecordedBatchCall[] = [];
  readonly frames: Json[] = [];
  /** 每个 call 的应答方式；默认立即 accepted。 */
  behavior: (call: RecordedBatchCall) => BatchBehavior = () => ({ kind: 'accept' });
  /** 是否在 welcome 回显 ordered_v1；关闭用于协商门禁测试。 */
  echoDurableBatch = true;
  ownerUserId = 'owner-u1';
  /** 同一群同时存在两个未决 call 时为 true（不应发生）。 */
  sameGroupOverlap = false;

  private readonly openByGroup = new Map<string, number>();
  private nextConnection = 0;

  readonly factory: WebSocketFactory = (url: string) => {
    const dialect: 'agmsg' | 'relay' = url.includes('/relay/') ? 'relay' : 'agmsg';
    const client = new FakeEndpoint();
    const server = new FakeEndpoint();
    client.peer = server;
    server.peer = client;
    const connection = new FakeBatchConnection(
      `conn-${++this.nextConnection}`,
      dialect,
      server,
    );
    this.connections.push(connection);
    connection.onClientFrame((frame) => this.handleFrame(connection, frame));
    server.open();
    client.open();
    return client;
  };

  framesOfType<T = Json>(type: string): T[] {
    return this.frames.filter((frame) => frame.t === type) as T[];
  }

  /** 释放第一个（或指定位置的）held call，并按 accepted 回执；返回被释放的 call。 */
  releaseHeld(index = 0): RecordedBatchCall | null {
    const [call] = this.held.splice(index, 1);
    if (!call) return null;
    if (call.connection.closed) {
      this.finish(call);
      return call;
    }
    this.respond(call, 'accept');
    return call;
  }

  releaseHeldFor(groupId: string): RecordedBatchCall | null {
    const index = this.held.findIndex((call) => call.groupId === groupId);
    return index < 0 ? null : this.releaseHeld(index);
  }

  private handleFrame(connection: FakeBatchConnection, frame: Json): void {
    connection.frames.push(frame);
    this.frames.push(frame);
    if (connection.dialect === 'relay') {
      this.handleRelayFrame(connection, frame);
      return;
    }
    switch (frame.t) {
      case 'hello':
        this.handleHello(connection, frame);
        return;
      case 'ping':
        connection.send({ t: 'pong', tsMs: frame.tsMs });
        return;
      case 'call':
        this.handleCall(connection, frame);
        return;
      case 'publish':
        // 仅测试显式关闭及transient的旧单发路径，不模拟真实Kafka/落库。
        connection.send({ t: 'publish_result', frameId: frame.frameId, groupId: frame.groupId,
          conversationId: `agc_${String(frame.groupId).slice(4)}`, clientMessageId: frame.clientMessageId,
          serverMessageId: `single-${frame.clientMessageId}`, deliveryClass: frame.deliveryClass,
          state: 'accepted', persisted: false, seq: null });
        return;
      default:
        return;
    }
  }

  private handleHello(connection: FakeBatchConnection, frame: Json): void {
    const auth = frame.auth as Json | undefined;
    const token = typeof auth?.token === 'string' ? auth.token : '';
    connection.userId = token.replace(/^token-for-/, '') || 'user-1';
    const echoDurable = this.echoDurableBatch && frame.durableBatchMode === 'ordered_v1';
    const machineFields = typeof frame.identityKind === 'string'
      ? { identityKind: frame.identityKind, receiveGroupMessages: frame.receiveGroupMessages === true }
      : {};
    connection.send({
      t: 'welcome',
      v: 1,
      sessionId: `session-${connection.id}`,
      userId: connection.userId,
      platformId: 2,
      clientType: 'web',
      serverTimeMs: SERVER_TIME_MS,
      capability: 'virtual_group_v1',
      runForm: 'web',
      ...(frame.groupSyncMode === 'on_demand' ? { groupSyncMode: 'on_demand' } : {}),
      ...machineFields,
      ...(echoDurable ? { durableBatchMode: 'ordered_v1', durableBatchOwnerUserId: this.ownerUserId } : {}),
    });
  }

  private handleRelayFrame(connection: FakeBatchConnection, frame: Json): void {
    if (frame.type === 'hello') {
      const auth = frame.auth as Json | undefined;
      const token = typeof auth?.token === 'string' ? auth.token : '';
      connection.userId = token.replace(/^token-for-/, '') || 'user-1';
      connection.send({
        version: 1,
        type: 'welcome',
        frameId: frame.frameId,
        sessionId: `session-${connection.id}`,
        userId: connection.userId,
        serverTime: SERVER_TIME_MS,
        dedupEpoch: 'epoch-test-1',
        limits: { dataBytes: 131072, frameBytes: 262144, maxSyncTimeoutMs: 120000 },
        data: null,
      });
      return;
    }
    if (frame.type === 'ping') {
      connection.send({ version: 1, type: 'pong', frameId: frame.frameId, data: null });
    }
  }

  private handleCall(connection: FakeBatchConnection, frame: Json): void {
    if (frame.operation !== 'durable_batch_publish_v1') {
      connection.send({
        t: 'error', frameId: frame.frameId, code: 'INVALID_ARGUMENT',
        message: 'unexpected call on the machine publish-only link', retryable: false,
      });
      return;
    }
    const request = (frame.request ?? {}) as Json;
    const rawItems = Array.isArray(request.items) ? request.items as Json[] : [];
    const call: RecordedBatchCall = {
      connection,
      frameId: String(frame.frameId),
      request,
      batchId: String(request.batchId),
      groupId: String(request.groupId),
      batchHash: String(request.batchHash),
      itemIds: rawItems.map((item) => String(item.clientMessageId)),
      requestBytes: canonicalByteLength(request as unknown as JSONValue),
    };
    this.calls.push(call);
    const behavior = this.behavior(call);
    switch (behavior.kind) {
      case 'hold':
        this.begin(call);
        this.held.push(call);
        return;
      case 'drop':
        connection.drop();
        return;
      case 'silent':
        return;
      case 'error':
        connection.send({
          t: 'error', frameId: call.frameId, code: behavior.code,
          message: 'injected durable batch rejection', retryable: behavior.retryable === true,
        });
        return;
      default:
        this.respond(call, behavior.kind);
    }
  }

  private begin(call: RecordedBatchCall): void {
    const open = this.openByGroup.get(call.groupId) ?? 0;
    if (open > 0) this.sameGroupOverlap = true;
    this.openByGroup.set(call.groupId, open + 1);
  }

  private finish(call: RecordedBatchCall): void {
    const open = this.openByGroup.get(call.groupId) ?? 0;
    if (open > 0) this.openByGroup.set(call.groupId, open - 1);
  }

  private respond(call: RecordedBatchCall, kind: 'accept' | 'partial' | 'reorder' | 'duplicate' | 'wrongHash'): void {
    this.finish(call);
    const base = this.acceptedResult(call);
    const items = base.items as Json[];
    let result: Json = base;
    if (kind === 'partial') result = { ...base, items: items.slice(0, -1) };
    else if (kind === 'reorder') result = { ...base, items: [...items].reverse() };
    else if (kind === 'duplicate') result = { ...base, items: items.map(() => items[0]) };
    else if (kind === 'wrongHash') result = { ...base, batchHash: `sha256:${'0'.repeat(64)}` };
    call.connection.send({
      t: 'call_result',
      frameId: call.frameId,
      operation: 'durable_batch_publish_v1',
      result,
    });
  }

  private acceptedResult(call: RecordedBatchCall): Json {
    const items = Array.isArray(call.request.items) ? call.request.items as Json[] : [];
    return {
      version: 1,
      batchId: call.batchId,
      groupId: call.groupId,
      batchHash: call.batchHash,
      state: 'accepted',
      items: items.map((item, index) => ({
        clientMessageId: String(item.clientMessageId),
        // 带连接标识，便于断言旧回执没有覆盖新代际的 serverMessageId。
        serverMessageId: `sm-${call.connection.id}-${call.batchId}-${index}`,
      })),
    };
  }
}

/* -------------------------------------------------------------------------- */
/* 测试客户端与探针                                                            */
/* -------------------------------------------------------------------------- */

interface Clock { now: number }

const clients: AgMessageClient[] = [];
const probes: IndexedDbAgMessageStore[] = [];

function createMachine(
  server: BatchFakeServer,
  fake: IndexedDbFactoryLike,
  options: {
    clock?: Clock;
    durableBatch?: boolean | DurableBatchOptions;
    /** 只供默认行为测试，省略显式合批参数。 */
    useDefaultBatch?: boolean;
    timing?: Partial<AgMessageTiming>;
  } = {},
): { client: AgMessageClient; clock: Clock; errors: AgMessageError[] } {
  const clock = options.clock ?? { now: SERVER_TIME_MS };
  const errors: AgMessageError[] = [];
  let idSeq = 0;
  const client = new AgMessageClient({
    gateway: 'wss://gateway.test',
    credentials: async () => ({ token: 'token-for-u1' }),
    identityRole: 'machine',
    publishOnly: true,
    durableBatch: options.useDefaultBatch ? undefined : options.durableBatch ?? {
      waitMs: 5,
      maxInFlightGroups: 2,
      maxRetriesPerConnection: 5,
      retryInitialBackoffMs: 5,
      retryMaxBackoffMs: 10,
      claimLeaseMs: 60000,
    },
    advanced: {
      webSocketFactory: server.factory,
      indexedDBFactory: fake,
      newId: () => `id-${++idSeq}`,
      random: () => 0.5,
      now: () => clock.now,
      monotonicNow: () => clock.now,
      timing: {
        acceptTimeoutMs: 1000,
        helloWaitMs: 300,
        reconnectInitialBackoffMs: 5,
        reconnectMaxBackoffMs: 10,
        heartbeatMs: 60000,
        presenceLeaseMs: 120000,
        writeTimeoutMs: 500,
        outboundQueueFrames: 128,
        outboundQueueBytes: 1048576,
        syncTimeoutMs: 500,
        reconcileIntervalMs: 60000,
        applyRetryMinMs: 1,
        applyRetryMaxMs: 2,
        ...(options.timing ?? {}),
      },
    },
  });
  client.onError((error) => errors.push(error));
  clients.push(client);
  return { client, clock, errors };
}

function createProbe(fake: IndexedDbFactoryLike): IndexedDbAgMessageStore {
  const store = new IndexedDbAgMessageStore(fake, undefined, `${GROUP_URL}\u0000machine`);
  store.bindAuthenticatedUser(`machine:${canonicalHash(['u1', 'owner-u1']).slice(7)}`);
  probes.push(store);
  return store;
}

function newFake(): IndexedDbFactoryLike {
  return new IDBFactory() as unknown as IndexedDbFactoryLike;
}

function data(n: number, payload = 0): JSONValue {
  return { type: 'batch', n, ...(payload > 0 ? { payload: 'x'.repeat(payload) } : {}) };
}

async function waitFor(predicate: () => boolean | Promise<boolean>, label: string, timeoutMs = 4000): Promise<void> {
  const started = Date.now();
  for (;;) {
    if (await predicate()) return;
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

function rejectionOf(settled: PromiseSettledResult<unknown>): AgMessageError {
  expect(settled.status).toBe('rejected');
  return (settled as PromiseRejectedResult).reason as AgMessageError;
}

/** 预先挂上拒绝处理，避免断言先失败或afterEach关闭时产生未处理拒绝。 */
function guard<T>(promise: Promise<T>): Promise<T> {
  void promise.catch(() => undefined);
  return promise;
}

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => undefined);
  for (const probe of probes.splice(0)) await probe.close().catch(() => undefined);
});

/* -------------------------------------------------------------------------- */
/* 用例                                                                        */
/* -------------------------------------------------------------------------- */

describe('machine durable batch client (local fake ws/idb)', () => {
  it('串行立即调度，并发仍使用短合批窗口，不用墙钟阈值判断', async () => {
    const server = new BatchFakeServer();
    const { client } = createMachine(server, newFake());
    await client.connect();
    // 只观察内部调度参数，不把运行机器的定时器精度当成性能合同。
    const sender = (client as unknown as {
      durableSender: { scheduleGroup(group: string, delay: number): void; activePublishers: number };
    }).durableSender;
    const schedule = vi.spyOn(sender, 'scheduleGroup');
    try {
      await client.publish({ groupId: GROUP_A, clientMessageId: 'serial-1', data: data(1) });
      await client.publish({ groupId: GROUP_A, clientMessageId: 'serial-2', data: data(2) });
      expect(schedule.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(schedule.mock.calls.every(([, delay]) => delay === 0)).toBe(true);
      expect(sender.activePublishers).toBe(0);
      schedule.mockClear();
      await Promise.all([1, 2, 3].map((n) => client.publish({
        groupId: GROUP_A, clientMessageId: `parallel-${n}`, data: data(n),
      })));
      expect(schedule.mock.calls.some(([, delay]) => delay === 5)).toBe(true);
      expect(sender.activePublishers).toBe(0);
    } finally { schedule.mockRestore(); }
  });

  it('同群合批：3条消息只发1个call，回执前保持unknown，accepted后逐条返回', async () => {
    const server = new BatchFakeServer();
    server.behavior = () => ({ kind: 'hold' });
    const fake = newFake();
    const probe = createProbe(fake);
    const { client } = createMachine(server, fake);
    await client.connect();
    expect(client.linkState('group_message')).toBe('ready');

    // PublishOnly 机器不触发目录/热点/历史同步。
    expect(server.framesOfType('call')).toHaveLength(0);
    const hello = server.framesOfType<Json>('hello')[0]!;
    expect(hello).toMatchObject({
      identityKind: 'desktop',
      receiveGroupMessages: false,
      durableBatchMode: 'ordered_v1',
    });
    expect(hello.groupSyncMode).toBeUndefined();

    const pending = guard(Promise.all([
      client.publish({ groupId: GROUP_A, clientMessageId: 'm1', data: data(1) }),
      client.publish({ groupId: GROUP_A, clientMessageId: 'm2', data: data(2) }),
      client.publish({ groupId: GROUP_A, clientMessageId: 'm3', data: data(3) }),
    ]));
    await waitFor(() => server.calls.length === 1, 'one batch call');
    expect(server.calls[0]!.itemIds).toEqual(['m1', 'm2', 'm3']);
    expect(server.calls[0]!.requestBytes).toBeLessThanOrEqual(192 * 1024);
    expect(server.held).toHaveLength(1);

    // 服务端回执前不产生任何逐条确认。
    expect(await client.getPublishState('m1')).toBe('unknown');
    expect((await probe.loadOutbound('m1'))?.accepted).toBe(false);
    expect(server.framesOfType('publish_state_get')).toHaveLength(0);

    server.releaseHeld(0);
    const receipts = await pending;
    expect(receipts.map((receipt) => receipt.state)).toEqual(['accepted', 'accepted', 'accepted']);
    expect(receipts.map((receipt) => receipt.serverMessageId)).toEqual([
      `sm-${server.calls[0]!.connection.id}-${server.calls[0]!.batchId}-0`,
      `sm-${server.calls[0]!.connection.id}-${server.calls[0]!.batchId}-1`,
      `sm-${server.calls[0]!.connection.id}-${server.calls[0]!.batchId}-2`,
    ]);
    expect(receipts.every((receipt) => receipt.persisted === false && receipt.seq === null)).toBe(true);
    expect(server.calls).toHaveLength(1);
    expect(await client.getPublishState('m1')).toBe('accepted');
    expect((await probe.loadOutbound('m1'))?.durableBatchState).toBe('accepted');
    // 机器状态只来自本地事实，不发单条状态查询。
    expect(server.framesOfType('publish_state_get')).toHaveLength(0);
  });

  it('大小拆分：按request字节预算拆批，同群始终只有一批在途', async () => {
    const server = new BatchFakeServer();
    server.behavior = () => ({ kind: 'hold' });
    const fake = newFake();
    const probe = createProbe(fake);
    const { client } = createMachine(server, fake, {
      durableBatch: {
        waitMs: 5,
        maxItems: 32,
        maxRequestBytes: 3000,
        maxInFlightGroups: 2,
        maxRetriesPerConnection: 0,
        claimLeaseMs: 60000,
      },
    });
    await client.connect();

    let settled = 0;
    const track = (promise: Promise<unknown>) => {
      void promise.then(() => { settled += 1; }, () => { settled += 1; });
    };
    const p1 = client.publish({ groupId: GROUP_A, clientMessageId: 'm1', data: data(1, 1200) });
    const p2 = client.publish({ groupId: GROUP_A, clientMessageId: 'm2', data: data(2, 1200) });
    const p3 = client.publish({ groupId: GROUP_A, clientMessageId: 'm3', data: data(3, 1200) });
    for (const promise of [p1, p2, p3]) track(promise);

    await waitFor(() => server.held.length > 0, 'first split batch');
    while (settled < 3) {
      // 同群只允许一个未决批次；下一批必须等前一批accepted。
      expect(server.held).toHaveLength(1);
      server.releaseHeld(0);
      await waitFor(() => server.held.length > 0 || settled === 3, 'next split batch or completion');
    }
    await Promise.all([p1, p2, p3]);

    expect(server.calls.length).toBeGreaterThanOrEqual(2);
    expect(server.calls.flatMap((call) => call.itemIds)).toEqual(['m1', 'm2', 'm3']);
    expect(server.calls.every((call) => call.itemIds.length <= 2)).toBe(true);
    expect(server.calls.every((call) => call.requestBytes <= 3000)).toBe(true);
    expect(server.sameGroupOverlap).toBe(false);
    await waitFor(async () => (await probe.loadOutbound('m3'))?.accepted === true, 'all split batches accepted');
  });

  it('跨群并行：不同群的批次同时in-flight，互不阻塞', async () => {
    const server = new BatchFakeServer();
    server.behavior = () => ({ kind: 'hold' });
    const fake = newFake();
    const { client } = createMachine(server, fake);
    await client.connect();

    const pending = guard(Promise.all([
      client.publish({ groupId: GROUP_A, clientMessageId: 'a1', data: data(11) }),
      client.publish({ groupId: GROUP_B, clientMessageId: 'b1', data: data(21) }),
    ]));
    await waitFor(() => server.calls.length === 2, 'two groups in flight');
    expect(new Set(server.calls.map((call) => call.groupId))).toEqual(new Set([GROUP_A, GROUP_B]));
    expect(server.held).toHaveLength(2);

    server.releaseHeldFor(GROUP_B);
    server.releaseHeldFor(GROUP_A);
    const receipts = await pending;
    expect(receipts.map((receipt) => receipt.state)).toEqual(['accepted', 'accepted']);
  });

  const malformed: { kind: BatchBehavior['kind']; label: string }[] = [
    { kind: 'partial', label: '部分回执' },
    { kind: 'reorder', label: '乱序回执' },
    { kind: 'duplicate', label: '重复回执' },
    { kind: 'wrongHash', label: '错摘要回执' },
  ];

  it.each(malformed)('严格整批回执：$label整体拒绝，保留原批次并可按原batch重试', async ({ kind }) => {
    const server = new BatchFakeServer();
    server.behavior = () => ({ kind } as BatchBehavior);
    const fake = newFake();
    const probe = createProbe(fake);
    const { client, errors } = createMachine(server, fake, {
      durableBatch: {
        waitMs: 5,
        maxItems: 2,
        maxInFlightGroups: 1,
        maxRetriesPerConnection: 0,
        claimLeaseMs: 60000,
      },
    });
    await client.connect();

    const settled = await Promise.allSettled([
      client.publish({ groupId: GROUP_A, clientMessageId: 'm1', data: data(1) }),
      client.publish({ groupId: GROUP_A, clientMessageId: 'm2', data: data(2) }),
    ]);
    for (const result of settled) expect(rejectionOf(result).code).toBe('PERSISTENCE_UNKNOWN');
    expect(server.calls).toHaveLength(1);
    expect(server.calls[0]!.itemIds).toEqual(['m1', 'm2']);

    const frozen = await probe.loadDurableBatch(GROUP_A);
    expect(frozen).not.toBeNull();
    expect(frozen!.items.map((item) => item.clientMessageId)).toEqual(['m1', 'm2']);
    expect((await probe.loadOutbound('m1'))?.accepted).toBe(false);
    expect((await probe.loadOutbound('m1'))?.durableBatchState).toBe('batched');
    expect(errors.some((error) => error.code === 'INVALID_ARGUMENT')).toBe(true);

    // 显式重试必须复用同一 batchId/hash/items，不能重生成或拆成单条。
    server.behavior = () => ({ kind: 'accept' });
    await client.retryPendingDurableBatches();
    await waitFor(() => server.calls.length === 2, 'original batch retried');
    expect(server.calls[1]!.batchId).toBe(server.calls[0]!.batchId);
    expect(server.calls[1]!.batchHash).toBe(server.calls[0]!.batchHash);
    expect(server.calls[1]!.itemIds).toEqual(['m1', 'm2']);
    await waitFor(async () => (await probe.loadOutbound('m1'))?.accepted === true, 'accepted after retry');
  });

  it('未知后重试被拒绝，仍保留原批并阻止后续消息越过', async () => {
    const server = new BatchFakeServer();
    let attempts = 0;
    server.behavior = () => (++attempts === 1 ? { kind: 'silent' } : { kind: 'error', code: 'NOT_FOUND' });
    const fake = newFake();
    const probe = createProbe(fake);
    const { client } = createMachine(server, fake, { timing: { acceptTimeoutMs: 20 } });
    await client.connect();
    const pending = guard(client.publish({ groupId: GROUP_A, clientMessageId: 'earlier', data: data(1) }));
    await expect(pending).rejects.toMatchObject({ code: 'PERSISTENCE_UNKNOWN' });
    expect(server.calls.length).toBeGreaterThanOrEqual(2);
    const retained = await probe.loadDurableBatch(GROUP_A);
    expect(retained?.items.map(item => item.clientMessageId)).toEqual(['earlier']);
    await expect(client.publish({ groupId: GROUP_A, clientMessageId: 'later', data: data(2) }))
      .rejects.toMatchObject({ code: 'PERSISTENCE_UNKNOWN' });
    expect(server.calls.every(call => call.itemIds.includes('earlier'))).toBe(true);
    server.behavior = () => ({ kind: 'accept' });
    await client.retryPendingDurableBatches();
    await waitFor(async () => (await probe.loadOutbound('later'))?.accepted === true, 'ordered recovery after rejection');
    expect(server.calls[2]?.batchHash).toBe(retained?.batchHash);
    expect(server.calls.at(-1)?.itemIds).toEqual(['later']);
  });

  it('发送前冻结调用方对象，后续修改不能改变原消息', async () => {
    const server = new BatchFakeServer();
    server.behavior = () => ({ kind: 'hold' });
    const { client } = createMachine(server, newFake());
    await client.connect();
    const payload = { type: 'event', value: 1 };
    const pending = guard(client.publish({ groupId: GROUP_A, clientMessageId: 'immutable', data: payload }));
    payload.value = 2;
    await waitFor(() => server.calls.length === 1, 'frozen payload batch');
    expect((server.calls[0]!.request.items as Array<{ data: { value: number } }>)[0]!.data.value).toBe(1);
    server.releaseHeld(0);
    await pending;
  });

  it('断线重连按原batchId/hash/items重发，不拆分不重生成', async () => {
    const server = new BatchFakeServer();
    let seen = 0;
    server.behavior = () => (++seen === 1 ? { kind: 'drop' } : { kind: 'accept' });
    const fake = newFake();
    const probe = createProbe(fake);
    const { client } = createMachine(server, fake);
    await client.connect();

    const receipts = await Promise.all([
      client.publish({ groupId: GROUP_A, clientMessageId: 'm1', data: data(1) }),
      client.publish({ groupId: GROUP_A, clientMessageId: 'm2', data: data(2) }),
    ]);
    expect(receipts.map((receipt) => receipt.state)).toEqual(['accepted', 'accepted']);
    expect(server.calls.length).toBeGreaterThanOrEqual(2);
    const first = server.calls[0]!;
    const retried = server.calls[1]!;
    expect(retried.batchId).toBe(first.batchId);
    expect(retried.batchHash).toBe(first.batchHash);
    expect(retried.itemIds).toEqual(first.itemIds);
    expect(retried.connection.id).not.toBe(first.connection.id);
    expect(server.connections.filter((connection) => connection.dialect === 'agmsg').length)
      .toBeGreaterThanOrEqual(2);
    await waitFor(async () => (await probe.loadOutbound('m1'))?.accepted === true, 'accepted after reconnect');
  });

  it('重启恢复：Close保留未决批次并释放claim，新Client先恢复旧批再发新消息', async () => {
    const server = new BatchFakeServer();
    server.behavior = () => (server.calls.length === 1 ? { kind: 'hold' } : { kind: 'accept' });
    const fake = newFake();
    const probe = createProbe(fake);
    const first = createMachine(server, fake);
    await first.client.connect();

    const pending = guard(first.client.publish({ groupId: GROUP_A, clientMessageId: 'm1', data: data(1) }));
    await waitFor(() => server.calls.length === 1 && server.held.length === 1, 'first batch frozen');
    const firstCall = server.calls[0]!;
    const leaseBefore = await probe.loadDurableBatchLease();
    expect(leaseBefore?.owner).not.toBe('');

    await first.client.close();
    const closed = rejectionOf(await Promise.allSettled([pending]).then(([result]) => result!));
    expect(closed.code).toBe('INTERNAL');

    // Close 只停止重试并释放单写权，未决数据完整保留。
    expect(server.calls).toHaveLength(1);
    const retained = await probe.loadDurableBatch(GROUP_A);
    expect(retained?.items.map((item) => item.clientMessageId)).toEqual(['m1']);
    const released = await probe.loadDurableBatchLease();
    expect(released?.owner).toBe('');
    expect(released?.generation).toBe(leaseBefore?.generation);

    const second = createMachine(server, fake);
    await second.client.connect();
    await waitFor(() => server.calls.length === 2, 'pending batch recovered by next client');
    const recovered = server.calls[1]!;
    expect(recovered.batchId).toBe(firstCall.batchId);
    expect(recovered.batchHash).toBe(firstCall.batchHash);
    expect(recovered.itemIds).toEqual(['m1']);
    await waitFor(async () => (await probe.loadOutbound('m1'))?.accepted === true, 'recovered batch accepted');
    expect(await second.client.getPublishState('m1')).toBe('accepted');

    // 旧未决批先于新消息：恢复完成后，新消息才形成下一批。
    const fresh = await second.client.publish({ groupId: GROUP_A, clientMessageId: 'm2', data: data(2) });
    expect(fresh.state).toBe('accepted');
    await waitFor(() => server.calls.length === 3, 'new message after recovery');
    expect(server.calls[2]!.itemIds).toEqual(['m2']);
  });

  it('两个Client争claim：未过期时后启动者不写队列也不发网络帧', async () => {
    const server = new BatchFakeServer();
    server.behavior = () => ({ kind: 'hold' });
    const fake = newFake();
    const probe = createProbe(fake);
    const clock: Clock = { now: SERVER_TIME_MS };

    const first = createMachine(server, fake, { clock });
    await first.client.connect();
    const held = guard(first.client.publish({ groupId: GROUP_A, clientMessageId: 'm1', data: data(1) }));
    await waitFor(() => server.calls.length === 1 && server.held.length === 1, 'owner batch frozen');

    const second = createMachine(server, fake, { clock });
    await second.client.connect();
    const settled = await Promise.allSettled([
      second.client.publish({ groupId: GROUP_B, clientMessageId: 'm2', data: data(2) }),
    ]);
    expect(rejectionOf(settled[0]!).code).toBe('CONFLICT');
    expect(server.calls).toHaveLength(1);
    expect(await probe.loadOutbound('m2')).toBeNull();

    server.releaseHeld(0);
    expect((await held).state).toBe('accepted');
  });

  it('lease过期接管：新代际确认后，旧Client的迟到合法回执不能覆盖accepted', async () => {
    const server = new BatchFakeServer();
    server.behavior = () => (server.calls.length === 1 ? { kind: 'hold' } : { kind: 'accept' });
    const fake = newFake();
    const probe = createProbe(fake);
    const clock: Clock = { now: SERVER_TIME_MS };

    const first = createMachine(server, fake, { clock });
    await first.client.connect();
    const pending = guard(first.client.publish({ groupId: GROUP_A, clientMessageId: 'm1', data: data(1) }));
    await waitFor(() => server.calls.length === 1 && server.held.length === 1, 'old generation batch frozen');
    const oldCall = server.calls[0]!;
    const generationBefore = (await probe.loadDurableBatchLease())!.generation;

    // 越过旧租约后新Client接管，代际必须单调增。
    clock.now += 60001;
    const second = createMachine(server, fake, { clock });
    await second.client.connect();
    await second.client.retryPendingDurableBatches();
    await waitFor(() => server.calls.length >= 2, 'takeover client resends frozen batch');
    await waitFor(async () => (await probe.loadOutbound('m1'))?.accepted === true, 'takeover accepted');
    const leaseAfter = (await probe.loadDurableBatchLease())!;
    expect(leaseAfter.generation).toBe(generationBefore + 1);
    const accepted = (await probe.loadOutbound('m1'))!;
    const takeoverCall = server.calls[1]!;
    expect(takeoverCall.batchId).toBe(oldCall.batchId);
    expect(accepted.serverMessageId)
      .toBe(`sm-${takeoverCall.connection.id}-${takeoverCall.batchId}-0`);

    // 旧Client收到同批合法回执：本地写入必须被代际fence拒绝，不能覆盖新确认。
    server.releaseHeld(0);
    const settledOld = rejectionOf((await Promise.allSettled([pending]))[0]!);
    expect(settledOld.code).toBe('PERSISTENCE_UNKNOWN');
    const finalEnvelope = (await probe.loadOutbound('m1'))!;
    expect(finalEnvelope.accepted).toBe(true);
    expect(finalEnvelope.serverMessageId).toBe(accepted.serverMessageId);
  });

  it('重连取得新代际后，旧续租Promise迟到不能清除新claim或暂停恢复', async () => {
    const server = new BatchFakeServer();
    const fake = newFake();
    const probe = createProbe(fake);
    const { client, errors } = createMachine(server, fake);
    const state = (client as unknown as { store: IndexedDbAgMessageStore }).store;
    const renew = state.renewDurableBatchWriter.bind(state);
    let releaseOld: (() => void) | null = null;
    let blocked = false;
    state.renewDurableBatchWriter = async (...args: Parameters<typeof renew>) => {
      if (!blocked) {
        blocked = true;
        await new Promise<void>(resolve => { releaseOld = resolve; });
        return null; // 模拟旧代际操作在重连后才报告失效
      }
      return renew(...args);
    };
    await client.connect();
    const pending = guard(client.publish({ groupId: GROUP_A, clientMessageId: 'old-promise', data: data(1) }));
    await waitFor(() => releaseOld !== null, 'old renewal blocked');
    const firstGeneration = (await probe.loadDurableBatchLease())!.generation;
    server.connections.find(c => c.dialect === 'agmsg' && !c.closed)!.drop();
    await waitFor(async () => ((await probe.loadDurableBatchLease())?.generation ?? 0) > firstGeneration, 'new generation claimed');
    releaseOld!();
    expect((await pending).state).toBe('accepted');
    expect((await client.publish({ groupId: GROUP_A, clientMessageId: 'after-reclaim', data: data(2) })).state).toBe('accepted');
    expect(errors.some(error => error.message.includes('writer was taken over'))).toBe(false);
  });

  it('取消：封批前原子移除此条；封批后只结束等待，SDK继续恢复原批次', async () => {
    const server = new BatchFakeServer();
    server.behavior = () => ({ kind: 'hold' });
    const fake = newFake();
    const probe = createProbe(fake);
    const { client } = createMachine(server, fake, {
      durableBatch: {
        waitMs: 5,
        maxInFlightGroups: 1,
        maxRetriesPerConnection: 0,
        claimLeaseMs: 60000,
      },
    });
    await client.connect();

    // 用B群占住唯一in-flight名额，保证A群消息停留在queued阶段。
    const blocker = guard(client.publish({ groupId: GROUP_B, clientMessageId: 'b1', data: data(2) }));
    await waitFor(() => server.held.some((call) => call.groupId === GROUP_B), 'blocking batch held');

    const controller = new AbortController();
    const cancelled = guard(client.publish({
      groupId: GROUP_A,
      clientMessageId: 'a1',
      data: data(1),
      signal: controller.signal,
    }));
    await waitFor(async () => (await probe.loadOutbound('a1'))?.durableBatchState === 'queued', 'message queued');
    controller.abort();
    expect(rejectionOf((await Promise.allSettled([cancelled]))[0]!).code).toBe('CONFLICT');
    expect(server.calls.some((call) => call.groupId === GROUP_A)).toBe(false);
    expect(await probe.loadDurableBatch(GROUP_A)).toBeNull();
    // 封批前取消是原子删除：outbound与待发索引都不再存在。
    expect(await probe.loadOutbound('a1')).toBeNull();

    server.releaseHeldFor(GROUP_B);
    expect((await blocker).state).toBe('accepted');

    // 已封批后取消：只结束本次等待，数据保留并最终accepted。
    const controller2 = new AbortController();
    const afterFreeze = guard(client.publish({
      groupId: GROUP_C,
      clientMessageId: 'c1',
      data: data(3),
      signal: controller2.signal,
    }));
    await waitFor(() => server.held.some((call) => call.groupId === GROUP_C), 'batch frozen');
    controller2.abort();
    expect(rejectionOf((await Promise.allSettled([afterFreeze]))[0]!).code).toBe('PERSISTENCE_UNKNOWN');
    expect((await probe.loadOutbound('c1'))?.accepted).toBe(false);
    server.releaseHeldFor(GROUP_C);
    await waitFor(async () => (await probe.loadOutbound('c1'))?.accepted === true, 'frozen batch accepted after cancel');
    expect(await probe.loadDurableBatch(GROUP_C)).toBeNull();
  });

  it('协商门禁：welcome未回显ordered_v1时连接明确失败且不写任何批次', async () => {
    const server = new BatchFakeServer();
    server.echoDurableBatch = false;
    const fake = newFake();
    const probe = createProbe(fake);
    const { client } = createMachine(server, fake);

    await expect(client.connect()).rejects.toMatchObject({ code: 'UNSUPPORTED_VERSION' });
    expect(server.framesOfType('call')).toHaveLength(0);
    expect(await probe.listDurableBatches()).toEqual([]);
    expect(await probe.listDurableBatchGroups()).toEqual([]);
  });

  it('OWNER A→B→A：B不恢复A的未决队列，切回A仍重放原批', async () => {
    const server = new BatchFakeServer();
    server.behavior = () => ({ kind: 'hold' });
    const fake = newFake();
    const probe = createProbe(fake);
    const first = createMachine(server, fake).client;
    await first.connect();
    const pending = guard(first.publish({ groupId: GROUP_A, clientMessageId: 'owner-a-msg', data: data(1) }));
    await waitFor(() => server.held.length > 0, 'owner A frozen batch');
    const original = server.calls[0]!;
    await first.close();
    await Promise.allSettled([pending]);
    server.ownerUserId = 'owner-b';
    server.behavior = () => ({ kind: 'accept' });
    const second = createMachine(server, fake).client;
    await second.connect();
    await second.publish({ groupId: GROUP_B, clientMessageId: 'owner-b-msg', data: data(2) });
    expect(server.calls.slice(1).every(call => !call.itemIds.includes('owner-a-msg'))).toBe(true);
    expect((await probe.loadOutbound('owner-a-msg'))?.accepted).toBe(false);
    await second.close();
    server.ownerUserId = 'owner-u1';
    const third = createMachine(server, fake).client;
    await third.connect();
    await waitFor(async () => (await probe.loadOutbound('owner-a-msg'))?.accepted === true, 'owner A recovery');
    const replay = server.calls.find((call, i) => i > 0 && call.itemIds.includes('owner-a-msg'))!;
    expect(replay.batchId).toBe(original.batchId);
    expect(replay.batchHash).toBe(original.batchHash);
  });

  it('机器Store升级不触发人的v2数据库versionchange，也不阻塞旧标签页', async () => {
    const factory = new IDBFactory();
    const fake = factory as unknown as IndexedDbFactoryLike;
    const human = new IndexedDbAgMessageStore(fake);
    human.bindAuthenticatedUser('human');
    probes.push(human);
    await human.loadCursors(GROUP_A);
    const name = `${AG_MESSAGE_DB_NAME}-scope-${canonicalHash(['', 'human']).slice(7)}`;
    const held = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(name, 2);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    let changed = false;
    held.onversionchange = () => { changed = true; };
    try {
      const server = new BatchFakeServer();
      const machine = createMachine(server, fake).client;
      await machine.connect();
      await machine.publish({ groupId: GROUP_A, clientMessageId: 'isolation', data: data(1) });
      await human.loadCursors(GROUP_A);
      expect(held.version).toBe(2);
      expect(changed).toBe(false);
    } finally { held.close(); }
  });

  it('机器未配置时默认协商并合批，transient仍单发', async () => {
    const server = new BatchFakeServer();
    const { client } = createMachine(server, newFake(), { useDefaultBatch: true });
    await client.connect();
    expect(server.framesOfType<Json>('hello')[0]!.durableBatchMode).toBe('ordered_v1');
    const receipts = await Promise.all([1,2,3].map(n=>client.publish({ groupId: GROUP_A,
      clientMessageId: `default-${n}`, data: data(n) })));
    expect(receipts.every(r=>r.state==='accepted')).toBe(true);
    expect(server.calls).toHaveLength(1);
    expect(server.calls[0]!.itemIds).toEqual(['default-1','default-2','default-3']);
    await client.publish({ groupId: GROUP_A, clientMessageId: 'transient-default', deliveryClass: 'transient', data: data(4) });
    expect(server.calls).toHaveLength(1);
    expect(server.framesOfType<Json>('publish')).toHaveLength(1);
    expect(server.framesOfType<Json>('publish')[0]!.deliveryClass).toBe('transient');
  });

  it('机器显式false不协商合批并继续原单发路径', async () => {
    const server = new BatchFakeServer(); server.echoDurableBatch = false;
    const { client } = createMachine(server, newFake(), { durableBatch: false });
    await client.connect();
    expect(server.framesOfType<Json>('hello')[0]!.durableBatchMode).toBeUndefined();
    expect((await client.publish({ groupId: GROUP_A, clientMessageId: 'explicit-off', data: data(1) })).state).toBe('accepted');
    expect(server.calls).toHaveLength(0);
    expect(server.framesOfType<Json>('publish')).toHaveLength(1);
  });

  it('默认合批遇到不支持的服务端仍明确失败而不是偷偷单发', async () => {
    const server = new BatchFakeServer(); server.echoDurableBatch = false;
    const { client } = createMachine(server, newFake(), { useDefaultBatch: true });
    await expect(client.connect()).rejects.toMatchObject({ code: 'UNSUPPORTED_VERSION' });
    expect(server.calls).toHaveLength(0);
    expect(server.framesOfType<Json>('publish')).toHaveLength(0);
  });

  it('human旧路径完全不变：hello无机器字段，durable publish仍是单条publish帧', async () => {
    const server = new FakeAgmsgServer({ groups: [group('human')] });
    const built = makeHarness(server);
    clients.push(built.client);
    await built.client.connect();
    expect(built.client.linkState('group_message')).toBe('ready');

    const receipt = await built.client.publish({ groupId: 'agv_human', data: { type: 'human' } });
    expect(receipt.state).toBe('persisted');
    expect(server.publishes).toHaveLength(1);
    expect(server.publishes[0]!.t).toBe('publish');
    expect(server.framesOfType<Json>('call').filter((frame) => frame.operation === 'durable_batch_publish_v1'))
      .toHaveLength(0);

    const hello = server.framesOfType<Json>('hello')[0]!;
    expect(hello.identityKind).toBeUndefined();
    expect(hello.receiveGroupMessages).toBeUndefined();
    expect(hello.durableBatchMode).toBeUndefined();
    // 人端热点/目录同步仍按原路径执行。
    expect((await built.client.listGroups()).map((entry) => entry.groupId)).toEqual(['agv_human']);
  });
});
