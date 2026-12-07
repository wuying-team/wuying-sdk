/**
 * Stream replay (replay_v1) behaviour tests: offline, in-process, driven by
 * the fake agmsg/v1 service. Every assertion is a wire-visible fact or a
 * documented state rule. Stream payloads are opaque `{type, ...}` JSON; the
 * SDK never parses their business meaning.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { AgMessageError } from './errors';
import type { DeliveryMessage, StreamDeliveryPacket, StreamEvent } from './types';
import { FakeAgmsgServer, captureError } from './testing/fake-agmsg-server';
import { createFakeIndexedDb } from './testing/fake-indexeddb';
import { GROUP_A, group, makeHarness, waitFor, type Harness } from './testing/test-harness';
import { defaultStreamSendState, type OutboundEnvelope, type StreamSendState } from './store';

const clients: Harness['client'][] = [];

function harness(server: FakeAgmsgServer, fake = createFakeIndexedDb(), options = {}): Harness {
  const built = makeHarness(server, fake, options);
  clients.push(built.client);
  return built;
}

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close();
});

function streamingServer(): FakeAgmsgServer {
  return new FakeAgmsgServer({ groups: [group('a')] });
}

describe('stream replay_v1 negotiation', () => {
  it('echoes streamMode only when streaming is enabled and keeps hello unchanged otherwise', async () => {
    const server = streamingServer();
    const enabled = harness(server, createFakeIndexedDb(), { streaming: true });
    enabled.client.onDelivery(() => undefined);
    await enabled.client.connect();
    const hello = server.framesOfType<{ streamMode?: string }>('hello')[0];
    expect(hello.streamMode).toBe('replay_v1');

    const plainServer = streamingServer();
    const plain = harness(plainServer);
    await plain.client.connect();
    const plainHello = plainServer.framesOfType<Record<string, unknown>>('hello')[0];
    expect('streamMode' in plainHello).toBe(false);
    await expect(plain.client.publishStream({
      groupId: GROUP_A, streamId: 's-1', phase: 'start', data: { type: 'stream.part', n: 1 },
    })).rejects.toMatchObject({ code: 'UNSUPPORTED_VERSION' });
  });

  it('gates stream publishing on the welcome echo without degrading the ordinary path', async () => {
    const server = new FakeAgmsgServer({ groups: [group('a')], suppressStreamEcho: true });
    const built = harness(server, createFakeIndexedDb(), { streaming: true });
    built.client.onDelivery(() => undefined);
    await built.client.connect();
    await waitFor(() => built.errors.some((error) => error.code === 'UNSUPPORTED_VERSION'), 'missing echo report');

    const error = await captureError(built.client.publishStream({
      groupId: GROUP_A, streamId: 's-1', phase: 'start', data: { type: 'stream.part', n: 1 },
    })) as AgMessageError;
    expect(error.code).toBe('UNSUPPORTED_VERSION');

    // The ordinary (non-stream) transient publish keeps working.
    const receipt = await built.client.publish({
      groupId: GROUP_A, deliveryClass: 'transient', data: { type: 'plain', n: 1 },
    });
    expect(receipt.state).toBe('accepted');
    expect(server.publishes[server.publishes.length - 1]).not.toHaveProperty('stream');
  });
});

describe('stream send state machine', () => {
  it('uses the original publish interface but never treats internal as Kafka accepted', async () => {
    const server = new FakeAgmsgServer({ groups: [group('a')], transientState: 'internal' });
    const built = harness(server, createFakeIndexedDb(), { streaming: true });
    built.client.onDelivery(() => undefined);
    await built.client.connect();
    await expect(built.client.publish({ groupId: GROUP_A, deliveryClass: 'transient', stream: { id: 'weak', phase: 'start' }, data: { type: 'opaque' } })).rejects.toMatchObject({ code: 'PERSISTENCE_UNKNOWN' });
    const ordinary = await built.client.publish({ groupId: GROUP_A, deliveryClass: 'transient', data: { type: 'opaque' } });
    expect(ordinary.state).toBe('internal');
    await expect(built.client.publish({ groupId: GROUP_A, stream: { id: 'bad', phase: 'start' }, data: { type: 'opaque' } })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
  });
  it('allocates contiguous seqs, sends start/delta/end, and seals the stream after end', async () => {
    const server = streamingServer();
    const built = harness(server, createFakeIndexedDb(), { streaming: true });
    built.client.onDelivery(() => undefined);
    await built.client.connect();

    const start = await built.client.publishStream({
      groupId: GROUP_A, streamId: 's-1', phase: 'start', data: { type: 'stream.part', n: 1 },
    });
    const delta = await built.client.publishStream({
      groupId: GROUP_A, streamId: 's-1', phase: 'delta', data: { type: 'stream.part', n: 2 },
    });
    const end = await built.client.publishStream({
      groupId: GROUP_A, streamId: 's-1', phase: 'end', data: { type: 'stream.part', n: 3 },
    });
    for (const receipt of [start, delta, end]) {
      expect(receipt.deliveryClass).toBe('transient');
      expect(receipt.state).toBe('accepted');
      expect(receipt.seq).toBeNull();
      expect(receipt.persisted).toBe(false);
    }

    const sent = server.publishes.filter((frame) => frame.groupId === GROUP_A && frame.stream !== undefined);
    expect(sent.map((frame) => (frame.stream as { seq: string }).seq)).toEqual(['1', '2', '3']);
    expect(sent.map((frame) => (frame.stream as { phase: string }).phase)).toEqual(['start', 'delta', 'end']);
    expect(sent.map((frame) => (frame.stream as { id: string }).id)).toEqual(['s-1', 's-1', 's-1']);
    for (const frame of sent) {
      const meta = frame.stream as { issuedAtMs: number };
      expect(Number.isSafeInteger(meta.issuedAtMs)).toBe(true);
      expect(meta.issuedAtMs).toBeGreaterThan(0);
    }

    // A closed stream never reopens: a new id is required.
    const closed = await captureError(built.client.publishStream({
      groupId: GROUP_A, streamId: 's-1', phase: 'delta', data: { type: 'stream.part', n: 4 },
    })) as AgMessageError;
    expect(closed.code).toBe('CONFLICT');
    const fresh = await built.client.publishStream({
      groupId: GROUP_A, streamId: 's-2', phase: 'start', data: { type: 'stream.part', n: 1 },
    });
    expect(fresh.state).toBe('accepted');
    const lastFrame = server.publishes[server.publishes.length - 1];
    expect((lastFrame.stream as { seq: string; id: string }).seq).toBe('1');
    expect((lastFrame.stream as { id: string }).id).toBe('s-2');
  });

  it('freezes seq/issuedAtMs for retries and blocks new packets while an outcome is unknown', async () => {
    const server = streamingServer();
    const built = harness(server, createFakeIndexedDb(), { streaming: true });
    built.client.onDelivery(() => undefined);
    await built.client.connect();

    server.options.suppressPublishResult = true;
    const first = await captureError(built.client.publishStream({
      groupId: GROUP_A, streamId: 's-1', phase: 'start', data: { type: 'stream.part', n: 1 },
      clientMessageId: 'cm-1',
    })) as AgMessageError;
    expect(first.code).toBe('PERSISTENCE_UNKNOWN');
    expect(first.retryable).toBe(true);
    expect(first.retry?.clientMessageId).toBe('cm-1');

    // Any new seq (including end) is refused until the unknown packet is retried.
    const blocked = await captureError(built.client.publishStream({
      groupId: GROUP_A, streamId: 's-1', phase: 'delta', data: { type: 'stream.part', n: 2 },
      clientMessageId: 'cm-2',
    })) as AgMessageError;
    expect(blocked.code).toBe('PERSISTENCE_UNKNOWN');
    expect(blocked.message).toContain('retry it before sending more');

    const blockedEnd = await captureError(built.client.publishStream({
      groupId: GROUP_A, streamId: 's-1', phase: 'end', data: { type: 'stream.part', n: 3 },
      clientMessageId: 'cm-3',
    })) as AgMessageError;
    expect(blockedEnd.code).toBe('PERSISTENCE_UNKNOWN');

    // Retry the SAME clientMessageId: the frozen metadata is replayed verbatim.
    server.options.suppressPublishResult = false;
    const retried = await built.client.publishStream({
      groupId: GROUP_A, streamId: 's-1', phase: 'start', data: { type: 'stream.part', n: 1 },
      clientMessageId: 'cm-1',
    });
    expect(retried.state).toBe('accepted');
    const attempts = server.publishes.filter((frame) => frame.clientMessageId === 'cm-1');
    expect(attempts).toHaveLength(2);
    expect(attempts[0].stream).toEqual(attempts[1].stream);

    // Retrying with different metadata under the same id is a conflict.
    const conflict = await captureError(built.client.publishStream({
      groupId: GROUP_A, streamId: 's-other', phase: 'start', data: { type: 'stream.part', n: 1 },
      clientMessageId: 'cm-1',
    })) as AgMessageError;
    expect(conflict.code).toBe('MESSAGE_CONFLICT');

    // After the retry settles, the next seq proceeds.
    const next = await built.client.publishStream({
      groupId: GROUP_A, streamId: 's-1', phase: 'delta', data: { type: 'stream.part', n: 2 },
      clientMessageId: 'cm-2',
    });
    expect(next.state).toBe('accepted');
  });

  it('breaks the stream after a definite failure; a new stream id continues', async () => {
    const server = new FakeAgmsgServer({ groups: [group('a')], publishErrorCode: 'MESSAGE_CONFLICT' });
    const built = harness(server, createFakeIndexedDb(), { streaming: true });
    built.client.onDelivery(() => undefined);
    await built.client.connect();

    const failed = await captureError(built.client.publishStream({
      groupId: GROUP_A, streamId: 's-1', phase: 'start', data: { type: 'stream.part', n: 1 },
    })) as AgMessageError;
    expect(failed.code).toBe('MESSAGE_CONFLICT');

    server.options.publishErrorCode = undefined;
    const broken = await captureError(built.client.publishStream({
      groupId: GROUP_A, streamId: 's-1', phase: 'start', data: { type: 'stream.part', n: 1 },
    })) as AgMessageError;
    expect(broken.code).toBe('CONFLICT');
    expect(broken.message).toContain('broken');

    const fresh = await built.client.publishStream({
      groupId: GROUP_A, streamId: 's-2', phase: 'start', data: { type: 'stream.part', n: 1 },
    });
    expect(fresh.state).toBe('accepted');
  });

  it('treats the 2000-packet / 8 MiB window as server retention, not a send stop', async () => {
    const server = streamingServer();
    const built = harness(server, createFakeIndexedDb(), { streaming: true });
    built.client.onDelivery(() => undefined);
    await built.client.connect();

    const seedEnvelope = (clientMessageId: string): OutboundEnvelope => ({
      clientMessageId, groupId: GROUP_A, conversationId: '', deliveryClass: 'transient', data: { type: 'seed' },
      dataHash: '', createdAtMs: Date.now(), serverMessageId: '', seq: null, persisted: false, accepted: false, state: '',
    });
    const seed = async (streamId: string, nextSeq: string, lastSeq: string, clientMessageId: string) => {
      const state: StreamSendState = {
        ...defaultStreamSendState(GROUP_A, streamId, Date.now()),
        nextSeq, lastSeq, packets: 2000, bytes: 8 * 1024 * 1024,
        lastClientMessageId: clientMessageId, updatedAtMs: Date.now(),
      };
      await built.store.settleStreamPacket(state, seedEnvelope(clientMessageId));
    };

    // Already at 2000 packets and exactly 8 MiB: the next packet still sends.
    await seed('s-long', '2001', '2000', 'seed-1');
    const receipt = await built.client.publishStream({
      groupId: GROUP_A, streamId: 's-long', phase: 'delta', data: { type: 'stream.part', n: 2001 },
    });
    expect(receipt.state).toBe('accepted');
    const frames = server.framesOfType<{ stream?: { seq: string } }>('publish');
    expect(frames[frames.length - 1].stream?.seq).toBe('2001');

    // A long stream keeps allocating up to the wire ceiling.
    await seed('s-max', '9007199254740991', '9007199254740990', 'seed-2');
    await built.client.publishStream({
      groupId: GROUP_A, streamId: 's-max', phase: 'delta', data: { type: 'stream.part', n: 1 },
    });
    expect(server.publishes[server.publishes.length - 1].stream).toMatchObject({ seq: '9007199254740991' });

    // Past the ceiling the stream is exhausted and no invalid seq may go out.
    await seed('s-over', '9007199254740992', '9007199254740991', 'seed-3');
    const exhausted = await captureError(built.client.publishStream({
      groupId: GROUP_A, streamId: 's-over', phase: 'delta', data: { type: 'stream.part', n: 1 },
    })) as AgMessageError;
    expect(exhausted.code).toBe('CONFLICT');
    expect(server.publishes.some((frame) => frame.stream !== undefined
      && BigInt((frame.stream as { seq: string }).seq) > 9007199254740991n)).toBe(false);
  });
});

describe('stream receive', () => {
  it(' delivers ordered packets to onDelivery and to the opaque outlet without touching durable cursors', async () => {
    const server = streamingServer();
    server.registerStream({ groupId: GROUP_A, senderUserId: 'u2', streamId: 's-1' });
    server.appendStreamPacket({ groupId: GROUP_A, senderUserId: 'u2', streamId: 's-1', phase: 'start', data: { type: 'stream.part', n: 1 } });
    server.appendStreamPacket({ groupId: GROUP_A, senderUserId: 'u2', streamId: 's-1', data: { type: 'stream.part', n: 2 } });
    server.appendStreamPacket({ groupId: GROUP_A, senderUserId: 'u2', streamId: 's-1', phase: 'end', data: { type: 'stream.part', n: 3 } });

    const built = harness(server, createFakeIndexedDb(), { streaming: true });
    const delivered: DeliveryMessage[] = [];
    const events: StreamEvent[] = [];
    built.client.onDelivery((message) => { delivered.push(message); });
    built.client.subscribeStreamEvents((event) => { events.push(event); });
    await built.client.connect();

    const records = server.streams.get(`agv_a\u0000u2\u0000s-1`)!.records;
    server.pushDelivery('u1', records[0]);
    await waitFor(() => delivered.length === 1, 'first packet');
    server.pushDelivery('u1', records[1]);
    await waitFor(() => delivered.length === 2, 'second packet');
    server.pushDelivery('u1', records[2]);
    await waitFor(() => delivered.length === 3, 'ordered packets');

    expect(delivered.map((message) => message.stream?.seq)).toEqual(['1', '2', '3']);
    for (const message of delivered) {
      expect(message.deliveryClass).toBe('transient');
      expect(message.seq).toBeNull();
      expect(message.stream?.id).toBe('s-1');
      expect(message.data).toMatchObject({ type: 'stream.part' });
    }
    expect(events.filter((event) => event.type === 'lifecycle')).toEqual([
      { type: 'lifecycle', groupId: GROUP_A, senderUserId: 'u2', streamId: 's-1', status: 'closed' },
    ]);
    const packets = events.filter((event): event is Extract<StreamEvent, { type: 'packet' }> => event.type === 'packet');
    expect(packets.map((event) => event.packet.seq)).toEqual(['1', '2', '3']);
    expect(packets.every((event) => event.packet.replayed === false)).toBe(true);

    // Stream packets never advance the durable inbox/cursors.
    const cursors = await built.store.loadCursors(GROUP_A);
    expect(cursors.receivedSeq).toBe('0');
    expect(cursors.appliedSeq).toBe('0');
  });

  it('fills a gap through bounded stream_history replay and dedupes replays of the same seq', async () => {
    const server = streamingServer();
    server.registerStream({ groupId: GROUP_A, senderUserId: 'u2', streamId: 's-1' });
    server.appendStreamPacket({ groupId: GROUP_A, senderUserId: 'u2', streamId: 's-1', phase: 'start', data: { type: 'stream.part', n: 1 } });
    server.appendStreamPacket({ groupId: GROUP_A, senderUserId: 'u2', streamId: 's-1', seq: '2', data: { type: 'stream.part', n: 2 } });
    server.appendStreamPacket({ groupId: GROUP_A, senderUserId: 'u2', streamId: 's-1', seq: '3', phase: 'end', data: { type: 'stream.part', n: 3 } });

    const built = harness(server, createFakeIndexedDb(), { streaming: true });
    const delivered: DeliveryMessage[] = [];
    const events: StreamEvent[] = [];
    built.client.onDelivery((message) => { delivered.push(message); });
    built.client.subscribeStreamEvents((event) => { events.push(event); });
    await built.client.connect();

    const records = server.streams.get(`agv_a\u0000u2\u0000s-1`)!.records;
    const bySeq = new Map(records.map((record) => [String((record.stream as { seq: string }).seq), record]));
    server.pushDelivery('u1', bySeq.get('1')!);
    await waitFor(() => delivered.length === 1, 'live packet 1');
    server.pushDelivery('u1', bySeq.get('3')!);
    await waitFor(() => delivered.length === 3, 'gap replayed');

    expect(delivered.map((message) => message.stream?.seq)).toEqual(['1', '2', '3']);
    const replayed = events.filter((event): event is Extract<StreamEvent, { type: 'packet' }> => event.type === 'packet');
    expect(replayed.map((event) => event.packet.replayed)).toEqual([false, true, true]);
    const historyCalls = server.callFrames.filter((frame) => frame.operation === 'stream_history');
    expect(historyCalls.length).toBeGreaterThan(0);
    expect((historyCalls[0].request as { afterSeq: string }).afterSeq).toBe('1');

    // A duplicate replay of seq 3 is dropped by hash, never re-delivered.
    server.pushDelivery('u1', bySeq.get('3')!);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(delivered).toHaveLength(3);
  });

  it('reports truncation explicitly, jumps to minSeq-1, and never delivers lost rows silently', async () => {
    const server = streamingServer();
    server.registerStream({ groupId: GROUP_A, senderUserId: 'u2', streamId: 's-1' });
    for (let seq = 1; seq <= 5; seq += 1) {
      server.appendStreamPacket({
        groupId: GROUP_A, senderUserId: 'u2', streamId: 's-1',
        data: { type: 'stream.part', n: seq },
      });
    }

    const built = harness(server, createFakeIndexedDb(), { streaming: true });
    const delivered: DeliveryMessage[] = [];
    const events: StreamEvent[] = [];
    built.client.onDelivery((message) => { delivered.push(message); });
    built.client.subscribeStreamEvents((event) => { events.push(event); });
    await built.client.connect();

    server.pushDelivery('u1', server.streams.get(`agv_a\u0000u2\u0000s-1`)!.records[0]);
    await waitFor(() => delivered.length === 1, 'live packet 1');
    server.truncateFakeStream(GROUP_A, 'u2', 's-1', '3');
    const records = server.streams.get(`agv_a\u0000u2\u0000s-1`)!.records;
    server.pushDelivery('u1', records[records.length - 1]);

    await waitFor(() => events.some((event) => event.type === 'lifecycle' && event.status === 'truncated'), 'truncated lifecycle');
    await waitFor(() => delivered.length === 4, 'readable tail delivered');
    expect(delivered.map((message) => message.stream?.seq)).toEqual(['1', '3', '4', '5']);
    const truncated = events.filter((event) => event.type === 'lifecycle' && event.status === 'truncated');
    expect(truncated).toHaveLength(1);
  });

  it('reports not_found when the stream is gone and keeps the payload opaque', async () => {
    const server = streamingServer();
    server.registerStream({ groupId: GROUP_A, senderUserId: 'u2', streamId: 's-1' });
    server.appendStreamPacket({ groupId: GROUP_A, senderUserId: 'u2', streamId: 's-1', phase: 'start', data: { type: 'stream.part', n: 1 } });

    const built = harness(server, createFakeIndexedDb(), { streaming: true });
    const delivered: DeliveryMessage[] = [];
    const events: StreamEvent[] = [];
    built.client.onDelivery((message) => { delivered.push(message); });
    built.client.subscribeStreamEvents((event) => { events.push(event); });
    await built.client.connect();

    server.pushDelivery('u1', server.streams.get(`agv_a\u0000u2\u0000s-1`)!.records[0]);
    await waitFor(() => delivered.length === 1, 'live packet 1');
    server.expireFakeStream(GROUP_A, 'u2', 's-1');

    const orphan = server.makeStreamDelivery({
      groupId: GROUP_A, senderUserId: 'u2', streamId: 's-1', seq: '4', data: { type: 'stream.part', n: 4 },
    });
    server.pushDelivery('u1', orphan);
    await waitFor(() => events.some((event) => event.type === 'lifecycle' && event.status === 'not_found'), 'not_found lifecycle');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(delivered).toHaveLength(1);
  });

  it('reports MESSAGE_CONFLICT for a repeated seq with different content', async () => {
    const server = streamingServer();
    server.registerStream({ groupId: GROUP_A, senderUserId: 'u2', streamId: 's-1' });
    server.appendStreamPacket({ groupId: GROUP_A, senderUserId: 'u2', streamId: 's-1', phase: 'start', data: { type: 'stream.part', n: 1 } });

    const built = harness(server, createFakeIndexedDb(), { streaming: true });
    const delivered: DeliveryMessage[] = [];
    built.client.onDelivery((message) => { delivered.push(message); });
    await built.client.connect();

    const first = server.streams.get(`agv_a\u0000u2\u0000s-1`)!.records[0];
    server.pushDelivery('u1', first);
    await waitFor(() => delivered.length === 1, 'live packet 1');
    const conflict = server.makeStreamDelivery({
      groupId: GROUP_A, senderUserId: 'u2', streamId: 's-1', seq: '1',
      messageId: 'sm-conflict', data: { type: 'stream.part', n: 99 },
    });
    server.pushDelivery('u1', conflict);
    await waitFor(() => built.errors.some((error) => error.code === 'MESSAGE_CONFLICT'), 'conflict report');
    expect(delivered).toHaveLength(1);
  });

  it('treats a different message identity on a repeated seq as a conflict, not a duplicate', async () => {
    const server = streamingServer();
    server.registerStream({ groupId: GROUP_A, senderUserId: 'u2', streamId: 's-1' });
    server.appendStreamPacket({ groupId: GROUP_A, senderUserId: 'u2', streamId: 's-1', phase: 'start', messageId: 'sm-meta-1', data: { type: 'stream.part', n: 1 } });

    const built = harness(server, createFakeIndexedDb(), { streaming: true });
    const delivered: DeliveryMessage[] = [];
    built.client.onDelivery((message) => { delivered.push(message); });
    await built.client.connect();

    const first = server.streams.get(`agv_a\u0000u2\u0000s-1`)!.records[0];
    server.pushDelivery('u1', first);
    await waitFor(() => delivered.length === 1, 'live packet 1');

    // Same seq and same payload, different message identity: the dedupe hash
    // covers stream metadata plus message identity, so this is a conflict.
    const impostor = server.makeStreamDelivery({
      groupId: GROUP_A, senderUserId: 'u2', streamId: 's-1', seq: '1',
      messageId: 'sm-meta-2', data: { type: 'stream.part', n: 1 },
    });
    server.pushDelivery('u1', impostor);
    await waitFor(() => built.errors.some((error) => error.code === 'MESSAGE_CONFLICT'), 'metadata conflict report');
    expect(delivered).toHaveLength(1);
  });

  it('catches up on a same-client reconnect without a new push', async () => {
    const server = streamingServer();
    server.registerStream({ groupId: GROUP_A, senderUserId: 'u2', streamId: 's-1' });
    server.appendStreamPacket({ groupId: GROUP_A, senderUserId: 'u2', streamId: 's-1', phase: 'start', data: { type: 'stream.part', n: 1 } });
    server.appendStreamPacket({ groupId: GROUP_A, senderUserId: 'u2', streamId: 's-1', data: { type: 'stream.part', n: 2 } });

    const built = harness(server, createFakeIndexedDb(), { streaming: true });
    const delivered: DeliveryMessage[] = [];
    const events: StreamEvent[] = [];
    built.client.onDelivery((message) => { delivered.push(message); });
    built.client.subscribeStreamEvents((event) => { events.push(event); });
    await built.client.connect();

    const entry = server.streams.get(`agv_a\u0000u2\u0000s-1`)!;
    server.pushDelivery('u1', entry.records[0]);
    await waitFor(() => delivered.length === 1, 'live packet 1');
    server.pushDelivery('u1', entry.records[1]);
    await waitFor(() => delivered.length === 2, 'live packet 2');

    // The link drops; packet 3 lands on the server while the client is away
    // and is never pushed to the client.
    server.latestAgmsg.drop();
    server.appendStreamPacket({ groupId: GROUP_A, senderUserId: 'u2', streamId: 's-1', data: { type: 'stream.part', n: 3 } });

    await waitFor(() => delivered.length === 3, 'reconnect catch-up delivered packet 3');
    expect(delivered.map((message) => message.stream?.seq)).toEqual(['1', '2', '3']);
    const packets = events.filter((event): event is Extract<StreamEvent, { type: 'packet' }> => event.type === 'packet');
    expect(packets.map((event) => event.packet.replayed)).toEqual([false, false, true]);
    const historyCalls = server.callFrames.filter((frame) => frame.operation === 'stream_history');
    expect(historyCalls).toHaveLength(1);
    expect((historyCalls[0].request as { afterSeq: string }).afterSeq).toBe('2');
  });

  it('closes during an in-flight replay without emitting or reporting afterwards', async () => {
    const server = new FakeAgmsgServer({ groups: [group('a')], suppressStreamHistory: true });
    server.registerStream({ groupId: GROUP_A, senderUserId: 'u2', streamId: 's-1' });
    server.appendStreamPacket({ groupId: GROUP_A, senderUserId: 'u2', streamId: 's-1', phase: 'start', data: { type: 'stream.part', n: 1 } });

    const built = harness(server, createFakeIndexedDb(), { streaming: true });
    const delivered: DeliveryMessage[] = [];
    const events: StreamEvent[] = [];
    built.client.onDelivery((message) => { delivered.push(message); });
    built.client.subscribeStreamEvents((event) => { events.push(event); });
    await built.client.connect();

    server.pushDelivery('u1', server.streams.get(`agv_a\u0000u2\u0000s-1`)!.records[0]);
    await waitFor(() => delivered.length === 1, 'live packet 1');

    // seq 2 stays missing at the transport and the history reply never
    // arrives, so the gap replay is still in flight when the client closes.
    const gap = server.makeStreamDelivery({
      groupId: GROUP_A, senderUserId: 'u2', streamId: 's-1', seq: '3', data: { type: 'stream.part', n: 3 },
    });
    server.pushDelivery('u1', gap);
    await waitFor(() => server.callFrames.some((frame) => frame.operation === 'stream_history'), 'in-flight replay');

    const errorsBefore = built.errors.length;
    await built.client.close();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(delivered).toHaveLength(1);
    expect(events).toHaveLength(1);
    expect(built.errors.length).toBe(errorsBefore);
    expect(server.callFrames.filter((frame) => frame.operation === 'stream_history')).toHaveLength(1);
  });

  it('keeps out-of-order buffers within their count and byte budgets while pages still complete the stream', async () => {
    const server = streamingServer();
    const bigPad = 'x'.repeat(8 * 1024);
    server.registerStream({ groupId: GROUP_A, senderUserId: 'u2', streamId: 's-bytes' });
    for (let seq = 1; seq <= 150; seq += 1) {
      server.appendStreamPacket({ groupId: GROUP_A, senderUserId: 'u2', streamId: 's-bytes', data: { type: 'stream.part', n: seq, pad: bigPad } });
    }
    server.registerStream({ groupId: GROUP_A, senderUserId: 'u2', streamId: 's-count' });
    for (let seq = 1; seq <= 300; seq += 1) {
      server.appendStreamPacket({ groupId: GROUP_A, senderUserId: 'u2', streamId: 's-count', data: { type: 'stream.part', n: seq } });
    }

    const built = harness(server, createFakeIndexedDb(), { streaming: true });
    const delivered: DeliveryMessage[] = [];
    built.client.onDelivery((message) => { delivered.push(message); });
    await built.client.connect();

    const pushDescending = (streamId: string, count: number) => {
      const records = server.streams.get(`agv_a\u0000u2\u0000${streamId}`)!.records;
      for (let index = count; index >= 1; index -= 1) server.pushDelivery('u1', records[index - 1]);
    };

    // Arrive from the far end first: early packets land out of order and must
    // wait in the bounded buffer (or be dropped by its budget) until the
    // history pages close the gap — nothing may be lost or delivered twice.
    pushDescending('s-bytes', 150);
    await waitFor(() => delivered.filter((message) => message.stream?.id === 's-bytes').length === 150, 'byte-budget stream completed', 8000);
    pushDescending('s-count', 300);
    await waitFor(() => delivered.filter((message) => message.stream?.id === 's-count').length === 300, 'count-budget stream completed', 8000);

    const seqsOf = (streamId: string) => delivered
      .filter((message) => message.stream?.id === streamId)
      .map((message) => message.stream?.seq);
    expect(seqsOf('s-bytes')).toEqual(Array.from({ length: 150 }, (_, index) => String(index + 1)));
    expect(seqsOf('s-count')).toEqual(Array.from({ length: 300 }, (_, index) => String(index + 1)));
    expect(built.errors.some((error) => error.code === 'MESSAGE_CONFLICT')).toBe(false);
    expect(built.errors.some((error) => error.message.includes('stream replay'))).toBe(false);
  });

  it('bounds the number of tracked streams and keeps plain delivery intact', async () => {
    const server = streamingServer();
    const total = 70;
    for (let index = 1; index <= total; index += 1) {
      const streamId = `s-${index}`;
      server.registerStream({ groupId: GROUP_A, senderUserId: 'u2', streamId });
      server.appendStreamPacket({ groupId: GROUP_A, senderUserId: 'u2', streamId, phase: 'start', data: { type: 'stream.part', n: index } });
    }

    const built = harness(server, createFakeIndexedDb(), { streaming: true });
    const delivered: DeliveryMessage[] = [];
    built.client.onDelivery((message) => { delivered.push(message); });
    await built.client.connect();

    for (let index = 1; index <= total; index += 1) {
      server.pushDelivery('u1', server.streams.get(`agv_a\u0000u2\u0000s-${index}`)!.records[0]);
    }
    await waitFor(() => delivered.length === total, 'every stream delivered');
    expect(delivered.every((message) => message.stream?.seq === '1')).toBe(true);
    // Contiguous single-packet streams never open a gap, so cursor eviction
    // must not have produced spurious history calls.
    expect(server.callFrames.filter((frame) => frame.operation === 'stream_history')).toHaveLength(0);
  });
});

describe('stream read-only queries', () => {
  it.each(['state', 'list', 'history'] as const)('经 %s 查询观察到 closed 后补齐缺包，不改变 durable 游标', async (queryKind) => {
    const server = streamingServer();
    server.registerStream({ groupId: GROUP_A, senderUserId: 'u2', streamId: 's-query' });
    for (const phase of ['start', 'delta', 'end'] as const) {
      server.appendStreamPacket({ groupId: GROUP_A, senderUserId: 'u2', streamId: 's-query', phase, data: { type: 'stream.part', phase } });
    }
    const built = harness(server, createFakeIndexedDb(), { streaming: true });
    const events: string[] = [];
    built.client.onDelivery(() => undefined);
    built.client.subscribeStreamEvents(event => events.push(event.type === 'packet' ? event.packet.seq : event.status));
    await built.client.connect();
    server.pushDelivery('u1', server.streams.get(`${GROUP_A}\u0000u2\u0000s-query`)!.records[0]);
    await waitFor(() => events.length === 1, '首包');
    const query = { groupId: GROUP_A, senderUserId: 'u2', streamId: 's-query' };
    if (queryKind === 'state') await built.client.streamState(query);
    else if (queryKind === 'list') await built.client.streamList({ groupId: GROUP_A });
    else await built.client.streamHistory({ ...query, afterSeq: '0', maxRecords: 1 });
    await waitFor(() => events.includes('closed'), '补齐后结束');
    expect(events).toEqual(['1', '2', '3', 'closed']);
    expect(server.callFrames.some(frame => frame.operation === 'stream_history')).toBe(true);
    expect(await built.store.loadCursors(GROUP_A)).toMatchObject({ receivedSeq: '0', appliedSeq: '0' });
    expect(built.errors).toEqual([]);
  });

  it('projects stream_list / stream_state / stream_history and surfaces lifecycle states', async () => {
    const server = streamingServer();
    server.registerStream({ groupId: GROUP_A, senderUserId: 'u2', streamId: 's-1' });
    server.appendStreamPacket({ groupId: GROUP_A, senderUserId: 'u2', streamId: 's-1', phase: 'start', data: { type: 'stream.part', n: 1 } });
    server.appendStreamPacket({ groupId: GROUP_A, senderUserId: 'u2', streamId: 's-1', data: { type: 'stream.part', n: 2 } });

    const built = harness(server, createFakeIndexedDb(), { streaming: true });
    built.client.onDelivery(() => undefined);
    const events: StreamEvent[] = [];
    built.client.subscribeStreamEvents((event) => { events.push(event); });
    await built.client.connect();

    const list = await built.client.streamList({ groupId: GROUP_A });
    expect(list.streams).toHaveLength(1);
    expect(list.streams[0]).toMatchObject({
      groupId: GROUP_A, senderUserId: 'u2', streamId: 's-1', status: 'active', minSeq: '1', maxSeq: '2',
    });

    const state = await built.client.streamState({ groupId: GROUP_A, senderUserId: 'u2', streamId: 's-1' });
    expect(state.status).toBe('active');

    const page = await built.client.streamHistory({
      groupId: GROUP_A, senderUserId: 'u2', streamId: 's-1', afterSeq: '0', maxRecords: 10,
    });
    expect(page.records.map((record: StreamDeliveryPacket) => record.seq)).toEqual(['1', '2']);
    expect(page.records.every((record) => record.replayed)).toBe(true);
    expect(page.more).toBe(false);

    // A missing stream answers not_found explicitly and emits the lifecycle event.
    const missing = await built.client.streamState({ groupId: GROUP_A, senderUserId: 'u2', streamId: 's-gone' });
    expect(missing.status).toBe('not_found');
    await waitFor(() => events.some((event) => event.type === 'lifecycle' && event.status === 'not_found'), 'not_found from query');
  });
});
