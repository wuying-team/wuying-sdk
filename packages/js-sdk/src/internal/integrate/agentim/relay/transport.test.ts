/**
 * Transport-level tests: URL rules, reconnect backoff with full jitter,
 * heartbeat / presence lease and the bounded single-writer queue.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { RelayError } from './errors';
import { RELAY_DEFAULTS } from './protocol';
import { DEFAULT_RELAY_TIMING, RelayTransport, type RelayTransportOptions } from './transport/relay-transport';
import { defaultWebSocketFactory, resolveRelaySocketUrl, toWebSocketLike, type WebSocketLike } from './transport/websocket';
import { nodeWebSocketAvailable } from './transport/node-websocket';
import type { ConnectionState } from './types';
import { RequestDiagnostics, type RelayRequestDiagnostic } from './request-diagnostics';

describe('relay request timing', () => {
  it('records actual serialized writes without changing bytes or awaiting diagnostics', async () => {
    vi.useFakeTimers();
    const events: RelayRequestDiagnostic[] = [];
    const sink = new RequestDiagnostics(e => { events.push(e); throw new Error('logger must not affect send'); });
    const socket = new FakeSocket() as FakeSocket & { sendAsync: (text: string) => Promise<void> };
    const releases: (() => void)[] = [];
    socket.sendAsync = text => { socket.sent.push(text); return new Promise(resolve => releases.push(resolve)); };
    const h = makeHarness({ factory: () => socket });
    h.transport.start(); socket.open();
    const makeTrace = () => sink.create('same-request', 'session', 'instance', 123, Date.now(), Date.now(), () => Date.now());
    h.transport.send('unchanged-1', makeTrace());
    h.transport.send('unchanged-2', makeTrace());
    expect(events).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(20);
    expect(socket.sent).toEqual(['unchanged-1']);
    expect(events.filter(e => e.stage === 'write_started')).toHaveLength(1);
    releases[0](); await vi.advanceTimersByTimeAsync(10);
    expect(socket.sent).toEqual(['unchanged-1', 'unchanged-2']);
    const starts = events.filter(e => e.stage === 'write_started');
    expect(starts[1].elapsedUs).toBeGreaterThanOrEqual(20000);
    expect(starts[0].attempt).not.toBe(starts[1].attempt);
    releases[1](); await vi.advanceTimersByTimeAsync(10);
    expect(events.filter(e => e.stage === 'write_finished').map(e => [e.failed, e.writeBoundary])).toEqual([[false, 'async_completion'], [false, 'async_completion']]);
    expect(JSON.stringify(events)).not.toContain('unchanged');
    h.transport.stop(); sink.close();
  });

  it('labels browser send return honestly and bounds diagnostic memory', async () => {
    vi.useFakeTimers();
    const events: RelayRequestDiagnostic[] = [];
    const sink = new RequestDiagnostics(e => events.push(e));
    const h = makeHarness(); h.transport.start(); h.opened()[0].open();
    const trace = sink.create('req', 'session', 'instance', 1, Date.now(), Date.now(), () => Date.now());
    h.transport.send('secret-body', trace);
    await vi.advanceTimersByTimeAsync(20);
    expect(events.find(e => e.stage === 'write_finished')?.writeBoundary).toBe('api_return');
    for (let i = 0; i < 1000; i++) trace?.emit('enqueued');
    await vi.advanceTimersByTimeAsync(30);
    expect(events.at(-1)?.droppedEvents).toBe(872);
    expect(JSON.stringify(events)).not.toContain('secret-body');
    sink.close(); h.transport.stop();
    expect(new RequestDiagnostics().create('req', '', '', 1, 1, 1, () => 1)).toBeUndefined();
  });

  it('logs timed out writes and queued drops separately', async () => {
    vi.useFakeTimers();
    const events: RelayRequestDiagnostic[] = [];
    const sink = new RequestDiagnostics(e => events.push(e));
    const socket = new FakeSocket() as FakeSocket & { sendAsync: () => Promise<void> };
    socket.sendAsync = () => new Promise(() => undefined);
    const h = makeHarness({factory: () => socket, timing: {writeTimeoutMs: 20, initialBackoffMs: 10000}});
    h.transport.start(); socket.open();
    for (const id of ['first', 'second']) h.transport.send(id, sink.create(id, 's', 'i', 1, Date.now(), Date.now(), () => Date.now()));
    await vi.advanceTimersByTimeAsync(50);
    expect(events.some(e => e.requestId === 'first' && e.stage === 'write_finished' && e.failed)).toBe(true);
    expect(events.some(e => e.requestId === 'second' && e.stage === 'dropped_before_write')).toBe(true);
    expect(events.some(e => e.requestId === 'second' && e.stage === 'write_started')).toBe(false);
    h.transport.stop(); sink.close();
  });
});

class FakeSocket implements WebSocketLike {
  readyState = 0;
  sent: string[] = [];
  closeCalls = 0;
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

  constructor(private readonly onSend?: (data: string) => void) {}

  send(data: string): void {
    if (this.readyState !== 1) throw new Error('socket is not open');
    this.sent.push(data);
    this.onSend?.(data);
  }

  close(): void {
    this.closeCalls += 1;
    this.readyState = 3;
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  open(): void {
    this.readyState = 1;
    this.dispatch('open', {});
  }

  message(text: string): void {
    this.dispatch('message', { data: text });
  }

  drop(): void {
    this.readyState = 3;
    this.dispatch('close', {});
  }

  private dispatch(type: string, event: unknown): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
  }
}

interface Harness {
  transport: RelayTransport;
  sockets: (FakeSocket | Error)[];
  opened(): FakeSocket[];
  states: ConnectionState[];
  errors: RelayError[];
  heartbeat: () => number;
  gone: () => number;
  factoryCalls: () => number;
}

function makeHarness(
  options: {
    factory?: () => WebSocketLike;
    timing?: Partial<typeof DEFAULT_RELAY_TIMING>;
    random?: () => number;
    withHeartbeat?: boolean;
  } = {},
): Harness {
  const created: (FakeSocket | Error)[] = [];
  let heartbeatCount = 0;
  let goneCount = 0;
  const states: ConnectionState[] = [];
  const errors: RelayError[] = [];
  let calls = 0;
  const transportOptions: RelayTransportOptions = {
    url: 'wss://relay.test/relay/v1/ws',
    factory: () => {
      calls += 1;
      if (options.factory) return options.factory();
      const socket = new FakeSocket();
      created.push(socket);
      return socket;
    },
    timing: { ...DEFAULT_RELAY_TIMING, ...(options.timing ?? {}) },
    monotonicNow: () => Date.now(),
    random: options.random ?? (() => 0.5),
    onOpen: () => undefined,
    onFrame: () => undefined,
    onSocketGone: () => { goneCount += 1; },
    onStateChange: (state) => states.push(state),
    onHeartbeat: () => { heartbeatCount += 1; },
    onError: (error) => errors.push(error),
  };
  const transport = new RelayTransport(transportOptions);
  return {
    transport,
    sockets: created,
    opened: () => created.filter((entry): entry is FakeSocket => entry instanceof FakeSocket),
    states,
    errors,
    heartbeat: () => heartbeatCount,
    gone: () => goneCount,
    factoryCalls: () => calls,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('relay endpoint URL rules', () => {
  it('accepts wss and normalizes a bare origin to the documented path', () => {
    expect(resolveRelaySocketUrl('wss://relay.test/relay/v1/ws', false)).toBe('wss://relay.test/relay/v1/ws');
    expect(resolveRelaySocketUrl('wss://relay.test', false)).toBe('wss://relay.test/relay/v1/ws');
  });

  it('rejects tokens in the URL and insecure endpoints outside loopback', () => {
    expect(() => resolveRelaySocketUrl('wss://relay.test/relay/v1/ws?token=abc', false)).toThrowError(/query string/);
    expect(() => resolveRelaySocketUrl('wss://user:pass@relay.test/relay/v1/ws', false)).toThrowError(/credentials/);
    expect(() => resolveRelaySocketUrl('ws://relay.example.com/relay/v1/ws', true)).toThrowError(/loopback/);
    expect(() => resolveRelaySocketUrl('ws://127.0.0.1:18088/relay/v1/ws', false)).toThrowError(/allowInsecureLoopback/);
    expect(resolveRelaySocketUrl('ws://127.0.0.1:18088/relay/v1/ws', true)).toBe('ws://127.0.0.1:18088/relay/v1/ws');
    expect(() => resolveRelaySocketUrl('https://relay.test/relay/v1/ws', false)).toThrowError(/wss/);
    expect(() => resolveRelaySocketUrl('wss://relay.test/other', false)).toThrowError(/path/);
  });

  it('uses the built-in Node adapter when the runtime has no global WebSocket', () => {
    // Node 18 ships no global WebSocket. The frozen requirement is that the SDK
    // still works there, so the default factory must return the built-in adapter
    // rather than refusing and asking the integrator for a factory. The actual
    // handshake behaviour is covered by node-websocket.test.ts against a real
    // socket server.
    const globalObject = globalThis as { WebSocket?: unknown };
    const original = globalObject.WebSocket;
    try {
      delete globalObject.WebSocket;
      expect(nodeWebSocketAvailable()).toBe(true);
      const socket = defaultWebSocketFactory('ws://127.0.0.1:1/relay/v1/ws');
      expect(typeof socket.send).toBe('function');
      expect(typeof socket.close).toBe('function');
      expect(socket.readyState).not.toBe(3); // connecting, not refused
      socket.close();
    } finally {
      if (original !== undefined) globalObject.WebSocket = original;
    }
  });

  it('adapts the `on`/`onopen` socket styles', () => {
    const onStyle = {
      readyState: 1,
      send() {},
      close() {},
      on() {},
      off() {},
    };
    expect(() => toWebSocketLike(onStyle)).not.toThrow();
    const propertyStyle = { readyState: 1, send() {}, close() {}, onopen: null as null | (() => void) };
    expect(() => toWebSocketLike(propertyStyle)).not.toThrow();
    expect(() => toWebSocketLike({})).toThrowError(/send\/close/);
    expect(() => toWebSocketLike(null)).toThrowError(/WebSocket-like/);
  });
});

describe('reconnect backoff', () => {
  it('retries with full jitter, doubles the cap and resets after a welcome', () => {
    vi.useFakeTimers();
    // Every attempt fails before a socket exists.
    const harness = makeHarness({
      factory: () => { throw new Error('connect refused'); },
      random: () => 0.5,
      timing: { initialBackoffMs: 500, maxBackoffMs: 30000 },
    });
    harness.transport.start();
    expect(harness.factoryCalls()).toBe(1);
    // cap = 500 -> delay = 250 with random()=0.5
    vi.advanceTimersByTime(249);
    expect(harness.factoryCalls()).toBe(1);
    vi.advanceTimersByTime(1);
    expect(harness.factoryCalls()).toBe(2);
    // cap = 1000 -> delay = 500
    vi.advanceTimersByTime(499);
    expect(harness.factoryCalls()).toBe(2);
    vi.advanceTimersByTime(1);
    expect(harness.factoryCalls()).toBe(3);
    // cap = 2000 -> delay = 1000
    vi.advanceTimersByTime(999);
    expect(harness.factoryCalls()).toBe(3);
    vi.advanceTimersByTime(1);
    expect(harness.factoryCalls()).toBe(4);
    harness.transport.stop();
  });

  it('caps the backoff at maxBackoffMs', () => {
    vi.useFakeTimers();
    const harness = makeHarness({
      factory: () => { throw new Error('connect refused'); },
      random: () => 1,
      timing: { initialBackoffMs: 500, maxBackoffMs: 2000 },
    });
    harness.transport.start();
    // attempts 1..: caps 500, 1000, 2000, 2000, 2000
    const delays = [500, 1000, 2000, 2000];
    for (const delay of delays) {
      vi.advanceTimersByTime(delay);
    }
    expect(harness.factoryCalls()).toBe(5);
    harness.transport.stop();
  });

  it('resets the attempt counter after a valid welcome and reports reconnecting', () => {
    vi.useFakeTimers();
    const harness = makeHarness({ random: () => 0.5, timing: { initialBackoffMs: 500, maxBackoffMs: 30000 } });
    harness.transport.start();
    const first = harness.sockets[0] as FakeSocket;
    first.open();
    harness.transport.markReady();
    expect(harness.transport.isReady).toBe(true);
    first.drop();
    expect(harness.gone()).toBe(1);
    // First retry after a successful session uses the initial cap again.
    vi.advanceTimersByTime(250);
    expect(harness.factoryCalls()).toBe(2);
    harness.transport.stop();
    expect(harness.states).toContain('reconnecting');
  });

  it('stops reconnecting after stop() and never opens another socket', () => {
    vi.useFakeTimers();
    const harness = makeHarness({ random: () => 0.5 });
    harness.transport.start();
    expect(harness.factoryCalls()).toBe(1);
    harness.transport.stop();
    vi.advanceTimersByTime(60_000);
    expect(harness.factoryCalls()).toBe(1);
    expect(harness.transport.isReady).toBe(false);
    expect(() => harness.transport.send('{}')).toThrowError(/closed/);
  });
});

describe('heartbeat and presence lease', () => {
  it('pings every heartbeatMs and drops the session when the lease expires', () => {
    vi.useFakeTimers();
    const harness = makeHarness({ timing: { heartbeatMs: 15000, presenceLeaseMs: 45000 } });
    harness.transport.start();
    const socket = harness.sockets[0] as FakeSocket;
    socket.open();
    harness.transport.markReady();
    vi.advanceTimersByTime(15_000);
    expect(harness.heartbeat()).toBe(1);
    vi.advanceTimersByTime(15_000);
    expect(harness.heartbeat()).toBe(2);
    // An inbound frame renews the lease.
    socket.message('{"version":1,"type":"pong","frameId":"p","data":null}');
    vi.advanceTimersByTime(30_000);
    expect(harness.gone()).toBe(0);
    // No inbound traffic for the whole lease: the session is dropped.
    vi.advanceTimersByTime(15_000);
    expect(harness.gone()).toBe(1);
    expect(harness.errors.some((error) => error.code === 'CONNECTION_LOST')).toBe(true);
    harness.transport.stop();
  });

  it('does not heartbeat before a welcome', () => {
    vi.useFakeTimers();
    const harness = makeHarness();
    harness.transport.start();
    (harness.sockets[0] as FakeSocket).open();
    vi.advanceTimersByTime(60_000);
    expect(harness.heartbeat()).toBe(0);
    harness.transport.stop();
  });
});

describe('single-writer queue', () => {
  it('fails closed when the frame budget is exceeded', () => {
    const harness = makeHarness({ timing: { outboundQueueFrames: 4, outboundQueueBytes: 1024 * 1024 } });
    harness.transport.start();
    (harness.sockets[0] as FakeSocket).open();
    for (let i = 0; i < 4; i += 1) harness.transport.send(`frame-${i}`);
    expect(() => harness.transport.send('frame-4')).toThrowError(/queue is full/);
    try {
      harness.transport.send('frame-4');
    } catch (error) {
      expect((error as RelayError).code).toBe('BUSY');
    }
    harness.transport.stop();
  });

  it('fails closed when the byte budget is exceeded', () => {
    const harness = makeHarness({ timing: { outboundQueueFrames: 128, outboundQueueBytes: 300_000 } });
    harness.transport.start();
    (harness.sockets[0] as FakeSocket).open();
    const big = 'a'.repeat(150_000);
    harness.transport.send(big);
    harness.transport.send(big);
    expect(() => harness.transport.send(big)).toThrowError(/queue is full/);
    harness.transport.stop();
  });

  it('writes one frame at a time, in order', async () => {
    const harness = makeHarness();
    harness.transport.start();
    const socket = harness.sockets[0] as FakeSocket;
    socket.open();
    harness.transport.send('one');
    harness.transport.send('two');
    harness.transport.send('three');
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(socket.sent).toEqual(['one', 'two', 'three']);
    harness.transport.stop();
  });

  it('已握手连接在写超时后断开', async () => {
    vi.useFakeTimers();
    const stuck = new FakeSocket();
    (stuck as unknown as { sendAsync: (data: string) => Promise<void> }).sendAsync = () => new Promise<void>(() => undefined);
    const harness = makeHarness({ factory: () => stuck, timing: { writeTimeoutMs: 5000 } });
    harness.transport.start();
    stuck.open();
    // 隔离写超时，避免与同为 5 秒的 hello 超时竞争。
    harness.transport.markReady();
    harness.transport.send('never-written');
    await vi.advanceTimersByTimeAsync(5000);
    expect(harness.errors.some((error) => /write timed out/.test(error.message))).toBe(true);
    expect(harness.gone()).toBe(1);
    harness.transport.stop();
  });

  it('refuses to write frames while the socket is not open', () => {
    const harness = makeHarness();
    harness.transport.start();
    const socket = harness.sockets[0] as FakeSocket;
    socket.open();
    socket.readyState = 2; // closing
    expect(() => harness.transport.send('x')).toThrowError(/not connected/);
    harness.transport.stop();
  });
});

describe('default timing', () => {
  it('uses the frozen defaults from relay-defaults.json', () => {
    expect(DEFAULT_RELAY_TIMING.heartbeatMs).toBe(RELAY_DEFAULTS.heartbeatMs);
    expect(DEFAULT_RELAY_TIMING.presenceLeaseMs).toBe(RELAY_DEFAULTS.presenceLeaseMs);
    expect(DEFAULT_RELAY_TIMING.writeTimeoutMs).toBe(RELAY_DEFAULTS.writeTimeoutMs);
    expect(DEFAULT_RELAY_TIMING.initialBackoffMs).toBe(RELAY_DEFAULTS.reconnectInitialBackoffMs);
    expect(DEFAULT_RELAY_TIMING.maxBackoffMs).toBe(RELAY_DEFAULTS.reconnectMaxBackoffMs);
    expect(DEFAULT_RELAY_TIMING.outboundQueueFrames).toBe(RELAY_DEFAULTS.outboundQueueFrames);
    expect(DEFAULT_RELAY_TIMING.outboundQueueBytes).toBe(RELAY_DEFAULTS.outboundQueueBytes);
    expect(DEFAULT_RELAY_TIMING.heartbeatMs).toBe(15_000);
    expect(DEFAULT_RELAY_TIMING.presenceLeaseMs).toBe(45_000);
  });
});


describe('重连发送队列代次隔离', () => {
  it.each(['resolve', 'reject'] as const)('旧连接延迟 %s 不阻塞或破坏新连接发送', async outcome => {
    vi.useFakeTimers();
    let finish!: () => void; let fail!: (error: Error) => void;
    const old = new FakeSocket() as FakeSocket & { sendAsync: (text: string) => Promise<void> };
    old.sendAsync = text => {
      old.sent.push(text);
      return new Promise<void>((resolve, reject) => { finish = resolve; fail = reject; });
    };
    const current = new FakeSocket(); let calls = 0;
    const h = makeHarness({ factory: () => calls++ === 0 ? old : current, random: () => 0 });
    h.transport.start(); old.open(); h.transport.markReady();
    h.transport.send('old-inflight'); h.transport.send('old-queued'); old.drop();
    await vi.advanceTimersByTimeAsync(1);
    current.open(); h.transport.markReady();
    h.transport.send('new-hello'); h.transport.send('new-request');
    await vi.advanceTimersByTimeAsync(1);
    // 新队列必须立即推进，不能等旧异步写超时或完成。
    expect(current.sent).toEqual(['new-hello', 'new-request']);
    const errors = h.errors.length;
    if (outcome === 'resolve') finish(); else fail(new Error('old write failed'));
    await vi.advanceTimersByTimeAsync(1);
    expect(h.transport.isReady).toBe(true);
    expect(h.gone()).toBe(1); expect(h.errors).toHaveLength(errors);
    expect(h.transport.pendingWrites).toBe(0);
    expect((h.transport as unknown as { queueBytes: number }).queueBytes).toBe(0);
    h.transport.send('new-next'); await vi.advanceTimersByTimeAsync(1);
    expect(current.sent).toEqual(['new-hello', 'new-request', 'new-next']);
    expect(old.sent).toEqual(['old-inflight']);
    h.transport.stop(); expect(vi.getTimerCount()).toBe(0);
  });
});
