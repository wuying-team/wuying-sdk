import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lock = JSON.parse(readFileSync(path.join(root, 'upstream.lock.json'), 'utf8'));
const option = name => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const cache = path.join(root, '.cache');
const run = (cmd, args, options = {}) => {
  const result = spawnSync(cmd, args, { maxBuffer: 256 * 1024 * 1024, ...options });
  if (result.status !== 0) throw new Error(`${cmd} failed (${result.status}): ${String(result.stderr ?? '').slice(0, 500)}`);
  return result.stdout;
};
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');
function manifest(directory, relative = '') {
  return readdirSync(path.join(directory, relative), { withFileTypes: true }).flatMap(entry => {
    if (['node_modules', '.git'].includes(entry.name)) return [];
    const name = path.join(relative, entry.name);
    return entry.isDirectory() ? manifest(directory, name) : entry.isFile() ? [[name, digest(path.join(directory, name))]] : [];
  });
}
function linkDependencies(input) {
  const modules = path.resolve(input);
  const localModules = path.join(root, 'node_modules');
  if (modules === localModules || !existsSync(modules)) throw new Error('Select an existing upstream node_modules directory');
  if (existsSync(localModules) && lstatSync(localModules).isSymbolicLink()) rmSync(localModules);
  mkdirSync(localModules, { recursive: true });
  for (const entry of readdirSync(modules, { withFileTypes: true })) {
    if (entry.name === '.cache' || entry.name.startsWith('.vite')) continue;
    if (entry.name.startsWith('@')) {
      const scope = path.join(localModules, entry.name); mkdirSync(scope, { recursive: true });
      for (const name of readdirSync(path.join(modules, entry.name))) {
        const destination = path.join(scope, name);
        if (!existsSync(destination)) symlinkSync(path.join(modules, entry.name, name), destination, 'dir');
      }
    } else {
      const destination = path.join(localModules, entry.name);
      if (!existsSync(destination)) symlinkSync(path.join(modules, entry.name), destination, 'dir');
    }
  }
  const types = path.join(localModules, '@types'); mkdirSync(types, { recursive: true });
  const store = path.join(modules, '.pnpm');
  const nodeTypes = existsSync(store) && readdirSync(store).find(name => name.startsWith('@types+node@'));
  if (nodeTypes && !existsSync(path.join(types, 'node'))) symlinkSync(path.join(store, nodeTypes, 'node_modules/@types/node'), path.join(types, 'node'), 'dir');
  const esbuild = path.join(store, 'esbuild@0.25.12/node_modules/esbuild');
  if (!existsSync(path.join(localModules, 'esbuild')) && existsSync(esbuild)) symlinkSync(esbuild, path.join(localModules, 'esbuild'), 'dir');
  const snapshotModules = path.join(cache, 'shell', 'node_modules');
  if (!existsSync(snapshotModules)) symlinkSync(localModules, snapshotModules, 'dir');
  console.log('Using existing dependencies read-only; demo caches stay in the demo directory.');
}
if (option('link-dependencies')) {
  linkDependencies(option('link-dependencies'));
} else if (process.argv.includes('--verify')) {
  const saved = JSON.parse(readFileSync(path.join(cache, 'source-manifest.json'), 'utf8'));
  if (saved.commits?.shell !== lock.shellCommit || saved.commits?.sdk !== lock.sdkCommit) {
    throw new Error('Cached source commits do not match upstream.lock.json; run prepare:local again');
  }
  const recorded = saved.files;
  let count = 0;
  for (const [directory, entries] of Object.entries(recorded)) {
    for (const [name, expected] of entries) {
      // TanStack's route tree is a generated build artifact, never source.
      if (name === 'src/routeTree.gen.ts') continue;
      if (digest(path.join(cache, directory, name)) !== expected) throw new Error(`Upstream snapshot changed: ${directory}/${name}`);
      count++;
    }
  }
  console.log(`Verified ${count} pinned upstream source files; no source patches.`);
} else {
  const shellRepo = option('shell-repo') || process.env.AGENTSHELL_SOURCE_REPO;
  const sdkRepo = option('sdk-repo') || process.env.WUYING_SDK_SOURCE_REPO;
  if (!shellRepo || !sdkRepo) throw new Error('Set AGENTSHELL_SOURCE_REPO and WUYING_SDK_SOURCE_REPO, or use --shell-repo=... --sdk-repo=...');
  mkdirSync(cache, { recursive: true });
  const sources = [
    ['shell', shellRepo, lock.shellCommit, ['src', 'public', 'packages', 'patches', 'src-tauri/resources/suites', 'src-tauri/resources/third-party', 'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'tsconfig.json', 'tsconfig.node.json', 'index.html']],
    ['sdk', sdkRepo, lock.sdkCommit, ['wuying-sdk-nodejs']],
  ];
  const recorded = {};
  for (const [name, repo, commit, paths] of sources) {
    run('git', ['-C', repo, 'cat-file', '-e', `${commit}^{commit}`]);
    const destination = path.join(cache, name);
    // Only replace this demo's disposable generated snapshot, never an upstream checkout.
    rmSync(destination, { recursive: true, force: true });
    mkdirSync(destination, { recursive: true });
    const archive = run('git', ['-C', repo, 'archive', '--format=tar', commit, '--', ...paths]);
    run('tar', ['-xf', '-', '-C', destination], { input: archive });
    recorded[name] = manifest(destination);
    console.log(`Exported ${name} ${commit.slice(0, 12)} (${recorded[name].length} files)`);
  }
  writeFileSync(path.join(cache, 'source-manifest.json'), JSON.stringify({
    schemaVersion: 1, commits: { shell: lock.shellCommit, sdk: lock.sdkCommit }, files: recorded,
  }));
  if (process.argv.includes('--reuse-dependencies')) {
    linkDependencies(path.resolve(shellRepo, 'node_modules'));
  }
}
