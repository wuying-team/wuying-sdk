import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

// CI-only build: better-sqlite3 13 ships prebuilds and has no install hook.
// npm_config_build_from_source alone neither builds nor changes loader priority.
const require = createRequire(import.meta.url);
const root = dirname(require.resolve('better-sqlite3/package.json'));
assert.equal(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version, '13.0.3',
  'Revalidate the native SQLite build before changing better-sqlite3 versions.');
assert(process.env.npm_execpath, 'Run with npm run ci:build-native-sqlite.');
const npmRequire = createRequire(process.env.npm_execpath);
const nodeGyp = npmRequire.resolve('node-gyp/bin/node-gyp.js');
const headers = process.env.npm_config_nodedir;
assert(headers && existsSync(join(headers, 'include/node/common.gypi')),
  'npm_config_nodedir must point to the installed Node prefix with headers.');
const build = spawnSync(process.execPath, [nodeGyp, 'rebuild', '--release', '--force_build=1', `--nodedir=${headers}`],
  { cwd: root, stdio: 'inherit' });
if (build.error) throw build.error;
assert.equal(build.status, 0, 'Native SQLite source compilation failed.');

const { getPrebuildPath } = require(join(root, 'lib/binding.js'));
const prebuild = getPrebuildPath();
// The package loader checks prebuilds before build/Release, even after rebuilding.
// Remove only the current host prebuild in this CI installation.
if (prebuild) rmSync(prebuild);
assert.equal(getPrebuildPath(), null);
const Database = require('better-sqlite3');
const db = new Database(':memory:');
try {
  assert.equal(db.prepare('select 1 as value').get().value, 1);
  console.log(`SQLite source build loaded: ${process.platform}/${process.arch}`);
} finally { db.close(); }
