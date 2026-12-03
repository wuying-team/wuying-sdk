/** 专用预发账号的 Node Relay 二档验证：不自动重试，不改变 SDK 默认容量，不记录凭据或正文。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { parentPort, workerData } from 'node:worker_threads';
import { once } from 'node:events';
import { RelayClient } from '../src/internal/integrate/agentim/relay/client';
import type { PendingOutboundRegistry } from '../src/internal/integrate/agentim/relay/pending';

const endpoint = 'wss://jvs-im-ws-enterprise-test0.wuyinggw.com/relay/v1/ws';
const seconds = Number(process.argv[3]);
assert.equal(process.env.RELAY_NODE_PREPROD_EXECUTE, '1');
assert.equal(process.argv[2], '2');
assert.ok(Number.isInteger(seconds) && seconds >= 1 && seconds <= 300);
const credentials = (workerData?.credentials ?? JSON.parse(readFileSync(0, 'utf8'))) as {tokens: Record<string, string>};
assert.equal(Object.keys(credentials.tokens).length, 20);
const count = seconds * 200;
const prefix = workerData?.prefix ?? ('rs' + randomBytes(10).toString('hex') + '-');
const emit = (value: unknown) => parentPort ? parentPort.postMessage(value) : process.stdout.write(JSON.stringify(value) + '\n');
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const budget = (client: RelayClient) => (client as unknown as {pending: PendingOutboundRegistry}).pending.budgetSnapshot();
let stopped = false, active = false, errors = 0, observerErrors = 0, reconnects = 0, duplicates = 0;
let calls = 0, received = 0, completed = 0, inflight = 0, pacingLagMax = 0;
let written = 0, diagnosticDropped = 0;
const codes: Record<string, number> = {};
const stop = () => { stopped = true; };
parentPort?.on('message', message => { if (message.type === 'stop') stop(); });
process.on('SIGUSR1', stop); process.on('SIGTERM', stop); process.on('SIGINT', stop);
const classify = (error: unknown) => {
  const code = (error as {code?: string})?.code;
  return typeof code === 'string' && /^[A-Z_]+$/.test(code) ? code : 'CLIENT_ERROR';
};
const failed = (error: unknown, side = 'request') => {
  errors++; const code = classify(error); codes[code] = (codes[code] ?? 0) + 1;
  const message = (error as {message?: string})?.message ?? '';
  const reason = message.includes('local inbound capacity') ? 'local_inbound_capacity'
    : message.includes('receiving relay client') ? 'peer_inbound_capacity'
    : message.includes('unacknowledged') ? 'unacknowledged_window'
    : message.includes('reply waiter') ? 'reply_waiters'
    : message.includes('reply memory') ? 'reply_bytes'
    : message.includes('outbound queue') ? 'writer_queue' : 'other';
  if (errors <= 10) emit({phase:'error_reason', code, reason, side, ...(reason === 'local_inbound_capacity' ? {budget:(error as {details?: unknown}).details} : {})});
  stop();
};
let seed = 20261116;
const rand = (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n; };
const pairs: Array<{
  source: RelayClient; target: RelayClient; human: string; agent: string; prefix: string;
  called: Float64Array; delivered: Float64Array; returned: Float64Array;
  seen: Uint8Array; done: Uint8Array; next: number; peak: ReturnType<typeof budget>;
}> = [];
const stats = () => ({calls, received, completed, errors, observerErrors, reconnects, duplicates, inflight,
  written, diagnosticDropped, pacingLagMaxMs: pacingLagMax, errorCodes: codes});
const quantiles = (values: number[]) => {
  values.sort((a,b) => a-b);
  return {count: values.length, p50_ms: values[Math.max(0, Math.ceil(values.length * .5)-1)] ?? null,
    p95_ms: values[Math.max(0, Math.ceil(values.length * .95)-1)] ?? null,
    p99_ms: values[Math.max(0, Math.ceil(values.length * .99)-1)] ?? null, max_ms: values.at(-1) ?? null};
};
let timer: ReturnType<typeof setInterval> | undefined;
try {
  for (let i = workerData?.pairStart ?? 0; i < (workerData?.pairStart ?? 0) + (workerData?.pairCount ?? 10); i++) {
    const id = 399-i;
    const human = `stressmstressv3pair1029r1u${id}`, agent = `stressastressv3pair1029r1u${id}-a0`;
    assert.ok(credentials.tokens[human] && credentials.tokens[agent]);
    const make = (userId: string, peerKind: 'human' | 'desktop', platformId: number) => {
      const client = new RelayClient({url: endpoint, peerKind,
        credentials: async () => ({userId, token: credentials.tokens[userId], platformId}),
        advanced: peerKind === 'human' ? {relayDiagnostics: event => {
          if (event.stage === 'write_finished' && !event.failed) written++;
          // 每次回调携带累计丢弃数，只记录最终最大值，避免重复相加。
          diagnosticDropped = Math.max(diagnosticDropped, event.droppedEvents ?? 0);
        }} : undefined,
      });
      client.onError(error => { if (active) { observerErrors++; failed(error, peerKind); } });
      client.onConnectionState(state => { if (active && state === 'reconnecting') { reconnects++; stop(); } });
      return client;
    };
    const source = make(human, 'human', 5), target = make(agent, 'desktop', 7);
    const p = {source, target, human, agent, prefix: `${prefix}${i}-`, next: 0,
      called: new Float64Array(count), delivered: new Float64Array(count), returned: new Float64Array(count),
      seen: new Uint8Array(count), done: new Uint8Array(count), peak: budget(source)};
    pairs.push(p);
    target.onRequest(request => {
      const index = Number(request.requestId.slice(p.prefix.length));
      const data = request.data as {Probe: string; Seq: number; Pad: string};
      if (!request.requestId.startsWith(p.prefix) || !Number.isInteger(index) || index < 0 || index >= count
        || request.senderUserId !== human || request.targetUserId !== agent || data.Probe !== 'sdk-node-load' || data.Seq !== index+1
        || typeof data.Pad !== 'string' || data.Pad.length < 64 || data.Pad.length > 1024) {
        failed({code:'PAYLOAD_MISMATCH'}); throw new Error('test identity mismatch');
      }
      if (p.seen[index]) { duplicates++; stop(); }
      else { p.seen[index] = 1; received++; p.delivered[index] = performance.now(); }
      return {Probe: data.Probe, Seq: data.Seq};
    });
  }
  await Promise.all(pairs.flatMap(p => [p.source, p.target]).map(c => c.connect({signal: AbortSignal.timeout(45000)})));
  if (process.env.RELAY_PROBE_EXPECT_MEMORY === '1') assert.ok(pairs.every(p => [p.source,p.target].every(c => c.connectionInfo?.deliveryMode === 'memory_wait_v1')));
  emit({phase:'sessions', sessions:pairs.flatMap(p => [p.source,p.target]).map(c => ({sessionId:c.connectionInfo?.sessionId,deliveryMode:c.connectionInfo?.deliveryMode??'legacy',returnEndpointId:c.connectionInfo?.returnEndpointId??null}))});
  let startWall = Date.now()+1000;
  if (parentPort) {
    emit({phase:'ready'});
    const [message] = await once(parentPort, 'message');
    if (message.type !== 'start') throw new Error('test stopped before start');
    startWall = message.at;
  }
  const start = performance.now() + startWall - Date.now();
  emit({phase:'start', stage:2, seconds, rate_each:200, connections:pairs.length, expected:count*pairs.length, prefix,
    start:new Date(startWall).toISOString(), entry:endpoint, sdk:'Node production RelayClient',
    node:process.version, handler_concurrency:8, inbound_capacity:64,
    ack_observation:'业务 Request API 不单独暴露全量 ACK 计数', release_observation:'SDK 自动管理'});
  active = true;
  timer = setInterval(() => {
    for (const p of pairs) {
      const current = budget(p.source);
      for (const key of Object.keys(current) as Array<keyof typeof current>) p.peak[key] = Math.max(p.peak[key], current[key]);
    }
    emit({phase:'progress', ...stats(), memory:process.memoryUsage()});
  }, 5000);
  // 按绝对时间开放发压，保持每源 200 QPS；不按完成速率降档，也不隐藏 BUSY 重试。
  while (!stopped && pairs.some(p => p.next < count)) {
    const now = performance.now();
    for (let pi = 0; pi < pairs.length && !stopped; pi++) {
      const p = pairs[pi];
      while (p.next < count && now >= start + pi*.5 + p.next*5 && !stopped) {
        const index = p.next++;
        pacingLagMax = Math.max(pacingLagMax, now - (start+pi*.5+index*5));
        if (pacingLagMax > 1000) { failed({code:'LOAD_GENERATOR_LAG'}); break; }
        p.called[index] = performance.now(); calls++; inflight++;
        const data = {Probe:'sdk-node-load', Seq:index+1, Pad:'x'.repeat(64+rand(961))};
        void p.source.request({requestId:p.prefix+index, targetUserId:p.agent, data,
          timeoutMs:3000+rand(27001), timeoutPolicy:'continue', persist:false, allowHistoryPull:false}).then(result => {
            const reply = result.data as {Probe: string; Seq: number};
            if (result.status !== 'completed' || result.senderUserId !== p.agent || reply?.Probe !== data.Probe || reply?.Seq !== index+1) {
              failed({code:'RESPONSE_MISMATCH'}); return;
            }
            if (p.done[index]) { duplicates++; stop(); return; }
            p.done[index] = 1; p.returned[index] = performance.now(); completed++;
          }, error => failed(error)).finally(() => { inflight--; });
      }
    }
    await sleep(1);
  }
  const sendEnd = performance.now();
  const drainDeadline = performance.now()+35000;
  while (inflight && performance.now() < drainDeadline) await sleep(20);
  await sleep(250);
  const delivery: number[] = [], response: number[] = [];
  for (const p of pairs) for (let i=0; i<count; i++) {
    if (p.seen[i]) delivery.push(p.delivered[i]-p.called[i]);
    if (p.done[i]) response.push(p.returned[i]-p.called[i]);
  }
  const finalBudgets = pairs.map(p => budget(p.source));
  const success = calls === count*pairs.length && received === calls && completed === calls && errors === 0
    && reconnects === 0 && duplicates === 0 && inflight === 0 && diagnosticDropped === 0
    && finalBudgets.every(b => Object.values(b).every(v => v === 0));
  emit({phase:'end', success, stopped, ...stats(), duration_seconds:(sendEnd-start)/1000,
    delivery:quantiles(delivery), response:quantiles(response), ...(parentPort ? {deliverySamples:delivery,responseSamples:response} : {}), finalBudgets, peakBudgets:pairs.map(p => p.peak)});
  if (!success) process.exitCode = 1;
} catch (error) {
  emit({phase:'fatal', code:classify(error)}); process.exitCode = 1;
} finally {
  if (timer) clearInterval(timer);
  active = false;
  await Promise.all(pairs.flatMap(p => [p.source,p.target]).map(c => c.close()));
  emit({phase:'closed', clients:pairs.length*2, budgets:pairs.map(p => budget(p.source))});
  parentPort?.close();
}
