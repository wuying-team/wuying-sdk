/**
 * AgMessageClient behaviour tests: offline, in-process, driven by the fake
 * agmsg/v1 service. Every assertion is a wire-visible fact or a documented
 * state rule, not an internal implementation detail.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgMessageClient } from './client';
import { AgMessageError } from './errors';
import type { DeliveryMessage } from './types';
import { FakeAgmsgServer } from './testing/fake-agmsg-server';
import { createFakeIndexedDb } from './testing/fake-indexeddb';
import { GROUP_A, GROUP_B, group, makeHarness, waitFor, type Harness } from './testing/test-harness';

const clients: Harness['client'][] = [];

function harness(server: FakeAgmsgServer, fake = createFakeIndexedDb(), options = {}): Harness {
  const built = makeHarness(server, fake, options);
  clients.push(built.client);
  return built;
}

afterEach(async () => {
  try {
    for (const client of clients.splice(0)) await client.close();
  } finally {
    vi.useRealTimers();
  }
});

describe('AgMessageClient construction and connect', () => {
  it('performs no network or credential work on construction', () => {
    const server = new FakeAgmsgServer();
    const built = harness(server);
    expect(server.connections).toHaveLength(0);
    expect(built.client.clientInstanceId).toBe('');
    expect(built.client.linkState('group_message')).toBe('connecting');
  });

  it('reaches group ready and an independently ready control relay', async () => {
    const server = new FakeAgmsgServer({ groups: [group('a')] });
    const built = harness(server);
    await built.client.connect();
    expect(built.client.linkState('group_message')).toBe('ready');
    await waitFor(() => built.client.linkState('control_relay') === 'ready', 'control ready');
    const visible = await built.client.listGroups();
    expect(visible.map((entry) => entry.groupId)).toEqual([GROUP_A]);
    expect(built.statuses).toEqual(expect.arrayContaining([
      { link: 'group_message', state: 'syncing' },
      { link: 'group_message', state: 'ready' },
      { link: 'control_relay', state: 'ready' },
    ]));
  });

  it('uses one stable client instance id across restarts and tabs', async () => {
    const server = new FakeAgmsgServer();
    const fake = createFakeIndexedDb();
    const first = harness(server, fake);
    await first.client.connect();
    const id = first.client.clientInstanceId;
    expect(id).not.toBe('');
    await first.client.close();

    const second = harness(server, fake);
    await second.client.connect();
    expect(second.client.clientInstanceId).toBe(id);

    // Concurrent "tabs" over the same IndexedDB converge on the same id.
    const tabA = harness(server, fake);
    const tabB = harness(server, fake);
    await Promise.all([tabA.client.connect(), tabB.client.connect()]);
    expect(tabA.client.clientInstanceId).toBe(id);
    expect(tabB.client.clientInstanceId).toBe(id);

    const hellos = server.framesOfType<{ clientInstanceId: string }>('hello');
    expect(hellos.length).toBeGreaterThanOrEqual(4);
    for (const hello of hellos) expect(hello.clientInstanceId).toBe(id);
  });

  it('does not reuse one live Client after the verified user changes', async () => {
    const server = new FakeAgmsgServer();
    const fake = createFakeIndexedDb();
    let token = 'token-for-u1';
    const client = new AgMessageClient({
      gateway: 'wss://gateway.test',
      credentials: async () => ({ token }),
      advanced: {
        webSocketFactory: server.factory,
        indexedDBFactory: fake.factory,
        random: () => 0,
        timing: { reconnectInitialBackoffMs: 5, reconnectMaxBackoffMs: 10, helloWaitMs: 200 },
      },
    });
    clients.push(client);
    const errors: AgMessageError[] = [];
    client.onError((error) => errors.push(error));
    await client.connect();
    const instanceId = client.clientInstanceId;
    token = 'token-for-u2';
    server.latestAgmsg.drop();
    await waitFor(() => errors.some((error) => error.code === 'UNAUTHORIZED'), 'identity-change rejection');
    expect(client.userId).toBe('u1');
    expect(client.clientInstanceId).toBe(instanceId);
    expect(client.linkState('group_message')).not.toBe('ready');
  });

  it('isolates A→B→A local state without asking the caller for a user id', async () => {
    const server = new FakeAgmsgServer({ groups: [group('a')] });
    const fake = createFakeIndexedDb();
    const firstA = harness(server, fake, { userId: 'u1' });
    firstA.client.onDelivery(() => undefined);
    await firstA.client.connect();
    const installationId = firstA.client.clientInstanceId;
    server.pushDelivery('u1', server.makeDurableDelivery({
      groupId: GROUP_A, seq: '1', senderUserId: 'u2', data: { type: 'a-only' },
    }));
    await waitFor(async () => (await firstA.store.loadCursors(GROUP_A)).receivedSeq === '1', 'A inbox persisted');
    await firstA.client.close();

    server.groups = [group('b')];
    const b = harness(server, fake, { userId: 'u2' });
    await b.client.connect();
    expect(b.client.clientInstanceId).toBe(installationId);
    expect((await b.client.listGroups()).map((entry) => entry.groupId)).toEqual([GROUP_B]);
    expect((await b.store.loadCursors(GROUP_A)).receivedSeq).toBe('0');
    expect(await b.store.loadDurable(GROUP_A, '0', 10)).toEqual([]);
    await b.client.close();

    server.groups = [group('a')];
    const resumedA = harness(server, fake, { userId: 'u1' });
    await resumedA.client.connect();
    expect(resumedA.client.clientInstanceId).toBe(installationId);
    expect((await resumedA.client.listGroups()).map((entry) => entry.groupId)).toEqual([GROUP_A]);
    expect((await resumedA.store.loadCursors(GROUP_A)).receivedSeq).toBe('1');
  });

  it('rejects connect without dialing when the identity store is unavailable', async () => {
    const server = new FakeAgmsgServer();
    const brokenFactory = { open: () => { throw new Error('indexedDB disabled'); } };
    const client = new AgMessageClient({
      gateway: 'wss://gateway.test',
      credentials: async () => ({ token: 'token-for-u1' }),
      advanced: { webSocketFactory: server.factory, indexedDBFactory: brokenFactory },
    });
    clients.push(client);
    const errors: AgMessageError[] = [];
    client.onError((error) => errors.push(error));
    await expect(client.connect()).rejects.toMatchObject({ code: 'INTERNAL', storage: true });
    expect(server.connections).toHaveLength(0);
  });
});

describe('AgMessageClient publish', () => {
  it('notifies the provisional inbox observer before durable application and suppresses duplicate delivery', async () => {
    const server = new FakeAgmsgServer({ groups: [group('a')] });
    const built = harness(server);
    await built.client.connect();
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    built.client.onDelivery(async () => { await held; });
    const received: DeliveryMessage[] = [];
    built.client.onReceived(message => { received.push(message); });
    const frame = server.makeDurableDelivery({groupId: GROUP_A, seq: '1', senderUserId: 'u2', data: {type: 'public_text'}});
    server.pushDelivery('u1', frame);
    await waitFor(() => received.length === 1, 'inbox observer notified');
    expect((await built.store.loadCursors(GROUP_A)).appliedSeq).toBe('0');
    server.pushDelivery('u1', frame);
    await waitFor(async () => (await built.store.loadCursors(GROUP_A)).receivedSeq === '1', 'inbox durable');
    expect(received).toMatchObject([{seq:'1',verifiedConversationId:'conv-a'}]);
    release();
    await waitFor(async () => (await built.store.loadCursors(GROUP_A)).appliedSeq === '1', 'handler completes');
  });
  it('starts a newly joined member at its server-frozen seq boundary', async () => {
    const server = new FakeAgmsgServer({ groups: [group('a', { joinedAfterSeq: '5', persistedSeq: '5' })] });
    server.appendHistory(GROUP_A, {
      seq: '6', messageId: 'sm-after-join', clientMessageId: 'c-after-join',
      senderUserId: 'u2', data: { type: 'after_join' },
    });
    const built = harness(server);
    const seen: string[] = [];
    built.client.onDelivery((message) => { seen.push(message.seq ?? ''); });
    await built.client.connect();
    await waitFor(async () => (await built.store.loadCursors(GROUP_A)).appliedSeq === '6', 'joined member applies seq 6');
    expect(seen).toEqual(['6']);
    expect((await built.store.loadGroupState(GROUP_A))?.joinedAfterSeq).toBe('5');
  });

  it('returns Kafka acceptance without a seq and treats later own history as local origin', async () => {
    const server = new FakeAgmsgServer({ groups: [group('a')], durableAcceptedOnly: true });
    const built = harness(server);
    await built.client.connect();
    const seen: string[] = [];
    built.client.onDelivery((message) => { if (message.seq) seen.push(message.seq); });
    const data = { type: 'accepted_test' };
    const first = await built.client.publish({ groupId: GROUP_A, clientMessageId: 'cm-kafka-accepted', data });
    expect(first).toMatchObject({ state: 'accepted', persisted: false, seq: null });
    const second = await built.client.publish({ groupId: GROUP_A, clientMessageId: 'cm-kafka-accepted', data });
    expect(second).toMatchObject({ state: 'accepted', persisted: false, seq: null });
    expect(server.publishes).toHaveLength(1);

    server.appendHistory(GROUP_A, {
      seq: '1', messageId: first.serverMessageId, clientMessageId: first.clientMessageId,
      senderUserId: 'u1', data,
    });
    server.pushDelivery('u1', server.makeDurableDelivery({
      groupId: GROUP_A, seq: '2', senderUserId: 'u2', data: { type: 'remote' },
    }));
    await waitFor(async () => (await built.store.loadCursors(GROUP_A)).appliedSeq === '2', 'accepted own backfill applied');
    expect(seen).toEqual(['2']);
    const records = await built.store.loadDurable(GROUP_A, '0', 2);
    expect(records[0]).toMatchObject({ seq: '1', localOrigin: true, clientMessageId: first.clientMessageId });
    expect((await built.store.loadGroupState(GROUP_A))?.persistedSeq).toBe('0');
  });

  it('persists a durable publish, merges it locally and does not invoke the handler', async () => {
    const server = new FakeAgmsgServer({ groups: [group('a')] });
    const built = harness(server);
    await built.client.connect();
    let handlerCalls = 0;
    built.client.onDelivery(() => { handlerCalls += 1; });

    const receipt = await built.client.publish({
      groupId: GROUP_A,
      data: { type: 'entity_upsert', value: 1 },
    });
    expect(receipt).toMatchObject({
      groupId: GROUP_A,
      deliveryClass: 'durable',
      persisted: true,
      state: 'persisted',
      seq: '1',
    });
    await waitFor(async () => (await built.store.loadCursors(GROUP_A)).appliedSeq === '1', 'local merge applied');
    expect(handlerCalls).toBe(0);
    const records = await built.store.loadDurable(GROUP_A, '0', 10);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ seq: '1', localOrigin: true, clientMessageId: receipt.clientMessageId });
    const envelope = await built.store.loadOutbound(receipt.clientMessageId);
    expect(envelope?.state).toBe('persisted');
    const published = server.publishes[0];
    expect(published?.deliveryClass).toBe('durable');
    expect(published?.groupId).toBe(GROUP_A);
  });

  it('keeps a transient publish out of the durable inbox', async () => {
    const server = new FakeAgmsgServer({ groups: [group('a')] });
    const built = harness(server);
    await built.client.connect();
    const receipt = await built.client.publish({
      groupId: GROUP_A,
      data: { type: 'typing' },
      deliveryClass: 'transient',
    });
    expect(receipt).toMatchObject({ deliveryClass: 'transient', seq: null, persisted: false, state: 'accepted' });
    expect(await built.client.getPublishState(receipt.clientMessageId)).toBe('accepted');
    expect(await built.store.loadDurable(GROUP_A, '0', 10)).toEqual([]);
    expect((await built.store.loadCursors(GROUP_A)).receivedSeq).toBe('0');
  });

  it('surfaces OVERLOADED as a definite rejection, never unknown', async () => {
    const server = new FakeAgmsgServer({ groups: [group('a')], publishErrorCode: 'OVERLOADED' });
    const built = harness(server);
    await built.client.connect();
    const clientMessageId = 'cm-overloaded-1';
    let failure: AgMessageError | null = null;
    try {
      await built.client.publish({ groupId: GROUP_A, clientMessageId, data: { type: 'typing' }, deliveryClass: 'transient' });
    } catch (error) {
      failure = error as AgMessageError;
    }
    expect(failure?.code).toBe('OVERLOADED');
    expect(failure?.code).not.toBe('PERSISTENCE_UNKNOWN');
    expect(failure?.retry ?? null).toBeNull();
  });

  it('never turns a lost publish_result into a definite failure', async () => {
    const server = new FakeAgmsgServer({ groups: [group('a')], suppressPublishResult: true });
    const built = harness(server);
    await built.client.connect();
    const clientMessageId = 'cm-unknown-1';
    let failure: AgMessageError | null = null;
    try {
      await built.client.publish({ groupId: GROUP_A, clientMessageId, data: { type: 'entity_upsert' } });
    } catch (error) {
      failure = error as AgMessageError;
    }
    expect(failure?.code).toBe('PERSISTENCE_UNKNOWN');
    expect(failure?.retryable).toBe(true);
    expect(failure?.retry?.clientMessageId).toBe(clientMessageId);
    expect(failure?.retry?.dataHash).toMatch(/^sha256:/);
    const envelope = await built.store.loadOutbound(clientMessageId);
    expect(envelope?.state).toBe('unknown');

    // The entry did persist it: the state query recovers without a new id.
    expect(await built.client.getPublishState(clientMessageId)).toBe('persisted');
    await waitFor(async () => (await built.store.loadCursors(GROUP_A)).appliedSeq === '1', 'recovered merge');
    expect(await built.client.getPublishState(clientMessageId)).toBe('persisted');
  });

  it('conflicts when a clientMessageId is reused with different content', async () => {
    const server = new FakeAgmsgServer({ groups: [group('a')] });
    const built = harness(server);
    await built.client.connect();
    await built.client.publish({ groupId: GROUP_A, clientMessageId: 'cm-1', data: { type: 'a' } });
    await expect(built.client.publish({
      groupId: GROUP_A,
      clientMessageId: 'cm-1',
      data: { type: 'different' },
    })).rejects.toMatchObject({ code: 'MESSAGE_CONFLICT' });
    await expect(built.client.publish({
      groupId: GROUP_A,
      data: null as never,
    })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
  });
});

describe('AgMessageClient inbound deliveries', () => {
  it('requests history in batches of twenty under the encoded-byte server budget', async () => {
    const server = new FakeAgmsgServer({ groups: [group('a')] });
    const built = harness(server);
    await built.client.connect();
    await built.client.getHistory({ groupId: GROUP_A, limit: 20 });
    const pages = server.framesOfType<{ maxRecords?: number }>('history_get');
    expect(pages.length).toBeGreaterThan(0);
    expect(pages.every(page => page.maxRecords === 20)).toBe(true);
  });
  it('waits for the returned cursor instead of guessing speculative offsets', async () => {
    const server = new FakeAgmsgServer({ groups: [group('a', { persistedSeq: '20' })], suppressHistoryPage: true });
    const built = harness(server);
    const connecting = built.client.connect().catch(() => {});
    await waitFor(() => server.framesOfType('history_get').length >= 1, 'history batch request');
    const pages = server.framesOfType<{ afterSeq: string; maxRecords: number }>('history_get');
    expect(pages.map(page => page.afterSeq)).toEqual(['0']);
    expect(pages.every(page => page.maxRecords === 20)).toBe(true);
    await built.client.close();
    await connecting;
  });
  it('applies durable records in seq order and tolerates a gap until backfill', async () => {
    const server = new FakeAgmsgServer({ groups: [group('a')] });
    const built = harness(server);
    await built.client.connect();
    const seen: DeliveryMessage[] = [];
    built.client.onDelivery((message) => { seen.push(message); });

    server.pushDelivery('u1', server.makeDurableDelivery({
      groupId: GROUP_A, seq: '2', senderUserId: 'u2', data: { type: 'entity_upsert', n: 2 },
    }));
    await waitFor(async () => (await built.store.loadCursors(GROUP_A)).receivedSeq === '0', 'gap frozen');
    expect(seen).toHaveLength(0);

    server.pushDelivery('u1', server.makeDurableDelivery({
      groupId: GROUP_A, seq: '1', senderUserId: 'u2', data: { type: 'entity_upsert', n: 1 },
    }));
    await waitFor(async () => (await built.store.loadCursors(GROUP_A)).appliedSeq === '2', 'chain applied');
    expect(seen.filter((message) => message.deliveryClass === 'durable').map((message) => message.seq))
      .toEqual(['1', '2']);
  });

  it('applies already-received durable records when a handler is registered later', async () => {
    const server = new FakeAgmsgServer({ groups: [group('a')] });
    const built = harness(server);
    await built.client.connect();
    server.pushDelivery('u1', server.makeDurableDelivery({
      groupId: GROUP_A, seq: '1', senderUserId: 'u2', data: { type: 'entity_upsert' },
    }));
    await waitFor(async () => (await built.store.loadCursors(GROUP_A)).receivedSeq === '1', 'inbox written');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect((await built.store.loadCursors(GROUP_A)).appliedSeq).toBe('0');

    const seen: string[] = [];
    built.client.onDelivery((message) => { if (message.seq) seen.push(message.seq); });
    await waitFor(async () => (await built.store.loadCursors(GROUP_A)).appliedSeq === '1', 'late handler applies');
    expect(seen).toEqual(['1']);
  });

  it('delivers transient frames per-group in FIFO order without touching the inbox', async () => {
    const server = new FakeAgmsgServer({ groups: [group('a')] });
    const built = harness(server);
    await built.client.connect();
    const order: string[] = [];
    built.client.onDelivery(async (message) => {
      if (message.deliveryClass === 'transient') order.push(message.messageId);
    });

    for (const id of ['t-1', 't-2', 't-3']) {
      server.pushDelivery('u1', server.makeTransientDelivery({
        groupId: GROUP_A, messageId: id, senderUserId: 'u2', data: { type: 'typing' },
      }));
    }
    await waitFor(() => order.length === 3, 'three transient deliveries');
    expect(order).toEqual(['t-1', 't-2', 't-3']);
    expect(await built.store.loadDurable(GROUP_A, '0', 10)).toEqual([]);
    expect((await built.store.loadCursors(GROUP_A)).receivedSeq).toBe('0');
  });

  it('blocks only the failing group\'s appliedSeq and retries the same seq', async () => {
    const server = new FakeAgmsgServer({ groups: [group('a'), group('b')] });
    const built = harness(server);
    await built.client.connect();
    let failing = true;
    let attempts = 0;
    const applied: string[] = [];
    built.client.onDelivery(async (message) => {
      if (message.groupId === GROUP_A && failing) {
        attempts += 1;
        throw new Error('handler exploded');
      }
      applied.push(`${message.groupId}:${message.seq}`);
    });

    server.pushDelivery('u1', server.makeDurableDelivery({
      groupId: GROUP_A, seq: '1', senderUserId: 'u2', data: { type: 'entity_upsert' },
    }));
    server.pushDelivery('u1', server.makeDurableDelivery({
      groupId: GROUP_B, seq: '1', senderUserId: 'u2', data: { type: 'entity_upsert' },
    }));

    await waitFor(async () => (await built.store.loadCursors(GROUP_B)).appliedSeq === '1', 'other group applies');
    expect((await built.store.loadCursors(GROUP_A)).receivedSeq).toBe('1');
    expect((await built.store.loadCursors(GROUP_A)).appliedSeq).toBe('0');
    await waitFor(() => attempts >= 2, 'handler retried');
    expect(applied).toEqual([`${GROUP_B}:1`]);

    failing = false;
    await waitFor(async () => (await built.store.loadCursors(GROUP_A)).appliedSeq === '1', 'blocked group recovers');
    expect(applied.sort()).toEqual([`${GROUP_A}:1`, `${GROUP_B}:1`]);
  });

  it('freezes a group on storage quota failure and recovers after reconciliation', async () => {
    // 只控制周期对账；消息投递、IndexedDB 事务与 waitFor 仍使用真实计时。
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const reconcileIntervalMs = 120;
    let quotaGroup: string | null = GROUP_A;
    const fake = createFakeIndexedDb({
      failPuts: (storeName, value) => {
        const row = value as { groupId?: string };
        if (storeName === 'inbox' && row.groupId === quotaGroup) {
          const error = new Error('quota exceeded');
          error.name = 'QuotaExceededError';
          return error;
        }
        return null;
      },
    });
    const server = new FakeAgmsgServer({ groups: [group('a'), group('b')] });
    const built = harness(server, fake, { timing: { reconcileIntervalMs } });
    built.client.onDelivery(() => undefined);
    await built.client.connect();

    server.pushDelivery('u1', server.makeDurableDelivery({
      groupId: GROUP_A, seq: '1', senderUserId: 'u2', data: { type: 'entity_upsert' },
    }));
    server.pushDelivery('u1', server.makeDurableDelivery({
      groupId: GROUP_B, seq: '1', senderUserId: 'u2', data: { type: 'entity_upsert' },
    }));

    await waitFor(() => built.client.linkState('group_message') === 'degraded', 'storage blocked degrades the link');
    expect((await built.store.loadCursors(GROUP_A)).receivedSeq).toBe('0');
    await waitFor(async () => (await built.store.loadCursors(GROUP_B)).appliedSeq === '1', 'other group unaffected');
    const blocked = await built.client.listGroups();
    expect(blocked.find((entry) => entry.groupId === GROUP_A)?.localState).toBe('store_blocked');
    expect(blocked.find((entry) => entry.groupId === GROUP_B)?.localState).toBe('ok');
    expect(built.errors.some((error) => error.storage)).toBe(true);

    quotaGroup = null;
    // 冻结断言完成后才触发真正的周期恢复回调，避免 CI 负载改变两个阶段的先后关系。
    await vi.advanceTimersByTimeAsync(reconcileIntervalMs);
    await waitFor(async () => {
      const groups = await built.client.listGroups();
      return groups.find((entry) => entry.groupId === GROUP_A)?.localState === 'ok';
    }, 'storage unblocked', 5000);
    await waitFor(() => built.client.linkState('group_message') === 'ready', 'link ready again', 5000);
  });

  it('rejects deliveries for a closed tombstone generation', async () => {
    const server = new FakeAgmsgServer({ groups: [group('a')] });
    const built = harness(server);
    await built.client.connect();
    await built.client.listGroups();
    let calls = 0;
    built.client.onDelivery(() => { calls += 1; });

    // The group disappears from the visible list; the periodic reconcile
    // atomically clears it and leaves a closed tombstone.
    server.groups = [];
    await waitFor(async () => (await built.store.loadGroupState(GROUP_A))?.status === 'closed', 'tombstone written');
    server.pushDelivery('u1', server.makeDurableDelivery({
      groupId: GROUP_A, seq: '1', senderUserId: 'u2', data: { type: 'entity_upsert' },
    }));
    await waitFor(() => built.errors.some((error) => error.code === 'VIRTUAL_GROUP_CLOSED'), 'old generation rejected');
    expect(calls).toBe(0);
    expect((await built.store.loadCursors(GROUP_A)).receivedSeq).toBe('0');
  });
});
