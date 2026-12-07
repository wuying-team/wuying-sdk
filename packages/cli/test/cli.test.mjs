import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, chmod, symlink, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { spawnSync, spawn } from 'node:child_process';
import { main } from '../src/main.mjs';
import { Profile, validateCredentials } from '../src/profile.mjs';
import { installCodex } from '../src/codex.mjs';
import { CliError } from '../src/errors.mjs';

const projection = { phase: 'ready', coverage: 'complete', generation: 'g', viewVersion: '1', statusVersion: '1' };
const snapshot = data => ({ data, projection });
const terminal = state => ({ runtimeId: 'r', conversationId: 'c', turnId: 't', messageIds: ['m'], state, revision: '2' });

function fixture({ state = 'completed', interaction, delay = 5, failSend = false, unavailablePresentation = false, refreshMissing = false } = {}) {
  const counts = { sends: 0, closes: 0, unsubscribes: 0, cancels: 0, staged: 0 };
  let detailsReady = false;
  const watch = (observer, value) => { queueMicrotask(() => observer.onSnapshot(snapshot(value))); return Promise.resolve({ unsubscribe() { counts.unsubscribes++; } }); };
  const message = { messageId: 'm', turnId: 't', conversationId: 'c', runtimeId: 'r', revision: '2', sender: { actor: { kind: 'agent' } }, blocks: [{ kind: 'text', text: 'remote result' }], state: 'completed' };
  const conversations = {
    createConversation: async (_ctx, req) => ({ runtimeId: req.runtimeId, conversationId: 'c' }),
    listConversations: async () => ({ items: [], nextCursor: null, projection }),
    getConversation: async () => snapshot({ conversationId: 'c' }),
    listMessages: async () => ({ items: [message], nextCursor: null, projection }),
    getTurn: async () => snapshot(terminal(state)),
    getMessagePresentation: async () => {
      if (unavailablePresentation) throw new CliError('UNSUPPORTED', 'Presentation unavailable.');
      return snapshot({ message, answer: { state: 'final', blocks: message.blocks, coverage: { state: 'complete' } }, process: { items: [], nextCursor: null, coverage: { state: 'complete' } } });
    },
    subscribeMessages: (_ctx, _req, observer) => watch(observer, { items: [message], nextCursor: null }),
    subscribeTurn: (_ctx, _req, observer) => watch(observer, terminal(state)),
    subscribeInteractions: (_ctx, _req, observer) => watch(observer, interaction ? [
      detailsReady && interaction.unavailableReason === 'DETAIL_NOT_SYNCHRONIZED'
        ? { ...interaction, unavailableReason: undefined, writeVersion: 'recovered-version', kind: 'permission', options: [{ optionId: 'deny', label: 'Deny' }] }
        : interaction,
    ] : []),
    listInteractions: async () => ({items:interaction ? [detailsReady && interaction.unavailableReason === 'DETAIL_NOT_SYNCHRONIZED' ? {...interaction, unavailableReason:undefined, writeVersion:'recovered-version',kind:'permission',options:[{optionId:'deny',label:'Deny'}]} : interaction] : [],nextCursor:null,projection}),
    respondPermission: async (_ctx, req) => {
      assert.equal(detailsReady, true, 'a new Client must recover interaction details before submission');
      return { interactionId: req.interactionId, state: 'pending' };
    },
    respondQuestion: async () => ({ state: 'applied' }),
    refreshPendingInteractions: async () => { detailsReady = !refreshMissing; return { runtimeId: 'r', conversationId: 'c', recovered: detailsReady ? 1 : 0 }; },
    cancelTurn: async () => { counts.cancels++; return { state: 'requested' }; },
    sendMessageStream(ctx) {
      counts.sends++;
      if (failSend) throw Object.assign(new Error('SECRET-CLOUD-BODY'), { code: 'OUTCOME_UNKNOWN', outcome: 'unknown' });
      let reject, resolve;
      const result = new Promise((yes, no) => { resolve = yes; reject = no; });
      void result.catch(() => {});
      const stopped = () => reject(Object.assign(new Error('stopped'), { code: 'CANCELLED', outcome: 'unknown' }));
      ctx.signal.addEventListener('abort', stopped, { once: true });
      const timer = setTimeout(() => { ctx.signal.removeEventListener('abort', stopped); resolve(terminal(state)); }, delay);
      const accepted = Promise.resolve({ runtimeId: 'r', conversationId: 'c', turnId: 't', messageId: 'u', clientMessageId: 'cm' });
      return {
        accepted, result,
        async *[Symbol.asyncIterator]() {
          try {
            yield { kind: 'message', message: { ...message, revision: '1', blocks: [{ kind: 'text', text: 'remote' }] } };
            yield { kind: 'message', message };
            await result;
          } finally { clearTimeout(timer); }
        },
      };
    },
  };
  const client = {
    buildRuntimeManager: async () => ({ listRuntimes: async () => ({items:[{ runtimeId: 'r', state: 'online' }],nextCursor:null}) }),
    buildAgentManager: async () => ({ listAgents: async () => ({items:[{agentId:'a'}],nextCursor:null,projection}), listAgentModels: async () => ({items:[],nextCursor:null,projection}) }),
    buildConversationManager: async () => conversations,
    buildAttachmentManager: async () => ({ stageAttachment: async () => { counts.staged++; return { attachmentId: 'attachment' }; } }),
  };
  return { counts, withSession: async (profile, action, ctx) => {
    detailsReady = false; // Simulate ephemeral per-Client interaction detail cache.
    profile.bindCredentialOwner({ clientId: 'test', sessionId: 'session', endUserId: 'test-user' });
    try { return await action({ profile, client, context: { signal: ctx.signal, timeout: Math.min(ctx.timeout, 120000) } }); }
    finally { counts.closes++; }
  } };
}

async function invoke(argv, f = fixture(), directory, input = '') {
  directory ||= await mkdtemp(join(tmpdir(), 'wuying-cli-test-'));
  let out = '', err = '';
  const code = await main([...argv, '--data-dir', directory], {
    stdout: { write(s) { out += s; } }, stderr: { write(s) { err += s; } }, stdin: Readable.from([input]), env: {},
  }, { withSession: f.withSession });
  return { code, out, err, events: out.trim().split('\n').filter(Boolean).map(s => JSON.parse(s)), counts: f.counts, directory };
}
const runArgs = ['run', '--runtime', 'r', '--conversation', 'c', '--text', 'do a remote task', '--client-command-id', 'request-1'];

test('runtime query returns a page without a snapshot wrapper or secret data', async () => {
  const r = await invoke(['runtimes', 'list']);
  assert.equal(r.code, 0); assert.deepEqual(r.events[0].data, {items:[{runtimeId:'r',state:'online'}],nextCursor:null}); assert.equal(r.counts.closes, 1);
});
test('completed run emits one JSON result and replaces message snapshots', async () => {
  const r = await invoke(runArgs);
  assert.equal(r.code, 0); assert.equal(r.events.length, 1);
  assert.equal(r.events[0].status, 'completed');
  assert.equal(r.events[0].data.messages.length, 1);
  assert.equal(r.events[0].data.messages[0].blocks[0].text, 'remote result');
  assert.equal(r.events[0].data.resultCoverage, 'complete');
  assert.equal(r.events[0].data.answers[0].state, 'final');
  assert.equal(r.counts.sends, 1); assert.equal(r.counts.cancels, 0);
});
test('no-wait reports acceptance, releases watchers and never cancels remotely', async () => {
  const r = await invoke([...runArgs, '--no-wait'], fixture({ delay: 10000 }));
  assert.equal(r.code, 0); assert.equal(r.events[0].status, 'accepted');
  assert.equal(r.counts.cancels, 0); assert.equal(r.counts.unsubscribes, 1);
});
test('a completed Turn does not falsely claim complete answer coverage', async () => {
  const r = await invoke(runArgs, fixture({ unavailablePresentation: true }));
  assert.equal(r.code, 0); assert.equal(r.events[0].status, 'completed');
  assert.equal(r.events[0].data.resultCoverage, 'partial');
  assert.deepEqual(r.events[0].data.answers, []);
  assert.equal(r.events[0].data.unavailable[0].code, 'UNSUPPORTED');
});
test('JSONL is parseable and ends with the authoritative completed result', async () => {
  const r = await invoke([...runArgs, '--output', 'jsonl']);
  assert.equal(r.code, 0); assert.ok(r.events.some(e => e.type === 'accepted'));
  assert.equal(r.events.at(-1).status, 'completed');
});
test('deadline stops local waiting and returns a recoverable receipt without remote cancellation', async () => {
  const r = await invoke([...runArgs, '--timeout', '1000'], fixture({ delay: 10000 }));
  assert.equal(r.code, 6); assert.equal(r.events[0].error.code, 'TIMEOUT');
  assert.equal(r.events[0].error.details.turnId, 't'); assert.equal(r.counts.cancels, 0);
});
test('same command request resumes waiting without another send', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wuying-resume-')), f = fixture();
  await invoke(runArgs, f, directory);
  const second = await invoke(runArgs, f, directory);
  assert.equal(second.code, 0); assert.equal(second.events[0].status, 'completed'); assert.equal(f.counts.sends, 1);
});
test('unknown send outcomes are redacted and never automatically resent', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wuying-unknown-')), f = fixture({ failSend: true });
  const first = await invoke(runArgs, f, directory), second = await invoke(runArgs, f, directory);
  assert.equal(first.code, 6); assert.equal(second.code, 6); assert.equal(f.counts.sends, 1);
  assert.equal(first.events[0].error.outcome, 'unknown'); assert.ok(!first.out.includes('SECRET-CLOUD-BODY'));
});
test('same command ID cannot change its task input', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wuying-conflict-')), f = fixture();
  await invoke(runArgs, f, directory);
  const r = await invoke(runArgs.map(s => s === 'do a remote task' ? 'different task' : s), f, directory);
  assert.equal(r.events[0].error.code, 'CONFLICT'); assert.equal(f.counts.sends, 1);
});
test('pending interaction exits promptly with ID and version, without auto-approval', async () => {
  const interaction = { turnId: 't', interactionId: 'i', state: 'pending', kind: 'permission', writeVersion: 'v', options: [{ optionId: 'deny', label: 'Deny' }] };
  const r = await invoke(runArgs, fixture({ interaction, delay: 10000 }));
  assert.equal(r.code, 4); assert.equal(r.events[0].error.details.interaction.writeVersion, 'v');
  assert.equal(r.counts.cancels, 0);
});
test('an interaction for a different Turn does not stop this task', async () => {
  const r = await invoke(runArgs, fixture({ interaction: { turnId: 'other', state: 'pending' } }));
  assert.equal(r.code, 0);
});
test('cancel acknowledgment is not presented as a confirmed cancellation', async () => {
  const r = await invoke(['turns', 'cancel', '--runtime', 'r', '--conversation', 'c', '--turn', 't']);
  assert.equal(r.events[0].status, 'cancel_requested'); assert.equal(r.events[0].outcome, 'accepted');
});
test('explicit interaction response preserves pending status', async () => {
  const r = await invoke(['interactions', 'respond', '--runtime', 'r', '--conversation', 'c', '--interaction', 'i', '--expected-version', 'v', '--option', 'deny']);
  assert.equal(r.code, 0); assert.equal(r.events[0].data.state, 'pending');
});
test('interaction recovery explicitly refreshes server-owned details and never invents a writeVersion', async () => {
  const f = fixture({ interaction: { turnId: 't', interactionId: 'i', state: 'pending', unavailableReason: 'DETAIL_NOT_SYNCHRONIZED' } });
  const r = await invoke(['interactions', 'refresh', '--runtime', 'r', '--conversation', 'c'], f);
  assert.equal(r.code, 0); assert.equal(r.events[0].data.recovered, 1);
  assert.ok(r.events[0].data.interactions.projection);
  assert.equal(r.events[0].data.interactions.data[0].writeVersion, 'recovered-version');
  const response = await invoke(['interactions', 'respond', '--runtime', 'r', '--conversation', 'c', '--interaction', 'i', '--expected-version', 'recovered-version', '--option', 'deny'], f);
  assert.equal(response.code, 0); // A separate Client recovered its own details.
  const partial = await invoke(['interactions', 'list', '--runtime', 'r', '--conversation', 'c'], fixture({ refreshMissing: true, interaction: { turnId: 't', interactionId: 'i', state: 'pending', unavailableReason: 'DETAIL_NOT_SYNCHRONIZED' } }));
  assert.equal(partial.events[0].data.items[0].writeVersion, undefined);
});
test('real SDK authCode rejection follows the public business authentication error contract', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ Code: 'InvalidAuthCode', Message: 'SECRET-CLOUD-BODY' }), { status: 400 });
  const directory = await mkdtemp(join(tmpdir(), 'wuying-auth-reject-'));
  let out = '';
  try {
    const code = await main(['runtimes', 'list', '--data-dir', directory], {
      stdout: { write(s) { out += s; } }, stderr: { write() {} },
      env: { WUYING_AUTH_CODE: 'fixture-one-use-code' },
    });
    assert.equal(code, 3); assert.equal(JSON.parse(out).error.code, 'UNAUTHENTICATED');
    assert.ok(!out.includes('SECRET-CLOUD-BODY'));
  } finally { globalThis.fetch = originalFetch; }
});
test('stdin task and regular file attachments use the SDK upload API', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wuying-file-'));
  const { writeFile } = await import('node:fs/promises');
  const file = join(directory, 'attachment.txt'); await writeFile(file, 'local content');
  const r = await invoke(['run', '--runtime', 'r', '--conversation', 'c', '--stdin', '--attach', file], fixture(), directory, 'analyze the attachment');
  assert.equal(r.code, 0); assert.equal(r.counts.staged, 1);
});
test('invalid/missing arguments fail before constructing an SDK session', async () => {
  for (const args of [['run'], [...runArgs, '--bogus'], ['runtimes', 'list', '--output', 'csv'], [...runArgs, '--stdin'], ['runtimes', 'list', '--timeout', '0']]) {
    const r = await invoke(args); assert.equal(r.code, 2); assert.equal(r.counts.closes, 0);
  }
});
test('credentials validation does not infer missing identity or print values', () => {
  assert.throws(() => validateCredentials({ loginToken: 'secret' }), { code: 'INVALID_ARGUMENT' });
  assert.throws(() => validateCredentials({ authCode: 'secret', unknown: 'x' }), { code: 'INVALID_ARGUMENT' });
});
test('private credential file roundtrip and rejection of world-readable secrets', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wuying-profile-')), p = new Profile({ dataDir: dir }, {});
  await p.initialize(); await p.saveCredentials({ loginToken: 'secret', sessionId: 's', endUserId: 'u' });
  assert.equal((await p.credentials()).value.loginToken, 'secret');
  await chmod(join(p.path, 'credentials.json'), 0o644);
  await assert.rejects(p.credentials(), { code: 'LOCAL_PERMISSIONS' });
});
test('profile lock prevents concurrent SDK instances and releases after use', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wuying-lock-')), p = new Profile({ dataDir: dir }, {});
  const release = await p.lock(); await assert.rejects(p.lock(), { code: 'PROFILE_BUSY' });
  await release(); await (await p.lock())();
});
test('receipt files are isolated across login sessions', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wuying-owner-')), p = new Profile({ dataDir: dir }, {});
  await p.initialize(); p.bindCredentialOwner({ clientId: 'c', sessionId: 's1', endUserId: 'u' });
  await p.saveReceipt('id', { accepted: { turnId: 't' } });
  p.bindCredentialOwner({ clientId: 'c', sessionId: 's2', endUserId: 'u' });
  assert.equal(await p.receipt('id'), undefined);
});
test('Codex installer is repeatable and refuses to overwrite unknown Skills', async () => {
  const home = await mkdtemp(join(tmpdir(), 'wuying-codex-'));
  const installed = await installCodex({ scope: 'user' }, home);
  assert.ok((await readFile(installed.skillPath, 'utf8')).includes('name: wuying-remote-desktop'));
  const reference = join(home, '.agents/skills/wuying-remote-desktop/references/cloud-operations.md');
  assert.equal(await readFile(reference, 'utf8'), await readFile(new URL('../skills/wuying-remote-desktop/references/cloud-operations.md', import.meta.url), 'utf8'));
  await installCodex({ scope: 'user' }, home);
  assert.equal(await readFile(reference, 'utf8'), await readFile(new URL('../skills/wuying-remote-desktop/references/cloud-operations.md', import.meta.url), 'utf8'));
  const unknownHome = await mkdtemp(join(tmpdir(), 'wuying-codex-unknown-'));
  await mkdir(join(unknownHome, '.agents/skills/wuying-remote-desktop'), { recursive: true });
  await assert.rejects(installCodex({ scope: 'user' }, unknownHome), { code: 'CONFLICT' });
});
test('real executable fails closed without credentials and prints valid JSON', () => {
  const result = spawnSync(process.execPath, ['bin/wuying.mjs', 'runtimes', 'list'], { cwd: new URL('../', import.meta.url), env: { PATH: process.env.PATH, HOME: tmpdir(), WUYING_CLI_HOME: '/tmp/wuying-no-auth-' + randomSuffix() }, encoding: 'utf8' });
  assert.equal(result.status, 3); assert.equal(JSON.parse(result.stdout).error.code, 'UNAUTHENTICATED');
});
async function heldInput(args, signal) {
  const preload = signal ? ['--import', new URL('./signal-ready.mjs', import.meta.url).href] : [];
  const child = spawn(process.execPath, [...preload, 'bin/wuying.mjs', ...args], { cwd: new URL('../', import.meta.url), stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '', err = '';
  let interrupted = false;
  child.stdout.on('data', s => { out += s; }); child.stderr.on('data', s => {
    err += s;
    if (signal && !interrupted && err.includes('WUYING_TEST_SIGNAL_READY')) {
      interrupted = true; clearTimeout(hardStop);
      hardStop = setTimeout(() => child.kill('SIGKILL'), 5000); child.kill(signal);
    }
  });
  let hardStop = setTimeout(() => child.kill('SIGKILL'), 60000);
  const code = await new Promise(resolve => child.once('close', resolve));
  clearTimeout(hardStop); child.stdin.destroy();
  return { code, result: JSON.parse(out), err };
}
test('SIGTERM interrupts a credential stdin pipe that never reaches EOF', async () => {
  const r = await heldInput(['auth', 'import', '--stdin'], 'SIGTERM');
  assert.equal(r.code, 130); assert.equal(r.result.error.code, 'CANCELLED');
});
test('deadline interrupts a task stdin pipe before any SDK operation', async () => {
  const r = await heldInput(['run', '--runtime', 'r', '--conversation', 'c', '--stdin', '--timeout', '1000']);
  assert.equal(r.code, 6); assert.equal(r.result.error.code, 'TIMEOUT');
});
function randomSuffix() { return Math.random().toString(36).slice(2); }

test('every list command forwards uniform pagination and validates the limit before a session',async()=>{
 for(const [command,method,scope] of [
  [['runtimes','list'],'listRuntimes',{}],
  [['agents','list','--runtime','r'],'listAgents',{runtimeId:'r'}],
  [['models','list','--runtime','r','--agent','a'],'listAgentModels',{runtimeId:'r',agentId:'a'}],
  [['conversations','list','--runtime','r'],'listConversations',{runtimeId:'r'}],
  [['messages','list','--runtime','r','--conversation','c'],'listMessages',{runtimeId:'r',conversationId:'c'}],
  [['interactions','list','--runtime','r','--conversation','c'],'listInteractions',{runtimeId:'r',conversationId:'c',state:'pending'}],
 ]){
  let captured,opened=0;const manager={refreshPendingInteractions:async()=>{},[method]:async(_ctx,req)=>{captured=req;return{items:[],nextCursor:null}}};
  const f={counts:{},withSession:async(_profile,action)=>{opened++;return action({client:{buildRuntimeManager:async()=>manager,buildAgentManager:async()=>manager,buildConversationManager:async()=>manager},context:{}})}};
  const result=await invoke([...command,'--limit','2','--cursor','opaque'],f);
  assert.equal(result.code,0,result.err);assert.deepEqual(captured,{...scope,limit:2,cursor:'opaque'});
  assert.deepEqual(result.events[0].data,{items:[],nextCursor:null});
  const invalid=await invoke([...command,'--limit','101'],f);assert.notEqual(invalid.code,0);assert.equal(opened,1);
 }
});

test('conversation reads select cache or refresh without a second Summary command',async()=>{
 let requested,opened=0;const f={counts:{},withSession:async(_profile,action)=>{opened++;return action({client:{buildConversationManager:async()=>({getConversation:async(_ctx,request)=>{requested=request;return{data:{conversationId:'c'}}}})},context:{}})}};
 const result=await invoke(['conversations','get','--runtime','r','--conversation','c','--consistency','refresh'],f);
 assert.equal(result.code,0,result.err);assert.deepEqual(requested,{runtimeId:'r',conversationId:'c',consistency:'refresh'});
 const invalid=await invoke(['conversations','get','--runtime','r','--conversation','c','--consistency','wrong'],f);assert.notEqual(invalid.code,0);assert.equal(opened,1);
});
