/**
 * Socket lifecycle for one ag-message link: one live attempt, full-jitter
 * reconnect, heartbeat, presence lease and a bounded single-writer queue.
 *
 * The transport never decides business facts and never decodes protocol
 * frames: it reports socket events and hands raw text to its owner. Both the
 * group message link and the control relay link run one transport each, so
 * either can fail without touching the other.
 */

import type { AgMessageError } from '../errors';
import { agMessageError, clientClosedError, linkOfflineError, toAgMessageError } from '../errors';
import { utf8ByteLength } from '../canonical';
import type { AgMessageTiming } from '../types';
import {
  WS_OPEN, attachSocketHandlers, defaultWebSocketFactory, toWebSocketLike,
  type WebSocketFactory, type WebSocketLike,
} from './websocket';

export type TransportState = 'connecting' | 'reconnecting' | 'closed';

export interface AgMessageTransportOptions {
  url: string;
  factory?: WebSocketFactory;
  timing: Pick<
    AgMessageTiming,
    'heartbeatMs' | 'presenceLeaseMs' | 'writeTimeoutMs' | 'reconnectInitialBackoffMs'
    | 'reconnectMaxBackoffMs' | 'outboundQueueFrames' | 'outboundQueueBytes'
  >;
  /** Monotonic milliseconds. */
  monotonicNow: () => number;
  random: () => number;
  /** Socket reached OPEN; the owner must start the handshake. */
  onOpen: () => void;
  /** Raw inbound text frame. */
  onFrame: (text: string) => void;
  /** The current socket is gone and a reconnect will be scheduled. */
  onSocketGone: (error: AgMessageError) => void;
  /** Transport-level state transition. */
  onStateChange: (state: TransportState) => void;
  /** Time to send a heartbeat ping (only after `markLinkReady`). */
  onHeartbeat: () => void;
  /** Local transport error to surface (never contains a credential). */
  onError: (error: AgMessageError) => void;
}

interface QueuedFrame {
  text: string;
  bytes: number;
}

export class AgMessageTransport {
  private readonly options: AgMessageTransportOptions;
  private readonly factory: WebSocketFactory;

  private stopped = true;
  private everConnected = false;
  private linkReady = false;
  private socket: WebSocketLike | null = null;
  private detach: (() => void) | null = null;
  private reconnectAttempt = 0;
  private pendingDrain: { jitterMinMs: number; jitterMaxMs: number; reason: string } | null = null;

  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private lastInboundAt = 0;

  private queue: QueuedFrame[] = [];
  private queueBytes = 0;
  private draining = false;

  constructor(options: AgMessageTransportOptions) {
    this.options = options;
    this.factory = options.factory ?? defaultWebSocketFactory;
  }

  get isSocketOpen(): boolean {
    return this.socket !== null && this.socket.readyState === WS_OPEN;
  }

  get pendingWrites(): number {
    return this.queue.length;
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
    if (this.stopped) return;
    this.stopped = true;
    this.linkReady = false;
    this.clearTimers();
    this.failQueue(clientClosedError({ message: 'ag-message transport stopped' }));
    this.teardownSocket();
    this.options.onStateChange('closed');
  }

  /** Drop the current socket and reconnect with backoff (write failure, lease expiry, ...). */
  dropConnection(error: AgMessageError): void {
    if (this.stopped) return;
    this.options.onError(error);
    this.failAttempt(error);
  }

  /** A validated welcome arrived: reset backoff, enable heartbeat and the lease. */
  markLinkReady(): void {
    if (this.stopped) return;
    this.reconnectAttempt = 0;
    this.everConnected = true;
    this.linkReady = true;
    this.lastInboundAt = this.options.monotonicNow();
    this.startHeartbeat();
  }

  /** The link was authenticated but is no longer usable (degraded/reconnecting). */
  markLinkLost(): void {
    this.linkReady = false;
    this.stopHeartbeat();
  }

  /** Enqueue one text frame. Throws when stopped, offline or over the queue budget. */
  send(text: string): void {
    if (this.stopped) throw clientClosedError();
    if (!this.isSocketOpen) throw linkOfflineError();
    const bytes = utf8ByteLength(text);
    const { outboundQueueFrames, outboundQueueBytes } = this.options.timing;
    if (this.queue.length + 1 > outboundQueueFrames || this.queueBytes + bytes > outboundQueueBytes) {
      throw agMessageError('CONFLICT', `ag-message outbound queue is full (${this.queue.length}/${outboundQueueFrames} frames)`);
    }
    this.queue.push({ text, bytes });
    this.queueBytes += bytes;
    void this.drain();
  }

  /** Record a server drain frame so the following close uses smooth jitter without penalizing backoff. */
  noteServerDrain(jitterMinMs = 200, jitterMaxMs = 3000, reason = 'gateway_shutdown'): void {
    const minMs = Number.isFinite(jitterMinMs) && jitterMinMs >= 0 ? jitterMinMs : 200;
    const maxMs = Number.isFinite(jitterMaxMs) && jitterMaxMs >= minMs ? jitterMaxMs : Math.max(3000, minMs);
    this.pendingDrain = { jitterMinMs: minMs, jitterMaxMs: maxMs, reason };
  }

  /** Test/diagnostic: total reconnects scheduled so far. */
  get reconnectCount(): number {
    return this.reconnectAttempt;
  }

  /* ---------------------------------------------------------------------- */
  /* Socket lifecycle                                                        */
  /* ---------------------------------------------------------------------- */

  private openAttempt(): void {
    if (this.stopped) return;
    this.linkReady = false;
    this.options.onStateChange(this.everConnected ? 'reconnecting' : 'connecting');
    let socket: WebSocketLike;
    try {
      socket = toWebSocketLike(this.factory(this.options.url));
    } catch (cause) {
      this.scheduleReconnect(toAgMessageError(cause, 'INTERNAL'));
      return;
    }
    if (this.stopped) {
      this.safeClose(socket);
      return;
    }
    this.socket = socket;
    this.detach = attachSocketHandlers(socket, {
      open: () => this.handleOpen(),
      message: (text) => this.handleMessage(text),
      close: (info) => {
        const drain = this.pendingDrain;
        this.pendingDrain = null;
        if (drain || info?.code === 1001) {
          this.failAttempt(
            agMessageError('INTERNAL', `${this.options.url} server draining (${drain?.reason ?? info?.reason ?? '1001'})`),
            drain ?? { jitterMinMs: 200, jitterMaxMs: 3000, reason: info?.reason ?? 'going_away' },
          );
          return;
        }
        this.failAttempt(agMessageError('INTERNAL', `${this.options.url} socket closed`));
      },
      error: (error) => this.failAttempt(error),
    });
  }

  private handleOpen(): void {
    if (this.stopped || this.socket === null) return;
    this.lastInboundAt = this.options.monotonicNow();
    try {
      this.options.onOpen();
    } catch (cause) {
      const error = toAgMessageError(cause, 'INTERNAL');
      this.options.onError(error);
      this.dropConnection(error);
    }
  }

  private handleMessage(text: string): void {
    if (this.stopped) return;
    this.lastInboundAt = this.options.monotonicNow();
    try {
      this.options.onFrame(text);
    } catch (cause) {
      // The read loop must survive any owner failure.
      this.options.onError(toAgMessageError(cause, 'INTERNAL'));
    }
  }

  private failAttempt(error: AgMessageError, drain?: { jitterMinMs: number; jitterMaxMs: number; reason: string }): void {
    if (this.stopped) return;
    const hadSocket = this.socket !== null;
    this.linkReady = false;
    this.pendingDrain = null;
    this.stopHeartbeat();
    this.teardownSocket();
    if (!hadSocket) return;
    this.failQueue(agMessageError('INTERNAL', 'ag-message connection ended before queued frames were written'));
    this.options.onSocketGone(error);
    this.scheduleReconnect(error, drain);
  }

  private scheduleReconnect(error: AgMessageError, drain?: { jitterMinMs: number; jitterMaxMs: number; reason: string }): void {
    if (this.stopped) return;
    let delay: number;
    if (drain) {
      const span = Math.max(1, drain.jitterMaxMs - drain.jitterMinMs + 1);
      delay = drain.jitterMinMs + Math.floor(this.options.random() * span);
    } else {
      const { reconnectInitialBackoffMs, reconnectMaxBackoffMs } = this.options.timing;
      const cap = Math.min(reconnectMaxBackoffMs, reconnectInitialBackoffMs * 2 ** Math.min(this.reconnectAttempt, 16));
      delay = Math.floor(this.options.random() * cap);
      this.reconnectAttempt += 1;
    }
    this.options.onStateChange('reconnecting');
    this.options.onError(error);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.openAttempt();
    }, delay);
    (this.reconnectTimer as { unref?: () => void }).unref?.();
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    if (this.options.timing.heartbeatMs <= 0) return;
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
    if (this.stopped || !this.linkReady || !this.isSocketOpen) return;
    const idle = this.options.monotonicNow() - this.lastInboundAt;
    if (this.options.timing.presenceLeaseMs > 0 && idle >= this.options.timing.presenceLeaseMs) {
      this.dropConnection(agMessageError(
        'INTERNAL',
        `ag-message presence lease expired (${this.options.timing.presenceLeaseMs}ms without an inbound frame)`,
      ));
      return;
    }
    try {
      this.options.onHeartbeat();
    } catch (cause) {
      this.options.onError(toAgMessageError(cause, 'INTERNAL'));
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Single-writer queue                                                     */
  /* ---------------------------------------------------------------------- */

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.queue.length > 0) {
        const frame = this.queue[0];
        if (this.stopped || !this.isSocketOpen) {
          this.failQueue(linkOfflineError());
          return;
        }
        try {
          await this.writeOne(frame.text);
        } catch (cause) {
          const error = toAgMessageError(cause, 'INTERNAL');
          this.queue.shift();
          this.queueBytes -= frame.bytes;
          this.options.onError(error);
          this.failAttempt(error);
          return;
        }
        this.queue.shift();
        this.queueBytes -= frame.bytes;
      }
    } finally {
      this.draining = false;
    }
  }

  private writeOne(text: string): Promise<void> {
    const socket = this.socket;
    if (socket === null) return Promise.reject(linkOfflineError());
    const timeoutMs = this.options.timing.writeTimeoutMs;
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = timeoutMs > 0
        ? setTimeout(() => {
          if (settled) return;
          settled = true;
          reject(agMessageError('INTERNAL', `ag-message frame write timed out after ${timeoutMs}ms`));
        }, timeoutMs)
        : null;
      const finish = (error?: unknown): void => {
        if (settled) return;
        settled = true;
        if (timer !== null) clearTimeout(timer);
        if (error === undefined) resolve();
        else reject(error);
      };
      try {
        const result = socket.sendAsync ? socket.sendAsync(text) : socket.send(text);
        if (result && typeof (result as Promise<void>).then === 'function') {
          (result as Promise<void>).then(() => finish(), (error: unknown) => finish(error));
        } else {
          finish();
        }
      } catch (cause) {
        finish(cause);
      }
    });
  }

  private failQueue(error: AgMessageError): void {
    if (this.queue.length === 0) return;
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
    this.stopHeartbeat();
  }

  private teardownSocket(): void {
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
      socket.close(1000, 'ag-message closing');
    } catch {
      // closing an already closed socket is not an error
    }
  }
}
