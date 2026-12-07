/**
 * RelayClient: the public relay-link client.
 *
 * Construction performs no network access, starts nothing and reads no global
 * credentials. `connect()` succeeds only after a validated `welcome`.
 *
 * Facts this client never fabricates:
 *  - a successful socket write is not an admission;
 *  - an ACK is admission only, never execution;
 *  - a timeout or a disconnected socket never proves business failure;
 *  - a cancel intent is never reported as a confirmed cancellation;
 *  - an unknown request is never re-sent automatically after a reconnect.
 */

import { canonicalByteLength, requestFingerprint, utf8ByteLength } from './canonical';
import { MemorySession } from './memory-session';
import { RequestDiagnostics } from './request-diagnostics';
import { createClientInfo, type ClientInfo } from '../client-info';
import { resolveCredential } from './credentials';
import {
  RelayCancelledError, RelayError, clientClosedError, isCancellationEnding, localOfflineError, normalizeErrorData,
  toRelayError,
} from './errors';
import { HistoryReader, type NormalizedHistoryQuery } from './history';
import { InboundRegistry, type InboundRecord } from './inbound';
import { PendingOutboundRegistry, type PendingOutboundRecord } from './pending';
import {
  MEMORY_DELIVERY_MODE, PROTOCOL_VERSION, RELAY_DEFAULTS, REQUEST_ID_PATTERN, SERVER_ONCE_DEDUP_MODE, SESSION_SEQUENCE_FENCE_MODE,
  cancelFrame, cancelResultFrame, decodeFrame, deliveryReleaseFrame, encodeClientFrame, historyGetFrame,
  pingFrame, pongFrame, presenceGetFrame, requestGetFrame, responseFrame,
  type QueuedFrame, type AckFrame, type CancelAckFrame, type CancelFrame, type DeliveryFrame, type ErrorFrame, type HelloFrame,
  type HistoryPageFrame, type PresenceStateFrame, type RelayClientFrame, type RelayServerFrame, type RequestFrame, type RequestStateFrame,
  type ResponseAckFrame, type ResponseFrame, type WelcomeFrame,
} from './protocol';
import { DEFAULT_RELAY_TIMING, RelayTransport } from './transport/relay-transport';
import { resolveRelaySocketUrl, type WebSocketFactory } from './transport/websocket';
import type {
  CallOptions, CancelAck, ConnectionInfo, ConnectionState, HistoryPage, HistoryQuery, JSONValue, LateResponse,
  RelayRequestFence, RelayAdvancedOptions, RelayInboundMessage, RelayInboundRequest, RelayLimits, RelayMode, RelayOptions,
  RelayPresenceSnapshot, RelayRequestContext, RelayRequestHandler, RelayMessageHandler, RelayResult, RequestOptions, RequestState,
  RetryEnvelope, SendOptions, SendReceipt, TimeoutPolicy, Unsubscribe,
} from './types';

interface NormalizedOptions {
	maxDataBytes: number;
	clientInfo: ClientInfo;
  url: string;
  peerKind: 'human' | 'desktop';
  credentials: RelayOptions['credentials'];
  clientInstanceId: string;
  acceptTimeoutMs: number;
  handlerConcurrency: number;
  allowInsecureLoopback: boolean;
  inboundCapacity: number;
  advanced: RelayAdvancedOptions;
}

interface ControlWaiter {
  kind: 'cancel_ack' | 'request_state' | 'history_page' | 'presence_state';
  resolve: (value: RelayServerFrame) => void;
  reject: (error: RelayError) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

interface ResponseAckWaiter {
  requestId: string;
  generation: number;
  /** Called with true when response_ack arrived, false when the wait timed out. */
  resolve: (acked: boolean) => void;
  timer: ReturnType<typeof setTimeout>;
}

const ID_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._:-';

function defaultMonotonicNow(): number {
  const perf = (globalThis as { performance?: { now?: () => number } }).performance;
  if (perf && typeof perf.now === 'function') return perf.now();
  return Date.now();
}

/** UUID v4 from `globalThis.crypto` when present, otherwise a local random id. */
export function relayRandomId(): string {
  const cryptoApi = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    return cryptoApi.randomUUID();
  }
  let id = '';
  for (let i = 0; i < 32; i += 1) id += ID_CHARS[Math.floor(Math.random() * ID_CHARS.length)];
  return `r-${id}`;
}

function cloneJsonValue<T extends JSONValue>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Depth of the value's own containers (a scalar is 0). */
function containerDepth(value: JSONValue): number {
  if (value === null || typeof value !== 'object') return 0;
  if (Array.isArray(value)) {
    let depth = 0;
    for (const item of value) depth = Math.max(depth, containerDepth(item));
    return depth + 1;
  }
  let depth = 0;
  for (const key of Object.keys(value)) depth = Math.max(depth, containerDepth((value as { [k: string]: JSONValue })[key]));
  return depth + 1;
}

/**
 * Reject data JSON cannot carry, deeper than the frame budget or above the
 * 10 MiB（或客户端更小配置）的规范 JSON 上限；缺失值不能默认为 null。
 */
export function assertSerializableData(data: JSONValue, maxBytes: number = RELAY_DEFAULTS.dataBytes): void {
  if (data === undefined) {
    throw new RelayError({ code: 'INVALID_ARGUMENT', message: 'data is required; a missing value is not null' });
  }
  const walk = (value: unknown, path: string): void => {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) {
        throw new RelayError({ code: 'INVALID_ARGUMENT', message: `data${path} is not a finite number` });
      }
      if (Number.isInteger(value) && !Number.isSafeInteger(value)) {
        throw new RelayError({
          code: 'INVALID_ARGUMENT',
          message: `data${path} is outside the safe integer range; such values must travel as decimal strings`,
        });
      }
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((item, index) => walk(item, `${path}[${index}]`));
      return;
    }
    if (typeof value === 'object') {
      for (const key of Object.keys(value)) walk((value as { [k: string]: unknown })[key], `${path}.${key}`);
      return;
    }
    throw new RelayError({
      code: 'INVALID_ARGUMENT',
      message: `data${path} is ${typeof value}; only JSON values can be transmitted`,
    });
  };
  walk(data, '');
  if (containerDepth(data) > RELAY_DEFAULTS.maxDepth - 1) {
    throw new RelayError({
      code: 'INVALID_ARGUMENT',
      message: `data nesting exceeds ${RELAY_DEFAULTS.maxDepth - 1} containers`,
    });
  }
  if (canonicalByteLength(data) > maxBytes) {
    throw new RelayError({
      code: 'DATA_TOO_LARGE',
      message: `data exceeds the ${maxBytes} byte canonical JSON limit`,
    });
  }
}

function assertRequestId(requestId: string): string {
  if (typeof requestId !== 'string' || !REQUEST_ID_PATTERN.test(requestId)) {
    throw new RelayError({
      code: 'INVALID_ARGUMENT',
      message: 'requestId must be 1..128 characters of [A-Za-z0-9._:-]',
    });
  }
  return requestId;
}

function assertUserId(userId: unknown, field: string): string {
  if (typeof userId !== 'string' || userId.length === 0 || userId.length > 128) {
    throw new RelayError({
      code: 'INVALID_ARGUMENT',
      message: `${field} must be a non-empty string of at most 128 characters`,
    });
  }
  return userId;
}

export class RelayClient {
  private readonly requestDiagnostics: RequestDiagnostics;
  private readonly options: NormalizedOptions;
  private clientState: ConnectionState = 'idle';
  private closed = false;
  private transport: RelayTransport | null = null;
  private connectTask: Promise<void> | null = null;
  private settleConnect: { resolve: () => void; reject: (error: RelayError) => void } | null = null;
  private welcomeInfo: ConnectionInfo | null = null;
  private credentialOwner: { userId: string } | null = null;
  private boundUserId: string | null = null;
  private helloFrameId: string | null = null;
  /** 只有本物理连接实际写出 hello 后，才接受旧服务端的能力拒绝。 */
  private helloSentGeneration: number | null = null;
  private attemptGeneration = 0;
  /** 旧服务端明确拒绝新 hello 字段时，仅回退一次并维持原防重模式。 */
  private legacyHello = false;
  private serverTimeOffsetMs: number | null = null;
  private requestFenceNegotiated = false;
  private requestFenceSessionId: string | null = null;
  private requestFenceSequence = 0;

  private readonly memorySession = new MemorySession();
  private capabilityRestart = false;
  private endpointRotation: Promise<void> | null = null;
  private readonly lifecycleAbort = new AbortController();
  private readonly pending = new PendingOutboundRegistry();
  private readonly controls = new Map<string, ControlWaiter>();
  private readonly responseAckWaiters = new Map<string, ResponseAckWaiter>();
  private readonly outboundTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly lateHandlers = new Set<(response: LateResponse) => void>();
  private readonly stateHandlers = new Set<(state: ConnectionState) => void>();
  private readonly errorHandlers = new Set<(error: RelayError) => void>();
  /** Exactly-once delivery_release bookkeeping per deliveryId (bounded FIFO). */
  private readonly releasedCredits = new Set<string>();

  private readonly inbound: InboundRegistry;
  private requestHandler: RelayRequestHandler | null = null;
  private messageHandler: RelayMessageHandler | null = null;
  private readonly historyReader: HistoryReader;

  constructor(options: RelayOptions) {
    if (options === null || typeof options !== 'object') {
      throw new RelayError({ code: 'INVALID_ARGUMENT', message: 'RelayClient requires an options object' });
    }
    if (options.peerKind !== 'human' && options.peerKind !== 'desktop') {
      throw new RelayError({ code: 'INVALID_ARGUMENT', message: "peerKind must be 'human' or 'desktop'" });
    }
    const advanced = options.advanced ?? {};
    this.requestDiagnostics = new RequestDiagnostics(advanced.relayDiagnostics);
    const maxDataBytes = options.maxDataBytes ?? RELAY_DEFAULTS.dataBytes;
    if (!Number.isSafeInteger(maxDataBytes) || maxDataBytes < 1 || maxDataBytes > RELAY_DEFAULTS.dataBytes) {
      throw new RelayError({ code: 'INVALID_ARGUMENT', message: `maxDataBytes must be within [1,${RELAY_DEFAULTS.dataBytes}]` });
    }
    let clientInfo: ClientInfo;
    try { clientInfo = createClientInfo(options.clientId); }
    catch { throw new RelayError({ code: 'INVALID_ARGUMENT', message: 'invalid connection client information' }); }
    this.options = {
      maxDataBytes,
      url: resolveRelaySocketUrl(options.url, options.allowInsecureLoopback === true),
      peerKind: options.peerKind,
      credentials: options.credentials,
      clientInfo,
      clientInstanceId: options.clientInstanceId ?? relayRandomId(),
      acceptTimeoutMs: options.acceptTimeoutMs ?? RELAY_DEFAULTS.defaultAcceptTimeoutMs,
      handlerConcurrency: options.handlerConcurrency ?? RELAY_DEFAULTS.inboundHandlerConcurrencyDefault,
      allowInsecureLoopback: options.allowInsecureLoopback === true,
      inboundCapacity: Math.max(
        RELAY_DEFAULTS.inboundCapacityDefault,
        advanced.inboundCapacity ?? RELAY_DEFAULTS.inboundCapacityDefault,
      ),
      advanced,
    };
    if (!Number.isInteger(this.options.acceptTimeoutMs) || this.options.acceptTimeoutMs <= 0) {
      throw new RelayError({ code: 'INVALID_ARGUMENT', message: 'acceptTimeoutMs must be a positive integer' });
    }
    if (!Number.isInteger(this.options.handlerConcurrency)
      || this.options.handlerConcurrency < 1
      || this.options.handlerConcurrency > RELAY_DEFAULTS.inboundHandlerConcurrencyMax) {
      throw new RelayError({
        code: 'INVALID_ARGUMENT',
        message: `handlerConcurrency must be between 1 and ${RELAY_DEFAULTS.inboundHandlerConcurrencyMax}`,
      });
    }
    this.inbound = new InboundRegistry({
      concurrency: this.options.handlerConcurrency,
      capacity: this.options.inboundCapacity,
      dedupMax: advanced.inboundDedupMax ?? 1024,
      dedupTtlMs: advanced.dedupTtlMs ?? RELAY_DEFAULTS.dedupTtlMs,
      monotonicNow: () => this.monotonicNow(),
    });
    this.historyReader = new HistoryReader((query, callOptions) => this.callHistory(query, callOptions));
  }

  /* ---------------------------------------------------------------------- */
  /* Observation                                                             */
  /* ---------------------------------------------------------------------- */

  get connectionState(): ConnectionState {
    return this.clientState;
  }

  get isConnected(): boolean {
    return this.clientState === 'connected' && this.transport?.isReady === true;
  }

  get clientInstanceId(): string {
    return this.options.clientInstanceId;
  }

  /** Session facts of the current connection; null while not authenticated. */
  get connectionInfo(): ConnectionInfo | null {
    return this.welcomeInfo ? { ...this.welcomeInfo, limits: { ...this.welcomeInfo.limits } } : null;
  }

  onConnectionState(handler: (state: ConnectionState) => void): Unsubscribe {
    this.stateHandlers.add(handler);
    return () => { this.stateHandlers.delete(handler); };
  }

  onError(handler: (error: RelayError) => void): Unsubscribe {
    this.errorHandlers.add(handler);
    return () => { this.errorHandlers.delete(handler); };
  }

  onLateResponse(handler: (response: LateResponse) => void): Unsubscribe {
    this.lateHandlers.add(handler);
    return () => { this.lateHandlers.delete(handler); };
  }

  /* ---------------------------------------------------------------------- */
  /* Lifecycle                                                               */
  /* ---------------------------------------------------------------------- */

  /** Concurrent calls share one connect task. Resolves only after a validated welcome. */
  connect(callOptions: CallOptions = {}): Promise<void> {
    if (this.closed) return Promise.reject(clientClosedError());
    if (this.isConnected) return Promise.resolve();
    // A settled first-handshake promise cannot attest readiness after a socket loss.
    // Share a fresh waiter while the existing transport performs its own reconnect.
    if (!this.connectTask || !this.settleConnect) {
      this.connectTask = new Promise<void>((resolve, reject) => {
        this.settleConnect = { resolve, reject };
      });
      // The task may be rejected long before a caller awaits it.
      this.connectTask.catch(() => undefined);
      if (!this.transport) {
        this.transport = this.createTransport();
        this.transport.start();
      }
    }
    const task = this.connectTask;
    const signal = callOptions.signal;
    if (!signal) return task;
    if (signal.aborted) {
      return Promise.reject(new RelayError({ code: 'CANCELLED', message: 'connect was aborted' }));
    }
    return new Promise<void>((resolve, reject) => {
      const onAbort = (): void => reject(new RelayError({ code: 'CANCELLED', message: 'connect was aborted' }));
      signal.addEventListener('abort', onAbort, { once: true });
      task.then(
        () => { signal.removeEventListener('abort', onAbort); resolve(); },
        (error: RelayError) => { signal.removeEventListener('abort', onAbort); reject(error); },
      );
    });
  }

  /** 幂等关闭；预算随在途记录清空，关闭后的调用不再访问网络。 */
  async close(): Promise<void> {
    this.requestDiagnostics.close();
    if (this.closed) return;
    this.closed = true;
    this.lifecycleAbort.abort();
    this.memorySession.clear();
    this.attemptGeneration += 1;
    const transport = this.transport;
    this.transport = null;
    transport?.stop();
    this.inbound.abortAll();
    this.failAllControls(clientClosedError({ message: 'relay client was closed while waiting for a reply' }));
    this.failAllResponseAcks();
    const records = this.pending.clear();
    for (const record of records) {
      this.clearOutboundTimers(record.requestId);
      record.settled = true;
      record.reject?.(new RelayError({
        code: 'CLIENT_CLOSED',
        message: 'relay client was closed before the request settled',
        requestId: record.requestId,
        groupId: record.groupId,
        acceptance: record.acceptance,
        execution: 'unknown',
        retryEnvelope: record.retryEnvelope,
      }));
    }
    const settle = this.settleConnect;
    this.settleConnect = null;
    settle?.reject(clientClosedError({ message: 'relay client was closed before it connected' }));
    this.connectTask = null;
    this.inbound.setServerOnce(false);
    this.requestFenceNegotiated = false;
    this.helloSentGeneration = null;
    this.welcomeInfo = null;
    this.credentialOwner = null;
    this.setClientState('closed');
  }

  /* ---------------------------------------------------------------------- */
  /* Business handlers                                                       */
  /* ---------------------------------------------------------------------- */

  /** Exactly one synchronous handler per client; duplicate registration throws. */
  onRequest(handler: RelayRequestHandler): void {
    if (typeof handler !== 'function') {
      throw new RelayError({ code: 'INVALID_ARGUMENT', message: 'onRequest requires a function' });
    }
    if (this.requestHandler) {
      throw new RelayError({ code: 'INVALID_ARGUMENT', message: 'an onRequest handler is already registered for this client' });
    }
    this.requestHandler = handler;
  }

  /** Exactly one asynchronous handler per client; duplicate registration throws. */
  onMessage(handler: RelayMessageHandler): void {
    if (typeof handler !== 'function') {
      throw new RelayError({ code: 'INVALID_ARGUMENT', message: 'onMessage requires a function' });
    }
    if (this.messageHandler) {
      throw new RelayError({ code: 'INVALID_ARGUMENT', message: 'an onMessage handler is already registered for this client' });
    }
    this.messageHandler = handler;
  }

  /* ---------------------------------------------------------------------- */
  /* Outbound calls                                                          */
  /* ---------------------------------------------------------------------- */

  async request(options: RequestOptions, callOptions: CallOptions = {}): Promise<RelayResult> {
    return this.sendWithEndpointRotation('sync', options, callOptions) as Promise<RelayResult>;
  }

  async send(options: SendOptions, callOptions: CallOptions = {}): Promise<SendReceipt> {
    return this.sendWithEndpointRotation('async', options, callOptions) as Promise<SendReceipt>;
  }

  /**
   * Replay a persisted retry envelope: same requestId, issuedAt, dedupEpoch and
   * immutable parameters. The server answers from the existing record, so an
   * unknown execution is never turned into a fresh business attempt.
   */
  async retry(envelope: RetryEnvelope, callOptions: CallOptions = {}): Promise<RelayResult | SendReceipt> {
    if (envelope === null || typeof envelope !== 'object') {
      throw new RelayError({ code: 'INVALID_ARGUMENT', message: 'retry requires a retry envelope' });
    }
    assertRequestId(envelope.requestId);
    const options: RequestOptions = {
      requestId: envelope.requestId,
      targetUserId: envelope.targetUserId,
      data: envelope.data,
      persist: envelope.persist,
      allowHistoryPull: envelope.allowHistoryPull,
    };
    if (envelope.mode === 'sync') {
      options.timeoutMs = envelope.timeoutMs ?? undefined;
      options.timeoutPolicy = envelope.timeoutPolicy ?? undefined;
    }
    return this.sendOutbound(envelope.mode, options, callOptions, {
      issuedAt: envelope.issuedAt,
      dedupEpoch: envelope.dedupEpoch,
      deliveryMode: envelope.deliveryMode, returnEndpointId: envelope.returnEndpointId,
      ...(envelope.requestFence !== undefined ? { requestFence: { ...envelope.requestFence } } : {}),
    });
  }

  /** Explicit cancel intent. Returns the server cancelState; it never claims the handler stopped. */
  async cancel(requestId: string, callOptions: CallOptions = {}): Promise<CancelAck> {
    this.requireConnectedForCall();
    assertRequestId(requestId);
    const frame = cancelFrame(this.newId(), requestId, 'caller');
    const reply = await this.callControl<CancelAckFrame>(frame, 'cancel_ack', callOptions);
    const record = this.pending.find(requestId);
    if (record) {
      record.cancelAckState = reply.cancelState;
      if (reply.cancelState === 'requested') record.cancelState = 'requested';
    }
    return { requestId, cancelState: reply.cancelState };
  }

  /**
   * State query for a request this client sent. A miss is a successful query
   * with `lookup=unknown_or_expired`, never proof that it was never sent.
   */
  async getRequest(requestId: string, callOptions: CallOptions = {}): Promise<RequestState> {
    this.requireConnectedForCall();
    assertRequestId(requestId);
    const reply = await this.callControl<RequestStateFrame>(
      requestGetFrame(this.newId(), requestId), 'request_state', callOptions,
    );
    return {
      requestId,
      groupId: reply.groupId ?? null,
      lookup: reply.data.lookup,
      acceptance: reply.data.acceptance,
      execution: reply.data.execution,
      waiterState: reply.data.waiterState,
      cancelState: reply.data.cancelState,
      dedupExpiresAt: reply.data.dedupExpiresAt,
      result: reply.data.result,
    };
  }

  /** One history page. Read-only: no business handler is ever invoked from history. */
  async getHistory(query: HistoryQuery, callOptions: CallOptions = {}): Promise<HistoryPage> {
    this.requireConnectedForCall();
    return this.historyReader.getPage(query, callOptions);
  }

  /** Read-only, owner-authorized relay presence for one bounded batch. */
  async getPresence(targetUserIds: string[], callOptions: CallOptions = {}): Promise<RelayPresenceSnapshot> {
    this.requireConnectedForCall();
    if (!Array.isArray(targetUserIds) || targetUserIds.length < 1 || targetUserIds.length > 100 ||
        targetUserIds.some(id => typeof id !== 'string' || !id || id.length > 128) ||
        new Set(targetUserIds).size !== targetUserIds.length) {
      throw new RelayError({ code: 'INVALID_ARGUMENT', message: 'targetUserIds must be 1..100 distinct IM user IDs' });
    }
    const reply = await this.callControl<PresenceStateFrame>(
      presenceGetFrame(this.newId(), [...targetUserIds]), 'presence_state', callOptions,
    );
    if (reply.states.length !== targetUserIds.length ||
        reply.states.some((item, index) => item.userId !== targetUserIds[index])) {
      throw new RelayError({ code: 'PROTOCOL_ERROR', message: 'presence response targets do not match the request' });
    }
    return { checkedAtMs: reply.checkedAtMs, states: reply.states };
  }

  /* ---------------------------------------------------------------------- */
  /* Internals: clocks, ids, transport wiring                                */
  /* ---------------------------------------------------------------------- */

  private monotonicNow(): number {
    return (this.options.advanced.monotonicNow ?? defaultMonotonicNow)();
  }

  private wallNow(): number {
    return (this.options.advanced.now ?? Date.now)();
  }

  private newId(): string {
    return (this.options.advanced.newId ?? relayRandomId)();
  }

  private timing(): typeof DEFAULT_RELAY_TIMING {
    return { ...DEFAULT_RELAY_TIMING, ...(this.options.advanced.timing ?? {}) };
  }

  private createTransport(): RelayTransport {
    return new RelayTransport({
      url: this.options.url,
      factory: this.options.advanced.webSocketFactory as WebSocketFactory | undefined,
      timing: this.timing(),
      monotonicNow: () => this.monotonicNow(),
      random: this.options.advanced.random ?? Math.random,
      onOpen: () => this.handleSocketOpen(),
      onFrame: (text) => this.handleFrame(text),
      onSocketGone: (error) => this.handleSocketGone(error),
      onStateChange: (state) => this.handleTransportState(state),
      onHeartbeat: () => this.sendHeartbeat(),
      onError: (error) => this.emitError(error),
    });
  }

  private handleTransportState(state: ConnectionState): void {
    if (this.closed) return;
    this.setClientState(state);
  }

  private setClientState(state: ConnectionState): void {
    if (this.clientState === state) return;
    this.clientState = state;
    for (const handler of [...this.stateHandlers]) {
      try {
        handler(state);
      } catch {
        // observers may never break the client
      }
    }
  }

  private emitError(error: RelayError): void {
    if (this.capabilityRestart) return;
    for (const handler of [...this.errorHandlers]) {
      try {
        handler(error);
      } catch {
        // observers may never break the client
      }
    }
  }

  private handleSocketOpen(): void {
    if (this.closed) return;
    this.helloSentGeneration = null;
    const generation = ++this.attemptGeneration;
    void this.performHandshake(generation);
  }

  private async performHandshake(generation: number): Promise<void> {
    const frameId = this.newId();
    this.helloFrameId = frameId;
    let credential;
    try {
      credential = await resolveCredential(this.options.credentials, new AbortController().signal);
    } catch (cause) {
      const error = toRelayError(cause, 'UNAUTHORIZED', {
        message: 'credential provider failed; relay never connects anonymously',
      });
      this.emitError(error);
      this.rejectConnect(error);
      return;
    }
    if (this.closed || generation !== this.attemptGeneration || this.transport?.isSocketOpen !== true) return;
    if (credential.userId !== undefined && this.boundUserId !== null && credential.userId !== this.boundUserId) {
      this.rejectConnect(new RelayError({ code: 'UNAUTHORIZED', message: 'authenticated identity changed; create a new relay client' }));
      return;
    }
    this.loseMemoryEndpoint(this.memorySession.expire(this.serverNow()));
    try {
      const hello: HelloFrame = {
        ...this.memorySession.hello(!this.legacyHello && this.options.advanced.memoryDelivery !== false),
        version: PROTOCOL_VERSION,
        type: 'hello',
        frameId,
        auth: {
          token: credential.token,
          ...(credential.userId !== undefined ? { userId: credential.userId } : {}),
          ...(credential.platformId !== undefined ? { platformId: credential.platformId } : {}),
        },
        peerKind: this.options.peerKind,
        clientInfo: this.options.clientInfo,
        clientInstanceId: this.options.clientInstanceId,
        handlerCapacity: this.options.handlerConcurrency,
        inboundCapacity: this.options.inboundCapacity,
        maxDataBytes: RELAY_DEFAULTS.dataBytes,
        ...(!this.legacyHello ? { deliveryDedupMode: SERVER_ONCE_DEDUP_MODE, requestFenceMode: SESSION_SEQUENCE_FENCE_MODE } : {}),
        data: null,
      };
      this.transport.send(encodeClientFrame(hello));
      this.helloSentGeneration = generation;
    } catch (cause) {
      this.emitError(toRelayError(cause, 'LOCAL_OFFLINE'));
      return;
    }
    // Kept only for the identity cross-check of the incoming welcome.
    this.credentialOwner = credential.userId === undefined ? null : { userId: credential.userId };
  }

  private handleWelcome(frame: WelcomeFrame): void {
    const expected = this.helloFrameId;
    if (!expected || frame.frameId !== expected) {
      const error = new RelayError({
        code: 'PROTOCOL_ERROR',
        message: 'welcome frameId does not correlate with the hello of this connection',
      });
      this.emitError(error);
      this.transport?.dropConnection(error);
      return;
    }
    if (this.credentialOwner && frame.userId !== this.credentialOwner.userId) {
      const error = new RelayError({
        code: 'PROTOCOL_ERROR',
        message: 'welcome userId does not match the authenticated credential',
      });
      this.emitError(error);
      this.transport?.dropConnection(error);
      return;
    }
    if (this.boundUserId !== null && frame.userId !== this.boundUserId) {
      const error = new RelayError({
        code: 'UNAUTHORIZED',
        message: 'authenticated identity changed on reconnect; create a new relay client',
      });
      this.emitError(error);
      this.transport?.dropConnection(error);
      return;
    }
    try {
      this.loseMemoryEndpoint(this.memorySession.welcome(frame));
    } catch (cause) {
      const error = toRelayError(cause, 'PROTOCOL_ERROR');
      this.emitError(error); this.transport?.dropConnection(error); return;
    }
    this.boundUserId = frame.userId;
    this.requestFenceNegotiated = !this.legacyHello
      && frame.deliveryDedupMode === SERVER_ONCE_DEDUP_MODE && frame.requestFenceMode === SESSION_SEQUENCE_FENCE_MODE;
    this.inbound.setServerOnce(this.requestFenceNegotiated);
    // 同一服务端session不可倒退重用序号；真正的新会话才从1开始。
    if (this.requestFenceSessionId !== frame.sessionId) {
      this.requestFenceSessionId = frame.sessionId;
      this.requestFenceSequence = 0;
    }
    const limits: RelayLimits = {
      dataBytes: frame.limits.dataBytes,
      frameBytes: frame.limits.frameBytes,
      maxSyncTimeoutMs: frame.limits.maxSyncTimeoutMs,
    };
    this.serverTimeOffsetMs = frame.serverTime - this.wallNow();
    this.welcomeInfo = {
      ...(frame.deliveryMode === MEMORY_DELIVERY_MODE ? { deliveryMode: MEMORY_DELIVERY_MODE,
        returnEndpointId: frame.returnEndpointId, returnEndpointExpiresAt: frame.returnEndpointExpiresAt } : {}),
      sessionId: frame.sessionId,
      userId: frame.userId,
      serverTime: frame.serverTime,
      dedupEpoch: frame.dedupEpoch,
      limits,
    };
    this.transport?.markReady();
    this.setClientState('connected');
    const settle = this.settleConnect;
    this.settleConnect = null;
    settle?.resolve();
  }

  private handleSocketGone(error: RelayError): void {
    if (this.closed) return;
    // 失去连接只清退本代发送窗口，原业务等待及回包预算保持到原终态。
    this.pending.disconnect(this.attemptGeneration);
    this.attemptGeneration += 1;
    this.inbound.setServerOnce(false);
    this.requestFenceNegotiated = false;
    this.helloSentGeneration = null;
    this.failAllResponseAcks();
    this.welcomeInfo = null;
    this.credentialOwner = null;
    this.setClientState('reconnecting');
    // 保留原业务等待；连接中断不能证明请求未被受理或执行失败。
    this.emitError(new RelayError({
      code: 'CONNECTION_LOST',
      message: error.message,
      acceptance: 'unknown',
      execution: 'unknown',
    }));
  }

  private sendHeartbeat(): void {
    if (this.closed || !this.isConnected) return;
    try {
      this.transport?.send(encodeClientFrame(pingFrame(this.newId())));
    } catch (cause) {
      this.emitError(toRelayError(cause, 'LOCAL_OFFLINE'));
    }
  }

  private rejectConnect(error: RelayError): void {
    const settle = this.settleConnect;
    if (!settle) return;
    this.settleConnect = null;
    settle.reject(error);
  }

  private requireConnectedForCall(): void {
    if (this.closed) throw clientClosedError();
    if (!this.isConnected) throw localOfflineError();
  }

  private serverNow(): number {
    return Math.round(this.wallNow() + (this.serverTimeOffsetMs ?? 0));
  }

  private requireWelcome(): ConnectionInfo {
    if (!this.welcomeInfo) throw localOfflineError();
    return this.welcomeInfo;
  }

  /* ---------------------------------------------------------------------- */
  /* Internals: frame intake                                                 */
  /* ---------------------------------------------------------------------- */

  private handleFrame(text: string): void {
    let frame: RelayServerFrame;
    try {
      frame = decodeFrame(text, { direction: 'im_to_sdk' }) as RelayServerFrame;
    } catch (cause) {
      // A malformed frame is reported and dropped; the read loop stays alive.
      this.emitError(toRelayError(cause, 'PROTOCOL_ERROR'));
      return;
    }
    switch (frame.type) {
      case 'welcome': this.handleWelcome(frame); return;
      case 'ping': this.replyPong(frame.frameId); return;
      case 'pong': return;
      case 'queued': this.handleQueued(frame); return;
      case 'ack': this.handleAck(frame); return;
      case 'delivery': this.handleDelivery(frame); return;
      case 'response': this.handleResponse(frame); return;
      case 'response_ack': this.handleResponseAck(frame); return;
      case 'cancel': this.handleCancel(frame); return;
      case 'cancel_ack': this.resolveControl(frame.frameId, frame); return;
      case 'request_state': this.resolveControl(frame.frameId, frame); return;
      case 'history_page': this.resolveControl(frame.frameId, frame); return;
      case 'presence_state': this.resolveControl(frame.frameId, frame); return;
      case 'error': this.handleErrorFrame(frame); return;
      default: return;
    }
  }

  private replyPong(frameId: string): void {
    try {
      this.transport?.send(encodeClientFrame(pongFrame(frameId)));
    } catch (cause) {
      this.emitError(toRelayError(cause, 'LOCAL_OFFLINE'));
    }
  }

  private restartCapabilityNegotiation(): void {
    this.capabilityRestart = true;
    try { this.transport?.dropConnection(new RelayError({ code: 'UNSUPPORTED_VERSION', message: 'retrying compatible relay handshake' })); }
    finally { this.capabilityRestart = false; }
  }

  private loseMemoryEndpoint(endpoint: string | null): void {
    if (!endpoint) return;
    for (const record of this.pending.activeRecords()) {
      if (record.memoryEndpointId !== endpoint || !this.settleOutbound(record, 'endpoint-lost')) continue;
      record.reject?.(new RelayError({ code: 'REQUEST_STATE_LOST', message: 'original return endpoint is no longer recoverable',
        requestId: record.requestId, acceptance: record.acceptance, execution: 'unknown', retryEnvelope: record.retryEnvelope }));
    }
    this.pending.dropMemoryEndpoint(endpoint);
  }

  private handleQueued(frame: QueuedFrame): void {
    const record = this.pending.get(frame.requestId);
    if (!record) {
      if (this.pending.find(frame.requestId)) return;
      this.emitError(new RelayError({ code: 'PROTOCOL_ERROR', message: 'queued for an unknown request', requestId: frame.requestId }));
      return;
    }
    if (!record.memoryEndpointId || record.memoryEndpointId !== this.memorySession.endpoint) {
      this.emitError(new RelayError({ code: 'PROTOCOL_ERROR', message: 'queued requires the original memory endpoint', requestId: frame.requestId }));
      return;
    }
    if (frame.replyExpiresAt > (this.memorySession.expiresAt ?? 0)) {
      this.emitError(new RelayError({ code: 'PROTOCOL_ERROR', message: 'queued reply exceeds return endpoint lifetime', requestId: frame.requestId }));
      return;
    }
    // 重复排队确认只能重复原事实，不能续期、覆盖受理状态或再次归还额度。
    if (record.memoryReplyExpiresAt !== undefined) {
      if (record.memoryRequestExpiresAt !== frame.requestExpiresAt || record.memoryReplyExpiresAt !== frame.replyExpiresAt
        || record.dedupExpiresAt !== frame.dedupExpiresAt) {
        this.emitError(new RelayError({ code: 'PROTOCOL_ERROR', message: 'queued deadlines changed', requestId: frame.requestId }));
      }
      return;
    }
    record.memoryRequestExpiresAt = frame.requestExpiresAt;
    record.memoryReplyExpiresAt = frame.replyExpiresAt;
    record.dedupExpiresAt = frame.dedupExpiresAt;
    this.pending.acknowledge(record.requestId);
    this.clearOutboundTimer(record.requestId, 'accept');
    const delay = Math.max(0, frame.requestExpiresAt - this.serverNow());
    if (record.mode === 'sync') {
      record.deadlineMono = Math.min(record.deadlineMono ?? Infinity, this.monotonicNow() + delay);
      this.armSyncDeadline(record);
    } else if (record.acceptance !== 'accepted') {
      const timer = setTimeout(() => {
        if (!this.settleOutbound(record, 'accept-timeout')) return;
        record.reject?.(new RelayError({ code: 'ACCEPT_TIMEOUT', message: 'queued request expired before target admission',
          requestId: record.requestId, acceptance: 'unknown', execution: 'unknown', retryEnvelope: record.retryEnvelope }));
      }, delay);
      this.setOutboundTimer(record.requestId, 'accept', timer);
    }
  }

  private handleAck(frame: AckFrame): void {
    const record = this.pending.get(frame.requestId);
    if (!record) {
      // 已结算请求的重复受理证据不改变结果或预算。
      if (!this.pending.find(frame.requestId)) {
        this.emitError(new RelayError({
          code: 'PROTOCOL_ERROR',
          message: 'ack for an unknown requestId',
          requestId: frame.requestId,
        }));
      }
      return;
    }
    record.acceptance = 'accepted';
    this.pending.acknowledge(record.requestId);
    record.groupId = frame.groupId;
    record.dedupExpiresAt = frame.dedupExpiresAt;
    if (record.mode === 'async') {
      if (!this.settleOutbound(record, 'ack')) return;
      record.resolve?.({
        requestId: record.requestId,
        groupId: frame.groupId,
        acceptedAt: frame.acceptedAt,
        dedupExpiresAt: frame.dedupExpiresAt,
        persisted: frame.persisted,
      });
      return;
    }
    this.clearOutboundTimer(record.requestId, 'accept');
    if (record.timeoutMs !== null) {
      const offset = this.serverTimeOffsetMs ?? 0;
      const delay = (frame.acceptedAt + record.timeoutMs - offset) - this.wallNow();
      const localNow = this.monotonicNow();
      record.deadlineMono = record.memoryEndpointId || record.rootDeadlineMono !== undefined
        ? Math.min(record.deadlineMono ?? Infinity, localNow + Math.max(0, delay))
        : Math.max(localNow + 250, localNow + delay);
      this.armSyncDeadline(record);
    }
  }

  private handleResponse(frame: ResponseFrame): void {
    const record = this.pending.get(frame.requestId) ?? this.pending.find(frame.requestId);
    if (!record) {
      this.emitError(new RelayError({
        code: 'PROTOCOL_ERROR',
        message: 'response for a requestId this client never sent',
        requestId: frame.requestId,
      }));
      return;
    }
    if (record.memoryEndpointId && (record.memoryEndpointId !== this.memorySession.endpoint
      || frame.senderUserId !== record.frame.targetUserId)) {
      this.emitError(new RelayError({ code: 'PROTOCOL_ERROR', message: 'response does not match the retained return endpoint', requestId: frame.requestId }));
      return;
    }
    const body: RelayResult = {
      requestId: frame.requestId,
      groupId: frame.groupId,
      senderUserId: frame.senderUserId,
      deliveryId: frame.deliveryId,
      status: frame.status,
      persisted: frame.persisted,
      acceptedAt: frame.acceptedAt ?? null,
      data: frame.data,
      error: frame.error ? normalizeErrorData(frame.error) : null,
    };
    if (record.settled) {
      // A late response is observable through onLateResponse but never re-completes the call.
      this.emitLateResponse(body);
      return;
    }
    if (record.mode === 'async') {
      // Admission proof for an async send; async execution stays unknown.
      if (this.settleOutbound(record, 'response-before-ack')) {
        record.resolve?.({
          requestId: record.requestId,
          groupId: frame.groupId,
          acceptedAt: frame.acceptedAt ?? this.serverNow(),
          dedupExpiresAt: record.dedupExpiresAt ?? 0,
          persisted: frame.persisted,
        });
      }
      return;
    }
    if (!this.settleOutbound(record, 'response')) return;
    if (frame.status === 'failed') {
      const wire = body.error ?? normalizeErrorData(null);
      // The wire error code is authoritative for a failed result: REMOTE_ERROR for a
      // business failure, REMOTE_HANDLER_NOT_FOUND / BUSY / ... when IM or the peer
      // reports a stronger fact.
      record.reject?.(new RelayError({
        code: wire.code,
        message: wire.message ?? 'remote business handler failed',
        remoteCode: wire.remoteCode,
        requestId: frame.requestId,
        groupId: frame.groupId,
        data: frame.data,
        acceptance: wire.acceptance,
        execution: wire.execution,
        retryEnvelope: record.retryEnvelope,
      }));
      return;
    }
    record.resolve?.(body);
  }

  private handleResponseAck(frame: ResponseAckFrame): void {
    const waiter = this.responseAckWaiters.get(frame.deliveryId);
    if (!waiter) return;
    if ((frame.requestId !== undefined && waiter.requestId !== frame.requestId)
      || waiter.generation !== this.attemptGeneration) {
      this.emitError(new RelayError({ code: 'PROTOCOL_ERROR', message: 'response_ack does not match the pending result' }));
      return;
    }
    clearTimeout(waiter.timer);
    this.responseAckWaiters.delete(frame.deliveryId);
    waiter.resolve(true);
  }

  private handleCancel(frame: CancelFrame): void {
    // IM -> target SDK: the handler observes the signal; nothing is proven yet.
    if (frame.deliveryId) this.inbound.requestCancel(frame.deliveryId);
  }

  private handleErrorFrame(frame: ErrorFrame): void {
    const wire = normalizeErrorData(frame.error);
    const error = new RelayError({
      code: wire.code,
      message: wire.message ?? wire.code,
      remoteCode: wire.remoteCode,
      requestId: frame.requestId ?? null,
      groupId: frame.groupId ?? null,
      data: frame.data,
      acceptance: wire.acceptance,
      execution: wire.execution,
    });
    if (this.clientState === 'authenticating' && this.transport?.isSocketOpen === true
      && this.helloSentGeneration === this.attemptGeneration && this.helloFrameId !== null
      && (frame.frameId === undefined || frame.frameId === this.helloFrameId) && !frame.requestId) {
      const rejected = this.memorySession.rejection(wire.code, wire.message ?? '');
      if (rejected) {
        this.loseMemoryEndpoint(rejected.lost);
        this.restartCapabilityNegotiation();
        return;
      }
    }
    // 仅远端明确拒绝当前 hello 的未知字段可降级。字段类型/取值错误、
    // 非本次 frameId、非法 welcome 或普通网络错误都不是旧协议能力证明。
    const rejectsUnknownDedupField = /^(?:envelope-unknown-field|frame-field-unknown|unknown field)(?:\s*:\s*|\s+)(?:deliveryDedupMode|requestFenceMode)(?:\s|$)/i
      .test(wire.message ?? '');
    if (this.clientState === 'authenticating' && this.transport?.isSocketOpen === true
      && this.helloSentGeneration === this.attemptGeneration && this.helloFrameId !== null
      && !this.legacyHello && wire.code === 'PROTOCOL_ERROR' && rejectsUnknownDedupField
      && (frame.frameId === undefined || frame.frameId === this.helloFrameId)) {
      this.legacyHello = true;
      this.restartCapabilityNegotiation();
      return;
    }
    if (frame.frameId && frame.frameId === this.helloFrameId && this.settleConnect) {
      // A failed hello is correlated by frameId: authentication failed.
      this.rejectConnect(error);
      return;
    }
    if (frame.frameId && this.controls.has(frame.frameId)) {
      this.failControl(frame.frameId, error);
      return;
    }
    if (frame.requestId) {
      const record = this.pending.get(frame.requestId) ?? this.pending.find(frame.requestId);
      if (!record) {
        this.emitError(error);
        return;
      }
      // 先保存终态受理事实，使轻量历史快照与返回错误保持一致。
      if (!record.settled) record.acceptance = wire.acceptance;
      if (!record.settled && this.settleOutbound(record, 'error-frame')) {
        record.reject?.(new RelayError({
          code: error.code,
          message: error.message,
          remoteCode: error.remoteCode,
          requestId: frame.requestId,
          groupId: frame.groupId ?? record.groupId,
          data: frame.data,
          acceptance: wire.acceptance,
          execution: wire.execution,
          retryEnvelope: record.retryEnvelope,
        }));
        return;
      }
    }
    this.emitError(error);
  }

  private emitLateResponse(response: LateResponse): void {
    for (const handler of [...this.lateHandlers]) {
      try {
        handler(response);
      } catch {
        // observers may never break the read loop
      }
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Internals: outbound requests                                            */
  /* ---------------------------------------------------------------------- */

  private validateSendOptions(mode: RelayMode, options: SendOptions & Partial<RequestOptions>): void {
    if (options === null || typeof options !== 'object') {
      throw new RelayError({ code: 'INVALID_ARGUMENT', message: 'request options must be an object' });
    }
    assertUserId(options.targetUserId, 'targetUserId');
    assertSerializableData(options.data as JSONValue, Math.min(this.options.maxDataBytes,
      options.persist === true ? RELAY_DEFAULTS.persistDataBytes : RELAY_DEFAULTS.dataBytes));
    const persist = options.persist ?? false;
    const allowHistoryPull = options.allowHistoryPull ?? false;
    if (typeof persist !== 'boolean' || typeof allowHistoryPull !== 'boolean') {
      throw new RelayError({ code: 'INVALID_ARGUMENT', message: 'persist/allowHistoryPull must be booleans' });
    }
    if (allowHistoryPull && !persist) {
      throw new RelayError({ code: 'INVALID_ARGUMENT', message: 'allowHistoryPull=true requires persist=true' });
    }
    if (mode === 'async' && (options.timeoutMs !== undefined || options.timeoutPolicy !== undefined)) {
      throw new RelayError({
        code: 'INVALID_ARGUMENT',
        message: 'send() is asynchronous and cannot carry timeoutMs/timeoutPolicy',
      });
    }
    if (mode === 'sync') {
      if (options.timeoutMs !== undefined
        && (!Number.isInteger(options.timeoutMs)
          || options.timeoutMs < RELAY_DEFAULTS.minSyncTimeoutMs
          || options.timeoutMs > RELAY_DEFAULTS.maxSyncTimeoutMs)) {
        throw new RelayError({
          code: 'INVALID_ARGUMENT',
          message: `timeoutMs must be between ${RELAY_DEFAULTS.minSyncTimeoutMs} and ${RELAY_DEFAULTS.maxSyncTimeoutMs}`,
        });
      }
      if (options.timeoutPolicy !== undefined && options.timeoutPolicy !== 'continue' && options.timeoutPolicy !== 'cancel') {
        throw new RelayError({ code: 'INVALID_ARGUMENT', message: "timeoutPolicy must be 'continue' or 'cancel'" });
      }
    }
  }

  /** 到期前为旧关联留出完整最大期限；轮换不改变业务帧，也不重发旧请求。 */
  private async sendWithEndpointRotation(mode: RelayMode, options: SendOptions & Partial<RequestOptions>, callOptions: CallOptions): Promise<RelayResult | SendReceipt> {
    const expiresAt = this.memorySession.expiresAt;
    const nearExpiry = options?.persist !== true && this.welcomeInfo?.deliveryMode === MEMORY_DELIVERY_MODE
      && expiresAt !== null && expiresAt - this.serverNow() <= RELAY_DEFAULTS.maxSyncTimeoutMs + 1000;
    if (!nearExpiry && !this.endpointRotation) return this.sendOutbound(mode, options, callOptions);
    if (this.closed) throw clientClosedError();
    this.validateSendOptions(mode, options);
    const requestId = options.requestId === undefined ? this.newId() : assertRequestId(options.requestId);
    const snapshot = { ...options, requestId, data: cloneJsonValue(options.data) };
    const started = this.monotonicNow();
    const timeout = mode === 'sync' ? options.timeoutMs ?? RELAY_DEFAULTS.defaultSyncTimeoutMs : this.options.acceptTimeoutMs;
    let release: () => void;
    try {
      release = this.pending.stage(requestId, mode, options.targetUserId, this.attemptGeneration,
        utf8ByteLength(JSON.stringify(snapshot.data)) * 2 + 1024);
    } catch (cause) {
      const error = toRelayError(cause, 'BUSY');
      throw new RelayError({ code: error.code, message: error.message, requestId, acceptance: 'not_accepted', execution: 'not_started' });
    }
    try {
      if (!this.endpointRotation) {
        this.endpointRotation = this.rotateEndpoint().finally(() => { this.endpointRotation = null; });
        void this.endpointRotation.catch(() => undefined);
      }
      await this.waitEndpointRotation(this.endpointRotation, timeout, requestId, mode, callOptions.signal);
      const remaining = timeout - (this.monotonicNow() - started);
      if (remaining <= 0) throw new RelayError({ code: mode === 'sync' ? 'RESPONSE_TIMEOUT' : 'ACCEPT_TIMEOUT',
        message: 'local deadline elapsed before endpoint rotation completed', requestId, acceptance: 'not_accepted', execution: 'not_started' });
      release();
      return this.sendOutbound(mode, snapshot, callOptions, null, mode === 'sync' ? started + timeout : undefined, Math.min(remaining, this.options.acceptTimeoutMs));
    } finally { release(); }
  }

  private async rotateEndpoint(): Promise<void> {
    const old = this.memorySession.endpoint;
    const until = this.memorySession.expiresAt ?? this.serverNow();
    while (this.pending.waitingForRotation || this.inbound.runningCount || this.inbound.queuedCount
      || this.responseAckWaiters.size || this.controls.size) {
      if (this.closed) throw clientClosedError();
      if (this.serverNow() >= until) throw new RelayError({ code: 'BUSY', message: 'return endpoint could not drain before expiry' });
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    if (this.closed) throw clientClosedError();
    this.memorySession.clear();
    this.loseMemoryEndpoint(old);
    this.restartCapabilityNegotiation();
    const deadline = this.monotonicNow() + this.options.acceptTimeoutMs + 3 * RELAY_DEFAULTS.helloWaitMs;
    while (!this.isConnected) {
      if (this.closed) throw clientClosedError();
      if (this.monotonicNow() >= deadline) throw new RelayError({ code: 'LOCAL_OFFLINE', message: 'return endpoint rotation did not reconnect in time' });
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  }

  private waitEndpointRotation(rotation: Promise<void>, timeout: number, requestId: string, mode: RelayMode, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error?: RelayError): void => {
        if (settled) return;
        settled = true; clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        this.lifecycleAbort.signal.removeEventListener('abort', onClose);
        if (error) reject(error); else resolve();
      };
      const onAbort = () => finish(new RelayError({ code: 'CANCELLED', message: 'caller aborted before endpoint rotation completed', requestId, acceptance: 'not_accepted', execution: 'not_started' }));
      const onClose = () => finish(clientClosedError());
      const timer = setTimeout(() => finish(new RelayError({ code: mode === 'sync' ? 'RESPONSE_TIMEOUT' : 'ACCEPT_TIMEOUT', message: 'local wait for endpoint rotation expired', requestId, acceptance: 'not_accepted', execution: 'not_started' })), timeout);
      signal?.addEventListener('abort', onAbort, { once: true });
      this.lifecycleAbort.signal.addEventListener('abort', onClose, { once: true });
      if (signal?.aborted) onAbort(); else if (this.closed) onClose();
      rotation.then(() => finish(), cause => finish(toRelayError(cause, 'LOCAL_OFFLINE')));
    });
  }

  private sendOutbound(
    mode: RelayMode,
    options: SendOptions & Partial<RequestOptions>,
    callOptions: CallOptions,
    fixed: { issuedAt: number; dedupEpoch: string; requestFence?: RelayRequestFence; deliveryMode?: 'legacy' | 'memory_wait_v1'; returnEndpointId?: string } | null = null,
    rootDeadlineMono?: number, acceptTimeoutMs?: number,
  ): Promise<RelayResult | SendReceipt> {
    const createdAtMs = Date.now(), createdMono = this.monotonicNow();
    let record: PendingOutboundRecord;
    try {
      this.requireConnectedForCall();
      this.validateSendOptions(mode, options);
      if (fixed?.requestFence !== undefined && !this.requestFenceNegotiated) {
        throw new RelayError({code:'UNSUPPORTED_VERSION',
          message:'the original request fence cannot be retried through a server without session_seq_v1',
          requestId:options.requestId,acceptance:'unknown',execution:'unknown'});
      }
      const requestId = options.requestId === undefined ? this.newId() : assertRequestId(options.requestId);
      const persist = options.persist ?? false;
      const memoryEndpoint = !persist && this.welcomeInfo?.deliveryMode === MEMORY_DELIVERY_MODE ? this.memorySession.endpoint : null;
      if (fixed && ((fixed.deliveryMode === MEMORY_DELIVERY_MODE && fixed.returnEndpointId !== memoryEndpoint)
        || (fixed.deliveryMode !== MEMORY_DELIVERY_MODE && memoryEndpoint !== null))) {
        throw new RelayError({ code: 'REQUEST_STATE_LOST', message: 'retry route differs from the original return endpoint',
          requestId, acceptance: 'unknown', execution: 'unknown' });
      }
      const allowHistoryPull = options.allowHistoryPull ?? false;
      const timeoutMs = mode === 'sync' ? (options.timeoutMs ?? RELAY_DEFAULTS.defaultSyncTimeoutMs) : null;
      const timeoutPolicy: TimeoutPolicy | null = mode === 'sync' ? (options.timeoutPolicy ?? 'cancel') : null;
      const frame: RequestFrame = {
        version: PROTOCOL_VERSION,
        type: 'request',
        requestId,
        targetUserId: options.targetUserId,
        mode,
        issuedAt: fixed?.issuedAt ?? this.serverNow(),
        dedupEpoch: fixed?.dedupEpoch ?? this.requireWelcome().dedupEpoch,
        data: cloneJsonValue(options.data as JSONValue),
        persist,
        allowHistoryPull,
        ...(fixed?.requestFence !== undefined ? { requestFence: { ...fixed.requestFence } } : {}),
      };
      if (mode === 'sync') {
        frame.timeoutMs = timeoutMs as number;
        frame.timeoutPolicy = timeoutPolicy as TimeoutPolicy;
      }
      const retryEnvelope: RetryEnvelope = {
        deliveryMode: memoryEndpoint ? MEMORY_DELIVERY_MODE : 'legacy',
        ...(memoryEndpoint ? { returnEndpointId: memoryEndpoint } : {}),
        requestId,
        issuedAt: frame.issuedAt,
        dedupEpoch: frame.dedupEpoch,
        targetUserId: frame.targetUserId,
        mode,
        timeoutMs,
        timeoutPolicy,
        persist,
        allowHistoryPull,
        data: cloneJsonValue(frame.data),
        ...(frame.requestFence !== undefined ? { requestFence: { ...frame.requestFence } } : {}),
      };
      record = {
        memoryEndpointId: memoryEndpoint ?? undefined,
        rootDeadlineMono,
        requestId,
        frame,
        retryEnvelope,
        mode,
        timeoutMs,
        timeoutPolicy,
        sentAtMono: this.monotonicNow(),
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
      };
      this.pending.add(record, this.attemptGeneration, fixed !== null);
      const promise = new Promise<RelayResult | SendReceipt>((resolve, reject) => {
        record.resolve = resolve as (value: RelayResult | SendReceipt) => void;
        record.reject = reject;
      });
      this.armAcceptTimeout(record, acceptTimeoutMs);
      if (mode === 'sync') {
        if (memoryEndpoint || rootDeadlineMono !== undefined) record.deadlineMono = rootDeadlineMono ?? record.sentAtMono + (record.timeoutMs ?? RELAY_DEFAULTS.defaultSyncTimeoutMs);
        this.armSyncDeadline(record);
      }
      const trace = this.requestDiagnostics.create(requestId, this.requireWelcome().sessionId, this.options.clientInstanceId, frame.issuedAt, createdAtMs, createdMono, () => this.monotonicNow());
      try {
        // 无await的同一发送队列入口顺序分配。旧重试无凭据时保持缺省，只允许IM查原状态。
        // 入队失败留下跳号也不可回退重用，避免unknown被改造成新的执行尝试。
        if (fixed === null && this.requestFenceNegotiated) {
          if (this.requestFenceSequence >= Number.MAX_SAFE_INTEGER) {
            throw new RelayError({code:'REQUEST_STATE_LOST',message:'relay request sequence exhausted; create a new session'});
          }
          frame.requestFence = Object.freeze({sessionId:this.requireWelcome().sessionId,sequence:++this.requestFenceSequence});
          retryEnvelope.requestFence = frame.requestFence;
        }
        this.transport?.send(encodeClientFrame(frame), trace);
      } catch (cause) {
        trace?.emit('not_enqueued', true);
        this.pending.discard(record.requestId);
        this.clearOutboundTimers(record.requestId);
        return Promise.reject(toRelayError(cause, 'LOCAL_OFFLINE', {
          requestId: record.requestId,
          retryEnvelope: record.retryEnvelope,
          acceptance: 'not_accepted',
        }));
      }
      this.attachAbort(record, callOptions, promise);
      return promise;
    } catch (cause) {
      return Promise.reject(cause);
    }
  }

  /** Attach the caller's AbortSignal: stop waiting locally and send the cancel intent. */
  private attachAbort(
    record: PendingOutboundRecord,
    callOptions: CallOptions,
    promise: Promise<RelayResult | SendReceipt>,
  ): void {
    const signal = callOptions.signal;
    if (!signal) return;
    if (signal.aborted) {
      this.abortOutbound(record);
      void promise.catch(() => undefined);
      return;
    }
    const onAbort = (): void => this.abortOutbound(record);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      () => signal.removeEventListener('abort', onAbort),
      () => signal.removeEventListener('abort', onAbort),
    );
  }

  private abortOutbound(record: PendingOutboundRecord): void {
    if (!this.settleOutbound(record, 'aborted')) return;
    // Cancellation intent only; the remote execution fact is untouched.
    void this.sendCancelIntent(record.requestId, 'caller');
    record.reject?.(new RelayError({
      code: 'CANCELLED',
      message: 'the local caller aborted; remote execution is not proven to have stopped',
      requestId: record.requestId,
      groupId: record.groupId,
      acceptance: record.acceptance,
      execution: 'unknown',
      retryEnvelope: record.retryEnvelope,
      details: { cancelState: 'requested' },
    }));
  }

  private async sendCancelIntent(requestId: string, reason: 'caller' | 'timeout'): Promise<void> {
    if (this.closed || !this.isConnected) return;
    try {
      this.transport?.send(encodeClientFrame(cancelFrame(this.newId(), requestId, reason)));
    } catch (cause) {
      this.emitError(toRelayError(cause, 'LOCAL_OFFLINE', { requestId }));
    }
  }

  private armAcceptTimeout(record: PendingOutboundRecord, timeoutMs = this.options.acceptTimeoutMs): void {
    const timer = setTimeout(() => {
      if (this.closed || record.settled) return;
      if (record.acceptance === 'accepted') {
        this.clearOutboundTimer(record.requestId, 'accept');
        return;
      }
      if (!this.settleOutbound(record, 'accept-timeout')) return;
      record.reject?.(new RelayError({
        code: 'ACCEPT_TIMEOUT',
        message: `no admission ACK within ${this.options.acceptTimeoutMs}ms; the request may still have been admitted`,
        requestId: record.requestId,
        groupId: record.groupId,
        acceptance: 'unknown',
        execution: 'unknown',
        retryEnvelope: record.retryEnvelope,
      }));
    }, timeoutMs);
    this.setOutboundTimer(record.requestId, 'accept', timer);
  }

  private armSyncDeadline(record: PendingOutboundRecord): void {
    this.clearOutboundTimer(record.requestId, 'deadline');
    if (record.mode !== 'sync') return;
    const deadline = record.deadlineMono
      ?? (record.sentAtMono + (record.timeoutMs ?? RELAY_DEFAULTS.defaultSyncTimeoutMs));
    const delay = Math.max(0, deadline - this.monotonicNow());
    const timer = setTimeout(() => {
      if (this.closed || record.settled) return;
      if (!this.settleOutbound(record, 'deadline')) return;
      if (record.timeoutPolicy === 'cancel') void this.sendCancelIntent(record.requestId, 'timeout');
      record.reject?.(new RelayError({
        code: 'RESPONSE_TIMEOUT',
        message: 'the sync deadline elapsed; the request may still complete remotely',
        requestId: record.requestId,
        groupId: record.groupId,
        acceptance: record.acceptance,
        execution: 'unknown',
        retryEnvelope: record.retryEnvelope,
        details: record.timeoutPolicy === 'cancel' ? { cancelState: 'requested' } : undefined,
      }));
    }, delay);
    this.setOutboundTimer(record.requestId, 'deadline', timer);
  }

  /** 由登记处统一完成一次结算和预算归还，再清理原有计时器。 */
  private settleOutbound(record: PendingOutboundRecord, reason: string): boolean {
    if (!this.pending.settle(record.requestId, reason, this.serverNow())) return false;
    record.settled = true;
    this.clearOutboundTimers(record.requestId);
    return true;
  }

  private setOutboundTimer(requestId: string, kind: string, timer: ReturnType<typeof setTimeout>): void {
    this.clearOutboundTimer(requestId, kind);
    (timer as { unref?: () => void }).unref?.();
    this.outboundTimers.set(`${requestId}\u0000${kind}`, timer);
  }

  private clearOutboundTimer(requestId: string, kind: string): void {
    const key = `${requestId}\u0000${kind}`;
    const timer = this.outboundTimers.get(key);
    if (timer === undefined) return;
    clearTimeout(timer);
    this.outboundTimers.delete(key);
  }

  private clearOutboundTimers(requestId: string): void {
    for (const key of [...this.outboundTimers.keys()]) {
      if (key.startsWith(`${requestId}\u0000`)) this.clearOutboundTimer(requestId, key.slice(requestId.length + 1));
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Internals: control calls (cancel / query / history)                     */
  /* ---------------------------------------------------------------------- */

  private callControl<T extends RelayServerFrame>(
    frame: RelayClientFrame & { frameId: string },
    kind: ControlWaiter['kind'],
    callOptions: CallOptions,
  ): Promise<T> {
    const timeoutMs = this.timing().controlTimeoutMs;
    return new Promise<T>((resolve, reject) => {
      const signal = callOptions.signal;
      if (signal?.aborted) {
        reject(new RelayError({ code: 'CANCELLED', message: 'the control call was aborted' }));
        return;
      }
      const timer = setTimeout(() => {
        this.failControl(frame.frameId, new RelayError({
          code: 'CONNECTION_LOST',
          message: `relay ${kind} reply timed out after ${timeoutMs}ms`,
          details: { kind },
        }));
      }, timeoutMs);
      (timer as { unref?: () => void }).unref?.();
      this.controls.set(frame.frameId, {
        kind,
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });
      if (signal) {
        signal.addEventListener('abort', () => {
          this.failControl(frame.frameId, new RelayError({ code: 'CANCELLED', message: 'the control call was aborted' }));
        }, { once: true });
      }
      try {
        this.transport?.send(encodeClientFrame(frame));
      } catch (cause) {
        this.failControl(frame.frameId, toRelayError(cause, 'LOCAL_OFFLINE'));
      }
    });
  }

  private resolveControl(frameId: string, frame: RelayServerFrame): void {
    const waiter = this.controls.get(frameId);
    if (!waiter) {
      this.emitError(new RelayError({
        code: 'PROTOCOL_ERROR',
        message: `unexpected ${frame.type} reply without a matching pending control call`,
      }));
      return;
    }

    if (waiter.kind !== frame.type) {
      this.failControl(frameId, new RelayError({ code: 'PROTOCOL_ERROR', message: 'control reply type does not match the request' }));
      return;
    }
    this.controls.delete(frameId);
    if (waiter.timer) clearTimeout(waiter.timer);
    waiter.resolve(frame);
  }

  private failControl(frameId: string, error: RelayError): void {
    const waiter = this.controls.get(frameId);
    if (!waiter) return;
    this.controls.delete(frameId);
    if (waiter.timer) clearTimeout(waiter.timer);
    waiter.reject(error);
  }

  private failAllControls(error: RelayError): void {
    for (const frameId of [...this.controls.keys()]) this.failControl(frameId, error);
  }

  private async callHistory(query: NormalizedHistoryQuery, callOptions: CallOptions): Promise<HistoryPageFrame> {
    if (!this.isConnected) throw localOfflineError();
    const frame = historyGetFrame(this.newId(), query.groupId, query.cursor, query.limit);
    return this.callControl<HistoryPageFrame>(frame, 'history_page', callOptions);
  }

  /* ---------------------------------------------------------------------- */
  /* Internals: inbound deliveries                                           */
  /* ---------------------------------------------------------------------- */

  private handleDelivery(frame: DeliveryFrame): void {
    const generation = this.attemptGeneration;
    const handler = frame.mode === 'sync' ? this.requestHandler : this.messageHandler;
    if (!handler) {
      this.reportMissingHandler(frame);
      return;
    }
    const decision = this.inbound.begin({
      deliveryId: frame.deliveryId,
      requestId: frame.requestId,
      requesterUserId: frame.senderUserId,
      groupId: frame.groupId,
      mode: frame.mode,
      timeoutPolicy: frame.timeoutPolicy ?? null,
      deadlineAt: frame.deadlineAt ?? null,
      persist: frame.persist ?? false,
      allowHistoryPull: frame.allowHistoryPull ?? false,
      payloadHash: this.deliveryFingerprint(frame),
      acceptedAt: frame.acceptedAt,
      receivedAtMono: this.monotonicNow(),
      sourceFrame: frame,
      generation,
    });
    switch (decision.kind) {
      case 'conflict':
        // Same delivery content is expected; different content is a protocol error.
        this.emitError(new RelayError({
          code: 'PROTOCOL_ERROR',
          message: 'duplicate delivery carries different immutable content',
          requestId: frame.requestId,
          groupId: frame.groupId,
        }));
        return;
      case 'duplicate-running':
        // The running handler will produce the one and only response.
        this.releaseAliasCredit(decision.record, frame.deliveryId, generation);
        return;
      case 'duplicate-completed': {
        const previous = decision.record.response;
        if (frame.mode === 'sync' && previous) {
          const replay = responseFrame({
            requestId: previous.requestId,
            deliveryId: frame.deliveryId,
            groupId: previous.groupId,
            senderUserId: previous.senderUserId,
            status: previous.status,
            persisted: previous.persisted,
            data: previous.data,
            error: previous.error ?? null,
          });
          void this.writeInboundResponse(replay, true).then(() => this.releaseAliasCredit(decision.record, frame.deliveryId, generation));
          return;
        }
        this.releaseAliasCredit(decision.record, frame.deliveryId, generation);
        return;
      }
      case 'overloaded':
        this.reportOverloaded(frame);
        return;
      case 'queued':
        return;
      case 'start':
        void this.runInbound(decision.record, handler);
        return;
      default: return;
    }
  }

  /** No handler registered: record the truth, never fake a business success. */
  private reportMissingHandler(frame: DeliveryFrame): void {
    const generation = this.attemptGeneration;
    const error = new RelayError({
      code: 'REMOTE_HANDLER_NOT_FOUND',
      message: frame.mode === 'sync'
        ? 'no synchronous handler is registered on this relay client'
        : 'no asynchronous handler is registered on this relay client',
      requestId: frame.requestId,
      groupId: frame.groupId,
      acceptance: 'accepted',
      execution: 'not_started',
    });
    this.emitError(error);
    if (frame.mode === 'sync') {
      const failed = responseFrame({
        requestId: frame.requestId,
        deliveryId: frame.deliveryId,
        groupId: frame.groupId,
        senderUserId: frame.targetUserId,
        status: 'failed',
        persisted: false,
        data: null,
        error: {
          code: 'REMOTE_HANDLER_NOT_FOUND',
          message: error.message,
          remoteCode: null,
          acceptance: 'accepted',
          execution: 'not_started',
          data: null,
        },
      });
      void this.writeInboundResponse(failed, true, generation).then(() => this.releaseCredit(frame.deliveryId, generation));
      return;
    }
    this.releaseCredit(frame.deliveryId);
  }

  private reportOverloaded(frame: DeliveryFrame): void {
    const generation = this.attemptGeneration;
    this.emitError(new RelayError({
      code: 'BUSY',
      message: 'local inbound capacity or dedup cache is exhausted; the delivery was not handled',
      requestId: frame.requestId,
      groupId: frame.groupId,
      acceptance: 'accepted',
      execution: 'unknown',
      details: { reason: this.inbound.activeCount >= this.options.inboundCapacity ? 'inbound_active_limit' : 'legacy_dedup_limit',
        active: this.inbound.activeCount, running: this.inbound.runningCount, queued: this.inbound.queuedCount, responseAckWaiters: this.responseAckWaiters.size },
    }));
    if (frame.mode === 'sync') {
      const failed = responseFrame({
        requestId: frame.requestId,
        deliveryId: frame.deliveryId,
        groupId: frame.groupId,
        senderUserId: frame.targetUserId,
        status: 'failed',
        persisted: false,
        data: null,
        error: {
          code: 'BUSY',
          message: 'the receiving relay client is at its inbound capacity',
          remoteCode: null,
          acceptance: 'accepted',
          execution: 'unknown',
          data: null,
        },
      });
      void this.writeInboundResponse(failed, true, generation).then(() => this.releaseCredit(frame.deliveryId, generation));
      return;
    }
    // No local slot was allocated, so the server-side credit is returned at once.
    this.releaseCredit(frame.deliveryId);
  }

  private deliveryFingerprint(frame: DeliveryFrame): string {
    return requestFingerprint({
      senderUserId: frame.senderUserId,
      requestId: frame.requestId,
      targetUserId: frame.targetUserId,
      mode: frame.mode,
      timeoutMs: frame.timeoutMs ?? null,
      timeoutPolicy: frame.timeoutPolicy ?? null,
      persist: frame.persist ?? false,
      allowHistoryPull: frame.allowHistoryPull ?? false,
      issuedAt: frame.issuedAt,
      dedupEpoch: frame.dedupEpoch,
      data: frame.data,
    });
  }

  private releaseInboundHandler(record: InboundRecord): void {
    const next = this.inbound.finishHandler(record);
    if (next) void this.runInbound(next, next.mode === 'sync' ? this.requestHandler! : this.messageHandler!);
  }

  private async runInbound(record: InboundRecord, handler: RelayRequestHandler | RelayMessageHandler): Promise<void> {
    const frame = record.sourceFrame;
    const controller = record.controller ?? new AbortController();
    record.controller = controller;
    let deadlineTimer: ReturnType<typeof setTimeout> | null = null;
    if (frame.mode === 'sync' && record.timeoutPolicy === 'cancel' && record.deadlineAt !== null) {
      deadlineTimer = setTimeout(() => {
        // A cancel-policy deadline stops the handler, it never proves the caller saw a cancellation.
        record.cancelRequested = true;
        controller.abort();
      }, Math.max(0, record.deadlineAt - this.serverNow()));
    }
    try {
      if (!this.isInboundGeneration(record.generation)) return;
      if (frame.mode === 'sync') {
        const request = this.toInboundRequest(frame);
        const context: RelayRequestContext = {
          signal: controller.signal,
          requestId: frame.requestId,
          deliveryId: frame.deliveryId,
          groupId: frame.groupId,
          requesterUserId: frame.senderUserId,
        };
        let response: ResponseFrame;
        try {
          const data = await (handler as RelayRequestHandler)(request, context);
          assertSerializableData(data as JSONValue, Math.min(this.options.maxDataBytes,
            record.persist ? RELAY_DEFAULTS.persistDataBytes : RELAY_DEFAULTS.dataBytes));
          // 先冻结本次返回值，再让下一条业务回调运行，避免共享对象被后继改写。
          response = responseFrame({
            requestId: frame.requestId, deliveryId: frame.deliveryId, groupId: frame.groupId,
            senderUserId: frame.targetUserId, status: 'completed', persisted: record.persist,
            data: cloneJsonValue(data as JSONValue),
          });
        } finally { this.releaseInboundHandler(record); }
        if (record.cancelRequested) await this.reportCancelResult(record, 'too_late');
        await this.writeInboundResponse(response, true, record.generation);
        return;
      }
      try { await (handler as RelayMessageHandler)(this.toInboundMessage(frame)); }
      finally { this.releaseInboundHandler(record); }
      if (record.cancelRequested) await this.reportCancelResult(record, 'too_late');
    } catch (cause) {
      const cancelled = isCancellationEnding(cause, controller.signal.reason);
      if (record.cancelRequested) await this.reportCancelResult(record, cancelled ? 'cancelled' : 'unknown');
      const error = toRelayError(cause, 'REMOTE_ERROR', {
        requestId: frame.requestId,
        groupId: frame.groupId,
      });
      if (frame.mode === 'sync') {
        await this.writeInboundResponse(responseFrame({
          requestId: frame.requestId,
          deliveryId: frame.deliveryId,
          groupId: frame.groupId,
          senderUserId: frame.targetUserId,
          status: 'failed',
          persisted: record.persist,
          data: null,
          error: {
            code: error.code === 'DATA_TOO_LARGE' ? 'DATA_TOO_LARGE' : 'REMOTE_ERROR',
            message: error.message,
            remoteCode: error.remoteCode,
            acceptance: 'accepted',
            execution: cancelled ? 'cancelled' : 'failed',
            data: null,
          },
        }), true, record.generation);
      } else {
        // A local handler failure is reported locally; it never becomes a business success.
        this.emitError(error);
      }
    } finally {
      if (deadlineTimer) clearTimeout(deadlineTimer);
      const next = this.inbound.complete(record, record.response);
      // 总在途额度与 release 仍等待回包确认或终态，不因提前释放执行槽而归还。
      this.releaseCredit(frame.deliveryId, record.generation);
      if (next) void this.runInbound(next, next.mode === 'sync' ? this.requestHandler! : this.messageHandler!);
    }
  }

  private toInboundRequest(frame: DeliveryFrame): RelayInboundRequest {
    return {
      requestId: frame.requestId,
      deliveryId: frame.deliveryId,
      groupId: frame.groupId,
      senderUserId: frame.senderUserId,
      targetUserId: frame.targetUserId,
      mode: frame.mode,
      persist: frame.persist ?? false,
      allowHistoryPull: frame.allowHistoryPull ?? false,
      acceptedAt: frame.acceptedAt,
      deadlineAt: frame.deadlineAt ?? null,
      issuedAt: frame.issuedAt,
      dedupEpoch: frame.dedupEpoch,
      data: frame.data,
    };
  }

  private toInboundMessage(frame: DeliveryFrame): RelayInboundMessage {
    return {
      requestId: frame.requestId,
      deliveryId: frame.deliveryId,
      groupId: frame.groupId,
      senderUserId: frame.senderUserId,
      targetUserId: frame.targetUserId,
      persist: frame.persist ?? false,
      allowHistoryPull: frame.allowHistoryPull ?? false,
      acceptedAt: frame.acceptedAt,
      issuedAt: frame.issuedAt,
      dedupEpoch: frame.dedupEpoch,
      data: frame.data,
    };
  }

  /** 每次结果重传都校验原代际，重连不等于允许重发旧业务结果。 */
  private isInboundGeneration(generation: number): boolean {
    return !this.closed && generation === this.attemptGeneration && this.isConnected;
  }

  /**
   * Writes one response. When an acknowledgement is expected the identical bytes
   * are retransmitted on the same session until `response_ack` arrives or the
   * bounded budget is exhausted; exhausting it is reported as a local error, and
   * the result transmission is never silently assumed to have succeeded.
   *
   * This is result *transmission* retry only: the business handler is never
   * re-invoked, and no new session is picked up for the same result.
   */
  private async writeInboundResponse(response: ResponseFrame, expectAck: boolean, generation = this.attemptGeneration): Promise<void> {
    if (!this.isInboundGeneration(generation)) return;
    this.inbound.setResponse(response.deliveryId, response);
    let encoded: string;
    try {
      encoded = encodeClientFrame(response);
    } catch (cause) {
      this.emitError(toRelayError(cause, 'PROTOCOL_ERROR', { requestId: response.requestId }));
      return;
    }
    if (!expectAck) {
      try {
        this.transport?.send(encoded);
      } catch (cause) {
        this.emitError(toRelayError(cause, 'LOCAL_OFFLINE', { requestId: response.requestId }));
      }
      return;
    }
    const retries = Math.max(0, this.timing().responseAckRetries);
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      if (!this.isInboundGeneration(generation)) return;
      try {
        this.transport?.send(encoded);
      } catch (cause) {
        this.emitError(toRelayError(cause, 'LOCAL_OFFLINE', { requestId: response.requestId, groupId: response.groupId }));
        return;
      }
      if (await this.waitForResponseAck(response.deliveryId, response.requestId, generation)) return;
      if (attempt === retries) break;
      if (!this.isConnected) {
        // The session is gone: retransmitting into a dead socket cannot help, and
        // the contract forbids reporting the result on a later session.
        break;
      }
      await RelayClient.sleep(this.timing().responseRetryBackoffMs);
    }
    this.emitError(new RelayError({
      code: 'CONNECTION_LOST',
      message: 'no response_ack within the bounded retry budget',
      requestId: response.requestId,
      groupId: response.groupId,
      details: { deliveryId: response.deliveryId, attempts: retries + 1 },
    }));
  }

  /** Waits for one `response_ack`; resolves false on timeout. */
  private waitForResponseAck(deliveryId: string, requestId: string, generation: number): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const existing = this.responseAckWaiters.get(deliveryId);
      if (existing) {
        clearTimeout(existing.timer);
        this.responseAckWaiters.delete(deliveryId);
        // A previous attempt already got its acknowledgement.
        existing.resolve(true);
      }
      const timer = setTimeout(() => {
        this.responseAckWaiters.delete(deliveryId);
        resolve(false);
      }, this.timing().responseAckTimeoutMs);
      (timer as { unref?: () => void }).unref?.();
      this.responseAckWaiters.set(deliveryId, { resolve, timer, requestId, generation });
    });
  }

  /** Waits between identical-result retransmissions. */
  private static sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      (timer as { unref?: () => void }).unref?.();
    });
  }

  private failAllResponseAcks(): void {
    for (const [deliveryId, waiter] of [...this.responseAckWaiters]) {
      clearTimeout(waiter.timer);
      this.responseAckWaiters.delete(deliveryId);
      waiter.resolve(false);
    }
  }

  private releaseAliasCredit(record: InboundRecord, deliveryId: string, generation: number): void {
    // A redelivery under a new deliveryId holds its own server-side credit.
    if (deliveryId === record.deliveryId) return;
    this.releaseCredit(deliveryId, generation);
  }

  /** Return one inbound capacity credit, at most once per deliveryId. */
  private releaseCredit(deliveryId: string, generation = this.attemptGeneration): void {
    if (!this.isInboundGeneration(generation)) return;
    if (this.releasedCredits.has(deliveryId)) return;
    this.releasedCredits.add(deliveryId);
    while (this.releasedCredits.size > 1024) {
      const oldest = this.releasedCredits.keys().next();
      if (oldest.done) break;
      this.releasedCredits.delete(oldest.value);
    }
    try {
      this.transport?.send(encodeClientFrame(deliveryReleaseFrame(deliveryId)));
    } catch (cause) {
      this.emitError(toRelayError(cause, 'LOCAL_OFFLINE'));
    }
  }

  private async reportCancelResult(record: InboundRecord, state: 'cancelled' | 'too_late' | 'unknown'): Promise<void> {
    if (!this.isInboundGeneration(record.generation)) return;
    try {
      this.transport?.send(encodeClientFrame(cancelResultFrame(record.deliveryId, record.requestId, state)));
    } catch (cause) {
      this.emitError(toRelayError(cause, 'LOCAL_OFFLINE', { requestId: record.requestId }));
    }
  }
}

export { RelayCancelledError };
