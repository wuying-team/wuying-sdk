import { mkdtemp, cp, symlink, rm, lstat, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const root = fileURLToPath(new URL('../', import.meta.url));
const sdk = resolve(root, '../js-sdk');
const target = join(root, 'node_modules/@wuying-team/wuying-sdk');
for (const dependency of ['tsup', 'typescript', 'tsx']) {
  try { await lstat(join(sdk, 'node_modules', dependency, 'package.json')); }
  catch { throw new Error('Install SDK build/test dependencies first: npm install --prefix ../js-sdk'); }
}
const targetInfo = await lstat(target);
if (targetInfo.isSymbolicLink()) throw new Error('Run npm install --install-links before building; never overwrite the SDK worktree.');
const temporary = await mkdtemp(join(tmpdir(), 'wuying-cli-sdk-build-'));
const run = (cmd, args, cwd) => {
  const result = spawnSync(cmd, args, { cwd, stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`${cmd} failed (${result.status}).`);
};
try {
  await cp(sdk, temporary, { recursive: true, filter: source => {
    const relative = source.slice(sdk.length).split(/[\\/]/).filter(Boolean);
    return !relative.some(part => ['node_modules', 'dist', 'dist-browser', 'dist-release', '.git'].includes(part)) && !source.endsWith('.zip');
  } });
  await symlink(join(sdk, 'node_modules'), join(temporary, 'node_modules'), 'dir');
  run('npm', ['run', 'build'], temporary);
  run('npm', ['run', 'test:smoke'], temporary);
  await rm(join(target, 'dist'), { recursive: true, force: true });
  await cp(join(temporary, 'dist'), join(target, 'dist'), { recursive: true });
  await rm(join(target, 'dist-browser'), { recursive: true, force: true });
  await cp(join(temporary, 'dist-browser'), join(target, 'dist-browser'), { recursive: true });
  await cp(join(temporary, 'package.json'), join(target, 'package.json'));
  const { readFile } = await import('node:fs/promises');
  // Keep the installed public guides/examples in sync with the isolated build.
  // Copy only explicitly published files, never the entire source documentation tree.
  const manifest = JSON.parse(await readFile(join(temporary, 'package.json'), 'utf8'));
  for (const entry of manifest.files || []) {
    if (typeof entry !== 'string' || !/^(docs|examples)\//.test(entry)) continue;
    if (entry.split(/[\\/]/).includes('..') || /[*?\[\]{}]/.test(entry)) throw new Error('Published SDK documentation requires explicit relative paths.');
    await mkdir(join(target, entry, '..'), { recursive: true });
    await cp(join(temporary, entry), join(target, entry), { recursive: true });
  }
  const digest = createHash('sha256').update(await readFile(join(target, 'dist/index.mjs'))).digest('hex');
  const browserDigest = createHash('sha256').update(await readFile(join(target, 'dist-browser/index.mjs'))).digest('hex');
  const revision = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: sdk, encoding: 'utf8' }).stdout.trim();
  const dirty = Boolean(spawnSync('git', ['status', '--porcelain', '--', 'js-sdk'], { cwd: resolve(sdk, '..'), encoding: 'utf8' }).stdout.trim());
  await mkdir(join(root, 'src'), { recursive: true });
  await writeFile(join(root, 'src/sdk-build.json'), JSON.stringify({ revision, includesUncommittedSource: dirty, esmSha256: digest, browserEsmSha256: browserDigest }, null, 2) + '\n');
  console.log('SDK built in isolation; bundled copy updated.');
} finally { await rm(temporary, { recursive: true, force: true }); }
