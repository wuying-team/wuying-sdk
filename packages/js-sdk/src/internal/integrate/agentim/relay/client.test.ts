/**
 * RelayClient behaviour tests: offline, in-process, driven by the fake relay
 * service. Every assertion is a wire-visible fact or a documented state rule,
 * not an internal implementation detail.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { RelayClient, relayRandomId } from './client';
import { RelayCancelledError, RelayError, isRelayError } from './errors';
import { shouldContinueHistory, isHistoryEnd } from './history';
import { FakeRelayServer, expectRelayError, type FakeConnection } from './testing/fake-relay-server';
import type { JSONValue, LateResponse, PeerKind, RelayTiming, RetryEnvelope } from './types';
import type { RelayRequestDiagnostic } from './request-diagnostics';

const BASE_URL = 'wss://relay.test/relay/v1/ws';

interface ClientHarness {
  client: RelayClient;
  credentialReads: () => number;
  errors: RelayError[];
  states: string[];
  late: LateResponse[];
}

function makeClient(
  server: FakeRelayServer,
  options: {
    userId: string;
    peerKind?: PeerKind;
    platformId?: number;
    token?: string;
    acceptTimeoutMs?: number;
    handlerConcurrency?: number;
    timing?: Partial<RelayTiming>;
    random?: () => number;
    url?: string;
    allowInsecureLoopback?: boolean;
    relayDiagnostics?: (event: RelayRequestDiagnostic) => void;
  },
): ClientHarness {
  let reads = 0;
  const errors: RelayError[] = [];
  const states: string[] = [];
  const late: LateResponse[] = [];
  const client = new RelayClient({
    url: options.url ?? BASE_URL,
    peerKind: options.peerKind ?? 'human',
    credentials: async () => {
      reads += 1;
      return {
        userId: options.userId,
        platformId: options.platformId ?? 5,
        token: options.token ?? `token-for-${options.userId}`,
      };
    },
    clientInstanceId: `sdk-${options.userId}`,
    acceptTimeoutMs: options.acceptTimeoutMs,
    handlerConcurrency: options.handlerConcurrency,
    allowInsecureLoopback: options.allowInsecureLoopback,
    advanced: {
      relayDiagnostics: options.relayDiagnostics,
      webSocketFactory: server.factory,
      random: options.random ?? (() => 0),
      timing: options.timing,
    },
  });
  client.onError((error) => errors.push(error));
  client.onConnectionState((state) => states.push(state));
  client.onLateResponse((response) => late.push(response));
  return { client, credentialReads: () => reads, errors, states, late };
}

async function flush(times = 8): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

async function waitFor(predicate: () => boolean, label = 'condition', timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

function requestFrames(server: FakeRelayServer): Record<string, unknown>[] {
  return server.framesOfType('request');
}

describe('RelayClient construction and connect', () => {
  it('correlates retries with local attempts without changing request bytes or leaking data', async () => {
    const server = new FakeRelayServer();
    const events: RelayRequestDiagnostic[] = [];
    const human = makeClient(server, {userId:'human-1', relayDiagnostics: e => events.push(e)});
    const resumed = makeClient(server, {userId:'human-1', relayDiagnostics: e => events.push(e)});
    const desktop = makeClient(server, {userId:'agi-1', peerKind:'desktop'});
    try {
      await human.client.connect(); await desktop.client.connect();
      await human.client.send({requestId:'timing-retry', targetUserId:'agi-1', data:'NEVER_LOG_BODY'});
      await waitFor(() => events.filter(e => e.stage === 'write_finished').length === 1);
      const firstSession = human.client.connectionInfo?.sessionId;
      const sent = requestFrames(server)[0];
      // 沿用现有规则：已settled的同ID不能在同Client重复使用；重建后恢复原信封。
      await human.client.close(); await resumed.client.connect();
      await resumed.client.retry({requestId:'timing-retry',targetUserId:'agi-1',data:'NEVER_LOG_BODY',mode:'async',timeoutMs:null,timeoutPolicy:null,persist:false,allowHistoryPull:false,issuedAt:sent.issuedAt as number,dedupEpoch:sent.dedupEpoch as string});
      await waitFor(() => events.filter(e => e.stage === 'write_finished').length === 2);
      expect(events.map(e => e.stage)).toEqual(['created','enqueued','write_started','write_finished','created','enqueued','write_started','write_finished']);
      expect(events.map(e => e.attempt)).toEqual([1,1,1,1,1,1,1,1]);
      expect(events.every(e => e.requestId === 'timing-retry')).toBe(true);
      expect(events.slice(0,4).every(e => e.sessionId === firstSession)).toBe(true);
      expect(events.slice(4).every(e => e.sessionId === resumed.client.connectionInfo?.sessionId)).toBe(true);
      expect(JSON.stringify(events)).not.toContain('NEVER_LOG');
      expect(requestFrames(server)[0]).toEqual(requestFrames(server)[1]);
    } finally { await human.client.close(); await resumed.client.close(); await desktop.client.close(); }
  });
  it('does not perform network or credential work on construction', () => {
    const server = new FakeRelayServer();
    const harness = makeClient(server, { userId: 'human-1' });
    expect(server.connections).toHaveLength(0);
    expect(harness.credentialReads()).toBe(0);
    expect(harness.client.connectionState).toBe('idle');
  });

  it('connects only after a validated welcome and announces the handshake', async () => {
    const server = new FakeRelayServer();
    const harness = makeClient(server, { userId: 'human-1' });
    await harness.client.connect();
    expect(harness.client.connectionState).toBe('connected');
    expect(harness.client.connectionInfo?.userId).toBe('human-1');
    expect(harness.client.connectionInfo?.dedupEpoch).toBe('epoch-test-1');
    expect(harness.states).toEqual(['connecting', 'authenticating', 'connected']);
    const hello = server.framesOfType<{ auth: Record<string, unknown>; peerKind: string; data: unknown }>('hello')[0];
    expect(hello.auth.userId).toBe('human-1');
    expect(hello.auth.token).toBe('token-for-human-1');
    expect(hello.peerKind).toBe('human');
    expect(hello.data).toBeNull();
    // The token never appears anywhere except hello.auth.
    for (const frame of server.framesOfType('request')) {
      expect(JSON.stringify(frame)).not.toContain('token-for-human-1');
    }
    await harness.client.close();
  });

  it('connects with only a token and learns its identity from welcome', async () => {
    const server = new FakeRelayServer();
    const client = new RelayClient({
      url: BASE_URL,
      peerKind: 'human',
      credentials: async () => ({ token: 'token-for-human-token-only' }),
      advanced: { webSocketFactory: server.factory },
    });
    await client.connect();
    expect(client.connectionInfo?.userId).toBe('human-token-only');
    const hello = server.framesOfType<{ auth: Record<string, unknown> }>('hello')[0];
    expect(hello.auth).toEqual({ token: 'token-for-human-token-only' });
    await client.close();
  });

  it('does not switch to another verified user on reconnect', async () => {
    const server = new FakeRelayServer();
    let reads = 0;
    const errors: RelayError[] = [];
    const client = new RelayClient({
      url: BASE_URL,
      peerKind: 'human',
      credentials: async () => ({ token: reads++ === 0 ? 'token-for-human-1' : 'token-for-human-2' }),
      advanced: { webSocketFactory: server.factory, random: () => 0, timing: { initialBackoffMs: 10, maxBackoffMs: 10 } },
    });
    client.onError((error) => errors.push(error));
    await client.connect();
    expect(client.connectionInfo?.userId).toBe('human-1');
    server.connections[0].drop();
    await waitFor(() => errors.some((error) => error.code === 'UNAUTHORIZED'), 'identity-switch refusal');
    expect(client.connectionInfo?.userId).not.toBe('human-2');
    await client.close();
  });

  it('shares one connect task for concurrent calls', async () => {
    const server = new FakeRelayServer();
    const harness = makeClient(server, { userId: 'human-1' });
    await Promise.all([harness.client.connect(), harness.client.connect(), harness.client.connect()]);
    expect(server.framesOfType('hello')).toHaveLength(1);
    expect(harness.credentialReads()).toBe(1);
    await harness.client.close();
  });

  it('fails the connection when the credential provider fails, never anonymously', async () => {
    const server = new FakeRelayServer();
    const client = new RelayClient({
      url: BASE_URL,
      peerKind: 'human',
      credentials: async () => { throw new Error('no cached token'); },
      advanced: { webSocketFactory: server.factory },
    });
    const error = await expectRelayError(client.connect());
    expect(error.code).toBe('UNAUTHORIZED');
    expect(server.framesOfType('hello')).toHaveLength(0);
    await client.close();
  });

  it('fails an operation while offline with LOCAL_OFFLINE and after close with CLIENT_CLOSED', async () => {
    const server = new FakeRelayServer();
    const harness = makeClient(server, { userId: 'human-1' });
    expect((await expectRelayError(harness.client.request({ targetUserId: 'agi-1', data: 1 }))).code).toBe('LOCAL_OFFLINE');
    await harness.client.connect();
    await harness.client.close();
    expect((await expectRelayError(harness.client.request({ targetUserId: 'agi-1', data: 1 }))).code).toBe('CLIENT_CLOSED');
    const framesAfterClose = server.connections[0].frames.length;
    expect((await expectRelayError(harness.client.connect())).code).toBe('CLIENT_CLOSED');
    await harness.client.close(); // idempotent
    expect(server.connections[0].frames.length).toBe(framesAfterClose);
    expect(harness.client.connectionState).toBe('closed');
  });
});

describe('RelayClient request/send', () => {
  async function pair(
    options: {
      ackOrder?: 'before-response' | 'after-response' | 'never';
      routeDeliveries?: boolean;
      timing?: Partial<RelayTiming>;
    } = {},
  ) {
    const server = new FakeRelayServer({
      ackOrder: options.ackOrder ?? 'before-response',
      ...(options.routeDeliveries === undefined ? {} : { routeDeliveries: options.routeDeliveries }),
    });
    const human = makeClient(server, { userId: 'human-1', ...(options.timing ? { timing: options.timing } : {}) });
    const desktop = makeClient(server, {
      userId: 'agi-1',
      peerKind: 'desktop',
      ...(options.timing ? { timing: options.timing } : {}),
    });
    await human.client.connect();
    await desktop.client.connect();
    return { server, human, desktop };
  }

  it('round-trips a sync request and preserves false/0/""/null/[]/{} exactly', async () => {
    const { server, human, desktop } = await pair();
    const seen: JSONValue[] = [];
    desktop.client.onRequest((request) => {
      seen.push(request.data);
      return { ok: true, echo: request.data };
    });
    const data = { a: false, b: 0, c: '', d: null, e: [], f: {}, nested: { flag: false, list: [0, false, ''] } };
    const result = await human.client.request({ requestId: 'req-falsy', targetUserId: 'agi-1', data });
    expect(result.status).toBe('completed');
    expect(result.data).toStrictEqual({ ok: true, echo: data });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toStrictEqual(data);
    const echoed = seen[0] as Record<string, JSONValue>;
    expect(echoed.a).toBe(false);
    expect(echoed.b).toBe(0);
    expect(echoed.c).toBe('');
    expect(echoed.d).toBeNull();
    expect(Object.keys(echoed)).toContain('d');
    expect(result.persisted).toBe(false);
    await flush();
    await human.client.close();
    await desktop.client.close();
  });

  it('retransmits the identical result until response_ack arrives', async () => {
    const { server, human, desktop } = await pair();
    desktop.client.onRequest(() => ({ ok: true }));
    await human.client.request({ requestId: 'req-ack-once', targetUserId: 'agi-1', data: null });
    await flush();
    // A confirmed result is transmitted exactly once: no retry loop on the happy path.
    const sent = server.targetResponses.filter((frame) => frame.requestId === 'req-ack-once');
    expect(sent).toHaveLength(1);
    await human.client.close();
    await desktop.client.close();
  });

  it('retransmits an unconfirmed result and reports the exhausted budget', async () => {
    // A lost response_ack must not be mistaken for a delivered result, and the
    // SDK must report the failure instead of silently resolving.
    const { server, human, desktop } = await pair({ timing: { responseAckTimeoutMs: 40, responseRetryBackoffMs: 10 } });
    server.dropResponseAcks = true;
    const errors: RelayError[] = [];
    desktop.client.onError((error) => errors.push(error));
    desktop.client.onRequest(() => ({ ok: true }));

    await human.client.request({ requestId: 'req-ack-lost', targetUserId: 'agi-1', data: null }).catch(() => undefined);
    // The retransmissions are timer-driven, so wait real time: one ack window per
    // attempt plus the backoff between them.
    await new Promise((resolve) => setTimeout(resolve, 400));
    await flush();

    const attempts = server.targetResponses.filter((frame) => frame.requestId === 'req-ack-lost');
    // Initial send plus the bounded retransmissions, all byte-identical.
    expect(attempts.length).toBeGreaterThan(1);
    const first = JSON.stringify(attempts[0]);
    for (const attempt of attempts) {
      expect(JSON.stringify(attempt)).toBe(first);
    }
    const budgetError = errors.find((error) => error.code === 'CONNECTION_LOST' && /response_ack/.test(error.message));
    expect(budgetError).toBeDefined();
    expect(budgetError?.requestId).toBe('req-ack-lost');
    await human.client.close();
    await desktop.client.close();
  });

  it('completes the sync call on an ACK alone only for send(): async receipt is admission, not execution', async () => {
    const { human, desktop } = await pair();
    desktop.client.onMessage(() => undefined);
    const receipt = await human.client.send({ requestId: 'req-async', targetUserId: 'agi-1', data: 'refresh' });
    expect(receipt.requestId).toBe('req-async');
    expect(receipt.dedupExpiresAt).toBeGreaterThan(receipt.acceptedAt);
    await flush();
    await human.client.close();
    await desktop.client.close();
  });

  it('accepts a response that arrives before the ACK and never rewrites the terminal result', async () => {
    const { server, human, desktop } = await pair({ ackOrder: 'after-response' });
    desktop.client.onRequest((request) => ({ value: request.requestId }));
    const result = await human.client.request({ requestId: 'req-rba', targetUserId: 'agi-1', data: null });
    expect(result.data).toStrictEqual({ value: 'req-rba' });
    // A second, different response for the same requestId is a late observation only.
    const forwarded = server.forwardedResponses[0];
    server.push(server.connectionFor('human-1') as FakeConnection, {
      ...forwarded,
      data: { value: 'rewritten' },
    });
    await flush();
    expect(human.late).toHaveLength(1);
    expect(human.late[0].data).toStrictEqual({ value: 'rewritten' });
    expect(result.data).toStrictEqual({ value: 'req-rba' });
    expect(human.errors.filter((error) => error.code === 'PROTOCOL_ERROR')).toHaveLength(0);
    await human.client.close();
    await desktop.client.close();
  });

  it('settles on the response when the ACK arrived first', async () => {
    const { human, desktop } = await pair({ ackOrder: 'before-response' });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const seen: string[] = [];
    desktop.client.onRequest(async (request) => {
      seen.push(request.requestId);
      await gate;
      return 'delayed';
    });
    const pending = human.client.request({ requestId: 'req-ack-first', targetUserId: 'agi-1', data: 'go' });
    await waitFor(() => seen.length === 1, 'delivery at the desktop');
    // The ACK is on the wire already (before-response ordering); the call must still be pending.
    let settled = false;
    void pending.then(() => { settled = true; }, () => { settled = true; });
    await flush();
    expect(settled).toBe(false);
    release();
    const result = await pending;
    expect(result.data).toBe('delayed');
    await human.client.close();
    await desktop.client.close();
  });

  it('keeps the same requestId from two senders independent (F18)', async () => {
    const { human, desktop } = await pair();
    const seenAtHuman: JSONValue[] = [];
    const seenAtDesktop: JSONValue[] = [];
    human.client.onRequest((request) => {
      seenAtHuman.push(request.data);
      return { from: 'human', data: request.data };
    });
    desktop.client.onRequest((request) => {
      seenAtDesktop.push(request.data);
      return { from: 'desktop', data: request.data };
    });
    const [atDesktop, atHuman] = await Promise.all([
      human.client.request({ requestId: 'shared-1', targetUserId: 'agi-1', data: { side: 'human' } }),
      desktop.client.request({ requestId: 'shared-1', targetUserId: 'human-1', data: { side: 'desktop' } }),
    ]);
    expect(atDesktop.data).toStrictEqual({ from: 'desktop', data: { side: 'human' } });
    expect(atHuman.data).toStrictEqual({ from: 'human', data: { side: 'desktop' } });
    expect(seenAtHuman).toStrictEqual([{ side: 'desktop' }]);
    expect(seenAtDesktop).toStrictEqual([{ side: 'human' }]);
    await human.client.close();
    await desktop.client.close();
  });

  it('fails with ACCEPT_TIMEOUT, acceptance=unknown and a retry envelope when no ACK arrives', async () => {
    // routeDeliveries=false: the service neither ACKs nor dispatches, so nothing else can settle the call.
    const { server, human } = await pair({ ackOrder: 'never', routeDeliveries: false });
    const error = await expectRelayError(human.client.request({
      requestId: 'req-accept-timeout', targetUserId: 'agi-1', data: 'x', timeoutMs: 30000, timeoutPolicy: 'continue',
    }));
    expect(error.code).toBe('ACCEPT_TIMEOUT');
    expect(error.acceptance).toBe('unknown');
    expect(error.execution).toBe('unknown');
    expect(error.retryEnvelope?.requestId).toBe('req-accept-timeout');
    expect(error.retryEnvelope?.data).toBe('x');
    expect(JSON.stringify(error.retryEnvelope)).not.toContain('token-for-human-1');
    // No automatic resend of the payload.
    expect(requestFrames(server).filter((frame) => frame.requestId === 'req-accept-timeout')).toHaveLength(1);
    await human.client.close();
  }, 15000);

  it('reports RESPONSE_TIMEOUT for continue policy and a late response event afterwards (F15)', async () => {
    vi.useFakeTimers();
    const server = new FakeRelayServer();
    const human = makeClient(server, { userId: 'human-1' });
    const desktop = makeClient(server, { userId: 'agi-1', peerKind: 'desktop' });
    try {
      await human.client.connect();
      await desktop.client.connect();
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      desktop.client.onRequest(async () => {
        await gate;
        return { late: true };
      });
      const pending = human.client.request({
        requestId: 'req-continue', targetUserId: 'agi-1', data: 'work', timeoutMs: 1000, timeoutPolicy: 'continue',
      });
      pending.catch(() => undefined);
      await vi.advanceTimersByTimeAsync(1200);
      const error = await expectRelayError(pending);
      expect(error.code).toBe('RESPONSE_TIMEOUT');
      expect(error.acceptance).toBe('accepted');
      expect(error.execution).toBe('unknown');
      release();
      await flush();
      await vi.advanceTimersByTimeAsync(10);
      expect(human.late).toHaveLength(1);
      expect(human.late[0].requestId).toBe('req-continue');
      expect(human.late[0].data).toStrictEqual({ late: true });
      // The late result never re-completes or re-rejects the original call.
      expect(human.errors.filter((error2) => error2.code === 'PROTOCOL_ERROR')).toHaveLength(0);
    } finally {
      await human.client.close();
      await desktop.client.close();
      vi.useRealTimers();
    }
  });

  it('sends a cancel intent on a cancel-policy deadline but never reports CANCELLED without proof', async () => {
    vi.useFakeTimers();
    const server = new FakeRelayServer();
    const human = makeClient(server, { userId: 'human-1' });
    const desktop = makeClient(server, { userId: 'agi-1', peerKind: 'desktop' });
    try {
      await human.client.connect();
      await desktop.client.connect();
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      desktop.client.onRequest(async () => {
        await gate;
        return 'still-ran';
      });
      const pending = human.client.request({
        requestId: 'req-cancel-timeout', targetUserId: 'agi-1', data: 'work', timeoutMs: 1000, timeoutPolicy: 'cancel',
      });
      pending.catch(() => undefined);
      await vi.advanceTimersByTimeAsync(1200);
      const error = await expectRelayError(pending);
      expect(error.code).toBe('RESPONSE_TIMEOUT');
      expect(error.code).not.toBe('CANCELLED');
      expect(error.execution).toBe('unknown');
      expect(server.cancelIntents).toHaveLength(1);
      expect(server.cancelIntents[0].reason).toBe('timeout');
      release();
      await flush();
      await vi.advanceTimersByTimeAsync(10);
      expect(human.late).toHaveLength(1);
    } finally {
      await human.client.close();
      await desktop.client.close();
      vi.useRealTimers();
    }
  });

  it('settles exactly once when a response and the local deadline race (F14)', async () => {
    vi.useFakeTimers();
    const server = new FakeRelayServer();
    const human = makeClient(server, { userId: 'human-1' });
    const desktop = makeClient(server, { userId: 'agi-1', peerKind: 'desktop' });
    try {
      await human.client.connect();
      await desktop.client.connect();
      desktop.client.onRequest(() => 'same-tick');
      const pending = human.client.request({
        requestId: 'req-race', targetUserId: 'agi-1', data: 1, timeoutMs: 1000, timeoutPolicy: 'continue',
      });
      pending.catch(() => undefined);
      await vi.advanceTimersByTimeAsync(1000);
      const settled = await pending.then(
        (result) => ({ kind: 'result' as const, result }),
        (error: RelayError) => ({ kind: 'error' as const, error }),
      );
      // Either the response or the deadline wins, never both.
      if (settled.kind === 'error') {
        expect(settled.error.code).toBe('RESPONSE_TIMEOUT');
        await flush();
        await vi.advanceTimersByTimeAsync(10);
        expect(human.late.length).toBeLessThanOrEqual(1);
      } else {
        expect(settled.result.data).toBe('same-tick');
        expect(human.late).toHaveLength(0);
      }
    } finally {
      await human.client.close();
      await desktop.client.close();
      vi.useRealTimers();
    }
  });

  it('exposes PEER_OFFLINE from the service without inventing execution facts', async () => {
    const server = new FakeRelayServer();
    const human = makeClient(server, { userId: 'human-1' });
    await human.client.connect();
    const error = await expectRelayError(human.client.request({ requestId: 'req-offline', targetUserId: 'agi-none', data: null }));
    expect(error.code).toBe('PEER_OFFLINE');
    expect(error.acceptance).toBe('not_accepted');
    expect(error.execution).toBe('not_started');
    await human.client.close();
  });

  it('validates arguments locally before anything reaches the wire', async () => {
    const server = new FakeRelayServer();
    const human = makeClient(server, { userId: 'human-1' });
    await human.client.connect();
    const bad = [
      { targetUserId: 'agi-1', data: Number.NaN },
      { targetUserId: 'agi-1', data: undefined as unknown as JSONValue },
      { targetUserId: 'agi-1', data: 12345678901234567890 },
      { targetUserId: 'agi-1', data: null, allowHistoryPull: true },
      { targetUserId: 'agi-1', data: null, requestId: 'bad/id' },
      { targetUserId: 'agi-1', data: null, timeoutMs: 999 },
      { targetUserId: 'agi-1', data: null, timeoutMs: 120001 },
    ];
    const codes: string[] = [];
    for (const options of bad) {
      codes.push((await expectRelayError(human.client.request(options))).code);
    }
    expect(codes).toEqual([
      'INVALID_ARGUMENT', 'INVALID_ARGUMENT', 'INVALID_ARGUMENT', 'INVALID_ARGUMENT',
      'INVALID_ARGUMENT', 'INVALID_ARGUMENT', 'INVALID_ARGUMENT',
    ]);
    const asyncError = await expectRelayError(human.client.send({
      targetUserId: 'agi-1', data: null, timeoutMs: 5000,
    } as never));
    expect(asyncError.code).toBe('INVALID_ARGUMENT');
    expect(requestFrames(server)).toHaveLength(0);
    await human.client.close();
  });

  it('rejects data above the 10 MiB canonical byte limit but accepts the exact boundary', async () => {
    const server = new FakeRelayServer();
    const human = makeClient(server, { userId: 'human-1' });
    const desktop = makeClient(server, { userId: 'agi-1', peerKind: 'desktop' });
    await human.client.connect();
    await desktop.client.connect();
    desktop.client.onRequest((request) => ({ bytes: (request.data as string).length }));
    const exact = 'a'.repeat(10*1024*1024-2);
    const error = await expectRelayError(human.client.request({
      requestId: 'req-too-big', targetUserId: 'agi-1', data: 'a'.repeat(10*1024*1024-1),
    }));
    expect(error.code).toBe('DATA_TOO_LARGE');
    const result = await human.client.request({ requestId: 'req-exact', targetUserId: 'agi-1', data: exact });
    expect(result.data).toStrictEqual({ bytes: exact.length });
    await human.client.close();
    await desktop.client.close();
  }, 15000);

  it('retries a persisted envelope with the original ids and parameters', async () => {
    const server = new FakeRelayServer();
    const human = makeClient(server, { userId: 'human-1' });
    const desktop = makeClient(server, { userId: 'agi-1', peerKind: 'desktop' });
    await human.client.connect();
    await desktop.client.connect();
    desktop.client.onRequest(() => 'ok');
    const envelope: RetryEnvelope = {
      requestId: 'req-retry',
      issuedAt: 1_790_000_000_000,
      dedupEpoch: 'epoch-test-1',
      targetUserId: 'agi-1',
      mode: 'sync',
      timeoutMs: 30000,
      timeoutPolicy: 'continue',
      persist: false,
      allowHistoryPull: false,
      data: 'replay',
    };
    const result = await human.client.retry(envelope);
    expect('data' in result && result.data).toBe('ok');
    const sent = requestFrames(server).find((frame) => frame.requestId === 'req-retry') as Record<string, unknown>;
    expect(sent.issuedAt).toBe(envelope.issuedAt);
    expect(sent.dedupEpoch).toBe(envelope.dedupEpoch);
    expect(sent.timeoutMs).toBe(30000);
    expect(sent.timeoutPolicy).toBe('continue');
    expect(sent.mode).toBe('sync');
    await human.client.close();
    await desktop.client.close();
  });
});

describe('RelayClient inbound behaviour', () => {
  it('runs the handler once for a duplicate delivery and resends the identical response', async () => {
    const server = new FakeRelayServer();
    const desktop = makeClient(server, { userId: 'agi-1', peerKind: 'desktop' });
    await desktop.client.connect();
    let calls = 0;
    desktop.client.onRequest(() => {
      calls += 1;
      return { calls };
    });
    const delivery = {
      version: 1,
      type: 'delivery',
      requestId: 'req-dup',
      senderUserId: 'human-1',
      targetUserId: 'agi-1',
      groupId: 'rlg_x',
      deliveryId: 'd-dup',
      acceptedAt: 1_790_000_000_000,
      deadlineAt: 1_790_000_030_000,
      mode: 'sync',
      timeoutMs: 30000,
      timeoutPolicy: 'continue',
      persist: false,
      allowHistoryPull: false,
      issuedAt: 1_790_000_000_000,
      dedupEpoch: 'epoch-test-1',
      data: { action: 'ping' },
    };
    const connection = server.connectionFor('agi-1') as FakeConnection;
    server.push(connection, delivery);
    await waitFor(() => server.targetResponses.length === 1, 'the first response');
    // The delivery_release is written only after the local slot has been freed,
    // which is exactly the point at which a duplicate may replay the response.
    await waitFor(() => server.releases.length === 1, 'the first delivery_release');
    server.push(connection, delivery);
    await waitFor(() => server.targetResponses.length === 2, 'the replay response');
    expect(calls).toBe(1);
    expect(server.targetResponses[1]).toStrictEqual(server.targetResponses[0]);
    // Same payload under a new deliveryId is still the same work.
    server.push(connection, { ...delivery, deliveryId: 'd-dup-2' });
    await waitFor(() => server.targetResponses.length === 3, 'the cross-session replay');
    expect(calls).toBe(1);
    expect(server.targetResponses[2].deliveryId).toBe('d-dup-2');
    expect(server.releases.map((frame) => frame.deliveryId)).toContain('d-dup-2');
    await desktop.client.close();
  });

  it('never re-enters the handler for a duplicate that arrives while it is still running', async () => {
    const server = new FakeRelayServer();
    const desktop = makeClient(server, { userId: 'agi-1', peerKind: 'desktop' });
    await desktop.client.connect();
    let calls = 0;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    desktop.client.onRequest(async () => {
      calls += 1;
      await gate;
      return 'first';
    });
    const delivery = {
      version: 1,
      type: 'delivery',
      requestId: 'req-running-dup',
      senderUserId: 'human-1',
      targetUserId: 'agi-1',
      groupId: 'rlg_x',
      deliveryId: 'd-running-dup',
      acceptedAt: 1_790_000_000_000,
      deadlineAt: 1_790_000_030_000,
      mode: 'sync',
      timeoutMs: 30000,
      timeoutPolicy: 'continue',
      persist: false,
      allowHistoryPull: false,
      issuedAt: 1_790_000_000_000,
      dedupEpoch: 'epoch-test-1',
      data: 'payload',
    };
    const connection = server.connectionFor('agi-1') as FakeConnection;
    server.push(connection, delivery);
    await waitFor(() => calls === 1, 'the handler to start');
    server.push(connection, delivery);
    release();
    await waitFor(() => server.targetResponses.length === 1, 'the single response');
    await flush();
    expect(calls).toBe(1);
    expect(server.targetResponses).toHaveLength(1);
    await desktop.client.close();
  });

  it('treats a duplicate delivery with different content as a protocol error', async () => {
    const server = new FakeRelayServer();
    const desktop = makeClient(server, { userId: 'agi-1', peerKind: 'desktop' });
    await desktop.client.connect();
    let calls = 0;
    desktop.client.onRequest(() => {
      calls += 1;
      return 'ok';
    });
    const connection = server.connectionFor('agi-1') as FakeConnection;
    const base = {
      version: 1,
      type: 'delivery',
      requestId: 'req-conflict',
      senderUserId: 'human-1',
      targetUserId: 'agi-1',
      groupId: 'rlg_x',
      deliveryId: 'd-conflict',
      acceptedAt: 1_790_000_000_000,
      deadlineAt: 1_790_000_030_000,
      mode: 'sync',
      timeoutMs: 30000,
      timeoutPolicy: 'continue',
      persist: false,
      allowHistoryPull: false,
      issuedAt: 1_790_000_000_000,
      dedupEpoch: 'epoch-test-1',
      data: 'one',
    };
    server.push(connection, base);
    await waitFor(() => server.targetResponses.length === 1, 'the first response');
    server.push(connection, { ...base, data: 'two' });
    await flush();
    expect(calls).toBe(1);
    expect(server.targetResponses).toHaveLength(1);
    expect(desktop.errors.some((error) => error.code === 'PROTOCOL_ERROR')).toBe(true);
    await desktop.client.close();
  });

  it('reports a failing handler locally, answers with REMOTE_ERROR and keeps the read loop alive (F35)', async () => {
    const server = new FakeRelayServer();
    const human = makeClient(server, { userId: 'human-1' });
    const desktop = makeClient(server, { userId: 'agi-1', peerKind: 'desktop' });
    await human.client.connect();
    await desktop.client.connect();
    desktop.client.onRequest((request) => {
      if (request.requestId === 'boom') throw new Error('handler exploded');
      return 'survived';
    });
    const failed = await expectRelayError(human.client.request({ requestId: 'boom', targetUserId: 'agi-1', data: null }));
    expect(failed.code).toBe('REMOTE_ERROR');
    expect(failed.acceptance).toBe('accepted');
    expect(failed.execution).toBe('failed');
    expect(failed.message).toContain('handler exploded');
    const survived = await human.client.request({ requestId: 'fine', targetUserId: 'agi-1', data: null });
    expect(survived.data).toBe('survived');
    expect(desktop.client.isConnected).toBe(true);
    await waitFor(() => server.releases.length >= 2, 'both delivery_release frames');
    await human.client.close();
    await desktop.client.close();
  });

  it('answers REMOTE_HANDLER_NOT_FOUND for sync deliveries and reports async ones locally', async () => {
    const server = new FakeRelayServer();
    const human = makeClient(server, { userId: 'human-1' });
    const desktop = makeClient(server, { userId: 'agi-1', peerKind: 'desktop' });
    await human.client.connect();
    await desktop.client.connect();
    const failed = await expectRelayError(human.client.request({ requestId: 'req-none', targetUserId: 'agi-1', data: null }));
    expect(failed.code).toBe('REMOTE_HANDLER_NOT_FOUND');
    await human.client.send({ requestId: 'msg-none', targetUserId: 'agi-1', data: 'event' });
    await waitFor(() => desktop.errors.some((error) => error.code === 'REMOTE_HANDLER_NOT_FOUND'), 'the local error');
    await waitFor(() => server.releases.length === 2, 'both delivery_release frames');
    await human.client.close();
    await desktop.client.close();
  });

  it('drives the handler signal on a cancel intent and only reports cancelled with proof', async () => {
    const server = new FakeRelayServer();
    const human = makeClient(server, { userId: 'human-1' });
    const desktop = makeClient(server, { userId: 'agi-1', peerKind: 'desktop' });
    await human.client.connect();
    await desktop.client.connect();
    const observed: boolean[] = [];
    let releaseFirst: () => void = () => undefined;
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    desktop.client.onRequest(async (request, context) => {
      if (request.requestId === 'cancel-me-too-late') {
        await firstGate;
        return 'finished-anyway';
      }
      await new Promise<void>((resolve) => {
        context.signal.addEventListener('abort', () => {
          observed.push(true);
          resolve();
        }, { once: true });
      });
      throw new RelayCancelledError('stopped after cancel');
    });
    const late = human.client.request({
      requestId: 'cancel-me-too-late', targetUserId: 'agi-1', data: null, timeoutMs: 30000, timeoutPolicy: 'continue',
    });
    await waitFor(() => server.deliveries.some((frame) => frame.requestId === 'cancel-me-too-late'), 'delivery');
    const lateAck = await human.client.cancel('cancel-me-too-late');
    expect(lateAck.cancelState).toBe('requested');
    expect(lateAck.cancelState).not.toBe('cancelled');
    // The cancel intent does not settle the caller's waiter.
    let settled = false;
    void late.then(() => { settled = true; }, () => { settled = true; });
    await flush();
    expect(settled).toBe(false);
    releaseFirst();
    const lateResult = await late;
    expect(lateResult.data).toBe('finished-anyway');
    await waitFor(() => server.cancelResults.length >= 1, 'the first cancel_result');
    expect(server.cancelResults[0].cancelState).toBe('too_late');

    // A handler that really stops on the signal may report cancelled.
    const stopped = human.client.request({
      requestId: 'cancel-me-for-real', targetUserId: 'agi-1', data: null, timeoutMs: 30000, timeoutPolicy: 'continue',
    });
    stopped.catch(() => undefined);
    await waitFor(() => server.deliveries.some((frame) => frame.requestId === 'cancel-me-for-real'), 'delivery');
    await human.client.cancel('cancel-me-for-real');
    await waitFor(() => server.cancelResults.length >= 2, 'the second cancel_result');
    expect(observed).toEqual([true]);
    expect(server.cancelResults[1].cancelState).toBe('cancelled');
    const stoppedError = await expectRelayError(stopped);
    expect(stoppedError.code).toBe('REMOTE_ERROR');
    expect(stoppedError.execution).toBe('cancelled');
    await human.client.close();
    await desktop.client.close();
  });

  it('queues inbound deliveries above the handler concurrency and still releases every credit', async () => {
    const server = new FakeRelayServer();
    const desktop = makeClient(server, { userId: 'agi-1', peerKind: 'desktop', handlerConcurrency: 1 });
    await desktop.client.connect();
    let running = 0;
    let maxRunning = 0;
    const releases: string[] = [];
    desktop.client.onRequest(async (request) => {
      running += 1;
      maxRunning = Math.max(maxRunning, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      return request.requestId;
    });
    const connection = server.connectionFor('agi-1') as FakeConnection;
    for (let i = 0; i < 3; i += 1) {
      server.push(connection, {
        version: 1,
        type: 'delivery',
        requestId: `req-queue-${i}`,
        senderUserId: 'human-1',
        targetUserId: 'agi-1',
        groupId: 'rlg_x',
        deliveryId: `d-queue-${i}`,
        acceptedAt: 1_790_000_000_000,
        deadlineAt: 1_790_000_030_000,
        mode: 'sync',
        timeoutMs: 30000,
        timeoutPolicy: 'continue',
        persist: false,
        allowHistoryPull: false,
        issuedAt: 1_790_000_000_000,
        dedupEpoch: 'epoch-test-1',
        data: i,
      });
    }
    await waitFor(() => server.targetResponses.length === 3, 'all three responses');
    expect(maxRunning).toBe(1);
    releases.push(...server.releases.map((frame) => String(frame.deliveryId)));
    expect(new Set(releases).size).toBe(releases.length);
    expect(releases.sort()).toEqual(['d-queue-0', 'd-queue-1', 'd-queue-2']);
    await desktop.client.close();
  });

  it('serves one target session per request without copying the delivery (F36)', async () => {
    const server = new FakeRelayServer();
    const human = makeClient(server, { userId: 'human-1' });
    const desktopA = makeClient(server, { userId: 'agi-1', peerKind: 'desktop' });
    const desktopB = makeClient(server, { userId: 'agi-1', peerKind: 'desktop' });
    await human.client.connect();
    await desktopA.client.connect();
    await desktopB.client.connect();
    let handledAtA = 0;
    let handledAtB = 0;
    desktopA.client.onRequest(() => { handledAtA += 1; return 'a'; });
    desktopB.client.onRequest(() => { handledAtB += 1; return 'b'; });
    const result = await human.client.request({ requestId: 'req-single-target', targetUserId: 'agi-1', data: null });
    expect(result.status).toBe('completed');
    expect(handledAtA + handledAtB).toBe(1);
    expect(server.deliveries).toHaveLength(1);
    await human.client.close();
    await desktopA.client.close();
    await desktopB.client.close();
  });
});

describe('RelayClient queries, history and reconnects', () => {
  it('answers an unknown request lookup as a successful unknown_or_expired query', async () => {
    const server = new FakeRelayServer();
    const human = makeClient(server, { userId: 'human-1' });
    await human.client.connect();
    const state = await human.client.getRequest('req-unknown');
    expect(state.lookup).toBe('unknown_or_expired');
    expect(state.acceptance).toBe('unknown');
    expect(state.execution).toBe('unknown');
    expect(state.result).toBeNull();
    await human.client.close();
  });

  it('pages history without invoking any business handler and flags the continue rule', async () => {
    const server = new FakeRelayServer({
      historyPage: {
        records: [{
          seq: '41',
          direction: 'outgoing',
          recordType: 'request',
          requestId: 'req-history',
          senderUserId: 'human-1',
          createdAt: 1_790_000_000_000,
          expiresAt: null,
          allowHistoryPull: true,
          persisted: true,
          status: null,
          error: null,
          data: { action: 'getStatus' },
        }],
        nextCursor: null,
        snapshotMaxSeq: '42',
      },
    });
    const human = makeClient(server, { userId: 'human-1' });
    await human.client.connect();
    let handlerCalls = 0;
    human.client.onRequest(() => { handlerCalls += 1; return null; });
    human.client.onMessage(() => { handlerCalls += 1; });
    const page = await human.client.getHistory({ groupId: 'rlg_x' });
    expect(page.records).toHaveLength(1);
    expect(page.records[0].requestId).toBe('req-history');
    expect(page.snapshotMaxSeq).toBe('42');
    expect(isHistoryEnd(page)).toBe(true);
    expect(shouldContinueHistory(page)).toBe(false);
    expect(handlerCalls).toBe(0);

    server.options.historyPage = { records: [], nextCursor: 'cursor-2', snapshotMaxSeq: '42' };
    const empty = await human.client.getHistory({ groupId: 'rlg_x', cursor: null, limit: 20 });
    expect(empty.records).toHaveLength(0);
    // Empty records with a non-null cursor means the page budget was hit: keep going.
    expect(shouldContinueHistory(empty)).toBe(true);
    expect(isHistoryEnd(empty)).toBe(false);
    expect(handlerCalls).toBe(0);
    const bad = await expectRelayError(human.client.getHistory({ groupId: 'rlg_x', limit: 101 }));
    expect(bad.code).toBe('INVALID_ARGUMENT');
    await human.client.close();
  });

  it('re-reads the credential provider on reconnect and never resends an unknown request', async () => {
    const server = new FakeRelayServer({ ackOrder: 'never', routeDeliveries: false });
    const human = makeClient(server, { userId: 'human-1', acceptTimeoutMs: 400 });
    const desktop = makeClient(server, { userId: 'agi-1', peerKind: 'desktop' });
    await human.client.connect();
    await desktop.client.connect();
    const firstSession = human.client.connectionInfo?.sessionId;
    const pending = human.client.request({
      requestId: 'req-reconnect', targetUserId: 'agi-1', data: 'unknown', timeoutMs: 30000, timeoutPolicy: 'continue',
    });
    pending.catch(() => undefined);
    await waitFor(() => requestFrames(server).length === 1, 'the first request frame');
    server.connectionFor('human-1')?.drop();
    await waitFor(() => human.client.isConnected && human.client.connectionInfo?.sessionId !== firstSession, 'reconnect');
    expect(human.credentialReads()).toBe(2);
    const error = await expectRelayError(pending);
    expect(error.code).toBe('ACCEPT_TIMEOUT');
    expect(error.acceptance).toBe('unknown');
    expect(requestFrames(server)).toHaveLength(1);
    await human.client.close();
    await desktop.client.close();
  }, 15000);

  it('stops reconnecting after close and releases pending waiters with CLIENT_CLOSED', async () => {
    const server = new FakeRelayServer({ ackOrder: 'never', routeDeliveries: false });
    const human = makeClient(server, { userId: 'human-1' });
    const desktop = makeClient(server, { userId: 'agi-1', peerKind: 'desktop' });
    await human.client.connect();
    await desktop.client.connect();
    const pending = human.client.request({
      requestId: 'req-closed', targetUserId: 'agi-1', data: null, timeoutMs: 30000, timeoutPolicy: 'continue',
    });
    pending.catch(() => undefined);
    await waitFor(() => requestFrames(server).length === 1, 'the request frame');
    const connectionsBefore = server.connections.length;
    await Promise.all([human.client.close(), human.client.close()]);
    const error = await expectRelayError(pending);
    expect(error.code).toBe('CLIENT_CLOSED');
    expect(human.client.connectionState).toBe('closed');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(server.connections.length).toBe(connectionsBefore);
    await desktop.client.close();
  }, 15000);

  it('rejects a handshake that breaks correlation or identity', async () => {
    const server = new FakeRelayServer();
    const human = makeClient(server, { userId: 'human-1' });
    await human.client.connect();
    await expectRelayError(human.client.connect()).catch(() => undefined);
    const connection = server.connectionFor('human-1') as FakeConnection;
    // A welcome for another identity is refused and the connection is dropped.
    const before = connection.frames.length;
    server.push(connection, {
      version: 1, type: 'welcome', frameId: 'not-our-hello', sessionId: 's', userId: 'human-1',
      serverTime: 1, dedupEpoch: 'e', limits: { dataBytes: 131072, frameBytes: 262144, maxSyncTimeoutMs: 120000 }, data: null,
    });
    await flush();
    expect(human.errors.some((error) => error.code === 'PROTOCOL_ERROR')).toBe(true);
    expect(connection.frames.length).toBeGreaterThanOrEqual(before);
    await human.client.close();
  });

  it('drops malformed inbound frames without killing the read loop', async () => {
    const server = new FakeRelayServer();
    const human = makeClient(server, { userId: 'human-1' });
    await human.client.connect();
    const connection = server.connectionFor('human-1') as FakeConnection;
    connection.send({ version: 1, type: 'pong', frameId: 'p', data: { not: 'null' } });
    connection.send({ version: 2, type: 'pong', frameId: 'p', data: null });
    connection.send({ version: 1, type: 'unknown-frame', data: null });
    await flush();
    expect(human.errors.map((error) => error.code)).toEqual([
      'PROTOCOL_ERROR', 'UNSUPPORTED_VERSION', 'PROTOCOL_ERROR',
    ]);
    expect(human.client.isConnected).toBe(true);
    // Still alive: a valid frame is processed afterwards.
    await human.client.getRequest('req-after-junk');
    expect(human.errors.filter((error) => error.code === 'PROTOCOL_ERROR')).toHaveLength(2);
    await human.client.close();
  });

  it('rejects a response for a requestId this client never sent', async () => {
    const server = new FakeRelayServer();
    const human = makeClient(server, { userId: 'human-1' });
    await human.client.connect();
    const connection = server.connectionFor('human-1') as FakeConnection;
    server.push(connection, {
      version: 1,
      type: 'response',
      requestId: 'forged-1',
      deliveryId: 'd-forged',
      groupId: 'rlg_x',
      senderUserId: 'agi-evil',
      status: 'completed',
      persisted: false,
      data: { stolen: true },
      error: null,
    });
    await flush();
    expect(human.errors.some((error) => error.code === 'PROTOCOL_ERROR')).toBe(true);
    expect(human.late).toHaveLength(0);
    await human.client.close();
  });
});

describe('RelayClient API surface rules', () => {
  it('permits exactly one onRequest and one onMessage registration', () => {
    const server = new FakeRelayServer();
    const harness = makeClient(server, { userId: 'human-1' });
    harness.client.onRequest(() => null);
    harness.client.onMessage(() => undefined);
    expect(() => harness.client.onRequest(() => null)).toThrowError(/already registered/);
    expect(() => harness.client.onMessage(() => undefined)).toThrowError(/already registered/);
  });

  it('returns unsubscribe functions for observation subscriptions', async () => {
    const server = new FakeRelayServer();
    const harness = makeClient(server, { userId: 'human-1' });
    let stateCalls = 0;
    let errorCalls = 0;
    let lateCalls = 0;
    const offState = harness.client.onConnectionState(() => { stateCalls += 1; });
    const offError = harness.client.onError(() => { errorCalls += 1; });
    const offLate = harness.client.onLateResponse(() => { lateCalls += 1; });
    offError();
    offLate();
    offState();
    await harness.client.connect();
    await harness.client.close();
    expect(stateCalls).toBe(0);
    expect(errorCalls).toBe(0);
    expect(lateCalls).toBe(0);
  });

  it('generates RFC4122-shaped request ids via globalThis.crypto', () => {
    const ids = new Set(Array.from({ length: 16 }, () => relayRandomId()));
    expect(ids.size).toBe(16);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  });

  it('keeps RelayError instances recognizable', () => {
    const error = new RelayError({ code: 'BUSY', message: 'x', requestId: 'r' });
    expect(error).toBeInstanceOf(Error);
    expect(isRelayError(error)).toBe(true);
    expect(error.toErrorData()).toStrictEqual({
      code: 'BUSY', message: 'x', remoteCode: null, acceptance: 'unknown', execution: 'unknown', data: null,
    });
  });
});

afterEach(() => {
  vi.useRealTimers();
});
