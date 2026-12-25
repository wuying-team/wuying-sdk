import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DATA_LIMIT_MODE_256K_V1,
  DRAIN_MODE_V1,
  STREAM_BATCH_MODE_ORDERED_V1,
  STREAM_BATCH_OPERATION,
  STREAM_MODE_REPLAY_V1,
} from './protocol';
import {
  DEFAULT_DURABLE_BATCH_OPTIONS,
  DURABLE_BATCH_MAX_REQUEST_BYTES,
} from './durable-batch';
import { DurableBatchSender } from './durable-batch-sender';
import { StreamReceive } from './stream';
import { AgMessageClient } from './client';
import { IndexedDbAgMessageStore } from './store';
import { FakeAgmsgServer } from './testing/fake-agmsg-server';
import { createFakeIndexedDb } from './testing/fake-indexeddb';
import { GROUP_A, group, makeHarness, type Harness } from './testing/test-harness';
import type { WebSocketFactory, WebSocketLike } from './transport/websocket';

const clients: Array<{ close(): Promise<void> }> = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const client of clients.splice(0)) await client.close();
});

interface BatchRequestFrame {
  frameId: string;
  operation: string;
  request: {
    groupId: string;
    streamId: string;
    items: Array<{
      clientMessageId: string;
      stream: { id: string; phase: string; seq: string; issuedAtMs: number };
    }>;
  };
}

function createScriptedStreamBatchFactory(
  onBatch: (send: (obj: unknown) => void, frame: BatchRequestFrame) => void,
): WebSocketFactory {
  return () => {
    const listeners = new Map<string, Set<(event: unknown) => void>>();
    const dispatch = (type: string, event: unknown) => {
      for (const fn of [...(listeners.get(type) ?? [])]) fn(event);
    };
    const send = (obj: unknown) => {
      queueMicrotask(() => dispatch('message', { data: JSON.stringify(obj) }));
    };
    const socket = {
      readyState: 1,
      addEventListener: (type: string, listener: (event: unknown) => void) => {
        const set = listeners.get(type) ?? new Set();
        set.add(listener);
        listeners.set(type, set);
      },
      removeEventListener: (type: string, listener: (event: unknown) => void) => {
        listeners.get(type)?.delete(listener);
      },
      close: () => {
        socket.readyState = 3;
        queueMicrotask(() => dispatch('close', { code: 1000, reason: '' }));
      },
      send: (data: string) => {
        const frame = JSON.parse(data) as Record<string, unknown>;
        if (frame.t === 'hello') {
          send({
            t: 'welcome',
            v: 1,
            sessionId: 'sess-rf',
            userId: 'u1',
            platformId: 5,
            clientType: 'web',
            serverTimeMs: Date.now(),
            capability: 'virtual_group_v1',
            streamMode: STREAM_MODE_REPLAY_V1,
            streamBatchMode: STREAM_BATCH_MODE_ORDERED_V1,
            drainMode: DRAIN_MODE_V1,
            dataLimitMode: DATA_LIMIT_MODE_256K_V1,
            maxPublishDataBytes: 262144,
          });
          return;
        }
        if (frame.t === 'ping') {
          send({ t: 'pong', tsMs: frame.tsMs });
          return;
        }
        if (frame.t === 'call') {
          const cf = frame as unknown as BatchRequestFrame;
          if (cf.operation === STREAM_BATCH_OPERATION) {
            onBatch(send, cf);
            return;
          }
          if (cf.operation === 'list_virtual_groups') {
            send({ t: 'call_result', frameId: cf.frameId, operation: cf.operation, result: { groups: [], nextCursor: '' } });
            return;
          }
        }
      },
    };
    queueMicrotask(() => dispatch('open', {}));
    return socket as WebSocketLike;
  };
}

function replyAccepted(send: (obj: unknown) => void, frame: BatchRequestFrame) {
  const { items } = frame.request;
  let prev = 0n;
  for (let i = 0; i < items.length; i += 1) {
    const seq = BigInt(items[i]!.stream.seq);
    if ((i > 0 && seq !== prev + 1n) || (items[i]!.stream.phase === 'end' && i !== items.length - 1)) {
      send({ t: 'error', frameId: frame.frameId, code: 'INVALID_ARGUMENT', message: 'bad batch', retryable: false });
      return;
    }
    prev = seq;
  }
  send({
    t: 'call_result',
    frameId: frame.frameId,
    operation: STREAM_BATCH_OPERATION,
    result: {
      groupId: frame.request.groupId,
      conversationId: `agc_${frame.request.groupId.slice(4)}`,
      streamId: frame.request.streamId,
      state: 'accepted',
      items: items.map((it) => ({
        clientMessageId: it.clientMessageId,
        serverMessageId: `srv-${it.clientMessageId}`,
        seq: it.stream.seq,
        phase: it.stream.phase,
      })),
    },
  });
}

function makeStreamBatchClient(factory: WebSocketFactory) {
  const fake = createFakeIndexedDb();
  const client = new AgMessageClient({
    gateway: 'https://example.test',
    credentials: async () => ({ token: 'tok' }),
    streaming: true,
    initialSync: { waitForAllGroups: true },
    advanced: {
      webSocketFactory: factory,
      indexedDBFactory: fake.factory,
      timing: { reconcileIntervalMs: 0, heartbeatMs: 0 },
    },
  });
  clients.push(client);
  return { client, fake };
}

describe('JS SDK review fixes regression tests', () => {
  it('batches phase=end strictly behind queued delta in 1 RTT without CONFLICT', async () => {
    const receivedBatches: string[][] = [];
    let releaseFirst!: () => void;
    let resolveFirstInFlight!: () => void;
    const firstInFlight = new Promise<void>((resolve) => { resolveFirstInFlight = resolve; });
    let callCount = 0;
    const factory = createScriptedStreamBatchFactory((send, frame) => {
      callCount += 1;
      receivedBatches.push(frame.request.items.map((it) => `${it.stream.phase}:${it.stream.seq}`));
      if (callCount === 1) {
        resolveFirstInFlight();
        void new Promise<void>((r) => { releaseFirst = r; }).then(() => replyAccepted(send, frame));
        return;
      }
      replyAccepted(send, frame);
    });

    const { client } = makeStreamBatchClient(factory);
    await client.connect();

    const p1 = client.publishStream({ groupId: GROUP_A, streamId: 'st-order', phase: 'start', clientMessageId: 's1', data: { type: 't', k: 1 } });
    await firstInFlight;
    const p2 = client.publishStream({ groupId: GROUP_A, streamId: 'st-order', phase: 'delta', clientMessageId: 's2', data: { type: 't', k: 2 } });
    const p3 = client.publishStream({ groupId: GROUP_A, streamId: 'st-order', phase: 'end', clientMessageId: 's3', data: { type: 't', k: 3 } });
    await Promise.resolve();
    releaseFirst();

    await expect(Promise.all([p1, p2, p3])).resolves.toHaveLength(3);
    expect(receivedBatches).toEqual([['start:1'], ['delta:2', 'end:3']]);
  });

  it('widens default Stage-3 durable seal cap to 480 KiB while honoring explicit maxRequestBytes', () => {
    const dummyPorts = {
      isOnline: () => false,
      call: async () => { throw new Error('unused'); },
      newFrameId: () => 'f',
      now: () => 0,
      random: () => 0.5,
      report: () => undefined,
    };
    const defaultSender = new DurableBatchSender({
      store: {} as never,
      options: { ...DEFAULT_DURABLE_BATCH_OPTIONS },
      ownerId: 'o1',
      ports: dummyPorts,
      explicitMaxRequestBytes: false,
    });
    defaultSender.setNegotiatedDataLimit(true, 262144);
    expect((defaultSender as unknown as { effectiveMaxRequestBytes(): number }).effectiveMaxRequestBytes())
      .toBe(DURABLE_BATCH_MAX_REQUEST_BYTES);

    const explicitSender = new DurableBatchSender({
      store: {} as never,
      options: { ...DEFAULT_DURABLE_BATCH_OPTIONS, maxRequestBytes: 192 * 1024 },
      ownerId: 'o2',
      ports: dummyPorts,
      explicitMaxRequestBytes: true,
    });
    explicitSender.setNegotiatedDataLimit(true, 262144);
    expect((explicitSender as unknown as { effectiveMaxRequestBytes(): number }).effectiveMaxRequestBytes())
      .toBe(262144 + 4096);
  });

  it('splits duplicate clientMessageId behind in-flight stream batch without failing the stream', async () => {
    const batchCounts: number[] = [];
    let releaseFirst!: () => void;
    let resolveFirstInFlight!: () => void;
    const firstInFlight = new Promise<void>((resolve) => { resolveFirstInFlight = resolve; });
    let callCount = 0;
    const factory = createScriptedStreamBatchFactory((send, frame) => {
      callCount += 1;
      batchCounts.push(frame.request.items.length);
      if (callCount === 1) {
        resolveFirstInFlight();
        void new Promise<void>((r) => { releaseFirst = r; }).then(() => replyAccepted(send, frame));
        return;
      }
      replyAccepted(send, frame);
    });

    const { client } = makeStreamBatchClient(factory);
    await client.connect();

    const p1 = client.publishStream({ groupId: GROUP_A, streamId: 'st-dup', phase: 'start', clientMessageId: 'd1', data: { type: 't', k: 1 } });
    await firstInFlight;
    const p2a = client.publishStream({ groupId: GROUP_A, streamId: 'st-dup', phase: 'delta', clientMessageId: 'd2', data: { type: 't', k: 2 } });
    const p2b = client.publishStream({ groupId: GROUP_A, streamId: 'st-dup', phase: 'delta', clientMessageId: 'd2', data: { type: 't', k: 2 } });
    await Promise.resolve();
    releaseFirst();

    await expect(Promise.all([p1, p2a, p2b])).resolves.toHaveLength(3);
    expect(batchCounts).toEqual([1, 1]);
  });

  it('keeps unresolved end id when settling only the delta of a prior unknown [delta, end] batch', async () => {
    const factory = createScriptedStreamBatchFactory((send, frame) => {
      replyAccepted(send, frame);
    });
    const { client } = makeStreamBatchClient(factory);
    await client.connect();

    const store = (client as unknown as { store: IndexedDbAgMessageStore }).store;
    await client.publishStream({ groupId: GROUP_A, streamId: 'st-part', phase: 'start', clientMessageId: 'p1', data: { type: 't', k: 1 } });
    const d2 = { clientMessageId: 'p2', groupId: GROUP_A, conversationId: '', deliveryClass: 'transient' as const, data: { type: 't', k: 2 }, dataHash: 'h2', createdAtMs: Date.now(), serverMessageId: '', seq: null, persisted: false, accepted: false, state: '' };
    const e3 = { ...d2, clientMessageId: 'p3', data: { type: 't', k: 3 }, dataHash: 'h3' };
    await store.beginStreamBatch([
      { groupId: GROUP_A, streamId: 'st-part', phase: 'delta', issuedAtMs: Date.now(), nowMs: Date.now(), dataBytes: 8, envelope: d2 },
      { groupId: GROUP_A, streamId: 'st-part', phase: 'end', issuedAtMs: Date.now(), nowMs: Date.now(), dataBytes: 8, envelope: e3 },
    ]);
    const env2 = (await store.loadOutbound('p2'))!;
    await (client as unknown as { settleStreamState(env: unknown, status: null): Promise<void> }).settleStreamState(env2, null);
    const st = await store.loadStreamSend(GROUP_A, 'st-part');
    expect(st?.unresolvedClientMessageIds).toEqual(['p3']);
    expect(st?.unresolvedClientMessageId).toBe('p3');
  });

  it('backs off tail silence probes at 8s / +16s / +32s and stops after 3', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-21T00:00:00Z'));
    const historyCalls: number[] = [];
    const sr = new StreamReceive({
      packet: () => undefined,
      lifecycle: () => undefined,
      error: () => undefined,
      history: async (q) => {
        historyCalls.push(Date.now());
        return {
          state: {
            groupId: q.groupId,
            senderUserId: q.senderUserId,
            streamId: q.streamId,
            status: 'active',
            minSeq: '1',
            maxSeq: '1',
            updatedAtMs: Date.now(),
            expiresAtMs: Date.now() + 60_000,
          },
          nextAfterSeq: '1',
          more: false,
          records: [],
        };
      },
      fence: () => ({ epoch: 1, generation: 1 }),
    });

    sr.receive({
      t: 'delivery',
      groupId: GROUP_A,
      messageId: 'm1',
      clientMessageId: 'c1',
      senderUserId: 'u2',
      deliveryClass: 'transient',
      seq: null,
      data: { k: 1 },
      stream: { id: 'st-sil', phase: 'start', seq: '1', issuedAtMs: Date.now() },
    });

    await vi.advanceTimersByTimeAsync(6_000);
    expect(historyCalls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2_000); // 8s
    expect(historyCalls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(14_000); // 22s (+14s < 16s)
    expect(historyCalls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2_000); // 24s (+16s)
    expect(historyCalls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(30_000); // 54s (+30s < 32s)
    expect(historyCalls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(2_000); // 56s (+32s)
    expect(historyCalls).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(120_000); // stays capped at 3
    expect(historyCalls).toHaveLength(3);
    sr.close();
  });

  it('guards short reconnect behind everReady and consumes lastDisconnectedAtMs once', async () => {
    const server = new FakeAgmsgServer({ groups: [group('a')] });
    const h: Harness = makeHarness(server, createFakeIndexedDb(), { timing: { reconcileIntervalMs: 0 } });
    clients.push(h.client);
    const clientAny = h.client as unknown as {
      everReady: boolean;
      lastDisconnectedAtMs: number;
      groupHandshakeDone: boolean;
    };
    clientAny.groupHandshakeDone = true;
    clientAny.everReady = false;
    clientAny.lastDisconnectedAtMs = Date.now();
    await h.client.connect();
    expect(clientAny.lastDisconnectedAtMs).toBe(0);
  });

  it('returns per-item retry metadata on stream batch OVERLOADED and allows retry + end', async () => {
    let batchCalls = 0;
    const factory = createScriptedStreamBatchFactory((send, frame) => {
      batchCalls += 1;
      if (batchCalls === 1) {
        send({ t: 'error', frameId: frame.frameId, code: 'OVERLOADED', message: 'busy', retryable: true });
        return;
      }
      replyAccepted(send, frame);
    });
    const { client } = makeStreamBatchClient(factory);
    await client.connect();

    let caught: unknown;
    try {
      await client.publishStream({ groupId: GROUP_A, streamId: 'st-ovl', phase: 'start', data: { type: 't', p: '1' } });
    } catch (e) {
      caught = e;
    }
    const err = caught as { code?: string; clientMessageId?: string; retry?: { clientMessageId?: string; groupId?: string } };
    expect(err.code).toBe('OVERLOADED');
    expect(err.clientMessageId).toBeTruthy();
    expect(err.retry?.clientMessageId).toBe(err.clientMessageId);
    expect(err.retry?.groupId).toBe(GROUP_A);

    // Retry exact packet with surfaced ID, then end the stream cleanly.
    const rec1 = await client.publishStream({
      groupId: GROUP_A, streamId: 'st-ovl', phase: 'start',
      clientMessageId: err.clientMessageId!, data: { type: 't', p: '1' },
    });
    expect(rec1.state).toBe('accepted');
    const rec2 = await client.publishStream({ groupId: GROUP_A, streamId: 'st-ovl', phase: 'end', data: { type: 't', p: 'done' } });
    expect(rec2.state).toBe('accepted');
  });

  it('never hangs promises or freezes lane when IndexedDB fails during batch rejection settle', async () => {
    let rejectOnce = true;
    const factory = createScriptedStreamBatchFactory((send, frame) => {
      if (rejectOnce) {
        rejectOnce = false;
        send({ t: 'error', frameId: frame.frameId, code: 'INVALID_ARGUMENT', message: 'bad frame', retryable: false });
        return;
      }
      replyAccepted(send, frame);
    });
    const { client } = makeStreamBatchClient(factory);
    await client.connect();

    const clientAny = client as unknown as {
      store: { settleStreamBatch?: (...args: unknown[]) => Promise<void> };
      streamBatchLanes: Map<string, { inFlight: boolean }>;
    };
    const origSettle = clientAny.store.settleStreamBatch!.bind(clientAny.store);
    let throwSettleOnce = true;
    clientAny.store.settleStreamBatch = async (...args: unknown[]) => {
      if (throwSettleOnce) {
        throwSettleOnce = false;
        throw new Error('indexeddb write failed');
      }
      return origSettle(...args);
    };

    const p1 = client.publishStream({ groupId: GROUP_A, streamId: 'st-idb', phase: 'start', data: { type: 't', p: '1' } });
    const p2 = client.publishStream({ groupId: GROUP_A, streamId: 'st-idb-2', phase: 'start', data: { type: 't', p: '2' } });

    const r1 = await p1.catch((e: { code?: string }) => e);
    expect((r1 as { code?: string }).code).toBe('PERSISTENCE_UNKNOWN');
    const r2 = await p2;
    expect(r2.state).toBe('accepted');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(clientAny.streamBatchLanes.size).toBe(0);
  });

  it('respects explicit waitForAllGroups on short reconnect', async () => {
    let listCalls = 0;
    const groupA = group('a');
    const groupB = group('b');
    const factory: WebSocketFactory = () => {
      const listeners = new Map<string, Set<(event: unknown) => void>>();
      const dispatch = (type: string, event: unknown) => {
        for (const fn of [...(listeners.get(type) ?? [])]) fn(event);
      };
      const send = (obj: unknown) => {
        queueMicrotask(() => dispatch('message', { data: JSON.stringify(obj) }));
      };
      const socket = {
        readyState: 1,
        addEventListener: (type: string, listener: (event: unknown) => void) => {
          const set = listeners.get(type) ?? new Set();
          set.add(listener);
          listeners.set(type, set);
        },
        removeEventListener: (type: string, listener: (event: unknown) => void) => {
          listeners.get(type)?.delete(listener);
        },
        close: () => {
          socket.readyState = 3;
          queueMicrotask(() => dispatch('close', { code: 1000, reason: '' }));
        },
        send: (data: string) => {
          const frame = JSON.parse(data) as Record<string, unknown>;
          if (frame.t === 'hello') {
            send({
              t: 'welcome', v: 1, sessionId: 'sess-w', userId: 'u1',
              platformId: 5, clientType: 'web', serverTimeMs: Date.now(),
              capability: 'virtual_group_v1',
            });
          } else if (frame.t === 'ping') {
            send({ t: 'pong', tsMs: frame.tsMs });
          } else if (frame.t === 'history_get') {
            send({
              t: 'history_page', frameId: frame.frameId, groupId: frame.groupId,
              snapshotMaxSeq: '0', nextAfterSeq: '0', more: false, records: [],
            });
          } else if (frame.t === 'call' && frame.operation === 'list_virtual_groups') {
            listCalls += 1;
            const groups = listCalls >= 2 ? [groupA, groupB] : [groupA];
            send({
              t: 'call_result', frameId: frame.frameId, operation: 'list_virtual_groups',
              result: { groups, nextCursor: '' },
            });
          }
        },
      };
      queueMicrotask(() => dispatch('open', {}));
      return socket as WebSocketLike;
    };
    const fake = createFakeIndexedDb();
    const client = new AgMessageClient({
      gateway: 'https://example.test',
      credentials: async () => ({ token: 'tok' }),
      initialSync: { waitForAllGroups: true },
      advanced: {
        webSocketFactory: factory,
        indexedDBFactory: fake.factory,
        timing: { reconcileIntervalMs: 0, heartbeatMs: 0 },
      },
    });
    clients.push(client);
    await client.connect();

    const clientAny = client as unknown as {
      everReady: boolean;
      lastDisconnectedAtMs: number;
      connectionGeneration: number;
      groupHandshakeDone: boolean;
      runFullInitialSync: (gen: number) => Promise<void>;
    };
    clientAny.everReady = true;
    clientAny.groupHandshakeDone = true;
    clientAny.lastDisconnectedAtMs = Date.now() - 1_000;
    await clientAny.runFullInitialSync(clientAny.connectionGeneration);

    expect(listCalls).toBe(2);
    const progress = client.getInitialSyncProgress();
    expect(progress.discoveryComplete).toBe(true);
    expect(progress.discoveredGroups).toBe(2);
  });

  it('rejects queued delta promises cleanly when close() is called while start is in flight', async () => {
    let resolveInFlight!: () => void;
    const inFlight = new Promise<void>((resolve) => { resolveInFlight = resolve; });
    const factory = createScriptedStreamBatchFactory((_send, _frame) => {
      // Hold start batch open so delta stays queued in lane.pending.
      resolveInFlight();
    });
    const { client } = makeStreamBatchClient(factory);
    await client.connect();

    const pStart = client.publishStream({ groupId: GROUP_A, streamId: 'st-close', phase: 'start', data: { type: 't', p: '1' } });
    await inFlight;
    const pDelta = client.publishStream({ groupId: GROUP_A, streamId: 'st-close', phase: 'delta', data: { type: 't', p: '2' } });

    const deltaOutcome = pDelta.catch((e: { code?: string; message?: string }) => e);
    const startOutcome = pStart.catch((e: { code?: string }) => e);
    await client.close();

    const dErr = await deltaOutcome;
    const sErr = await startOutcome;
    expect((dErr as { message?: string }).message).toContain('closed');
    expect((sErr as { code?: string }).code).toBe('PERSISTENCE_UNKNOWN');
    const clientAny = client as unknown as { streamBatchLanes: Map<string, unknown> };
    expect(clientAny.streamBatchLanes.size).toBe(0);
  });
});
