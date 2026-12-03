// Public package boundary: only the root Client is shipped. No network calls.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
assert.deepEqual(Object.keys(pkg.exports), ['.']);
for (const subpath of ['ag-message', 'relay', 'mindcenter']) {
  await assert.rejects(import('@wuying-team/wuying-sdk/' + subpath), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });
}
console.log('root-only package boundary passed');
