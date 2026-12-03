import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

function child(args, options = {}) {
  const r = spawnSync(process.execPath, args, { cwd: new URL('../', import.meta.url), encoding: 'utf8', timeout: 20000, ...options });
  assert.equal(r.status, 0, r.stderr || r.error?.message || r.stdout);
  return JSON.parse(r.stdout.trim());
}
test('real SQLite-backed IndexedDB survives process restart without browser globals', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wuying-idb-test-'));
  const args = ['bin/wuying.mjs', 'doctor', '--offline', '--data-dir', dir];
  const first = child(args), second = child(args);
  assert.equal(first.data.storage.reopened, false); assert.equal(second.data.storage.reopened, true);
  assert.equal(second.data.storage.browserGlobals, false);
});
test('SDK business and IM stores preserve atomicity, checkpoints, identity and receipts with the persistent adapter', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wuying-sdk-idb-test-'));
  const loader = new URL('../../js-sdk/node_modules/tsx/dist/loader.mjs', import.meta.url).href;
  const first = child(['--import', loader, 'test/storage-fixture.mjs', dir, 'write']);
  const second = child(['--import', loader, 'test/storage-fixture.mjs', dir, 'read']);
  assert.equal(first.checkpoint, '1'); assert.equal(second.checkpoint, '1');
  assert.equal(first.instance, second.instance); assert.equal(second.recordCount, 1);
  assert.equal(second.operation, 'pending'); assert.equal(second.receivedSeq, '1');
});
