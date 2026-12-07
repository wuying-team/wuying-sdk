/**
 * Node 18 WebSocket adapter: real socket behaviour.
 *
 * These tests start a minimal RFC 6455 server on 127.0.0.1 and drive the built-in
 * Node adapter through it, so masking, framing, fragmentation flags, ping/pong and
 * the close handshake are exercised for real rather than through an in-memory
 * double. No network access beyond loopback, no credentials.
 */

import { createHash } from 'node:crypto';
import { createServer, type Server, type Socket } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { defaultWebSocketFactory } from './websocket';
import { nodeWebSocketAvailable, nodeWebSocketFactory } from './node-websocket';
import type { WebSocketFactory, WebSocketLike } from './websocket';
import { RelayClient } from '../client';
import type { JSONValue, RelayOptions, RelayTiming } from '../types';
import { RELAY_DEFAULTS } from '../protocol';

type JsonFrame = Record<string, unknown>;

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

type ServerFrame = { opcode: number; payload: Buffer; connection: number; masked: boolean };

/** A minimal RFC 6455 endpoint: one connection, text echo, ping, close. */
class MiniServer {
  private readonly server: Server;
  private readonly sockets: Socket[] = [];
  readonly received: ServerFrame[] = [];
  readonly headers: string[] = [];
  private port = 0;
  /** When set, the handshake answer carries a wrong accept token. */
  corruptAccept = false;
  ignoreClose = false;
  get liveConnections(): number { return this.sockets.filter(socket => !socket.destroyed).length; }
  get acceptedConnections(): number { return this.sockets.length; }

  constructor(private readonly onText?: (frame: JsonFrame, connection: number) => void) {
    this.server = createServer((socket) => {
      const connection = this.sockets.length;
      this.sockets.push(socket);
      let buffer: Uint8Array = new Uint8Array(0);
      let handshaken = false;
      let maskingSeen = false;
      socket.on('data', (chunk: Buffer | string) => {
        buffer = concatBytes(buffer, typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
        if (!handshaken) {
          const end = indexOfHandshakeEnd(buffer);
          if (end < 0) return;
          const header = Buffer.from(buffer.subarray(0, end)).toString('utf8');
          this.headers.push(header);
          buffer = buffer.subarray(end + 4);
          handshaken = true;
          const key = /sec-websocket-key:\s*(\S+)/i.exec(header)?.[1] ?? '';
          const accept = this.corruptAccept
            ? 'wrong-token'
            : createHash('sha1').update(`${key}${WS_GUID}`).digest('base64');
          socket.write(
            'HTTP/1.1 101 Switching Protocols\r\n' +
              'Upgrade: websocket\r\n' +
              'Connection: Upgrade\r\n' +
              `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
          );
        }
        for (;;) {
          const frame = decodeClientFrame(buffer);
          if (!frame) break;
          buffer = frame.rest;
          maskingSeen = maskingSeen || frame.masked;
          this.received.push({ opcode: frame.opcode, payload: frame.payload, connection, masked: frame.masked });
          if (frame.opcode === 0x1) {
            if (this.onText) this.onText(JSON.parse(frame.payload.toString('utf8')) as JsonFrame, connection);
            else socket.write(encodeServerFrame(0x1, frame.payload));
          } else if (frame.opcode === 0x9) {
            socket.write(encodeServerFrame(0xa, frame.payload));
          } else if (frame.opcode === 0x8 && !this.ignoreClose) {
            socket.write(encodeServerFrame(0x8, frame.payload));
            socket.end();
          }
        }
      });
      socket.on('error', () => socket.destroy());
    });
  }

  async listen(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    const address = this.server.address();
    this.port = typeof address === 'object' && address ? address.port : 0;
    return `ws://127.0.0.1:${this.port}/relay/v1/ws`;
  }

  /** Pushes a server-initiated frame to the connected client. */
  push(opcode: number, payload: Buffer, fin = true, connection = 0): void {
    this.sockets[connection]?.write(encodeServerFrame(opcode, payload, fin));
  }

  send(frame: JsonFrame, connection = 0): void {
    this.push(0x1, Buffer.from(JSON.stringify(frame)), true, connection);
  }

  drop(connection = 0): void {
    this.sockets[connection]?.destroy();
  }

  frames(type: string): JsonFrame[] {
    return this.clientFrames(0x1).map(frame => JSON.parse(frame.payload.toString('utf8')) as JsonFrame)
      .filter(frame => frame.type === type);
  }

  clientFrames(opcode: number): ServerFrame[] {
    return this.received.filter((frame) => frame.opcode === opcode);
  }

  async close(): Promise<void> {
    for (const socket of this.sockets) socket.destroy();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

function decodeClientFrame(input: Uint8Array): { opcode: number; payload: Buffer; masked: boolean; rest: Uint8Array } | null {
  if (input.length < 2) return null;
  const buffer = Buffer.from(input);
  const opcode = buffer[0] & 0x0f;
  const masked = (buffer[1] & 0x80) !== 0;
  let length = buffer[1] & 0x7f;
  let offset = 2;
  if (length === 126) {
    if (buffer.length < offset + 2) return null;
    length = buffer.readUInt16BE(offset);
    offset += 2;
  } else if (length === 127) {
    if (buffer.length < offset + 8) return null;
    length = Number(buffer.readBigUInt64BE(offset));
    offset += 8;
  }
  let mask: Buffer | null = null;
  if (masked) {
    if (buffer.length < offset + 4) return null;
    mask = buffer.subarray(offset, offset + 4);
    offset += 4;
  }
  if (buffer.length < offset + length) return null;
  const raw = Buffer.from(buffer.subarray(offset, offset + length));
  if (mask) {
    for (let i = 0; i < raw.length; i += 1) raw[i] ^= mask[i % 4];
  }
  return { opcode, payload: raw, masked, rest: Uint8Array.prototype.slice.call(buffer.subarray(offset + length)) as Uint8Array };
}

function encodeServerFrame(opcode: number, payload: Buffer, fin = true): Buffer {
  const first = (fin ? 0x80 : 0x00) | opcode;
  // 测试服务端也支持 RFC6455 的 64 位长度，不能把大帧误写成 16 位长度。
  let header: Buffer;
  if (payload.length < 126) header = Buffer.from([first,payload.length]);
  else if (payload.length <= 65535) { header=Buffer.alloc(4);header[0]=first;header[1]=126;header.writeUInt16BE(payload.length,2); }
  else { header=Buffer.alloc(10);header[0]=first;header[1]=127;header.writeBigUInt64BE(BigInt(payload.length),2); }
  return Buffer.concat([header, payload]);
}

function waitForEvent<T>(socket: WebSocketLike, type: string, timeoutMs = 3000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out waiting for ${type}`)), timeoutMs);
    socket.addEventListener?.(type, (event) => {
      clearTimeout(timer);
      resolve(event as T);
    });
  });
}

function indexOfHandshakeEnd(buffer: Uint8Array): number {
  for (let i = 0; i + 3 < buffer.length; i += 1) {
    if (buffer[i] === 13 && buffer[i + 1] === 10 && buffer[i + 2] === 13 && buffer[i + 3] === 10) {
      return i; // index of the first CR so the header slice excludes the blank line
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

const servers: MiniServer[] = [];
const clients: RelayClient[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  while (clients.length > 0) await clients.pop()?.close();
  while (servers.length > 0) {
    const server = servers.pop();
    await server?.close();
  }
});

async function startServer(): Promise<MiniServer> {
  const server = new MiniServer();
  servers.push(server);
  return server;
}

// 仅监听回环 TCP（Transmission Control Protocol，传输控制协议）；不连接真实服务。
function nativeRelayServer() {
  const control = { silent: false };
  const server = new MiniServer((frame, connection) => {
    const now = Date.now();
    if (frame.type === 'hello') {
      server.send({
        version: 1, type: 'welcome', frameId: frame.frameId,
        sessionId: `native-session-${connection}`, userId: 'native-user',
        serverTime: now, dedupEpoch: 'native-epoch',
        limits: { dataBytes: RELAY_DEFAULTS.dataBytes, frameBytes: RELAY_DEFAULTS.frameBytes, maxSyncTimeoutMs: 120000 },
        data: null,
      }, connection);
    } else if (frame.type === 'ping' && !control.silent) {
      server.send({ version: 1, type: 'pong', frameId: frame.frameId, data: null }, connection);
    } else if (frame.type === 'request') {
      server.send({
        version: 1, type: 'ack', requestId: frame.requestId, groupId: 'native-group',
        status: 'accepted', acceptedAt: now, dedupExpiresAt: now + 86400000,
        persisted: false, data: null, error: null,
      }, connection);
      if (frame.mode === 'sync') {
        server.send({
          version: 1, type: 'response', requestId: frame.requestId, deliveryId: `delivery-${frame.requestId}`,
          groupId: 'native-group', senderUserId: frame.targetUserId, status: 'completed',
          persisted: false, acceptedAt: now, data: frame.data, error: null,
        }, connection);
      }
    }
  });
  servers.push(server);
  return { server, control };
}

function nativeClient(url: string, advanced: RelayOptions['advanced'] = {}) {
  expect(typeof globalThis.WebSocket).toBe('function');
  let credentialReads = 0;
  const states: string[] = [];
  const errors: string[] = [];
  const timing: Partial<RelayTiming> = {
    heartbeatMs: 20, presenceLeaseMs: 10000, initialBackoffMs: 40, maxBackoffMs: 80,
    helloWaitMs: 2000, ...advanced?.timing,
  };
  const client = new RelayClient({
    url, peerKind: 'human', allowInsecureLoopback: true,
    credentials: async () => ({ userId: 'native-user', platformId: 5, token: `offline-token-${++credentialReads}` }),
    advanced: { ...advanced, random: () => 0.5, timing },
  });
  client.onConnectionState(state => states.push(state));
  client.onError(error => errors.push(error.message));
  clients.push(client);
  return { client, states, errors, credentialReads: () => credentialReads };
}

async function until(assertion: () => void): Promise<void> {
  await vi.waitFor(assertion, { timeout: 3000, interval: 5 });
}

function delivery(data: JSONValue): JsonFrame {
  const now = Date.now();
  return {
    version: 1, type: 'delivery', requestId: 'native-inbound', deliveryId: 'native-delivery',
    senderUserId: 'native-peer', targetUserId: 'native-user', groupId: 'native-group',
    acceptedAt: now, issuedAt: now, dedupEpoch: 'native-epoch', mode: 'async', data,
  };
}

describe('Node 原生 WebSocket 真实连接回归', () => {
  it('默认 factory 返回原生实例，收取大帧与分片并正常关闭', async () => {
    const server = await startServer();
    const socket = defaultWebSocketFactory(await server.listen());
    expect(socket).toBeInstanceOf(globalThis.WebSocket);
    try {
      await waitForEvent(socket, 'open');
      const received = waitForEvent<{ data: string }>(socket, 'message');
      server.push(1, Buffer.alloc(10 * 1024 * 1024, 97));
      expect((await received).data.length).toBe(10 * 1024 * 1024);
      const fragmented = waitForEvent<{ data: string }>(socket, 'message');
      server.push(1, Buffer.from('原生'), false);
      server.push(0, Buffer.from('连接'));
      expect((await fragmented).data).toBe('原生连接');
      const closed = waitForEvent<{ code: number }>(socket, 'close');
      socket.close(1000, 'test complete');
      expect((await closed).code).toBe(1000);
      await until(() => expect(server.liveConnections).toBe(0));
    } finally { socket.close(); }
  }, 15000);

  it('不注入 factory 完成应用帧认证、同步请求、异步发送及入站处理', async () => {
    const { server } = nativeRelayServer();
    const harness = nativeClient(await server.listen());
    const messages: JSONValue[] = [];
    harness.client.onMessage(message => { messages.push(message.data); });
    await harness.client.connect();
    expect(harness.states).toEqual(['connecting', 'authenticating', 'connected']);
    expect(server.frames('hello')[0].auth).toEqual({ userId: 'native-user', platformId: 5, token: 'offline-token-1' });
    expect(server.headers[0]).toMatch(/^GET \/relay\/v1\/ws HTTP\/1.1/);
    expect(server.headers[0]).not.toContain('offline-token');
    const body = { text: '原生消息'.repeat(20000) };
    const result = await harness.client.request({ requestId: 'native-sync', targetUserId: 'native-peer', data: body });
    expect(result.data).toEqual(body);
    const receipt = await harness.client.send({ requestId: 'native-async', targetUserId: 'native-peer', data: '异步消息' });
    expect(receipt.requestId).toBe('native-async');
    server.send(delivery({ text: '入站消息' }));
    await until(() => expect(messages).toEqual([{ text: '入站消息' }]));
    await until(() => expect(server.frames('delivery_release')).toHaveLength(1));
    expect(server.clientFrames(1).every(frame => frame.masked)).toBe(true);
    expect(harness.errors).toEqual([]);
  });

  it.each(['drop', 'close'] as const)('%s 后重新认证并恢复发送，不产生额外连接', async (mode) => {
    const { server } = nativeRelayServer();
    const harness = nativeClient(await server.listen());
    await harness.client.connect();
    if (mode === 'drop') server.drop();
    else server.push(8, Buffer.from([3, 232]));
    await until(() => expect(harness.client.connectionInfo?.sessionId).toBe('native-session-1'));
    expect(harness.client.isConnected).toBe(true);
    expect(harness.states).toContain('reconnecting');
    expect(harness.credentialReads()).toBe(2);
    expect(server.frames('hello').map(frame => (frame.auth as JsonFrame).token)).toEqual(['offline-token-1', 'offline-token-2']);
    expect((await harness.client.request({ targetUserId: 'native-peer', data: mode })).data).toBe(mode);
    await until(() => expect(server.liveConnections).toBe(1));
    expect(server.acceptedConnections).toBe(2);
  });

  it('真实心跳无回包时租约超时重连，恢复回包后连接保持可用', async () => {
    const { server, control } = nativeRelayServer();
    let clock = 0;
    const harness = nativeClient(await server.listen(), { monotonicNow: () => clock, timing: { presenceLeaseMs: 100 } });
    await harness.client.connect();
    control.silent = true;
    await until(() => expect(server.frames('ping').length).toBeGreaterThan(0));
    clock = 101;
    await until(() => expect(harness.client.connectionInfo?.sessionId).toBe('native-session-1'));
    expect(harness.errors.some(message => message.includes('presence lease expired'))).toBe(true);
    control.silent = false;
    await until(() => expect(server.received.some(frame => frame.connection === 1 && frame.opcode === 1
      && JSON.parse(frame.payload.toString('utf8')).type === 'ping')).toBe(true));
    expect((await harness.client.request({ targetUserId: 'native-peer', data: 'recovered' })).data).toBe('recovered');
    expect(server.acceptedConnections).toBe(2);
  });

  it('主动 close 幂等且不再重连或发送心跳', async () => {
    const { server } = nativeRelayServer();
    const harness = nativeClient(await server.listen());
    await harness.client.connect();
    await harness.client.close();
    await harness.client.close();
    await until(() => expect(server.liveConnections).toBe(0));
    const frames = server.received.length;
    await new Promise(resolve => setTimeout(resolve, 120));
    expect(server.received).toHaveLength(frames);
    expect(server.acceptedConnections).toBe(1);
    expect(harness.client.connectionState).toBe('closed');
    await expect(harness.client.connect()).rejects.toMatchObject({ code: 'CLIENT_CLOSED' });
  });

  it('显式 factory 仍优先；旧原生实例排队事件不能污染新连接', async () => {
    const { server } = nativeRelayServer();
    const sockets: WebSocketLike[] = [];
    const listeners: Map<string, (event: unknown) => void>[] = [];
    const factory: WebSocketFactory = url => {
      // 仅记录真实原生实例和监听回调，不替换网络或消息实现。
      const socket = defaultWebSocketFactory(url);
      expect(socket).toBeInstanceOf(globalThis.WebSocket);
      const registered = new Map<string, (event: unknown) => void>();
      const add = socket.addEventListener!.bind(socket);
      vi.spyOn(socket, 'addEventListener').mockImplementation((type, listener) => {
        registered.set(type, listener);
        add(type, listener);
      });
      sockets.push(socket);
      listeners.push(registered);
      return socket;
    };
    const harness = nativeClient(await server.listen(), { webSocketFactory: factory });
    await harness.client.connect();
    server.drop();
    await until(() => expect(harness.client.connectionInfo?.sessionId).toBe('native-session-1'));
    const states = [...harness.states];
    const errors = [...harness.errors];
    const session = harness.client.connectionInfo;
    listeners[0].get('open')?.({});
    listeners[0].get('message')?.({ data: 'invalid late frame' });
    listeners[0].get('error')?.({ message: 'old socket error' });
    listeners[0].get('close')?.({});
    expect(harness.states).toEqual(states);
    expect(harness.errors).toEqual(errors);
    expect(harness.client.connectionInfo).toEqual(session);
    expect((await harness.client.request({ targetUserId: 'native-peer', data: 'still ready' })).data).toBe('still ready');
    expect(sockets).toHaveLength(2);
  });
});

describe('node websocket adapter', () => {
  it('receives a real 10 MiB text frame', async () => {
    const server=await startServer();const url=await server.listen();
    const socket=nodeWebSocketFactory(url);await waitForEvent(socket,'open');
    const received=waitForEvent<{data:string}>(socket,'message');
    const started=Date.now();server.push(0x1,Buffer.alloc(10*1024*1024,97));
    const event=await received;
    expect(event.data.length).toBe(10*1024*1024);
    expect(Date.now()-started).toBeLessThan(10000);
    socket.close();
  },15000);
  it('runs on this runtime', () => {
    // The whole point of the adapter: Node 18 has no global WebSocket.
    expect(nodeWebSocketAvailable()).toBe(true);
  });

  it('performs the handshake, masks client frames and receives text', async () => {
    const server = await startServer();
    const url = await server.listen();

    const socket = nodeWebSocketFactory(url);
    await waitForEvent(socket, 'open');
    expect(socket.readyState).toBe(1);

    const message = waitForEvent<{ data: string }>(socket, 'message');
    socket.send('{"version":1,"type":"ping"}');
    const event = await message;
    expect(event.data).toBe('{"version":1,"type":"ping"}');

    // The server only decoded the frame because the client masked it correctly.
    const text = server.clientFrames(0x1);
    expect(text).toHaveLength(1);
    expect(text[0].payload.toString('utf8')).toBe('{"version":1,"type":"ping"}');

    socket.close();
    await waitForEvent(socket, 'close');
    expect(socket.readyState).toBe(3);
  });

  it('answers a server ping with a pong and honours the close handshake', async () => {
    const server = await startServer();
    const url = await server.listen();

    const socket = nodeWebSocketFactory(url);
    await waitForEvent(socket, 'open');

    server.push(0x9, Buffer.from('hb'));
    await new Promise((resolve) => setTimeout(resolve, 100));
    const pongs = server.clientFrames(0xa);
    expect(pongs).toHaveLength(1);
    expect(pongs[0].payload.toString('utf8')).toBe('hb');

    const closed = waitForEvent(socket, 'close');
    server.push(0x8, Buffer.from([0x03, 0xe8]));
    await closed;
    expect(socket.readyState).toBe(3);
  });

  it('reassembles a fragmented text message', async () => {
    const server = await startServer();
    const url = await server.listen();

    const socket = nodeWebSocketFactory(url);
    await waitForEvent(socket, 'open');

    const message = waitForEvent<{ data: string }>(socket, 'message');
    // FIN=0 text frame, then a FIN=1 continuation frame.
    server.push(0x1, Buffer.from('{"version'), false);
    server.push(0x0, Buffer.from('":1}'));
    const event = await message;
    expect(event.data).toBe('{"version":1}');
    socket.close();
  });

  it('refuses a handshake whose accept token does not match', async () => {
    const server = await startServer();
    server.corruptAccept = true;
    const url = await server.listen();

    const socket = nodeWebSocketFactory(url);
    const error = await waitForEvent<Error>(socket, 'error');
    expect(String(error.message ?? error)).toMatch(/accept token/);
    expect(socket.readyState).toBe(3);
  });

  it('is what the default factory uses when no global WebSocket exists', async () => {
    const server = await startServer();
    const url = await server.listen();

    const globalObject = globalThis as { WebSocket?: unknown };
    const original = globalObject.WebSocket;
    try {
      delete globalObject.WebSocket;
      const socket = defaultWebSocketFactory(url);
      await waitForEvent(socket, 'open');
      const message = waitForEvent<{ data: string }>(socket, 'message');
      socket.send('hello');
      expect((await message).data).toBe('hello');
      socket.close();
    } finally {
      if (original !== undefined) globalObject.WebSocket = original;
    }
  });
});

// 生命周期回归只使用回环TCP。关闭后的对象即使仍被业务持有，也不能持有native句柄或正文。
describe('Node adapter lifecycle cleanup', () => {
  it('1000次异步连接前立即close，不得在import完成后重新建立TCP', async () => {
    const server = await startServer();
    const url = await server.listen();
    let opened = 0;
    const retained: WebSocketLike[] = [];
    for (let i = 0; i < 1000; i++) {
      const socket = nodeWebSocketFactory(url);
      socket.addEventListener?.('open', () => opened++);
      socket.close();
      retained.push(socket);
    }
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(opened).toBe(0);
    expect(server.acceptedConnections).toBe(0);
    for (const socket of retained) expect(socket.readyState).toBe(3);
  });

  it('不回应close的对端必须在硬截止后释放TCP及缓冲，重复close幂等', async () => {
    const server = await startServer(); server.ignoreClose = true;
    const socket = nodeWebSocketFactory(await server.listen());
    await waitForEvent(socket, 'open');
    const message = waitForEvent<{data:string}>(socket, 'message');
    server.push(1, Buffer.alloc(256 * 1024, 97));
    expect((await message).data.length).toBe(256 * 1024);
    let closeCount = 0, errors = 0;
    socket.addEventListener?.('close', () => closeCount++);
    socket.addEventListener?.('error', () => errors++);
    const closed = waitForEvent<{code:number}>(socket, 'close', 7000);
    socket.close();
    expect((await closed).code).toBe(1006);
    socket.close(); // 已关闭实例重复close不能重复回调或重新建立连接。
    const deadline = Date.now()+1000;
    while (server.liveConnections && Date.now()<deadline) await new Promise(resolve => setTimeout(resolve, 5));
    expect(server.liveConnections).toBe(0);
    expect(closeCount).toBe(1); expect(errors).toBe(1);
    const state=socket as unknown as {socket:unknown;buffer:Uint8Array;fragments:unknown[];listeners:Map<string,unknown>;closeTimer:unknown};
    expect(state.socket).toBeNull(); expect(state.buffer.length).toBe(0);
    expect(state.fragments).toHaveLength(0); expect(state.listeners.size).toBe(0); expect(state.closeTimer).toBeNull();
  }, 10000);

  it('正常远端主动close仍发回关闭帧，保持1000且不重复error', async () => {
    const server = await startServer(); const socket = nodeWebSocketFactory(await server.listen());
    await waitForEvent(socket,'open'); let errors=0;socket.addEventListener?.('error',()=>errors++);
    const closed=waitForEvent<{code:number}>(socket,'close');server.push(8,Buffer.from([3,232]));
    expect((await closed).code).toBe(1000);
    const deadline=Date.now()+1000;
    while(server.clientFrames(8).length===0 && Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,5));
    expect(server.clientFrames(8)).toHaveLength(1);expect(errors).toBe(0);
  });
});
