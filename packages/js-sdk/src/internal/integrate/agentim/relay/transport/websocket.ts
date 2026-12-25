/**
 * WebSocket abstraction for the relay transport.
 *
 * Node 18 has no global `WebSocket`, so the SDK never assumes one: the
 * transport takes an injectable factory and falls back to `globalThis.WebSocket`
 * when the runtime provides it (Node 22+, browsers, workers).
 *
 * No dependency on `ws` or on any other npm package is allowed here.
 */

import { RelayError } from '../errors';
import { nodeWebSocketAvailable, nodeWebSocketFactory } from './node-websocket';

/** Minimal structural WebSocket contract. `sendAsync` is an optional extension used by tests/fakes. */
export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void | Promise<void>;
  close(code?: number, reason?: string): void;
  addEventListener?(type: string, listener: (event: unknown) => void): void;
  removeEventListener?(type: string, listener: (event: unknown) => void): void;
  on?(type: string, listener: (...args: unknown[]) => void): void;
  off?(type: string, listener: (...args: unknown[]) => void): void;
  onopen?: ((event: unknown) => void) | null;
  onmessage?: ((event: unknown) => void) | null;
  onclose?: ((event: unknown) => void) | null;
  onerror?: ((event: unknown) => void) | null;
  /** Optional asynchronous send used by the single-writer queue for the write timeout. */
  sendAsync?(data: string): Promise<void>;
}

export type WebSocketFactory = (url: string) => WebSocketLike;

/** WHATWG readyState values. */
export const WS_CONNECTING = 0;
export const WS_OPEN = 1;
export const WS_CLOSING = 2;
export const WS_CLOSED = 3;

export interface SocketEventHandlers {
  open: () => void;
  message: (text: string) => void;
  close: (info?: { code?: number; reason?: string }) => void;
  error: (error: RelayError) => void;
}

function asStringData(event: unknown): string | null {
  if (typeof event === 'string') return event;
  if (typeof event === 'object' && event !== null) {
    const data = (event as { data?: unknown }).data;
    if (typeof data === 'string') return data;
    if (data instanceof Uint8Array) return new TextDecoder().decode(data);
  }
  return null;
}

/** Adapt an unknown object (a foreign ws implementation) to `WebSocketLike`. */
export function toWebSocketLike(raw: unknown): WebSocketLike {
  if (raw === null || typeof raw !== 'object') {
    throw new RelayError({
      code: 'LOCAL_OFFLINE',
      message: 'webSocketFactory must return a WebSocket-like object',
    });
  }
  const socket = raw as Partial<WebSocketLike>;
  if (typeof socket.send !== 'function' || typeof socket.close !== 'function') {
    throw new RelayError({
      code: 'LOCAL_OFFLINE',
      message: 'webSocketFactory returned an object without send/close',
    });
  }
  return raw as WebSocketLike;
}

/**
 * Default factory: the runtime's global WebSocket when present, otherwise the
 * built-in Node adapter. Node 18 ships no global WebSocket, so requiring an
 * injected factory would make the frozen "Node 18 works out of the box"
 * requirement untrue.
 */
export function defaultWebSocketFactory(url: string): WebSocketLike {
  const ctor = (globalThis as { WebSocket?: new (value: string) => unknown }).WebSocket;
  if (typeof ctor === 'function') {
    return toWebSocketLike(new ctor(url));
  }
  if (nodeWebSocketAvailable()) {
    return nodeWebSocketFactory(url);
  }
  throw new RelayError({
    code: 'LOCAL_OFFLINE',
    message: 'no global WebSocket in this runtime; pass advanced.webSocketFactory',
  });
}

/** Subscribe with either the WHATWG API or the `on*`/`on` variants. */
export function attachSocketHandlers(socket: WebSocketLike, handlers: SocketEventHandlers): () => void {
  const onOpen = (): void => handlers.open();
  const onMessage = (event: unknown): void => {
    const text = asStringData(event);
    if (text === null) {
      handlers.error(new RelayError({
        code: 'PROTOCOL_ERROR',
        message: 'relay frames must be UTF-8 text frames',
      }));
      return;
    }
    handlers.message(text);
  };
  const onClose = (eventOrCode?: unknown, rawReason?: unknown): void => {
    let code: number | undefined;
    let reason: string | undefined;
    if (typeof eventOrCode === 'number') {
      code = eventOrCode;
      if (typeof rawReason === 'string') reason = rawReason;
      else if (rawReason instanceof Uint8Array) reason = new TextDecoder().decode(rawReason);
    } else if (typeof eventOrCode === 'object' && eventOrCode !== null) {
      const ev = eventOrCode as { code?: unknown; reason?: unknown };
      if (typeof ev.code === 'number') code = ev.code;
      if (typeof ev.reason === 'string') reason = ev.reason;
    }
    handlers.close(code !== undefined || reason !== undefined ? { code, reason } : undefined);
  };
  const onError = (event: unknown): void => {
    const message = typeof event === 'object' && event !== null && typeof (event as { message?: unknown }).message === 'string'
      ? (event as { message: string }).message
      : 'websocket error';
    handlers.error(new RelayError({ code: 'CONNECTION_LOST', message }));
  };

  if (typeof socket.addEventListener === 'function') {
    socket.addEventListener('open', onOpen);
    socket.addEventListener('message', onMessage);
    socket.addEventListener('close', onClose);
    socket.addEventListener('error', onError);
    return () => {
      socket.removeEventListener?.('open', onOpen);
      socket.removeEventListener?.('message', onMessage);
      socket.removeEventListener?.('close', onClose);
      socket.removeEventListener?.('error', onError);
    };
  }
  if (typeof socket.on === 'function') {
    socket.on('open', onOpen);
    socket.on('message', onMessage);
    socket.on('close', onClose);
    socket.on('error', onError);
    return () => {
      socket.off?.('open', onOpen);
      socket.off?.('message', onMessage);
      socket.off?.('close', onClose);
      socket.off?.('error', onError);
    };
  }
  socket.onopen = onOpen;
  socket.onmessage = onMessage;
  socket.onclose = onClose;
  socket.onerror = onError;
  return () => {
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    socket.onerror = null;
  };
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
}

/**
 * Validate and normalize the relay endpoint URL.
 *
 * Rules: the token never travels in the URL, so query strings, fragments and
 * userinfo are rejected. Plain `ws://` is only accepted for a loopback host and
 * only with the explicit `allowInsecureLoopback` option. The documented path is
 * `/relay/v1/ws`; a bare origin is normalized to it.
 */
export function resolveRelaySocketUrl(rawUrl: string, allowInsecureLoopback: boolean): string {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new RelayError({ code: 'INVALID_ARGUMENT', message: 'relay url is not a valid absolute URL' });
  }
  if (url.username || url.password) {
    throw new RelayError({ code: 'INVALID_ARGUMENT', message: 'credentials are not allowed in the relay url' });
  }
  if (url.search) {
    throw new RelayError({ code: 'INVALID_ARGUMENT', message: 'the relay url must not carry a query string' });
  }
  const loopback = isLoopbackHost(url.hostname);
  if (url.protocol === 'ws:') {
    if (!allowInsecureLoopback || !loopback) {
      throw new RelayError({
        code: 'INVALID_ARGUMENT',
        message: 'ws:// is only allowed for a loopback host with allowInsecureLoopback=true',
      });
    }
  } else if (url.protocol !== 'wss:') {
    throw new RelayError({ code: 'INVALID_ARGUMENT', message: 'relay url must use wss://' });
  }
  const path = url.pathname === '' || url.pathname === '/' ? '/relay/v1/ws' : url.pathname;
  if (path !== '/relay/v1/ws') {
    throw new RelayError({ code: 'INVALID_ARGUMENT', message: 'relay url path must be /relay/v1/ws' });
  }
  url.hash = '';
  url.pathname = path;
  return url.toString();
}
