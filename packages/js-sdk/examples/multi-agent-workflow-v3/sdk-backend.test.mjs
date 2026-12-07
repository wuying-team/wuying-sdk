import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {errorSummary} from './workflow.mjs';

async function fixture(t, bundle) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'wuying-sdk-loader-'));
  t.after(() => fs.rm(root, {recursive:true, force:true}));
  const entry = path.join(root, 'examples/multi-agent-workflow-v3/sdk-backend.mjs');
  await fs.mkdir(path.dirname(entry), {recursive:true});
  await fs.copyFile(new URL('./sdk-backend.mjs', import.meta.url), entry);
  if (bundle !== undefined) {
    const file = path.join(root, 'dist-browser/v3/index.mjs');
    await fs.mkdir(path.dirname(file), {recursive:true});
    await fs.writeFile(file, bundle);
  }
  return import(pathToFileURL(entry).href);
}

test('missing browser bundle produces an actionable local SDK error without Gateway blame', async t => {
  const {createDemoClient} = await fixture(t);
  await assert.rejects(createDemoClient('node', {authCode:'fixture'}), error => {
    assert.equal(error.code, 'SDK_UNAVAILABLE');
    assert.equal(error.outcome, 'not_started');
    assert.equal(error.retryable, false);
    const text = errorSummary(error);
    assert.match(text, /npm run build:demo:v3/);
    assert.doesNotMatch(text, /Gateway|ERR_MODULE_NOT_FOUND|fixture/);
    return true;
  });
});

test('module evaluation errors are redacted while Client errors retain their original semantics', async t => {
  const broken = await fixture(t, `throw new Error('private-module-error');`);
  await assert.rejects(broken.createDemoClient('node', {}), error => {
    assert.equal(error.code, 'SDK_UNAVAILABLE');
    assert.doesNotMatch(JSON.stringify(error) + errorSummary(error), /private-module-error/);
    assert.equal(error.cause, undefined);
    return true;
  });
  const working = await fixture(t, `export const Client = {create(options) { throw Object.assign(new Error('UNAUTHENTICATED'), {code:'UNAUTHENTICATED',outcome:'not_started',traceId:options.traceId}); }};`);
  await assert.rejects(working.createDemoClient('node', {traceId:'auth-request'}), error => {
    assert.equal(error.code, 'UNAUTHENTICATED');
    assert.equal(error.traceId, 'auth-request');
    return true;
  });
});
