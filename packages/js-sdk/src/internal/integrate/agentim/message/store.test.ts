/**
 * IndexedDB store tests: atomic identity get-or-create (including the
 * multi-tab race and store-unavailable path), inbox + receivedSeq atomicity,
 * appliedSeq gating and atomic group cleanup.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { AgMessageError } from './errors';
import { AG_MESSAGE_DB_NAME, IndexedDbAgMessageStore, type DurableRecord, type IndexedDbDatabaseLike, type IndexedDbFactoryLike, type OutboundEnvelope } from './store';
import { createFakeIndexedDb, type FakeIndexedDb } from './testing/fake-indexeddb';

const GROUP_A = 'agv_a';
const GROUP_B = 'agv_b';

function durable(seq: string, hash = `sha256:h${seq}`, groupId = GROUP_A): DurableRecord {
  return {
    groupId,
    seq,
    messageId: `m-${seq}`,
    clientMessageId: `c-${seq}`,
    senderUserId: 'u-1',
    data: { type: 'entity_upsert', seq },
    dataHash: hash,
    receivedAtMs: 1,
    localOrigin: false,
  };
}

function envelope(clientMessageId: string, groupId = GROUP_A): OutboundEnvelope {
  return {
    clientMessageId,
    groupId,
    conversationId: 'conv-a',
    deliveryClass: 'durable',
    data: { type: 'entity_upsert' },
    dataHash: 'sha256:x',
    createdAtMs: 1,
    serverMessageId: 'sm-1',
    seq: '1',
    persisted: true,
    accepted: true,
    state: 'persisted',
  };
}

describe('IndexedDbAgMessageStore identity', () => {
  let fake: FakeIndexedDb;
  beforeEach(() => { fake = createFakeIndexedDb(); });

  it('get-or-creates one stable id across restarts and store instances', async () => {
    const first = new IndexedDbAgMessageStore(fake.factory);
    const id = await first.getOrCreateClientInstanceId();
    expect(id.length).toBeGreaterThan(0);
    expect(await first.getOrCreateClientInstanceId()).toBe(id);

    const restarted = new IndexedDbAgMessageStore(fake.factory);
    expect(await restarted.getOrCreateClientInstanceId()).toBe(id);
  });

  it('converges under a concurrent multi-tab race', async () => {
    const tabs = Array.from({ length: 5 }, () => new IndexedDbAgMessageStore(fake.factory));
    const ids = await Promise.all(tabs.map((tab) => tab.getOrCreateClientInstanceId()));
    expect(new Set(ids).size).toBe(1);
  });

  it('keeps A and B durable state separate while sharing one stable installation id', async () => {
    const a = new IndexedDbAgMessageStore(fake.factory);
    const installationId = await a.getOrCreateClientInstanceId();
    await expect(a.loadVisibleGroups()).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    a.bindAuthenticatedUser('human-a');
    await a.appendDurable(durable('1'));
    await a.saveOutbound(envelope('pending-a'));
    await a.saveVisibleGroups([{
      groupId: GROUP_A, conversationId: 'conv-a', conversationIdIm: 'agc_a', status: 'ready',
      memberRevision: 1, membershipGeneration: 0, joinedAfterSeq: '0', persistedSeq: '1',
      groupName: 'A', faceURL: '',
    }]);

    const b = new IndexedDbAgMessageStore(fake.factory);
    expect(await b.getOrCreateClientInstanceId()).toBe(installationId);
    b.bindAuthenticatedUser('human-b');
    expect(await b.loadVisibleGroups()).toEqual([]);
    expect((await b.loadCursors(GROUP_A)).receivedSeq).toBe('0');
    expect(await b.loadOutbound('pending-a')).toBeNull();
    await b.appendDurable(durable('1', 'sha256:b', GROUP_B));

    const resumedA = new IndexedDbAgMessageStore(fake.factory);
    resumedA.bindAuthenticatedUser('human-a');
    expect((await resumedA.loadCursors(GROUP_A)).receivedSeq).toBe('1');
    expect((await resumedA.loadCursors(GROUP_B)).receivedSeq).toBe('0');
    expect(await resumedA.loadOutbound('pending-a')).not.toBeNull();
    expect((await resumedA.loadVisibleGroups()).map((group) => group.groupId)).toEqual([GROUP_A]);
    expect(() => a.bindAuthenticatedUser('human-b')).toThrowError(/identity changed/);
  });

  it('does not mix the same user across two IM gateway environments', async () => {
    const pre = new IndexedDbAgMessageStore(fake.factory, 'shared', 'wss://pre.example/agmsg/v1/ws');
    pre.bindAuthenticatedUser('human-a');
    await pre.appendDurable(durable('1'));
    const prod = new IndexedDbAgMessageStore(fake.factory, 'shared', 'wss://prod.example/agmsg/v1/ws');
    prod.bindAuthenticatedUser('human-a');
    expect((await prod.loadCursors(GROUP_A)).receivedSeq).toBe('0');
    const reopenedPre = new IndexedDbAgMessageStore(fake.factory, 'shared', 'wss://pre.example/agmsg/v1/ws');
    reopenedPre.bindAuthenticatedUser('human-a');
    expect((await reopenedPre.loadCursors(GROUP_A)).receivedSeq).toBe('1');
  });

  it('leaves pre-release unscoped cache intact but never loads it as verified user data', async () => {
    const install = new IndexedDbAgMessageStore(fake.factory);
    const installationId = await install.getOrCreateClientInstanceId();
    const legacyDb = await new Promise<IndexedDbDatabaseLike>((resolve, reject) => {
      const request = fake.factory.open(AG_MESSAGE_DB_NAME);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = legacyDb.transaction(['visible'], 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
      tx.objectStore('visible').put({
        groupId: GROUP_A, conversationId: 'old', conversationIdIm: 'agc_a', status: 'ready',
        memberRevision: 1, membershipGeneration: 0, joinedAfterSeq: '0', persistedSeq: '1',
        groupName: 'unscoped', faceURL: '',
      });
    });
    const current = new IndexedDbAgMessageStore(fake.factory);
    expect(await current.getOrCreateClientInstanceId()).toBe(installationId);
    current.bindAuthenticatedUser('human-a');
    expect(await current.loadVisibleGroups()).toEqual([]);
    await current.close();
    await expect(current.loadVisibleGroups()).rejects.toThrowError(/closed/);
    const oldTx = legacyDb.transaction(['visible'], 'readonly');
    const oldRows = await new Promise<unknown[]>((resolve, reject) => {
      const request = oldTx.objectStore('visible').getAll();
      request.onsuccess = () => resolve(request.result as unknown[]);
      request.onerror = () => reject(request.error);
    });
    expect(oldRows).toHaveLength(1);
  });

  it('keeps an embedding SDK inbox independent from the generic client database', async () => {
    const generic = new IndexedDbAgMessageStore(fake.factory);
    const embedded = new IndexedDbAgMessageStore(fake.factory, 'mindcenter-user-a');
    generic.bindAuthenticatedUser('u-1');
    embedded.bindAuthenticatedUser('u-1');
    await generic.appendDurable(durable('1'));
    expect((await generic.loadCursors(GROUP_A)).receivedSeq).toBe('1');
    expect((await embedded.loadCursors(GROUP_A)).receivedSeq).toBe('0');
    await embedded.appendDurable(durable('1'));
    const restarted = new IndexedDbAgMessageStore(fake.factory, 'mindcenter-user-a');
    restarted.bindAuthenticatedUser('u-1');
    expect((await restarted.loadCursors(GROUP_A)).receivedSeq).toBe('1');
  });

  it('fails closed when the factory is unavailable instead of minting a new id', async () => {
    const broken: IndexedDbFactoryLike = {
      open: () => { throw new Error('indexedDB is disabled'); },
    };
    const store = new IndexedDbAgMessageStore(broken);
    await expect(store.getOrCreateClientInstanceId()).rejects.toBeInstanceOf(AgMessageError);
    await expect(store.getOrCreateClientInstanceId()).rejects.toMatchObject({ storage: true });
  });
});

describe('IndexedDbAgMessageStore inbox and cursors', () => {
  let fake: FakeIndexedDb;
  let store: IndexedDbAgMessageStore;

  beforeEach(() => {
    fake = createFakeIndexedDb();
    store = new IndexedDbAgMessageStore(fake.factory);
    store.bindAuthenticatedUser('u-1');
  });

  it('advances receivedSeq only over a contiguous chain and reports gaps', async () => {
    const r1 = await store.appendDurable(durable('1'));
    expect(r1).toMatchObject({ duplicate: false, gap: false, receivedSeq: '1' });

    const r3 = await store.appendDurable(durable('3'));
    expect(r3).toMatchObject({ duplicate: false, gap: true, receivedSeq: '1' });
    expect((await store.loadCursors(GROUP_A)).receivedSeq).toBe('1');

    const r2 = await store.appendDurable(durable('2'));
    expect(r2).toMatchObject({ duplicate: false, gap: false, receivedSeq: '3' });
  });

  it('dedups identical seq+hash and conflicts on a different hash', async () => {
    await store.appendDurable(durable('1'));
    const duplicate = await store.appendDurable(durable('1'));
    expect(duplicate.duplicate).toBe(true);
    expect(duplicate.receivedSeq).toBe('1');

    await expect(store.appendDurable(durable('1', 'sha256:other'))).rejects.toMatchObject({
      code: 'MESSAGE_CONFLICT',
    });
    expect((await store.loadCursors(GROUP_A)).receivedSeq).toBe('1');
  });

  it('marks appliedSeq monotonically and gates the apply order', async () => {
    await store.appendDurable(durable('1'));
    await store.appendDurable(durable('2'));
    await store.markApplied(GROUP_A, '2');
    expect((await store.loadCursors(GROUP_A)).appliedSeq).toBe('2');
    await store.markApplied(GROUP_A, '1');
    expect((await store.loadCursors(GROUP_A)).appliedSeq).toBe('2');
    const after = await store.loadDurable(GROUP_A, '1', 10);
    expect(after.map((record) => record.seq)).toEqual(['2']);
  });

  it('keeps groups independent', async () => {
    await store.appendDurable(durable('1', 'sha256:a', GROUP_A));
    await store.appendDurable(durable('1', 'sha256:b', GROUP_B));
    await store.appendDurable(durable('2', 'sha256:c', GROUP_B));
    expect((await store.loadCursors(GROUP_A)).receivedSeq).toBe('1');
    expect((await store.loadCursors(GROUP_B)).receivedSeq).toBe('2');
  });

  it('atomically clears one group and leaves a closed tombstone', async () => {
    await store.appendDurable(durable('1'));
    await store.appendDurable(durable('2'));
    await store.markApplied(GROUP_A, '1');
    await store.saveOutbound(envelope('c-1'));
    await store.appendDurable(durable('1', 'sha256:h1', GROUP_B));
    await store.saveVisibleGroups([
      {
        groupId: GROUP_A, conversationId: 'conv-a', conversationIdIm: 'agc_a', status: 'ready',
        memberRevision: 1, membershipGeneration: 0, joinedAfterSeq: '0', persistedSeq: '2', groupName: 'A', faceURL: '',
      },
      {
        groupId: GROUP_B, conversationId: 'conv-b', conversationIdIm: 'agc_b', status: 'ready',
        memberRevision: 1, membershipGeneration: 0, joinedAfterSeq: '0', persistedSeq: '1', groupName: 'B', faceURL: '',
      },
    ]);

    await store.cleanupGroup(GROUP_A);

    expect(await store.loadDurable(GROUP_A, '0', 10)).toEqual([]);
    expect(await store.loadCursors(GROUP_A)).toMatchObject({ receivedSeq: '0', appliedSeq: '0' });
    expect(await store.loadOutbound('c-1')).toBeNull();
    const tombstone = await store.loadGroupState(GROUP_A);
    expect(tombstone?.status).toBe('closed');
    expect(tombstone?.visible).toBe(false);
    const visible = await store.loadVisibleGroups();
    expect(visible.map((group) => group.groupId)).toEqual([GROUP_B]);

    // The other group is untouched.
    expect((await store.loadCursors(GROUP_B)).receivedSeq).toBe('1');
  });
});

describe('IndexedDbAgMessageStore storage failures', () => {
  it('surfaces quota failures as storage errors and freezes cursors', async () => {
    const fake = createFakeIndexedDb({
      failPuts: (storeName, value) => {
        const row = value as { groupId?: string };
        if (storeName === 'inbox' && row.groupId === GROUP_A) {
          const error = new Error('quota exceeded');
          error.name = 'QuotaExceededError';
          return error;
        }
        return null;
      },
    });
    const store = new IndexedDbAgMessageStore(fake.factory);
    store.bindAuthenticatedUser('u-1');
    await expect(store.appendDurable(durable('1'))).rejects.toMatchObject({ storage: true });
    expect((await store.loadCursors(GROUP_A)).receivedSeq).toBe('0');
    // The other group still works.
    await store.appendDurable(durable('1', 'sha256:h1', GROUP_B));
    expect((await store.loadCursors(GROUP_B)).receivedSeq).toBe('1');
  });
});
