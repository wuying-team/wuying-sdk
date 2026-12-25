import { describe, expect, it } from 'vitest';
import {
  AGMSG_DEFAULTS,
  DATA_LIMIT_MODE_256K_V1,
  DRAIN_MODE_V1,
  STREAM_BATCH_MODE_ORDERED_V1,
  STREAM_BATCH_OPERATION,
  decodeFrame,
  encodeClientFrame,
} from './protocol';
import { attachSocketHandlers, WS_OPEN, type WebSocketLike } from './transport/websocket';
import { AgMessageTransport } from './transport/agmsg-transport';
import { attachSocketHandlers as attachRelaySocketHandlers } from '../relay/transport/websocket';
import { RelayTransport } from '../relay/transport/relay-transport';
import { DURABLE_BATCH_LEGACY_MAX_REQUEST_BYTES, DURABLE_BATCH_MAX_REQUEST_BYTES } from './durable-batch';

function createFakeSocket(): WebSocketLike & {
  emit(type: string, ...args: unknown[]): void;
} {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  return {
    readyState: WS_OPEN,
    send: () => undefined,
    close: () => undefined,
    addEventListener: (type, listener) => {
      const list = listeners.get(type) ?? [];
      list.push(listener);
      listeners.set(type, list);
    },
    removeEventListener: (type, listener) => {
      const list = listeners.get(type) ?? [];
      listeners.set(type, list.filter((fn) => fn !== listener));
    },
    emit: (type, ...args) => {
      for (const fn of listeners.get(type) ?? []) fn(...args);
    },
  };
}

describe('batch 1 & 2 protocol and transport upgrades', () => {
  it('supports drain frame, ordered hello extensions, 256k_v1 welcome and stream_batch_publish_v1', () => {
    expect(AGMSG_DEFAULTS.dataBytes).toBe(262144);
    expect(AGMSG_DEFAULTS.frameBytes).toBe(524288);
    expect(AGMSG_DEFAULTS.outboundQueueBytes).toBe(4 * 1024 * 1024);
    expect(DURABLE_BATCH_LEGACY_MAX_REQUEST_BYTES).toBe(192 * 1024);
    expect(DURABLE_BATCH_MAX_REQUEST_BYTES).toBe(480 * 1024);

    const drain = decodeFrame(
      JSON.stringify({ t: 'drain', reason: 'gateway_shutdown', jitterMinMs: 200, jitterMaxMs: 3000 }),
      { direction: 'im_to_sdk' },
    );
    expect(drain.t).toBe('drain');

    const helloText = encodeClientFrame({
      t: 'hello',
      v: 1,
      clientInstanceId: 'inst-1',
      capability: 'virtual_group_v1',
      runForm: 'web',
      auth: { token: 'tok' },
      streamMode: 'replay_v1',
      drainMode: DRAIN_MODE_V1,
      streamBatchMode: STREAM_BATCH_MODE_ORDERED_V1,
      dataLimitMode: DATA_LIMIT_MODE_256K_V1,
    });
    expect(helloText.indexOf('"drainMode"')).toBeLessThan(helloText.indexOf('"streamBatchMode"'));
    expect(helloText.indexOf('"streamBatchMode"')).toBeLessThan(helloText.indexOf('"dataLimitMode"'));

    const welcome = decodeFrame(
      JSON.stringify({
        t: 'welcome',
        v: 1,
        sessionId: 's-1',
        userId: 'u-1',
        platformId: 5,
        serverTimeMs: 1790000000000,
        capability: 'virtual_group_v1',
        drainMode: 'v1',
        streamBatchMode: 'ordered_v1',
        dataLimitMode: '256k_v1',
        maxPublishDataBytes: 262144,
      }),
      { direction: 'im_to_sdk' },
    );
    expect(welcome.t).toBe('welcome');

    const batchCall = encodeClientFrame({
      t: 'call',
      frameId: 'sb-1',
      operation: STREAM_BATCH_OPERATION,
      request: { groupId: 'agv_1', streamId: 'st-1', items: [] },
    });
    expect(decodeFrame(batchCall, { direction: 'sdk_to_im' }).t).toBe('call');
  });

  it('forwards close code 1001 on both AG and Relay sockets and avoids backoff penalty', () => {
    const agSocket = createFakeSocket();
    let agCloseCode: number | undefined;
    attachSocketHandlers(agSocket, {
      open: () => undefined,
      message: () => undefined,
      close: (info) => { agCloseCode = info?.code; },
      error: () => undefined,
    });
    agSocket.emit('close', { code: 1001, reason: 'gateway_shutdown' });
    expect(agCloseCode).toBe(1001);

    const relaySocket = createFakeSocket();
    let relayCloseCode: number | undefined;
    attachRelaySocketHandlers(relaySocket, {
      open: () => undefined,
      message: () => undefined,
      close: (info) => { relayCloseCode = info?.code; },
      error: () => undefined,
    });
    relaySocket.emit('close', 1001, 'relay_shutdown');
    expect(relayCloseCode).toBe(1001);

    const agSock2 = createFakeSocket();
    const agTransport = new AgMessageTransport({
      url: 'wss://example.com/agmsg/v1/ws',
      factory: () => agSock2,
      timing: {
        heartbeatMs: 0,
        presenceLeaseMs: 0,
        writeTimeoutMs: 5000,
        reconnectInitialBackoffMs: 500,
        reconnectMaxBackoffMs: 30000,
        outboundQueueFrames: 128,
        outboundQueueBytes: 4 * 1024 * 1024,
      },
      monotonicNow: () => 0,
      random: () => 0.5,
      onOpen: () => undefined,
      onFrame: () => undefined,
      onSocketGone: () => undefined,
      onStateChange: () => undefined,
      onHeartbeat: () => undefined,
      onError: () => undefined,
    });
    agTransport.start();
    agTransport.noteServerDrain(200, 3000, 'gateway_shutdown');
    agSock2.emit('close', { code: 1001, reason: 'gateway_shutdown' });
    expect(agTransport.reconnectCount).toBe(0);
    agTransport.stop();

    const relaySock2 = createFakeSocket();
    const relayTransport = new RelayTransport({
      url: 'wss://example.com/relay/v1/ws',
      factory: () => relaySock2,
      timing: {
        helloWaitMs: 5000,
        heartbeatMs: 0,
        presenceLeaseMs: 0,
        writeTimeoutMs: 5000,
        initialBackoffMs: 500,
        maxBackoffMs: 30000,
        outboundQueueFrames: 128,
        outboundQueueBytes: 4 * 1024 * 1024,
        responseAckTimeoutMs: 5000,
        responseAckRetries: 3,
        responseRetryBackoffMs: 100,
        controlTimeoutMs: 5000,
      },
      monotonicNow: () => 0,
      random: () => 0.5,
      onOpen: () => undefined,
      onFrame: () => undefined,
      onSocketGone: () => undefined,
      onStateChange: () => undefined,
      onHeartbeat: () => undefined,
      onError: () => undefined,
    });
    relayTransport.start();
    relaySock2.emit('close', { code: 1001, reason: 'relay_shutdown' });
    relayTransport.stop();
  });
});
