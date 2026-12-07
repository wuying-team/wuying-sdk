import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyCompatibilityTransform, extensionId, transforms, transformSourceFiles } from '../sdk-compat/caller-identities.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cache = path.join(root, '.cache');
const source = path.join(cache, 'sdk/wuying-sdk-nodejs');
const outputRoot = path.join(cache, 'sdk-compat');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const lockPath = path.join(cache, 'sdk-compat.prepare-lock');
mkdirSync(cache, { recursive: true });
const until = Date.now() + 30_000;
for (;;) {
  try { mkdirSync(lockPath); break; }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    if (Date.now() >= until) throw new Error('SDK compatibility preparation is busy; inspect its task-local lock before retrying');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
  }
}
let stage;
try {
  writeFileSync(path.join(lockPath, 'owner.json'), JSON.stringify({ pid: process.pid }));
  const lock = JSON.parse(readFileSync(path.join(root, 'upstream.lock.json'), 'utf8'));
  const sourceManifest = JSON.parse(readFileSync(path.join(cache, 'source-manifest.json'), 'utf8'));
  if (sourceManifest.commits?.sdk !== lock.sdkCommit) throw new Error('Pinned SDK snapshot does not match upstream.lock.json');
  // Verify every untouched base file before deriving or reusing an overlay.
  const sources = new Map();
  for (const [name, expected] of sourceManifest.files.sdk) {
    if (!name.startsWith('wuying-sdk-nodejs/')) throw new Error('Unexpected SDK manifest path');
    const relative = name.slice('wuying-sdk-nodejs/'.length);
    if (path.isAbsolute(relative) || relative.split(/[\\/]/).includes('..')) throw new Error('Invalid SDK manifest path');
    const file = path.join(source, relative);
    if (!lstatSync(file).isFile() || hash(readFileSync(file)) !== expected) throw new Error(`Pinned SDK source changed: ${name}`);
    sources.set(relative, expected);
  }
  const patches = transforms.map(transform => {
    const before = readFileSync(path.join(source, transform.file), 'utf8');
    const after = applyCompatibilityTransform(transform, before);
    return { file: transform.file, before, after };
  });
  const transformSources = transformSourceFiles.map(file => ({ file, sha256: hash(readFileSync(path.join(root, file))) }));
  const manifest = {
    schemaVersion: 1, extensionId, sdkCommit: lock.sdkCommit,
    transformSha256: hash(JSON.stringify(transformSources)), transformSources,
    files: patches.map(patch => ({ file: patch.file, baseSha256: hash(patch.before), derivedSha256: hash(patch.after) })),
  };
  const expectedManifest = JSON.stringify(manifest, null, 2) + '\n';
  const expected = new Map(sources);
  for (const patch of patches) expected.set(patch.file, hash(patch.after));
  function verify(directory) {
    try {
      const entries = readdirSync(directory).sort();
      if (entries.join('\0') !== ['manifest.json', 'wuying-sdk-nodejs'].join('\0') ||
          !lstatSync(path.join(directory, 'manifest.json')).isFile() ||
          !lstatSync(path.join(directory, 'wuying-sdk-nodejs')).isDirectory()) return false;
      if (readFileSync(path.join(directory, 'manifest.json'), 'utf8') !== expectedManifest) return false;
      const sdkRoot = path.join(directory, 'wuying-sdk-nodejs');
      const observed = new Set();
      const visit = relative => {
        for (const entry of readdirSync(path.join(sdkRoot, relative), { withFileTypes: true })) {
          const name = relative ? `${relative}/${entry.name}` : entry.name;
          if (entry.isDirectory()) visit(name);
          else if (entry.isFile() && expected.has(name) && hash(readFileSync(path.join(sdkRoot, name))) === expected.get(name)) observed.add(name);
          else throw new Error('Unexpected compatibility cache file');
        }
      };
      visit('');
      return observed.size === expected.size;
    } catch { return false; }
  }
  if (verify(outputRoot)) {
    console.log(`Verified and reused ${extensionId}: ${expected.size} files, no source/cache rewrite.`);
  } else {
    if (process.argv.includes('--verify')) throw new Error('SDK compatibility cache differs; run prepare-sdk-compat.mjs');
    stage = mkdtempSync(path.join(cache, 'sdk-compat-stage-'));
    const stageSDK = path.join(stage, 'wuying-sdk-nodejs');
    mkdirSync(stageSDK);
    // Copy only tracked manifest files, never untracked data or dependency links.
    for (const relative of sources.keys()) {
      const destination = path.join(stageSDK, relative);
      mkdirSync(path.dirname(destination), { recursive: true });
      copyFileSync(path.join(source, relative), destination);
    }
    for (const patch of patches) writeFileSync(path.join(stageSDK, patch.file), patch.after);
    writeFileSync(path.join(stage, 'manifest.json'), expectedManifest);
    if (!verify(stage)) throw new Error('Generated SDK compatibility cache did not verify');
    let backup;
    if (existsSync(outputRoot)) {
      backup = mkdtempSync(path.join(cache, 'sdk-compat-retired-'));
      renameSync(outputRoot, path.join(backup, 'sdk-compat'));
    }
    try { renameSync(stage, outputRoot); stage = undefined; }
    catch (error) {
      if (backup) {
        renameSync(path.join(backup, 'sdk-compat'), outputRoot);
        rmSync(backup, { recursive: true, force: true });
      }
      throw error;
    }
    if (backup) rmSync(backup, { recursive: true, force: true });
    console.log(`Prepared ${extensionId}: ${patches.length} additive files; pinned SDK source unchanged.`);
  }
} finally {
  if (stage) rmSync(stage, { recursive: true, force: true });
  rmSync(lockPath, { recursive: true, force: true });
}
