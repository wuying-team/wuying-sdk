/**
 * WebSocket abstraction for the ag-message transport.
 *
 * Web only: the SDK never assumes a global `WebSocket` at import time and
 * never ships a Node adapter. `advanced.webSocketFactory` is the injection
 * point for tests and exotic runtimes. No npm dependency is allowed here.
 */

import { AgMessageError, agMessageError } from '../errors';
import { CONTROL_RELAY_WS_PATH, WS_PATH } from '../protocol';
import type { AgMessageAdvancedOptions } from '../types';

/** Minimal structural WebSocket contract. `sendAsync` is an optional test extension. */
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
  error: (error: AgMessageError) => void;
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
    throw agMessageError('INTERNAL', 'webSocketFactory must return a WebSocket-like object');
  }
  const socket = raw as Partial<WebSocketLike>;
  if (typeof socket.send !== 'function' || typeof socket.close !== 'function') {
    throw agMessageError('INTERNAL', 'webSocketFactory returned an object without send/close');
  }
  return raw as WebSocketLike;
}

/** Default factory: the runtime's global WebSocket when present. */
export function defaultWebSocketFactory(url: string): WebSocketLike {
  const ctor = (globalThis as { WebSocket?: new (value: string) => unknown }).WebSocket;
  if (typeof ctor === 'function') return toWebSocketLike(new ctor(url));
  throw agMessageError('INTERNAL', 'no global WebSocket in this runtime; pass advanced.webSocketFactory');
}

/** Subscribe with either the WHATWG API or the `on*`/`on` variants. */
export function attachSocketHandlers(socket: WebSocketLike, handlers: SocketEventHandlers): () => void {
  const onOpen = (): void => handlers.open();
  const onMessage = (event: unknown): void => {
    const text = asStringData(event);
    if (text === null) {
      handlers.error(agMessageError('INVALID_ARGUMENT', 'agmsg frames must be UTF-8 text frames'));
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
    const message = typeof event === 'object' && event !== null
      && typeof (event as { message?: unknown }).message === 'string'
      ? (event as { message: string }).message
      : 'websocket error';
    handlers.error(agMessageError('INTERNAL', message));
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

function normalizeGateway(gateway: string): URL {
  const trimmed = gateway.trim();
  if (trimmed === '') throw agMessageError('INVALID_ARGUMENT', 'gateway address is required');
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `wss://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw agMessageError('INVALID_ARGUMENT', 'gateway address is not a valid URL');
  }
  if (url.username || url.password) {
    throw agMessageError('INVALID_ARGUMENT', 'credentials are not allowed in the gateway address');
  }
  if (url.search) {
    throw agMessageError('INVALID_ARGUMENT', 'the gateway address must not carry a query string');
  }
  url.hash = '';
  if (url.protocol === 'http:') url.protocol = 'ws:';
  else if (url.protocol === 'https:') url.protocol = 'wss:';
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:') {
    throw agMessageError('INVALID_ARGUMENT', 'gateway scheme must be http(s) or ws(s)');
  }
  if (url.protocol === 'ws:' && !isLoopbackHost(url.hostname)) {
    throw agMessageError('INVALID_ARGUMENT', 'plain ws:// is only allowed for a loopback gateway');
  }
  if (url.hostname === '') throw agMessageError('INVALID_ARGUMENT', 'gateway address has no host');
  return url;
}

function withPath(base: URL, path: string): string {
  const prefix = base.pathname === '' || base.pathname === '/' ? '' : base.pathname.replace(/\/+$/, '');
  const url = new URL(base.toString());
  url.pathname = `${prefix}${path}`;
  url.search = '';
  url.hash = '';
  return url.toString();
}

/**
 * Derive the two frozen WSS endpoints from one logical gateway address. The
 * control relay link uses `/relay/v1/ws`; the group message link uses
 * `/agmsg/v1/ws`. Split overrides exist only for topologies where an external
 * proxy puts the two paths on different hosts.
 */
export function resolveGatewayUrls(
  gateway: string,
  advanced: Pick<AgMessageAdvancedOptions, 'controlRelayUrl' | 'groupMessageUrl'> = {},
): { groupMessageUrl: string; controlRelayUrl: string } {
  const base = normalizeGateway(gateway);
  const groupMessageUrl = advanced.groupMessageUrl
    ? validateSplitUrl(advanced.groupMessageUrl, 'groupMessageUrl')
    : withPath(base, WS_PATH);
  const controlRelayUrl = advanced.controlRelayUrl
    ? validateSplitUrl(advanced.controlRelayUrl, 'controlRelayUrl')
    : withPath(base, CONTROL_RELAY_WS_PATH);
  return { groupMessageUrl, controlRelayUrl };
}

function validateSplitUrl(raw: string, field: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw agMessageError('INVALID_ARGUMENT', `${field} is not a valid absolute URL`);
  }
  if (url.username || url.password) {
    throw agMessageError('INVALID_ARGUMENT', `${field} must not carry credentials`);
  }
  if (url.search) throw agMessageError('INVALID_ARGUMENT', `${field} must not carry a query string`);
  if (url.protocol !== 'wss:' && !(url.protocol === 'ws:' && isLoopbackHost(url.hostname))) {
    throw agMessageError('INVALID_ARGUMENT', `${field} must use wss:// (ws:// only for loopback)`);
  }
  url.hash = '';
  return url.toString();
}
