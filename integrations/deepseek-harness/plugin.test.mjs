import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import { apply, invokeCli } from './plugin.mjs';

const config = { nodePath: process.execPath, cliPath: fileURLToPath(new URL('./fake-cli.mjs', import.meta.url)), dataDir: join(tmpdir(),'dsh-plugin-test-data'), profile: 'test', waitMs: 1000, sourceRuntimeId: 'source', runtimeAllowlist: ['target'] };
const exec = () => ({ signal: new AbortController().signal });
function tools() { const registered = new Map(); apply({ tools: { register(t) { registered.set(t.name, t); } }, systemPrompt: { section() {} } }, config); return registered; }

test('uses fixed argv without shell expansion and sends the task through stdin', async () => {
  const t = tools().get('wuying_task_start');
  const input = 'Read only: $(touch /tmp/should-not-exist); `whoami` & echo';
  const result = JSON.parse(await t.execute({ runtime: 'target', conversation: 'conv-1', commandId: 'stable-1', input }, exec()));
  assert.equal(result.data.input, input);
  assert.ok(!result.data.args.includes(input));
  assert.deepEqual(result.data.args.slice(-8), ['--runtime', 'target', '--conversation', 'conv-1', '--stdin', '--client-command-id', 'stable-1', '--no-wait']);
});
test('rejects source desktop, unapproved targets and argument injection before starting CLI', async () => {
  const t = tools().get('wuying_agents_list');
  await assert.rejects(t.execute({ runtime: 'source' }, exec()), /another desktop/);
  await assert.rejects(t.execute({ runtime: 'other' }, exec()), /allowlist/);
  await assert.rejects(t.execute({ runtime: '--profile=evil' }, exec()), /Invalid/);
  await assert.rejects(t.execute({ runtime: 'target', command: 'arbitrary' }, exec()), /Unexpected/);
});
test('preserves task identity on invalid or oversized CLI responses', async () => {
  for (const mode of ['invalid', 'large']) {
    const result = JSON.parse(await invokeCli(config, [mode], { references: { commandId: 'keep-this-id' } }));
    assert.equal(result.status, 'error'); assert.equal(result.error.outcome, 'unknown');
    assert.equal(result.references.commandId, 'keep-this-id');
  }
});
test('local abort drains and closes the CLI, without issuing remote cancellation', async () => {
  const c = new AbortController();
  const pending = invokeCli(config, ['hang'], { signal: c.signal, references: { turn: 'turn-original' } });
  setTimeout(() => c.abort(), 100);
  const result = JSON.parse(await pending);
  assert.equal(result.error.code, 'CLI_OUTCOME_UNKNOWN');
  assert.match(result.error.message, /remote task may continue/);
  assert.equal(result.references.turn, 'turn-original');
});
test('cancel targets the exact remote turn', async () => {
  const t = tools().get('wuying_task_cancel');
  const result = JSON.parse(await t.execute({ runtime: 'target', conversation: 'conv-1', turn: 'turn-1' }, exec()));
  assert.deepEqual(result.data.args.slice(-8), ['turns', 'cancel', '--runtime', 'target', '--conversation', 'conv-1', '--turn', 'turn-1']);
});
test('preserves actual CLI acceptance, completion, cancellation and future statuses', async () => {
  for (const status of ['succeeded', 'accepted', 'completed', 'cancel_requested', 'already_terminal', 'future_state']) {
    const result = JSON.parse(await invokeCli(config, [`status:${status}`]));
    assert.equal(result.status, status);
  }
});
test('real packaged CLI auth status succeeds with synthetic environment credentials without network', async () => {
  const original = process.env.WUYING_CREDENTIALS;
  process.env.WUYING_CREDENTIALS = JSON.stringify({ authCode: 'synthetic-offline-test', clientId: 'offline-test' });
  try {
    const result = JSON.parse(await invokeCli({ ...config, cliPath: fileURLToPath(new URL('./wuying-current.mjs', import.meta.url)) }, ['auth', 'status']));
    assert.equal(result.status, 'succeeded');
    assert.equal(result.data.source, 'environment');
    assert.equal(result.data.verifiedOnline, false);
  } finally { if (original === undefined) delete process.env.WUYING_CREDENTIALS; else process.env.WUYING_CREDENTIALS = original; }
});
test('DSH ABORTED content preserves remote recovery identity without changing the error flag', () => {
  const t = tools().get('wuying_task_start');
  const result = { isError: true, error: { info: { code: 'ABORTED' } } };
  const content = t.finalizeContent({ arguments: { runtime: 'target', conversation: 'conv-1', commandId: 'original', input: 'private-task' } }, result);
  const shown = JSON.parse(content[0].text);
  assert.equal(shown.references.commandId, 'original');
  assert.equal(result.isError, true);
  assert.match(shown.error.message, /remote task may continue/);
  assert.ok(!content[0].text.includes('private-task'));
  assert.equal(t.finalizeContent({ arguments: {} }, { isError: true, error: { info: { code: 'ABORTED_BEFORE_DISPATCH' } } }), undefined);
});
