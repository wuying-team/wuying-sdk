#!/usr/bin/env node
// Explicit, read-only Web-side receiver for one approved 1000-message preprod run.
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import agentIMModule from '../src/internal/integrate/agentim/message/index.ts';
const { Client } = agentIMModule;
import fakeIndexedDbModule from '../src/internal/integrate/agentim/message/testing/fake-indexeddb.ts';

assert.equal(process.env.AGMSG_ONLINE1000_EXECUTE, '1');
assert.equal(process.env.AGMSG_PREPROD_OTS_INSTANCE, 'acagentimtest0');
const loopback = process.env.AGMSG_ONLINE1000_PORT_FORWARD === '1' &&
  process.env.AGMSG_ONLINE1000_URL === 'ws://127.0.0.1:11013/agmsg/v1/ws';
const publicEndpoint = process.env.AGMSG_ONLINE1000_PUBLIC === '1' &&
  process.env.AGMSG_ONLINE1000_URL === 'wss://jvs-im-ws-enterprise-test0.wuyinggw.com/agmsg/v1/ws';
assert.ok(loopback || publicEndpoint, 'approved pod port-forward or explicit preprod public endpoint required');
const groupId = process.env.AGMSG_ONLINE1000_GROUP_ID;
assert.equal(groupId, 'agv_76fb258aad6e8b820989e26dde135d6aa98bffddedc67677f2f4b171ffa6a8c8');
const runId = process.env.AGMSG_ONLINE1000_RUN_ID;
assert.match(runId, /^agmsg-online1000-20260924-[A-Za-z0-9._:-]+$/);
const credentialFile = process.env.AGMSG_PREPROD_CREDENTIAL_FILE;
assert.ok(credentialFile);
const credentialStat = statSync(credentialFile);
assert.ok(credentialStat.isFile() && (credentialStat.mode & 0o077) === 0);
const credentials = new Map();
for (const line of readFileSync(credentialFile, 'utf8').split(/\r?\n/)) {
  const trimmed = line.trim().replace(/^export\s+/, '');
  if (!trimmed || trimmed.startsWith('#')) continue;
  const at = trimmed.indexOf('=');
  if (at > 0) credentials.set(trimmed.slice(0, at), trimmed.slice(at + 1).replace(/^["']|["']$/g, ''));
}
const token = credentials.get('IM_V2_HUMAN_TOKEN');
assert.ok(token);

const received = new Map();
let duplicates = 0;
let invalid = 0;
let degradedAfterReady = 0;
let readySeen = false;
let complete;
const all = new Promise((resolve) => { complete = resolve; });
const percentile = (values, p) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * p / 100) - 1)];
};
const { createFakeIndexedDb } = fakeIndexedDbModule;
const client = new Client({
  gateway: 'https://jvs-im-ws-enterprise-test0.wuyinggw.com',
  credentials: async () => ({ token }),
  advanced: {
    indexedDBFactory: createFakeIndexedDb().factory,
    timing: { acceptTimeoutMs: 20_000, reconcileIntervalMs: 30_000 },
    groupMessageUrl: process.env.AGMSG_ONLINE1000_URL,
    controlRelayUrl: 'wss://jvs-im-ws-enterprise-test0.wuyinggw.com/relay/v1/ws',
  },
});
client.onStatus(({ link, state }) => {
  if (link !== 'group_message') return;
  if (state === 'ready') readySeen = true;
  if (readySeen && state === 'degraded') degradedAfterReady++;
});
client.onDelivery((message) => {
  if (message.groupId !== groupId || message.data?.runId !== runId) return;
  const index = Number(message.data.index);
  if (!Number.isInteger(index) || index < 1 || index > 1000 ||
      message.clientMessageId !== `${runId}-${String(index).padStart(4, '0')}` ||
      message.localOrigin || message.deliveryClass !== 'durable') {
    invalid++;
    return;
  }
  if (received.has(index)) {
    duplicates++;
    return;
  }
  received.set(index, {
    atMs: Date.now(), sentAtMs: Number(message.data.sentAtMs),
    seq: BigInt(message.seq ?? '0'),
  });
  if (received.size === 1000) complete();
});

let timer;
try {
  await client.connect({ signal: AbortSignal.timeout(45_000) });
  assert.ok((await client.listGroups({ refresh: true })).some((group) => group.groupId === groupId));
  process.stdout.write(JSON.stringify({ status: 'ONLINE1000_WEB_READY', runId, expected: 1000,
    route: publicEndpoint ? 'public-unpinned' : 'pod-pinned' }) + '\n');
  await Promise.race([all, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('1000 deliveries not complete within 180 seconds')), 180_000);
  })]);
  const values = [...received.values()];
  const sentAt = values.map((value) => value.sentAtMs);
  const arrivedAt = values.map((value) => value.atMs);
  const latencies = values.map((value) => value.atMs - value.sentAtMs);
  const seqs = values.map((value) => value.seq).sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  const contiguous = seqs.length === 1000 && seqs.every((seq, index) => index === 0 || seq === seqs[index - 1] + 1n);
  const summary = {
    status: received.size === 1000 && duplicates === 0 && invalid === 0 && degradedAfterReady === 0 && contiguous ? 'PASS' : 'FAIL',
    runId, received: received.size, duplicates, invalid, degradedAfterReady, contiguous,
    firstSeq: seqs[0]?.toString() ?? null, lastSeq: seqs.at(-1)?.toString() ?? null,
    firstSubmitAtMs: Math.min(...sentAt), lastSubmitAtMs: Math.max(...sentAt),
    firstReceiveAtMs: Math.min(...arrivedAt), allReceivedAtMs: Math.max(...arrivedAt),
    firstSendToAllReceivedMs: Math.max(...arrivedAt) - Math.min(...sentAt),
    lastSendStartToAllReceivedMs: Math.max(...arrivedAt) - Math.max(...sentAt),
    receiveSpanMs: Math.max(...arrivedAt) - Math.min(...arrivedAt),
    p50Ms: percentile(latencies, 50), p95Ms: percentile(latencies, 95),
    p99Ms: percentile(latencies, 99), maxMs: Math.max(...latencies),
  };
  process.stdout.write(JSON.stringify(summary) + '\n');
  if (summary.status !== 'PASS') process.exitCode = 1;
} catch (error) {
  process.stdout.write(JSON.stringify({ status: 'ERROR', runId, received: received.size,
    errorCode: error?.code ?? 'UNKNOWN', message: String(error?.message ?? error).slice(0, 240) }) + '\n');
  process.exitCode = 1;
} finally {
  if (timer) clearTimeout(timer);
  await client.close().catch(() => {});
}
