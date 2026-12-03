#!/usr/bin/env node
// Explicit, bounded enterprise-test0 smoke. Never reuse for production.
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import agentIMModule from '../src/internal/integrate/agentim/message/index.ts';
const { Client } = agentIMModule;
import fakeIndexedDbModule from '../src/internal/integrate/agentim/message/testing/fake-indexeddb.ts';

const { createFakeIndexedDb } = fakeIndexedDbModule;
const gateway = process.env.AGMSG_PREPROD_GATEWAY;
const publicGateway = 'https://jvs-im-ws-enterprise-test0.wuyinggw.com';
const portForwardGateway = 'http://127.0.0.1:11012';
assert.equal(process.env.AGMSG_PREPROD_EXECUTE, '1');
assert.equal(process.env.AGMSG_PREPROD_OTS_INSTANCE, 'acagentimtest0');
assert.ok(gateway === publicGateway ||
  (gateway === portForwardGateway && process.env.AGMSG_PREPROD_PORT_FORWARD === '1'),
  'approved public or explicit pod port-forward endpoint required');
const credentialFile = process.env.AGMSG_PREPROD_CREDENTIAL_FILE;
assert.ok(credentialFile, 'AGMSG_PREPROD_CREDENTIAL_FILE is required');
const credentialStat = statSync(credentialFile);
assert.ok(credentialStat.isFile() && (credentialStat.mode & 0o077) === 0,
  'credential file must be regular and owner-only (0600)');
if (process.env.AGMSG_PREPROD_GROUP_ID) {
  assert.ok(Number.isInteger(Number(process.env.AGMSG_PREPROD_MAX_ROWS))
    && Number(process.env.AGMSG_PREPROD_MAX_ROWS) >= 1,
  'AGMSG_PREPROD_MAX_ROWS must allow one msg row');
}
if (process.env.AGMSG_PREPROD_RELAY_EXECUTE === '1') {
  assert.ok(Number.isInteger(Number(process.env.AGMSG_PREPROD_RELAY_ROW_BUDGET))
    && Number(process.env.AGMSG_PREPROD_RELAY_ROW_BUDGET) >= 6,
  'relay round trip requires AGMSG_PREPROD_RELAY_ROW_BUDGET >= 6');
}

const credentials = new Map();
for (const rawLine of readFileSync(credentialFile, 'utf8').split(/\r?\n/)) {
  const line = rawLine.trim().replace(/^export\s+/, '');
  if (!line || line.startsWith('#')) continue;
  const i = line.indexOf('=');
  if (i < 1) continue;
  credentials.set(line.slice(0, i), line.slice(i + 1).trim().replace(/^["']|["']$/g, ''));
}
const token = credentials.get('IM_V2_HUMAN_TOKEN');
assert.ok(token && credentials.get('IM_V2_HUMAN_USER_ID'), 'human credential pair is required');

const portForward = gateway === portForwardGateway && process.env.AGMSG_PREPROD_PORT_FORWARD === '1';
const client = new Client({
  gateway,
  credentials: async () => ({ token }),
  advanced: {
    indexedDBFactory: createFakeIndexedDb().factory,
    timing: { acceptTimeoutMs: 20000 },
    // The unified client's control relay rejects plain ws:// even on loopback,
    // so a pod port-forward splits only the group message path; the control
    // relay stays on the approved public endpoint.
    ...(portForward ? {
      groupMessageUrl: `${gateway.replace(/^http/, 'ws')}/agmsg/v1/ws`,
      controlRelayUrl: `${publicGateway.replace(/^https/, 'wss')}/relay/v1/ws`,
    } : {}),
  },
});

try {
  await client.connect({ signal: AbortSignal.timeout(45000) });
  let relayRequestId = null;
  if (process.env.AGMSG_PREPROD_RELAY_EXECUTE === '1') {
    const targetUserId = credentials.get('IM_V2_AGENT_GATEWAY_BOT_USER_ID');
    assert.ok(targetUserId, 'AG test userId is required for the relay round trip');
    const response = await client.relayRequest({
      targetUserId, data: { type: 'agmsg_e2e_ping' }, timeoutMs: 10_000,
      persist: false, allowHistoryPull: false,
    });
    assert.equal(response.status, 'completed');
    assert.equal(response.data?.type, 'agmsg_e2e_pong');
    relayRequestId = response.requestId;
  }
  const groupId = process.env.AGMSG_PREPROD_GROUP_ID;
  if (!groupId) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    process.stdout.write(JSON.stringify({ status: 'CONNECTED', groupCount: (await client.listGroups({ refresh: true })).length,
      messageLink: client.linkState('group_message'), controlLink: client.linkState('control_relay'),
      relayRequestId }) + '\n');
  } else {
    assert.match(groupId, /^agv_[0-9a-f]{64}$/);
    const groups = await client.listGroups({ refresh: true });
    assert.ok(groups.some((group) => group.groupId === groupId), 'test group is not visible to human owner');
    const before = await client.getHistory({ groupId, afterSeq: '0', limit: 20 });
    assert.ok(before.records.some((record) => record.data?.source === 'go_sdk'), 'Go durable history missing');
    const sentAtMs = Date.now();
    const durable = await client.publish({
      groupId, deliveryClass: 'durable', data: { type: 'preprod_smoke', source: 'node_sdk', sentAtMs },
    });
    assert.equal(durable.state, 'accepted');
    assert.equal(durable.persisted, false);
    assert.equal(durable.seq, null);
    let persisted = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await client.getPublishState(durable.clientMessageId) === 'persisted') {
        persisted = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(persisted, true, 'Node durable did not reach OTS within 10 seconds');
    const after = await client.getHistory({ groupId, afterSeq: '0', limit: 20 });
    const stored = after.records.find((record) => record.clientMessageId === durable.clientMessageId);
    assert.match(stored?.seq ?? '', /^[1-9][0-9]*$/, 'Node durable history missing');
    process.stdout.write(JSON.stringify({ status: 'PASS', groupId, durableSeq: stored.seq,
      clientMessageId: durable.clientMessageId, sentAtMs, relayRequestId }) + '\n');
  }
} finally {
  await client.close();
}
