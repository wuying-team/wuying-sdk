/** 将十组独立 SDK 客户端分给五个事件循环，避免压测脚本自己形成单线程瓶颈。 */
import { Worker, isMainThread } from 'node:worker_threads';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';

if (!isMainThread) {
  await import('./relay-preprod-stage2.mts');
} else {
  assert.equal(process.env.RELAY_NODE_PREPROD_EXECUTE, '1');
  const seconds = Number(process.argv[3]);
  assert.equal(process.argv[2], '2');
  assert.ok(Number.isInteger(seconds) && seconds >= 1 && seconds <= 300);
  const credentials = JSON.parse(readFileSync(0, 'utf8'));
  const prefix = 'rs'+randomBytes(10).toString('hex')+'-';
  const emit = (value: unknown) => process.stdout.write(JSON.stringify(value)+'\n');
  const states = Array.from({length:5}, () => ({ready:false, sessions:[] as unknown[], end:null as any,
    latest:{} as any, closed:null as any, failed:false}));
  const workers: Worker[] = [];
  let started = false, stopRequested = false, startAt = 0;
  const stop = () => { stopRequested = true; workers.forEach(w => w.postMessage({type:'stop'})); };
  for (const signal of ['SIGUSR1','SIGTERM','SIGINT'] as const) process.on(signal, stop);
  const sums = () => {
    const result: Record<string,number> = {};
    for (const key of ['calls','received','completed','errors','observerErrors','reconnects','duplicates','inflight','written','diagnosticDropped']) {
      result[key] = states.reduce((sum,s) => sum+(s.end?.[key] ?? s.latest[key] ?? 0), 0);
    }
    return result;
  };
  const exited: Promise<number>[] = [];
  for (let i=0;i<5;i++) {
    const worker = new Worker(new URL(import.meta.url), {argv:process.argv.slice(2),
      workerData:{credentials,prefix,pairStart:i*2,pairCount:2}});
    workers.push(worker);
    worker.on('error', () => { states[i].failed=true; emit({phase:'worker_error',worker:i}); stop(); });
    worker.on('message', message => {
      const state = states[i];
      if (message.phase === 'sessions') state.sessions = message.sessions;
      if (message.phase === 'ready') {
        state.ready = true;
        if (states.every(s=>s.ready) && !started && !stopRequested) {
          started = true; startAt = Date.now()+1000;
          emit({phase:'sessions',sessions:states.flatMap(s=>s.sessions)});
          emit({phase:'start',stage:2,seconds,rate_each:200,connections:10,workers:5,expected:2000*seconds,prefix,
            start:new Date(startAt).toISOString(),entry:'wss://jvs-im-ws-enterprise-test0.wuyinggw.com/relay/v1/ws',
            sdk:'Node production RelayClient',node:process.version,handler_concurrency:8,inbound_capacity:64});
          workers.forEach(w=>w.postMessage({type:'start',at:startAt}));
        }
      }
      if (message.phase === 'progress') state.latest=message;
      if (message.phase === 'error_reason' || message.phase === 'fatal') { emit({...message,worker:i}); stop(); }
      if (message.phase === 'end') { state.end=message; if (!message.success) stop(); }
      if (message.phase === 'closed') state.closed=message;
    });
    exited.push(new Promise(resolve=>worker.on('exit',code=>{
      if (code !== 0) stop(); resolve(code);
    })));
  }
  const startupDeadline = setTimeout(() => { if (!started) stop(); }, 60000);
  const timer=setInterval(()=>{ if (started) emit({phase:'progress',...sums(),memory:process.memoryUsage()}); },5000);
  const exits=await Promise.all(exited);
  clearTimeout(startupDeadline); clearInterval(timer);
  const quantiles=(values:number[])=>{
    values.sort((a,b)=>a-b);
    const q=(p:number)=>values[Math.max(0,Math.ceil(values.length*p)-1)]??null;
    return {count:values.length,p50_ms:q(.5),p95_ms:q(.95),p99_ms:q(.99),max_ms:values.at(-1)??null};
  };
  const success=states.every(s=>s.end?.success && !s.failed && s.closed) && exits.every(code=>code===0);
  emit({phase:'end',success,...sums(),elapsed_s:started?(Date.now()-startAt)/1000:0,
    duration_seconds:Math.max(...states.map(s=>s.end?.duration_seconds??0)),
    pacingLagMaxMs:Math.max(...states.map(s=>s.end?.pacingLagMaxMs??0)),
    delivery:quantiles(states.flatMap(s=>s.end?.deliverySamples??[])),
    response:quantiles(states.flatMap(s=>s.end?.responseSamples??[])),
    finalBudgets:states.flatMap(s=>s.end?.finalBudgets??[]),peakBudgets:states.flatMap(s=>s.end?.peakBudgets??[])});
  emit({phase:'closed',clients:states.reduce((n,s)=>n+(s.closed?.clients??0),0),budgets:states.flatMap(s=>s.closed?.budgets??[])});
  if (!success) process.exitCode=1;
}
