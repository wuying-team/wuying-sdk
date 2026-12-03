#!/usr/bin/env node
// Explicit enterprise-test0-only Push + reconnect/backfill probe. Read-only
// from the Web side; the paired Go probe is the only message writer.
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import agentIMModule from '../src/internal/integrate/agentim/message/index.ts';
const { Client } = agentIMModule;
import fakeIndexedDbModule from '../src/internal/integrate/agentim/message/testing/fake-indexeddb.ts';

const { createFakeIndexedDb } = fakeIndexedDbModule;
assert.equal(process.env.AGMSG_HYBRID_EXECUTE, '1');
assert.equal(process.env.AGMSG_PREPROD_OTS_INSTANCE, 'acagentimtest0');
assert.equal(process.env.AGMSG_HYBRID_PORT_FORWARD, '1');
assert.equal(process.env.AGMSG_HYBRID_URL, 'ws://127.0.0.1:11013/agmsg/v1/ws');
const groupId = process.env.AGMSG_HYBRID_GROUP_ID;
assert.ok(groupId === 'agv_76fb258aad6e8b820989e26dde135d6aa98bffddedc67677f2f4b171ffa6a8c8' ||
  groupId === 'agv_ee4210166e12e8aa4e49e2fc1fab1e10384b4f2f03ed1756a141ec9304048c96');
const runId = process.env.AGMSG_HYBRID_RUN_ID;
assert.match(runId, /^agmsg-burst-20260924-[A-Za-z0-9._:-]+$/);
const expected = Number(process.env.AGMSG_HYBRID_COUNT);
assert.ok(expected === 25 || expected === 200);
const disconnectAfter = Number(process.env.AGMSG_HYBRID_DISCONNECT_AFTER ?? (expected === 200 ? 50 : 5));
assert.ok(Number.isInteger(disconnectAfter) && disconnectAfter >= 1 && disconnectAfter < expected / 2);
const offlineMs = Number(process.env.AGMSG_HYBRID_OFFLINE_MS ?? 12_000);
assert.ok(Number.isInteger(offlineMs) && offlineMs >= 1_000 && offlineMs <= 12_000);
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
const sharedFactory = createFakeIndexedDb().factory;
const received = new Map();
let duplicates = 0;
let invalid = 0;
let markFirst50;
let markAll;
const firstMilestone = new Promise((resolve) => { markFirst50 = resolve; });
const all = new Promise((resolve) => { markAll = resolve; });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let client;
let disconnectedAt = 0;
let reconnectedAt = 0;

function newClient() {
  const next = new Client({
    gateway: 'https://jvs-im-ws-enterprise-test0.wuyinggw.com',
    credentials: async () => ({ token }),
    advanced: {
      indexedDBFactory: sharedFactory,
      timing: { acceptTimeoutMs: 20_000, reconcileIntervalMs: 30_000 },
      groupMessageUrl: 'ws://127.0.0.1:11013/agmsg/v1/ws',
      controlRelayUrl: 'wss://jvs-im-ws-enterprise-test0.wuyinggw.com/relay/v1/ws',
    },
  });
  next.onDelivery((message) => {
    if (message.groupId !== groupId || message.data?.runId !== runId) return;
    const index = Number(message.data.index);
    if (!Number.isInteger(index) || index < 1 || index > expected ||
        message.clientMessageId !== `${runId}-${String(index).padStart(3, '0')}`) {
      invalid++;
      return;
    }
    if (received.has(index)) {
      duplicates++;
      return;
    }
    received.set(index, {
      at: Date.now(), sentAtMs: Number(message.data.sentAtMs),
      seq: BigInt(message.seq ?? '0'), localOrigin: message.localOrigin,
      deliveryClass: message.deliveryClass,
    });
    if (received.size >= disconnectAfter) markFirst50();
    if (received.size === expected) markAll();
  });
  return next;
}

function percentile(values, percent) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * percent / 100) - 1)];
}

try {
  client = newClient();
  await client.connect({ signal: AbortSignal.timeout(45_000) });
  assert.ok((await client.listGroups({ refresh: true })).some((group) => group.groupId === groupId));
  process.stdout.write(JSON.stringify({ status: 'HYBRID_WEB_READY', runId, sessionId: client.sessionId, expected }) + '\n');
  await Promise.race([firstMilestone, sleep(75_000).then(() => { throw new Error('disconnect milestone not received'); })]);
  await client.close();
  disconnectedAt = Date.now();
  process.stdout.write(JSON.stringify({ status: 'HYBRID_WEB_OFFLINE', runId, received: received.size }) + '\n');
  await sleep(offlineMs);
  client = newClient();
  await client.connect({ signal: AbortSignal.timeout(45_000) });
  reconnectedAt = Date.now();
  process.stdout.write(JSON.stringify({ status: 'HYBRID_WEB_RECONNECTED', runId, received: received.size,
    sessionId: client.sessionId }) + '\n');
  await Promise.race([all, sleep(180_000)]);
  const values = [...received.values()];
  const online = values.filter((value) => value.sentAtMs < disconnectedAt || value.sentAtMs >= reconnectedAt);
  const offline = values.filter((value) => value.sentAtMs >= disconnectedAt && value.sentAtMs < reconnectedAt);
  const missing = Array.from({ length: expected }, (_, index) => index + 1).filter((index) => !received.has(index));
  const seqs = [...values].map((value) => value.seq).sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  const contiguous = seqs.length === expected && seqs.every((seq, index) => index === 0 || seq === seqs[index - 1] + 1n);
  const latencies = values.map((value) => value.at - value.sentAtMs);
  const onlineLatencies = online.map((value) => value.at - value.sentAtMs);
  const offlineLatencies = offline.map((value) => value.at - value.sentAtMs);
  let history = null;
  if (expected <= 100 && seqs.length > 0) {
    const start = (seqs[0] - 1n).toString();
    const page = await client.getHistory({ groupId, afterSeq: start, limit: expected });
    const matching = page.records.filter((record) => record.data?.runId === runId);
    const historySeqs = matching.map((record) => BigInt(record.seq));
    history = { count: matching.length, firstSeq: historySeqs[0]?.toString() ?? null,
      lastSeq: historySeqs.at(-1)?.toString() ?? null,
      contiguous: matching.length === expected && historySeqs.every((seq, index) => seq === seqs[index]) };
  }
  const summary = {
    status: received.size === expected && missing.length === 0 && contiguous && duplicates === 0 && invalid === 0 &&
      offline.length > 0 && (history === null || history.contiguous) ? 'PASS' : 'INCOMPLETE',
    runId, received: received.size, expected, duplicates, invalid, missing: missing.slice(0, 20),
    firstSeq: seqs[0]?.toString() ?? null, lastSeq: seqs.at(-1)?.toString() ?? null, contiguous,
    offlineWindowMs: reconnectedAt - disconnectedAt, sentDuringOffline: offline.length,
    recoveredAfterReconnect: offline.filter((value) => value.at > disconnectedAt).length,
    onlineCount: online.length, onlineP50Ms: percentile(onlineLatencies, 50), onlineP95Ms: percentile(onlineLatencies, 95),
    onlineP99Ms: percentile(onlineLatencies, 99), onlineMaxMs: onlineLatencies.length ? Math.max(...onlineLatencies) : null,
    offlineP50Ms: percentile(offlineLatencies, 50), offlineP95Ms: percentile(offlineLatencies, 95),
    overallP95Ms: percentile(latencies, 95),
    history,
    nonRemote: values.filter((value) => value.localOrigin || value.deliveryClass !== 'durable').length,
  };
  process.stdout.write(JSON.stringify(summary) + '\n');
  if (summary.status !== 'PASS' || summary.nonRemote > 0) process.exitCode = 1;
} catch (error) {
  process.stdout.write(JSON.stringify({ status: 'ERROR', runId, errorCode: error?.code ?? 'UNKNOWN',
    message: String(error?.message ?? error).slice(0, 240) }) + '\n');
  process.exitCode = 1;
} finally {
  await client?.close().catch(() => {});
  process.exit(process.exitCode ?? 0);
}
