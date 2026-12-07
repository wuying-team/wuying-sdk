#!/usr/bin/env node
// Explicitly gated smoke test against a locally running IM-Server. It writes
// one durable msg row into an already-approved virtual group; ordinary SDK
// builds/tests never execute this file.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import agentIMModule from '../src/internal/integrate/agentim/message/index.ts';
const { Client } = agentIMModule;
import fakeIndexedDbModule from '../src/internal/integrate/agentim/message/testing/fake-indexeddb.ts';

const { createFakeIndexedDb } = fakeIndexedDbModule;

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

if (process.env.AGMSG_LOCAL_E2E_EXECUTE !== '1') {
  throw new Error('AGMSG_LOCAL_E2E_EXECUTE=1 is required for this OTS-writing test');
}
assert.equal(required('AGMSG_LOCAL_E2E_OTS_INSTANCE'), 'acagentim-poc');
assert.equal(required('AGMSG_LOCAL_E2E_GATEWAY'), 'http://127.0.0.1:11001');
const groupId = required('AGMSG_LOCAL_E2E_GROUP_ID');
assert.match(groupId, /^agv_[0-9a-f]{64}$/);
const rowBudget = Number(required('AGMSG_LOCAL_E2E_MAX_ROWS'));
assert.ok(Number.isInteger(rowBudget) && rowBudget >= 1, 'row budget must allow one msg row');
const token = (process.env.AGMSG_LOCAL_E2E_TOKEN ??
  readFileSync(required('AGMSG_LOCAL_E2E_TOKEN_FILE'), 'utf8')).trim();
assert.ok(token, 'token file is empty');

const client = new Client({
  gateway: 'http://127.0.0.1:11001',
  credentials: async () => ({ token }),
  advanced: { indexedDBFactory: createFakeIndexedDb().factory },
});

try {
  await client.connect({ signal: AbortSignal.timeout(45_000) });
  const groups = await client.listGroups({ refresh: true });
  assert.ok(groups.some((group) => group.groupId === groupId), 'approved group is not visible to this token');
  const before = await client.getHistory({ groupId, afterSeq: '0', limit: 100 });
  assert.ok(before.records.some((record) =>
    record.data?.type === 'codex_local_smoke' && record.data?.source === 'go_sdk'),
  'Go SDK durable message is absent from Node SDK history');
  const receipt = await client.publish({
    groupId,
    deliveryClass: 'durable',
    data: { type: 'codex_local_smoke', source: 'node_sdk' },
  });
  assert.equal(receipt.persisted, true);
  assert.match(receipt.seq ?? '', /^[1-9][0-9]*$/);
  const history = await client.getHistory({ groupId, afterSeq: '0', limit: 100 });
  assert.ok(history.records.some((record) => record.seq === receipt.seq &&
    record.clientMessageId === receipt.clientMessageId), 'persisted message is absent from history');
  process.stdout.write(JSON.stringify({ status: 'PASS', groupId, seq: receipt.seq }) + '\n');
} finally {
  await client.close();
}
