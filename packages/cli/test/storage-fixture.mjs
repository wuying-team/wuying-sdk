import assert from 'node:assert/strict';
import { installStorage } from '../src/storage.mjs';
// Test-only source imports validate the unchanged SDK storage contracts against SQLite.
import databaseModule from '../../js-sdk/src/internal/storage/business-database.ts';
import messageStoreModule from '../../js-sdk/src/internal/integrate/agentim/message/store.ts';
import canonicalModule from '../../js-sdk/src/internal/integrate/agentim/message/canonical.ts';
const { Database } = databaseModule;
const { IndexedDbAgMessageStore } = messageStoreModule;
const { canonicalHash } = canonicalModule;
process.umask(0o077);
await installStorage(process.argv[2]);
assert.equal(typeof globalThis.window, 'undefined');
const scope = { tenantId: 'tenant', userId: 'user', runtimeId: 'runtime', installationId: 'installation', authGeneration: 'generation' };
const database = new Database(indexedDB);
const messages = new IndexedDbAgMessageStore(indexedDB, 'cli-storage-compatibility');
messages.bindAuthenticatedUser('user');
try {
  const instance = await messages.getOrCreateClientInstanceId();
  if (process.argv[3] === 'write') {
    const batch = { scope, streamId: 's', checkpoint: '1', predecessor: null, phase: { kind: 'incremental' }, changes: [{ op: 'upsert', row: { table: 'probe', key: 'row', version: '1', data: { value: 'retained' } } }] };
    await database.apply(batch, () => {});
    await assert.rejects(database.apply({ ...batch, checkpoint: '2', predecessor: '1', changes: [{ op: 'upsert', row: { table: 'probe', key: 'row2', version: '1', data: { value: 'rollback' } } }] }, () => { throw new Error('rollback'); }));
    assert.equal(await database.checkpoint(scope, 's'), '1');
    let validations = 0;
    await assert.rejects(database.apply({ ...batch, checkpoint: '2', predecessor: '1', changes: [{ op: 'upsert', row: { table: 'probe', key: 'row2', version: '1', data: { value: 'rollback-after-write' } } }] }, () => { if (++validations === 2) throw new Error('rollback after writes'); }));
    assert.equal(await database.checkpoint(scope, 's'), '1');
    await database.claimOperation({ id: 'operation', scope, kind: 'message.send', traceId: 'trace', paramsHash: 'hash', state: 'pending', createdAt: 1, mutationId: 'mutation' });
    const data = { hello: 'world' };
    const record = { groupId: 'group', seq: '1', messageId: 'm', clientMessageId: 'cm', senderUserId: 'sender', data, dataHash: canonicalHash(data), receivedAtMs: 1, localOrigin: false };
    await messages.appendDurable(record); await messages.appendDurable(record);
    await messages.markApplied('group', '1');
  }
  const rows = await database.read(scope);
  assert.equal(rows.rows.length, 1);
  const other = await database.read({ ...scope, userId: 'other-user' }); assert.equal(other.rows.length, 0);
  console.log(JSON.stringify({ instance, checkpoint: await database.checkpoint(scope, 's'), recordCount: rows.rows.length, operation: (await database.operation('operation'))?.state, receivedSeq: (await messages.loadCursors('group')).receivedSeq }));
} finally { await messages.close(); await database.close(); }
