/**
 * Relay connection transport: socket lifecycle, heartbeat, reconnect backoff and
 * the single-writer outbound queue.
 *
 * Responsibilities kept here (and only here):
 *  - open the socket, keep exactly one live attempt, reconnect with full jitter;
 *  - heartbeat ping every 15s and presence lease expiry at 45s without inbound frames;
 *  - a single-writer queue bounded to 128 frames / 1 MiB with a 5s write timeout;
 *  - fail closed on queue overflow instead of growing without bound.
 *
 * The transport never decides business facts: it only reports socket state and
 * hands raw frame text to the client, which owns decode/validate/dispatch.
 */

import { RelayError, clientClosedError, localOfflineError, toRelayError } from '../errors';
import { RELAY_DEFAULTS } from '../protocol';
import type { ConnectionState, RelayTiming } from '../types';
import { utf8ByteLength } from '../canonical';
import type { RequestWriteTrace } from '../request-diagnostics';
import {
  WS_OPEN, attachSocketHandlers, defaultWebSocketFactory, toWebSocketLike, type WebSocketFactory, type WebSocketLike,
} from './websocket';

export interface RelayTransportOptions {
  url: string;
  factory?: WebSocketFactory;
  timing: RelayTiming;
  /** Monotonic clock in milliseconds. */
  monotonicNow: () => number;
  random: () => number;
  /** Socket reached OPEN; the client must send `hello`. */
  onOpen: () => void;
  /** Raw inbound text frame. */
  onFrame: (text: string) => void;
  /** Socket is gone (close/error/lease expiry) and a reconnect will be scheduled. */
  onSocketGone: (error: RelayError) => void;
  /** Transport-level state transitions, already translated to public states. */
  onStateChange: (state: ConnectionState) => void;
  /** Time to send a heartbeat ping. */
  onHeartbeat: () => void;
  /** Local transport error to surface (never contains credentials). */
  onError: (error: RelayError) => void;
}

interface QueuedFrame {
  text: string;
  bytes: number;
  trace?: RequestWriteTrace;
  writeStarted?: boolean;
}

export class RelayTransport {
  private readonly options: RelayTransportOptions;
  private readonly factory: WebSocketFactory;

  private stopped = true;
  private everConnected = false;
  private ready = false;
  private socket: WebSocketLike | null = null;
  private detach: (() => void) | null = null;
  private reconnectAttempt = 0;

  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private helloWaitTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  private lastInboundAt = 0;
  private queue: QueuedFrame[] = [];
  private queueBytes = 0;
  private draining = false;
  private queueGeneration = 0;
  private abortWrite: ((error: RelayError) => void) | null = null;

  constructor(options: RelayTransportOptions) {
    this.options = options;
    this.factory = options.factory ?? defaultWebSocketFactory;
  }

  get isSocketOpen(): boolean {
    return this.socket !== null && this.socket.readyState === WS_OPEN;
  }

  get isReady(): boolean {
    return this.ready;
  }

  /** Begin connecting. Idempotent while not stopped. */
  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.reconnectAttempt = 0;
    this.openAttempt();
  }

  /** Stop for good: no reconnect, queue dropped, socket closed. */
  stop(): void {
    this.stopped = true;
    this.ready = false;
    this.clearTimers();
    this.failQueue(clientClosedError({ message: 'relay transport stopped' }));
    this.teardownSocket('client closed');
    this.options.onStateChange('closed');
  }

  /**
   * Drop the current socket and reconnect with backoff. Used for a socket that
   * stopped making progress (presence lease expiry, hello wait expiry, write
   * failure) as opposed to a peer-initiated close.
   */
  dropConnection(error: RelayError): void {
    if (this.stopped) return;
    this.options.onError(error);
    this.failAttempt(error);
  }

  /** A valid `welcome` was processed: reset the backoff and start the heartbeat. */
  markReady(): void {
    if (this.stopped) return;
    this.clearHelloWait();
    this.reconnectAttempt = 0;
    this.everConnected = true;
    this.ready = true;
    this.lastInboundAt = this.options.monotonicNow();
    this.startHeartbeat();
  }

  /** Enqueue one text frame on the single-writer queue. */
  send(text: string, trace?: RequestWriteTrace): void {
    if (this.stopped) throw clientClosedError();
    if (!this.isSocketOpen) throw localOfflineError();
    const bytes = utf8ByteLength(text);
    const { outboundQueueFrames, outboundQueueBytes } = this.options.timing;
    if (this.queue.length + 1 > outboundQueueFrames || this.queueBytes + bytes > outboundQueueBytes) {
      throw new RelayError({
        code: 'BUSY',
        message: `relay outbound queue is full (${this.queue.length}/${outboundQueueFrames} frames, ${this.queueBytes}/${outboundQueueBytes} bytes)`,
      });
    }
    this.queue.push({ text, bytes, trace });
    trace?.emit('enqueued');
    this.queueBytes += bytes;
    void this.drain();
  }

  /** Pending (queued but not yet written) frame count. */
  get pendingWrites(): number {
    return this.queue.length;
  }

  /* ---------------------------------------------------------------------- */
  /* Socket lifecycle                                                        */
  /* ---------------------------------------------------------------------- */

  private openAttempt(): void {
    if (this.stopped) return;
    this.ready = false;
    this.options.onStateChange(this.everConnected ? 'reconnecting' : 'connecting');
    let socket: WebSocketLike;
    try {
      socket = toWebSocketLike(this.factory(this.options.url));
    } catch (cause) {
      this.scheduleReconnect(toRelayError(cause, 'LOCAL_OFFLINE'));
      return;
    }
    if (this.stopped) {
      this.safeClose(socket);
      return;
    }
    this.socket = socket;
    this.detach = attachSocketHandlers(socket, {
      // 旧 socket 的排队消息或延迟回调不能影响新连接及其发送窗口。
      open: () => { if (this.socket === socket) this.handleOpen(); },
      message: (text) => { if (this.socket === socket) this.handleMessage(text); },
      close: (info) => {
        if (this.socket !== socket) return;
        const goingAway = info?.code === 1001;
        this.failAttempt(new RelayError({
          code: 'CONNECTION_LOST',
          message: goingAway ? `relay server draining (${info?.reason || '1001'})` : 'relay socket closed',
        }), goingAway);
      },
      error: (error) => { if (this.socket === socket) this.failAttempt(error); },
    });
  }

  private handleOpen(): void {
    if (this.stopped || this.socket === null) return;
    this.options.onStateChange('authenticating');
    this.lastInboundAt = this.options.monotonicNow();
    this.clearHelloWait();
    this.helloWaitTimer = setTimeout(() => {
      this.helloWaitTimer = null;
      this.dropConnection(new RelayError({
        code: 'UNAUTHORIZED',
        message: `relay hello deadline elapsed (${this.options.timing.helloWaitMs}ms) without a welcome`,
      }));
    }, this.options.timing.helloWaitMs);
    try {
      this.options.onOpen();
    } catch (cause) {
      this.options.onError(toRelayError(cause, 'INTERNAL_ERROR'));
      this.dropConnection(toRelayError(cause, 'INTERNAL_ERROR'));
    }
  }

  private handleMessage(text: string): void {
    if (this.stopped) return;
    this.lastInboundAt = this.options.monotonicNow();
    try {
      this.options.onFrame(text);
    } catch (cause) {
      // The read loop must survive any handler failure.
      this.options.onError(toRelayError(cause, 'INTERNAL_ERROR'));
    }
  }

  /** A live attempt ended (close, error, dropped write, lease expiry): report and back off. */
  private failAttempt(error: RelayError, goingAway = false): void {
    if (this.stopped) return;
    const wasOpen = this.socket !== null;
    this.ready = false;
    this.clearHelloWait();
    this.stopHeartbeat();
    this.teardownSocket('attempt failed');
    if (!wasOpen) return;
    this.failQueue(new RelayError({
      code: 'CONNECTION_LOST',
      message: 'relay connection ended before queued frames were written',
    }));
    this.options.onSocketGone(error);
    this.scheduleReconnect(error, goingAway);
  }

  private scheduleReconnect(error: RelayError, goingAway = false): void {
    if (this.stopped) return;
    let delay: number;
    if (goingAway) {
      // 网关滚版 CloseIdleSessions 下发 WS 1001 时，按 200~3000ms 均匀随机抖动重连且不计入异常退避。
      delay = 200 + Math.floor(this.options.random() * 2801);
    } else {
      const { initialBackoffMs, maxBackoffMs } = this.options.timing;
      const cap = Math.min(maxBackoffMs, initialBackoffMs * 2 ** Math.min(this.reconnectAttempt, 16));
      delay = Math.floor(this.options.random() * cap);
      this.reconnectAttempt += 1;
    }
    this.options.onStateChange('reconnecting');
    this.options.onError(error);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.openAttempt();
    }, delay);
    // Allow the process to exit while we wait for the next attempt in Node.
    (this.reconnectTimer as { unref?: () => void }).unref?.();
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => this.heartbeatTick(), this.options.timing.heartbeatMs);
    (this.heartbeatTimer as { unref?: () => void }).unref?.();
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private heartbeatTick(): void {
    if (this.stopped || !this.ready || !this.isSocketOpen) return;
    const idle = this.options.monotonicNow() - this.lastInboundAt;
    if (idle >= this.options.timing.presenceLeaseMs) {
      this.dropConnection(new RelayError({
        code: 'CONNECTION_LOST',
        message: `relay presence lease expired (${this.options.timing.presenceLeaseMs}ms without an inbound frame)`,
      }));
      return;
    }
    try {
      this.options.onHeartbeat();
    } catch (cause) {
      this.options.onError(toRelayError(cause, 'INTERNAL_ERROR'));
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Single-writer queue                                                     */
  /* ---------------------------------------------------------------------- */

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    const generation = this.queueGeneration;
    try {
      while (this.queue.length > 0) {
        const frame = this.queue[0];
        if (this.stopped || !this.isSocketOpen) {
          this.failQueue(localOfflineError({ message: 'relay socket is not open; queued frames were not sent' }));
          return;
        }
        try {
          frame.writeStarted = true;
          await this.writeOne(frame.text, frame.trace);
        } catch (cause) {
          // 旧异步写的失败不能清理新连接队列，也不能关闭新连接。
          if (generation !== this.queueGeneration) return;
          const error = toRelayError(cause, 'CONNECTION_LOST');
          this.queue.shift();
          this.queueBytes -= frame.bytes;
          this.options.onError(error);
          this.failAttempt(error);
          return;
        }
        // 断线已归还旧队列；旧写的成功回调同样不能再次扣减。
        if (generation !== this.queueGeneration) return;
        this.queue.shift();
        this.queueBytes -= frame.bytes;
      }
    } finally {
      if (generation === this.queueGeneration) this.draining = false;
    }
  }

  /** 每次只写一帧；超时或断线立即结束本代等待，不拖住新连接。 */
  private writeOne(text: string, trace?: RequestWriteTrace): Promise<void> {
    const socket = this.socket;
    if (socket === null) return Promise.reject(localOfflineError());
    const timeoutMs = this.options.timing.writeTimeoutMs;
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let boundary: 'api_return' | 'async_completion' = socket.sendAsync ? 'async_completion' : 'api_return';
      const finish = (error?: unknown): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (this.abortWrite === finish) this.abortWrite = null;
        trace?.emit('write_finished', error !== undefined, boundary);
        if (error === undefined) resolve();
        else reject(error);
      };
      const timer = setTimeout(() => finish(new RelayError({
        code: 'CONNECTION_LOST',
        message: `relay frame write timed out after ${timeoutMs}ms`,
      })), timeoutMs);
      this.abortWrite = finish;
      try {
        // 真正调用底层send前采样；同步send返回只说明API接收，不代表网络写出。
        trace?.emit('write_started');
        const result = socket.sendAsync ? socket.sendAsync(text) : socket.send(text);
        if (result && typeof (result as Promise<void>).then === 'function') {
          boundary = 'async_completion';
          (result as Promise<void>).then(() => finish(), (error: unknown) => finish(error));
        } else {
          finish();
        }
      } catch (cause) {
        finish(cause);
      }
    });
  }

  private failQueue(error: RelayError): void {
    // 先撤销队列所有权，再结束旧写；新连接无需等待旧底层 Promise。
    this.queueGeneration += 1;
    this.draining = false;
    const abort = this.abortWrite;
    this.abortWrite = null;
    abort?.(error);
    if (this.queue.length === 0) return;
    // draining时队首可能正在写；该帧由writeOne报告，不能误标成尚未写入。
    for (const frame of this.queue) if (!frame.writeStarted) frame.trace?.emit('dropped_before_write', true);
    this.queue = [];
    this.queueBytes = 0;
    this.options.onError(error);
  }

  /* ---------------------------------------------------------------------- */
  /* Teardown helpers                                                        */
  /* ---------------------------------------------------------------------- */

  private clearTimers(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.clearHelloWait();
    this.stopHeartbeat();
  }

  private clearHelloWait(): void {
    if (this.helloWaitTimer !== null) {
      clearTimeout(this.helloWaitTimer);
      this.helloWaitTimer = null;
    }
  }

  private teardownSocket(_reason: string): void {
    const socket = this.socket;
    this.socket = null;
    if (this.detach) {
      try {
        this.detach();
      } catch {
        // listener removal must never throw out of teardown
      }
      this.detach = null;
    }
    if (socket) this.safeClose(socket);
  }

  private safeClose(socket: WebSocketLike): void {
    try {
      socket.close(1000, 'relay client closing');
    } catch {
      // closing an already closed socket is not an error
    }
  }
}

/** Default timing values, from `schema/relay-defaults.json`. */
export const DEFAULT_RELAY_TIMING: RelayTiming = {
  heartbeatMs: RELAY_DEFAULTS.heartbeatMs,
  presenceLeaseMs: RELAY_DEFAULTS.presenceLeaseMs,
  writeTimeoutMs: RELAY_DEFAULTS.writeTimeoutMs,
  initialBackoffMs: RELAY_DEFAULTS.reconnectInitialBackoffMs,
  maxBackoffMs: RELAY_DEFAULTS.reconnectMaxBackoffMs,
  helloWaitMs: RELAY_DEFAULTS.helloWaitMs,
  outboundQueueFrames: RELAY_DEFAULTS.outboundQueueFrames,
  outboundQueueBytes: RELAY_DEFAULTS.outboundQueueBytes,
  responseAckTimeoutMs: RELAY_DEFAULTS.writeTimeoutMs,
  responseAckRetries: 2,
  responseRetryBackoffMs: 500,
  controlTimeoutMs: RELAY_DEFAULTS.defaultAcceptTimeoutMs,
};
