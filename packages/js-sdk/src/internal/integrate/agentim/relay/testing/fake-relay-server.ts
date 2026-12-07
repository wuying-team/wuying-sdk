/**
 * In-process fake relay service used by the SDK tests.
 *
 * The fake speaks the same relay/v1 text frames as the real service and routes
 * them between two (or more) `RelayClient` instances over an injectable
 * transport, so the tests exercise the real client code paths offline: no
 * sockets, no timers beyond the ones the test controls, no credentials.
 *
 * This file is test support, not shipped code (it is not part of any entry).
 */

import { RelayError } from '../errors';
import type { WebSocketFactory, WebSocketLike } from '../transport/websocket';

type Json = Record<string, unknown>;

const WS_OPEN = 1;
const WS_CLOSED = 3;

/** One end of an in-memory WebSocket pair. */
class FakeEndpoint implements WebSocketLike {
  readyState = 0;
  peer: FakeEndpoint | null = null;
  closedByTest = false;
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

  send(data: string): void {
    if (this.readyState !== WS_OPEN) throw new Error('fake socket is not open');
    const peer = this.peer;
    if (!peer) return;
    queueMicrotask(() => peer.dispatchMessage(data));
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

  /** Simulate a transport-level drop: no close handshake reaches the peer. */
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

  dispatchMessage(data: string): void {
    this.dispatch('message', { data });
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

export interface FakeRelayOptions {
  /** 仅测试新服务端协商；默认保留旧服务端行为。 */
  serverOnce?: boolean;
  /** 需显式打开，模拟A01双能力服务端；旧once-only服务端不支持源凭据。 */
  requestFence?: boolean;
  /** 模拟旧服务端严格拒绝新 hello 字段。 */
  rejectServerOnceHello?: boolean;
  /** 精确模拟旧 hello 拒绝；用于防止把错误类型/错关联或网络错误当能力降级。 */
  serverOnceHelloRejection?: { message: string; frameId?: 'match' | 'wrong' | 'omit'; code?: string };
  /** 模拟非法 welcome，仅用于证明解码错误不能触发 hello 降级。 */
  invalidWelcomeDeliveryDedupMode?: unknown;
  invalidWelcomeRequestFenceMode?: unknown;
  serverTime?: number;
  dedupEpoch?: string;
  /** When the admission ack is written relative to the business response. */
  ackOrder?: 'before-response' | 'after-response' | 'never';
  /** Delay applied to every frame the fake service sends. */
  frameDelayMs?: number;
  /** cancel_ack verdict the fake service reports. */
  cancelAckState?: 'requested' | 'not_started' | 'already_finished' | 'unknown';
  /** request_state payload the fake service answers with. */
  requestState?: Json;
  /** history_page payload the fake service answers with. */
  historyPage?: Json;
  /** When false, deliveries are not routed to the target client. */
  routeDeliveries?: boolean;
}

/** A client connection as seen by the fake service. */
export class FakeConnection {
  readonly id: string;
  userId = '';
  peerKind = '';
  sessionId: string;
  readonly frames: Json[] = [];
  closed = false;
  private endpoint: FakeEndpoint;

  constructor(id: string, sessionId: string, endpoint: FakeEndpoint) {
    this.id = id;
    this.sessionId = sessionId;
    this.endpoint = endpoint;
  }

  /** Every frame this client sent, oldest first. */
  framesOfType<T = Json>(type: string): T[] {
    return this.frames.filter((frame) => frame.type === type) as T[];
  }

  /** Write one frame to this client. */
  send(frame: Json, delayMs = 0): void {
    if (this.closed) return;
    const text = JSON.stringify(frame);
    if (delayMs > 0) {
      setTimeout(() => { if (!this.closed) this.endpoint.send(text); }, delayMs);
      return;
    }
    this.endpoint.send(text);
  }

  /** Server-initiated close. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.endpoint.close();
  }

  /**
   * Registers the server-side listener for frames this client sent. Keeping the
   * endpoint private outside this class is deliberate: the fake server owns the
   * transport, the test only owns the frames.
   */
  onClientFrame(handler: (frame: Json) => void): void {
    this.endpoint.addEventListener('message', (event) => {
      const data = (event as { data?: unknown }).data;
      if (typeof data !== 'string') return;
      handler(JSON.parse(data) as Json);
    });
  }

  /** Abrupt transport drop (no close frame reaches the client). */
  drop(): void {
    if (this.closed) return;
    this.closed = true;
    this.endpoint.abort();
  }
}

export class FakeRelayServer {
  readonly connections: FakeConnection[] = [];
  /** Deliveries the fake service dispatched, in order. */
  readonly deliveries: Json[] = [];
  /** Responses received from target clients. */
  readonly targetResponses: Json[] = [];
  /** Responses forwarded to origins (IM-filled identity and persistence fields). */
  readonly forwardedResponses: Json[] = [];
  /** `delivery_release` frames received from target clients. */
  readonly releases: Json[] = [];
  /**
   * When true the fake service records the result but never confirms it, which
   * is how a lost `response_ack` looks to the target SDK.
   */
  dropResponseAcks = false;
  /** Cancel intents received from origins. */
  readonly cancelIntents: Json[] = [];
  /** Cancel results received from targets. */
  readonly cancelResults: Json[] = [];
  readonly options: Required<Pick<FakeRelayOptions, 'serverTime' | 'dedupEpoch' | 'ackOrder' | 'frameDelayMs'
  | 'cancelAckState' | 'routeDeliveries'>> & FakeRelayOptions;

  private nextConnection = 0;
  private readonly pending = new Map<string, {
    requester: FakeConnection;
    requestId: string;
    targetUserId: string;
    mode: string;
    timeoutMs: number | null;
    deliveryId: string;
    groupId: string;
    ackSent: boolean;
    response: Json | null;
  }>();

  /** Requests are keyed by the authenticated sender, exactly like the real service. */
  private requestKey(requesterUserId: string, requestId: string): string {
    return `${requesterUserId}\u0000${requestId}`;
  }

  private findBySender(requesterUserId: string, requestId: string) {
    return this.pending.get(this.requestKey(requesterUserId, requestId));
  }

  private findByTarget(targetUserId: string, requestId: string) {
    for (const entry of this.pending.values()) {
      if (entry.targetUserId !== targetUserId) continue;
      if (requestId === '' || entry.requestId === requestId) return entry;
    }
    return undefined;
  }

  constructor(options: FakeRelayOptions = {}) {
    this.options = {
      serverTime: 1_790_000_000_000,
      dedupEpoch: 'epoch-test-1',
      ackOrder: 'before-response',
      frameDelayMs: 0,
      cancelAckState: 'requested',
      routeDeliveries: true,
      ...options,
    };
  }

  get latest(): FakeConnection {
    const connection = this.connections[this.connections.length - 1];
    if (!connection) throw new Error('no relay connection has been opened yet');
    return connection;
  }

  connectionFor(userId: string): FakeConnection | undefined {
    return this.connections.find((connection) => connection.userId === userId && !connection.closed);
  }

  /** Transport factory handed to `RelayClient.advanced.webSocketFactory`. */
  readonly factory: WebSocketFactory = () => {
    const client = new FakeEndpoint();
    const server = new FakeEndpoint();
    client.peer = server;
    server.peer = client;
    const connection = new FakeConnection(
      `conn-${++this.nextConnection}`,
      `session-${this.nextConnection}`,
      server,
    );
    this.connections.push(connection);
    this.attach(connection);
    server.open();
    client.open();
    return client;
  };

  /** Total frames of a type received across all connections. */
  framesOfType<T = Json>(type: string): T[] {
    return this.connections.flatMap((connection) => connection.framesOfType<T>(type));
  }

  closeAll(): void {
    for (const connection of this.connections) connection.close();
  }

  private attach(connection: FakeConnection): void {
    connection.onClientFrame((frame) => this.handleFrame(connection, frame));
  }

  private groupIdFor(a: string, b: string): string {
    const pair = [a, b].sort().join('|');
    let hash = 0;
    for (let i = 0; i < pair.length; i += 1) hash = (hash * 31 + pair.charCodeAt(i)) >>> 0;
    return `rlg_${hash.toString(16)}`;
  }

  private handleFrame(connection: FakeConnection, frame: Json): void {
    connection.frames.push(frame);
    const delay = this.options.frameDelayMs;
    switch (frame.type) {
      case 'hello': {
        const rejection = this.options.serverOnceHelloRejection;
        if ((this.options.rejectServerOnceHello || rejection) && frame.deliveryDedupMode !== undefined) {
          connection.send({version:1,type:'error',
            ...(rejection?.frameId === 'omit' ? {} : {frameId:rejection?.frameId === 'wrong' ? 'old-hello-frame' : frame.frameId}),
            error:{code:rejection?.code ?? 'PROTOCOL_ERROR',message:rejection?.message ?? 'envelope-unknown-field: deliveryDedupMode'},data:null});
          return;
        }
        const auth = frame.auth as Json;
        connection.userId = typeof auth.userId === 'string'
          ? auth.userId
          : String(auth.token).replace(/^token-for-/, '');
        connection.peerKind = String(frame.peerKind);
        connection.send({
          version: 1,
          type: 'welcome',
          ...(this.options.invalidWelcomeDeliveryDedupMode !== undefined
            ? { deliveryDedupMode: this.options.invalidWelcomeDeliveryDedupMode }
            : this.options.serverOnce && frame.deliveryDedupMode === 'server_once_v1' ? { deliveryDedupMode: 'server_once_v1' } : {}),
          ...(this.options.invalidWelcomeRequestFenceMode !== undefined
            ? {requestFenceMode:this.options.invalidWelcomeRequestFenceMode}
            : this.options.requestFence && frame.requestFenceMode === 'session_seq_v1' ? {requestFenceMode:'session_seq_v1'} : {}),
          frameId: frame.frameId,
          sessionId: connection.sessionId,
          userId: connection.userId,
          serverTime: this.options.serverTime,
          dedupEpoch: this.options.dedupEpoch,
          limits: { dataBytes: 131072, frameBytes: 262144, maxSyncTimeoutMs: 120000 },
          data: null,
        }, delay);
        return;
      }
      case 'ping':
        connection.send({ version: 1, type: 'pong', frameId: frame.frameId, data: null }, delay);
        return;
      case 'pong':
        return;
      case 'request':
        this.handleRequest(connection, frame);
        return;
      case 'response':
        this.handleResponse(connection, frame);
        return;
      case 'delivery_release':
        this.releases.push(frame);
        return;
      case 'cancel_result':
        this.cancelResults.push(frame);
        return;
      case 'cancel': {
        this.cancelIntents.push(frame);
        const state = this.options.cancelAckState;
        connection.send({
          version: 1, type: 'cancel_ack', frameId: frame.frameId, requestId: frame.requestId, cancelState: state, data: null,
        }, delay);
        if (state === 'requested') {
          const requestId = String(frame.requestId);
          const entry = this.findBySender(connection.userId, requestId);
          if (entry) {
            const target = this.connectionFor(entry.targetUserId);
            target?.send({
              version: 1,
              type: 'cancel',
              frameId: frame.frameId,
              requestId,
              deliveryId: entry.deliveryId,
              reason: frame.reason,
              data: null,
            }, delay);
          }
        }
        return;
      }
      case 'request_get': {
        const state = this.options.requestState ?? {
          lookup: 'unknown_or_expired',
          acceptance: 'unknown',
          execution: 'unknown',
          waiterState: 'disconnected',
          cancelState: 'unknown',
          dedupExpiresAt: null,
          result: null,
        };
        connection.send({
          version: 1,
          type: 'request_state',
          frameId: frame.frameId,
          requestId: frame.requestId,
          groupId: null,
          data: state,
          error: null,
        }, delay);
        return;
      }
      case 'history_get': {
        const page = this.options.historyPage ?? { records: [], nextCursor: null, snapshotMaxSeq: '0' };
        connection.send({
          version: 1,
          type: 'history_page',
          frameId: frame.frameId,
          groupId: frame.groupId,
          data: page,
          error: null,
        }, delay);
        return;
      }
      default:
        return;
    }
  }

  private handleRequest(connection: FakeConnection, frame: Json): void {
    const targetUserId = String(frame.targetUserId);
    const target = this.connectionFor(targetUserId);
    const groupId = this.groupIdFor(connection.userId, targetUserId);
    const deliveryId = `d-${this.pending.size + 1}-${Math.random().toString(16).slice(2, 10)}`;
    if (!target) {
      connection.send({
        version: 1,
        type: 'error',
        requestId: frame.requestId,
        error: { code: 'PEER_OFFLINE', message: 'target has no live relay session', acceptance: 'not_accepted', execution: 'not_started' },
        data: null,
      }, this.options.frameDelayMs);
      return;
    }
    this.pending.set(this.requestKey(connection.userId, String(frame.requestId)), {
      requester: connection,
      requestId: String(frame.requestId),
      targetUserId,
      mode: String(frame.mode),
      timeoutMs: typeof frame.timeoutMs === 'number' ? frame.timeoutMs : null,
      deliveryId,
      groupId,
      ackSent: false,
      response: null,
    });
    if (this.options.ackOrder === 'before-response') this.sendAck(this.findBySender(connection.userId, String(frame.requestId))!);
    if (this.options.routeDeliveries === false) return;
    const delivery: Json = {
      version: 1,
      type: 'delivery',
      requestId: frame.requestId,
      senderUserId: connection.userId,
      targetUserId,
      groupId,
      deliveryId,
      acceptedAt: this.options.serverTime,
      mode: frame.mode,
      persist: frame.persist ?? false,
      allowHistoryPull: frame.allowHistoryPull ?? false,
      issuedAt: frame.issuedAt,
      dedupEpoch: frame.dedupEpoch,
      ...(frame.requestFence !== undefined ? {requestFence:frame.requestFence} : {}),
      data: frame.data,
    };
    if (frame.mode === 'sync') {
      delivery.deadlineAt = this.options.serverTime + (Number(frame.timeoutMs) || 30000);
      delivery.timeoutMs = frame.timeoutMs;
      delivery.timeoutPolicy = frame.timeoutPolicy;
    }
    this.deliveries.push(delivery);
    target.send(delivery, this.options.frameDelayMs);
  }

  /** Deliver an ack, honoring the configured ordering. */
  sendAck(entry: { requester: FakeConnection; requestId: string; groupId: string; ackSent: boolean }, persisted = false): void {
    if (entry.ackSent) return;
    entry.ackSent = true;
    entry.requester.send({
      version: 1,
      type: 'ack',
      requestId: entry.requestId,
      groupId: entry.groupId,
      status: 'accepted',
      acceptedAt: this.options.serverTime,
      dedupExpiresAt: this.options.serverTime + 86_400_000,
      persisted,
      data: null,
      error: null,
    }, this.options.frameDelayMs);
  }

  private handleResponse(connection: FakeConnection, frame: Json): void {
    this.targetResponses.push(frame);
    const requestId = String(frame.requestId);
    const entry = this.findByTarget(connection.userId, requestId);
    if (entry) {
      const forwarded: Json = {
        version: 1,
        type: 'response',
        requestId,
        deliveryId: frame.deliveryId,
        groupId: frame.groupId,
        senderUserId: connection.userId,
        status: frame.status,
        persisted: frame.persisted,
        acceptedAt: this.options.serverTime,
        data: frame.data,
      };
      if (frame.error !== undefined) forwarded.error = frame.error ?? null;
      entry.response = forwarded;
      this.forwardedResponses.push(forwarded);
      const requesterDelay = this.options.frameDelayMs;
      if (this.options.ackOrder === 'after-response') {
        entry.requester.send(forwarded, requesterDelay);
        this.sendAck(entry, frame.persisted === true);
      } else {
        this.sendAck(entry, frame.persisted === true);
        entry.requester.send(forwarded, requesterDelay);
      }
    }
    // The result was recorded for this delivery id, so the target gets its
    // response_ack — unless the test is simulating a lost confirmation.
    if (!this.dropResponseAcks) {
      connection.send({
        version: 1,
        type: 'response_ack',
        deliveryId: frame.deliveryId,
        requestId,
        status: 'recorded',
        data: null,
      }, this.options.frameDelayMs);
    }
  }

  /** Write an arbitrary frame to a connection (test helper). */
  push(connection: FakeConnection, frame: Json): void {
    connection.send(frame);
  }
}

/** Convenience for tests: build a client options object wired to a fake server. */
export function fakeTransportOptions(server: FakeRelayServer): { webSocketFactory: WebSocketFactory } {
  return { webSocketFactory: server.factory };
}

/** Reject helper that asserts a RelayError shape. */
export async function expectRelayError(promise: Promise<unknown>): Promise<RelayError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof RelayError) return error;
    throw error;
  }
  throw new Error('expected the promise to reject with a RelayError');
}
