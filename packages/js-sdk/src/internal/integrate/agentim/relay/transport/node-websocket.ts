/**
 * Node 18 WebSocket adapter for the relay transport.
 *
 * Node 18 has no global `WebSocket`, so the relay client would otherwise refuse
 * to connect unless the integrator injected a factory. This module supplies the
 * default Node adapter: a minimal RFC 6455 client over `node:net` / `node:tls`
 * that speaks exactly what the relay protocol needs — one text stream, ping/pong,
 * close handshake, no extensions, no compression.
 *
 * The Node builtins are imported through computed specifiers so a browser bundle
 * can never pick them up: bundlers cannot resolve a dynamic name, and the module
 * refuses to run outside Node anyway. The browser entry keeps using the runtime's
 * global `WebSocket`.
 */

import type { WebSocketFactory, WebSocketLike } from './websocket';
import { RELAY_DEFAULTS } from '../protocol';

const WS_OPEN = 1;
const WS_CLOSING = 2;
const WS_CLOSED = 3;

// 对端不回应close时也必须释放TCP句柄，不能永久停在CLOSING。
// 复用已有写入预算，避免另增公开参数或用过短阈值误伤较慢网络。
const CLOSE_HANDSHAKE_TIMEOUT_MS = RELAY_DEFAULTS.writeTimeoutMs;

const OPCODE_CONTINUATION = 0x0;
const OPCODE_TEXT = 0x1;
const OPCODE_BINARY = 0x2;
const OPCODE_CLOSE = 0x8;
const OPCODE_PING = 0x9;
const OPCODE_PONG = 0xa;

type SocketLike = {
  write(data: Uint8Array | string, callback?: () => void): boolean;
  end(): void;
  destroy(): void;
  on(event: string, listener: (...args: unknown[]) => void): void;
  pause(): void;
  resume(): void;
};

type NodeModules = {
  net: { connect(options: Record<string, unknown>): SocketLike };
  tls: { connect(options: Record<string, unknown>): SocketLike };
  crypto: {
    randomBytes(size: number): { toString(encoding: string): string };
    createHash(name: string): { update(data: unknown, encoding?: string): { digest(encoding: string): string } };
  };
};

let cachedModules: NodeModules | null = null;

function isNodeRuntime(): boolean {
  const versions = (globalThis as { process?: { versions?: { node?: string } } }).process?.versions;
  return typeof versions?.node === 'string';
}

/**
 * Loads the Node builtins without giving a bundler a static specifier to resolve.
 * Exported for tests; returns null outside Node.
 */
export async function loadNodeModules(): Promise<NodeModules | null> {
  if (!isNodeRuntime()) return null;
  if (cachedModules) return cachedModules;
  const specifier = (name: string): string => ['node', name].join(':');
  const [net, tls, crypto] = await Promise.all([
    import(/* @vite-ignore */ specifier('net')),
    import(/* @vite-ignore */ specifier('tls')),
    import(/* @vite-ignore */ specifier('crypto')),
  ]);
  cachedModules = { net, tls, crypto } as unknown as NodeModules;
  return cachedModules;
}

/** Reports whether this module can serve as the default transport here. */
export function nodeWebSocketAvailable(): boolean {
  return isNodeRuntime();
}

/**
 * Creates the Node adapter synchronously and connects asynchronously, matching
 * the WebSocketLike contract: the socket is returned before `open` fires so the
 * transport can attach its listeners.
 */
export function nodeWebSocketFactory(url: string): WebSocketLike {
  return new NodeWebSocket(url);
}

class NodeWebSocket implements WebSocketLike {
  readyState = 0;

  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();
  private readonly url: string;
  private socket: SocketLike | null = null;
  private buffer: Uint8Array = new Uint8Array(0);
  private handshakeDone = false;
  private closedByCaller = false;
  private fragments: Uint8Array[] = [];
  private fragmentBytes = 0;
  private fragmentOpcode = 0;
  private failure: Error | null = null;
  private closeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(url: string) {
    this.url = url;
    void this.connect().catch((cause: unknown) => this.fail(cause instanceof Error ? cause : new Error('relay node connect failed')));
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  send(data: string): void {
    if (this.readyState !== WS_OPEN || !this.socket) {
      throw new Error('relay node socket is not open');
    }
    this.socket.write(this.encodeFrame(OPCODE_TEXT, utf8Encode(data)));
  }

  close(): void {
    if (this.readyState === WS_CLOSED || this.readyState === WS_CLOSING) return;
    this.closedByCaller = true;
    if (this.readyState === WS_OPEN && this.socket) {
      this.readyState = WS_CLOSING;
      // A close frame with a normal-closure status code; the peer answers, then
      // the socket is torn down in the close handler.
      this.closeTimer = setTimeout(() => this.teardown(new Error('relay node close handshake timed out')), CLOSE_HANDSHAKE_TIMEOUT_MS);
      // 定时器不能单独延长进程生命周期；TCP在截止时仍会被显式destroy。
      (this.closeTimer as unknown as { unref?: () => void }).unref?.();
      try { this.socket.write(this.encodeFrame(OPCODE_CLOSE, new Uint8Array([0x03, 0xe8]))); }
      catch (cause) { this.fail(cause instanceof Error ? cause : new Error('relay node close write failed')); }
      return;
    }
    this.teardown(null);
  }

  private async connect(): Promise<void> {
    const modules = await loadNodeModules();
    // 动态import可能晚于调用方close完成；关闭后的实例绝不再创建TCP连接。
    if (this.closedByCaller || this.readyState === WS_CLOSED) return;
    if (!modules) {
      this.fail(new Error('relay node transport requires a Node runtime'));
      return;
    }
    let parsed: URL;
    try {
      parsed = new URL(this.url);
    } catch {
      this.fail(new Error(`relay node transport: invalid url ${this.url}`));
      return;
    }
    const secure = parsed.protocol === 'wss:';
    if (!secure && parsed.protocol !== 'ws:') {
      this.fail(new Error(`relay node transport: unsupported protocol ${parsed.protocol}`));
      return;
    }
    const port = parsed.port ? Number(parsed.port) : secure ? 443 : 80;
    const key = modules.crypto.randomBytes(16).toString('base64');
    const options: Record<string, unknown> = { host: parsed.hostname, port };
    if (secure) {
      options.servername = parsed.hostname;
    }
    let socket: SocketLike;
    try {
      socket = secure ? modules.tls.connect(options) : modules.net.connect(options);
    } catch (cause) {
      this.fail(cause instanceof Error ? cause : new Error(String(cause)));
      return;
    }
    this.socket = socket;
    socket.on('error', (error: unknown) => {
      this.fail(error instanceof Error ? error : new Error(String(error)));
    });
    socket.on('close', () => this.teardown(this.failure));
    socket.on('data', (chunk: unknown) => this.onData(chunk as Uint8Array));
    socket.on(secure ? 'secureConnect' : 'connect', () => {
      if (this.closedByCaller || this.readyState === WS_CLOSED) { socket.destroy(); return; }
      const request =
        `GET ${parsed.pathname}${parsed.search} HTTP/1.1\r\n` +
        `Host: ${parsed.host}\r\n` +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Key: ${key}\r\n` +
        'Sec-WebSocket-Version: 13\r\n\r\n';
      socket.write(request);
      // Keep the accept token so the 101 response can be verified.
      this.expectedAccept = expectedAccept(modules, key);
    });
  }

  private expectedAccept = '';

  private onData(chunk: Uint8Array): void {
    if (this.readyState === WS_CLOSED) return;
    this.buffer = concatBytes(this.buffer, chunk);
    if (!this.handshakeDone) {
      const headerEnd = indexOfHeaderEnd(this.buffer);
      if (headerEnd < 0) return;
      const header = utf8Decode(this.buffer.subarray(0, headerEnd));
      this.buffer = this.buffer.subarray(headerEnd);
      if (!/^HTTP\/1\.1 101/.test(header)) {
        const status = /^HTTP\/1\.1 (\d+)/.exec(header);
        this.fail(new Error(`relay node transport: handshake failed with status ${status ? status[1] : 'unknown'}`));
        return;
      }
      const accept = /sec-websocket-accept:\s*(\S+)/i.exec(header)?.[1] ?? '';
      if (accept !== this.expectedAccept) {
        this.fail(new Error('relay node transport: handshake accept token mismatch'));
        return;
      }
      this.handshakeDone = true;
      this.readyState = WS_OPEN;
      this.dispatch('open', {});
    }
    this.parseFrames();
  }

  private parseFrames(): void {
    for (;;) {
      if (this.readyState === WS_CLOSED) return;
      let parsed: ReturnType<typeof decodeFrame>;
      try { parsed = decodeFrame(this.buffer); }
      catch { this.fail(new Error('relay node transport: frame exceeds byte limit')); return; }
      if (!parsed) return;
      this.buffer = parsed.rest;
      const { opcode, payload, fin } = parsed;
      switch (opcode) {
        case OPCODE_TEXT:
        case OPCODE_BINARY:
        case OPCODE_CONTINUATION: {
          if (this.readyState !== WS_OPEN) continue;
          if (opcode !== OPCODE_CONTINUATION) {
            this.fragmentOpcode = opcode;
            this.fragments = [payload];
            this.fragmentBytes = payload.length;
          } else {
            this.fragments.push(payload);
            this.fragmentBytes += payload.length;
          }
          // 分片也必须合计限流，不能用多个合法小帧拼出无限大的消息。
          if (this.fragmentBytes > RELAY_DEFAULTS.frameBytes || this.fragments.length > 16384) {
            this.fail(new Error('relay node transport: fragmented message exceeds byte limit'));
            return;
          }
          if (!fin) continue;
          const complete = concatBytes(...this.fragments);
          this.fragments = [];
          this.fragmentBytes = 0;
          if (this.fragmentOpcode === OPCODE_BINARY) {
            this.dispatch('error', new Error('relay frames must be UTF-8 text frames'));
            continue;
          }
          this.dispatch('message', { data: utf8Decode(complete) });
          continue;
        }
        case OPCODE_PING:
          this.socket?.write(this.encodeFrame(OPCODE_PONG, payload));
          continue;
        case OPCODE_PONG:
          continue;
        case OPCODE_CLOSE:
          if (this.readyState === WS_OPEN && this.socket) {
            this.readyState = WS_CLOSING;
            // 对端先关闭时等回应帧写出再destroy，避免修泄漏却截断关闭握手。
            this.closeTimer = setTimeout(() => this.teardown(new Error('relay node close handshake timed out')), CLOSE_HANDSHAKE_TIMEOUT_MS);
            (this.closeTimer as unknown as { unref?: () => void }).unref?.();
            try { this.socket.write(this.encodeFrame(OPCODE_CLOSE, payload), () => this.teardown(this.failure)); }
            catch (cause) { this.fail(cause instanceof Error ? cause : new Error('relay node close reply failed')); }
          } else {
            this.teardown(this.failure);
          }
          return;
        default:
          this.fail(new Error(`relay node transport: unsupported opcode ${opcode}`));
          return;
      }
    }
  }

  private encodeFrame(opcode: number, payload: Uint8Array): Uint8Array {
    const modules = cachedModules;
    const mask = new Uint8Array(4);
    const rawMask = modules ? modules.crypto.randomBytes(4) : null;
    if (rawMask) {
      for (let i = 0; i < 4; i += 1) mask[i] = rawMask.toString('binary').charCodeAt(i);
    }
    const length = payload.length;
    const header = new Uint8Array(14);
    header[0] = 0x80 | opcode; // FIN + opcode
    let offset = 2;
    if (length < 126) {
      header[1] = 0x80 | length;
    } else if (length <= 0xffff) {
      header[1] = 0x80 | 126;
      header[2] = (length >> 8) & 0xff;
      header[3] = length & 0xff;
      offset = 4;
    } else {
      header[1] = 0x80 | 127;
      const big = BigInt(length);
      for (let i = 0; i < 8; i += 1) {
        header[2 + i] = Number((big >> BigInt(56 - 8 * i)) & 0xffn);
      }
      offset = 10;
    }
    for (let i = 0; i < 4; i += 1) header[offset + i] = mask[i];
    const masked = new Uint8Array(length);
    for (let i = 0; i < length; i += 1) masked[i] = payload[i] ^ mask[i % 4];
    return concatBytes(header.subarray(0, offset + 4), masked);
  }

  private fail(error: Error): void {
    if (this.readyState === WS_CLOSED) return;
    this.failure = error;
    this.teardown(error);
  }

  private teardown(error: Error | null): void {
    if (this.readyState === WS_CLOSED) return;
    this.readyState = WS_CLOSED;
    if (this.closeTimer !== null) { clearTimeout(this.closeTimer); this.closeTimer = null; }
    const socket = this.socket;
    this.socket = null;
    this.buffer = new Uint8Array(0);
    this.fragments = [];
    this.fragmentBytes = 0;
    this.expectedAccept = '';
    // 正常close回应已写出后才到这里；异常/连接中取消也必须销毁native句柄。
    // end只结束写端，无法保证不配合的对端关闭读端。
    try { socket?.destroy(); } catch { /* already gone */ }
    if (error) {
      this.dispatch('error', error);
    }
    this.dispatch('close', { code: error ? 1006 : 1000 });
    this.listeners.clear();
  }

  private dispatch(type: string, event: unknown): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      try {
        listener(event);
      } catch {
        // A throwing listener must not break the socket machinery.
      }
    }
  }
}

function expectedAccept(modules: NodeModules, key: string): string {
  const digest = modules.crypto
    .createHash('sha1')
    .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`, 'binary')
    .digest('base64');
  return digest;
}

function decodeFrame(buffer: Uint8Array): { fin: boolean; opcode: number; payload: Uint8Array; rest: Uint8Array } | null {
  if (buffer.length < 2) return null;
  const fin = (buffer[0] & 0x80) !== 0;
  const opcode = buffer[0] & 0x0f;
  const masked = (buffer[1] & 0x80) !== 0;
  let length = buffer[1] & 0x7f;
  let offset = 2;
  if (length === 126) {
    if (buffer.length < offset + 2) return null;
    length = (buffer[offset] << 8) | buffer[offset + 1];
    offset += 2;
  } else if (length === 127) {
    if (buffer.length < offset + 8) return null;
    let big = 0n;
    for (let i = 0; i < 8; i += 1) big = (big << 8n) | BigInt(buffer[offset + i]);
    if (big > BigInt(RELAY_DEFAULTS.frameBytes)) throw new Error('frame too large');
    length = Number(big);
    offset += 8;
  }
  // 读到长度头即可拒绝，无需先缓冲整个超大消息。
  if (length > RELAY_DEFAULTS.frameBytes) throw new Error('frame too large');
  let mask: Uint8Array | null = null;
  if (masked) {
    if (buffer.length < offset + 4) return null;
    mask = buffer.subarray(offset, offset + 4);
    offset += 4;
  }
  if (buffer.length < offset + length) return null;
  const raw = buffer.subarray(offset, offset + length);
  const payload = new Uint8Array(length);
  for (let i = 0; i < length; i += 1) {
    payload[i] = mask ? raw[i] ^ mask[i % 4] : raw[i];
  }
  return { fin, opcode, payload, rest: buffer.subarray(offset + length) };
}

function indexOfHeaderEnd(buffer: Uint8Array): number {
  for (let i = 0; i + 3 < buffer.length; i += 1) {
    if (buffer[i] === 13 && buffer[i + 1] === 10 && buffer[i + 2] === 13 && buffer[i + 3] === 10) {
      return i + 4;
    }
  }
  return -1;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function utf8Encode(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function utf8Decode(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

/** Default factory used by the relay client on Node. */
export const nodeDefaultWebSocketFactory: WebSocketFactory = nodeWebSocketFactory;
