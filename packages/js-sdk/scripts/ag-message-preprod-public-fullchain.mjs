#!/usr/bin/env node
// Explicit enterprise-test0 probe: public relay creates one virtual group,
// then 30 spaced control requests ask a controlled AG SDK handler to publish.
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import agentIMModule from '../src/internal/integrate/agentim/message/index.ts';
const { Client } = agentIMModule;
import fakeIndexedDbModule from '../src/internal/integrate/agentim/message/testing/fake-indexeddb.ts';

assert.equal(process.env.AGMSG_FULLCHAIN_EXECUTE, '1');
assert.equal(process.env.AGMSG_FULLCHAIN_PUBLIC, '1');
assert.equal(process.env.AGMSG_PREPROD_OTS_INSTANCE, 'acagentimtest0');
const runId = process.env.AGMSG_FULLCHAIN_CONVERSATION_ID;
assert.match(runId, /^agmsg-e2e-preprod-fullchain-public-20260924-[A-Za-z0-9._:-]+$/);
assert.equal(process.env.AGMSG_FULLCHAIN_MESSAGE_COUNT, '30');
assert.equal(process.env.AGMSG_FULLCHAIN_MAX_NEW_ROWS, '40');
const credentialFile = process.env.AGMSG_PREPROD_CREDENTIAL_FILE;
assert.ok(credentialFile);
const credentialStat = statSync(credentialFile);
assert.ok(credentialStat.isFile() && (credentialStat.mode & 0o077) === 0);

const credentials = new Map();
for (const line of readFileSync(credentialFile, 'utf8').split(/\r?\n/)) {
  const trimmed = line.trim().replace(/^export\s+/, '');
  if (!trimmed || trimmed.startsWith('#')) continue;
  const at = trimmed.indexOf('=');
  if (at > 0) credentials.set(trimmed.slice(0, at), trimmed.slice(at + 1).trim().replace(/^["']|["']$/g, ''));
}
const token = credentials.get('IM_V2_HUMAN_TOKEN');
const targetUserId = credentials.get('IM_V2_AGENT_GATEWAY_BOT_USER_ID');
assert.ok(token && targetUserId);

const { createFakeIndexedDb } = fakeIndexedDbModule;
const client = new Client({
  gateway: 'https://jvs-im-ws-enterprise-test0.wuyinggw.com',
  credentials: async () => ({ token }),
  advanced: { indexedDBFactory: createFakeIndexedDb().factory, timing: { acceptTimeoutMs: 20_000 } },
});
const count = 30;
const pauseMs = 2_000;
let groupId = '';
let degradedAfterReady = 0;
let readySeen = false;
let duplicates = 0;
let invalid = 0;
const received = new Map();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const percentile = (values, p) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * p / 100) - 1)];
};
client.onStatus(({ link, state }) => {
  if (link !== 'group_message') return;
  if (state === 'ready') readySeen = true;
  if (readySeen && state === 'degraded') degradedAfterReady++;
});
client.onDelivery((msg) => {
  if (!groupId || msg.groupId !== groupId || msg.data?.type !== 'agmsg_fullchain_probe') return;
  const id = String(msg.clientMessageId ?? '');
  if (!id.startsWith(`agmsg-fullchain-${runId}-`)) return;
  const index = Number(msg.data.index);
  if (!Number.isInteger(index) || index < 1 || index > count ||
      id !== `agmsg-fullchain-${runId}-${String(index).padStart(3, '0')}` ||
      msg.deliveryClass !== 'durable' || msg.localOrigin || typeof msg.data.payload !== 'string' ||
      msg.data.payload.length !== 1024) {
    invalid++;
    return;
  }
  if (received.has(index)) { duplicates++; return; }
  received.set(index, { seq: BigInt(msg.seq ?? '0'), atMs: Date.now(), sentAtMs: Number(msg.data.sentAtMs) });
});

try {
  await client.connect({ signal: AbortSignal.timeout(45_000) });
  const createBegin = Date.now();
  const created = await client.relayRequest({
    targetUserId, data: { type: 'agmsg_fullchain_create', conversationId: runId },
    timeoutMs: 30_000, timeoutPolicy: 'continue', persist: false, allowHistoryPull: false,
  });
  assert.equal(created.status, 'completed');
  assert.equal(created.data?.type, 'agmsg_fullchain_created');
  groupId = String(created.data.groupId ?? '');
  assert.match(groupId, /^agv_[0-9a-f]{64}$/);
  const createRoundTripMs = Date.now() - createBegin;
  let visibleAtMs = 0;
  for (let attempt = 0; attempt < 20; attempt++) {
    if ((await client.listGroups({ refresh: true })).some((group) => group.groupId === groupId)) {
      visibleAtMs = Date.now();
      break;
    }
    await sleep(500);
  }
  assert.ok(visibleAtMs > 0, 'new relay-created group did not become visible to Web');
  process.stdout.write(JSON.stringify({ status: 'FULLCHAIN_WEB_GROUP_READY', runId, groupId,
    createRoundTripMs, groupVisibleAfterMs: visibleAtMs - createBegin, expected: count }) + '\n');

  const relayDurations = [];
  let firstSentAtMs = 0;
  let lastRelayAckAtMs = 0;
  for (let index = 1; index <= count; index++) {
    const clientMessageId = `agmsg-fullchain-${runId}-${String(index).padStart(3, '0')}`;
    const sentAtMs = Date.now();
    if (!firstSentAtMs) firstSentAtMs = sentAtMs;
    const result = await client.relayRequest({
      targetUserId,
      data: { type: 'agmsg_fullchain_publish', groupId, clientMessageId, sentAtMs,
        index, payload: 'x'.repeat(1024) },
      timeoutMs: 30_000, timeoutPolicy: 'continue', persist: false, allowHistoryPull: false,
    });
    assert.equal(result.status, 'completed');
    assert.equal(result.data?.type, 'agmsg_fullchain_published');
    assert.equal(result.data?.state, 'accepted');
    assert.equal(result.data?.clientMessageId, clientMessageId);
    lastRelayAckAtMs = Date.now();
    relayDurations.push(lastRelayAckAtMs - sentAtMs);
    if (index < count) await sleep(pauseMs);
  }

  const receiveDeadline = Date.now() + 20_000;
  while (received.size < count && Date.now() < receiveDeadline) await sleep(100);
  const historyDeadline = Date.now() + 20_000;
  let history = [];
  while (Date.now() < historyDeadline) {
    const page = await client.getHistory({ groupId, afterSeq: '0', limit: 100 });
    history = page.records.filter((record) => String(record.clientMessageId ?? '').startsWith(`agmsg-fullchain-${runId}-`));
    if (history.length === count) break;
    await sleep(200);
  }
  const values = [...received.values()];
  const seqs = values.map((value) => value.seq).sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  const contiguous = seqs.length === count && seqs.every((seq, i) => i === 0 || seq === seqs[i - 1] + 1n);
  let persistedSeq = '0';
  const persistedDeadline = Date.now() + 20_000;
  while (seqs.length === count && Date.now() < persistedDeadline) {
    persistedSeq = (await client.getGroup({ groupId }))?.persistedSeq ?? '0';
    if (BigInt(persistedSeq) >= seqs.at(-1)) break;
    await sleep(200);
  }
  const allPersisted = seqs.length === count && BigInt(persistedSeq) >= seqs.at(-1);
  const latencies = values.map((value) => value.atMs - value.sentAtMs);
  const allReceivedAtMs = values.length ? Math.max(...values.map((value) => value.atMs)) : null;
  const summary = {
    status: received.size === count && history.length === count && allPersisted && contiguous && duplicates === 0 && invalid === 0 &&
      degradedAfterReady === 0 ? 'PASS' : 'FAIL',
    runId, groupId, expected: count, received: received.size, inHistory: history.length,
    persistedSeq, allPersisted,
    duplicates, invalid, degradedAfterReady, contiguous,
    firstSeq: seqs[0]?.toString() ?? null, lastSeq: seqs.at(-1)?.toString() ?? null,
    durationMs: allReceivedAtMs === null ? null : allReceivedAtMs - firstSentAtMs,
    lastRelayAckToAllReceivedMs: allReceivedAtMs === null ? null : allReceivedAtMs - lastRelayAckAtMs,
    relayP50Ms: percentile(relayDurations, 50), relayP95Ms: percentile(relayDurations, 95),
    deliveryP50Ms: latencies.length ? percentile(latencies, 50) : null,
    deliveryP95Ms: latencies.length ? percentile(latencies, 95) : null,
    deliveryMaxMs: latencies.length ? Math.max(...latencies) : null,
  };
  process.stdout.write(JSON.stringify(summary) + '\n');
  if (summary.status !== 'PASS') process.exitCode = 1;
} catch (error) {
  process.stdout.write(JSON.stringify({ status: 'ERROR', runId, groupId,
    errorCode: error?.code ?? 'UNKNOWN', message: String(error?.message ?? error).slice(0, 240),
    received: received.size }) + '\n');
  process.exitCode = 1;
} finally {
  await client.close().catch(() => {});
}
