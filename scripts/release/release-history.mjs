import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstat, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

export const UNITS = ['js-sdk', 'cli', 'java-sdk', 'go-mobile'];
export const BATCH = /^\d{8}\.[1-9]\d*$/;
export const ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
export const SHA = /^[0-9a-f]{64}$/;
export const COMMIT = /^(?!0{40}$)[0-9a-f]{40}$/;
const CONFIG = JSON.parse(readFileSync(new URL('./release-units.json', import.meta.url)));
const REQUIRED_CHANNELS = Object.fromEntries(Object.entries(CONFIG.units).map(([unit, value]) => [unit, value.channels]));
const V2_VALIDATOR = fileURLToPath(new URL('./release-v2.py', import.meta.url));
export const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
export function requireValue(ok, message) { if (!ok) throw new Error(message); }
export const key = (id, unit) => `${id}\0${unit}`;

export function relativeFile(value) {
  requireValue(typeof value === 'string' && value.length < 512 && !value.includes('\\')
    && !value.includes('\0') && !path.posix.isAbsolute(value)
    && value.length > 0 && value === path.posix.normalize(value) && !value.split('/').some((p) => p === '..' || p === '.' || !p), '文件路径非法');
  return value;
}

export async function readSafe(root, relative, { optional = false } = {}) {
  relativeFile(relative);
  let current = path.resolve(root);
  for (const part of relative.split('/')) {
    current = path.join(current, part);
    let info;
    try { info = await lstat(current); } catch (error) {
      if (optional && error.code === 'ENOENT') return undefined;
      throw error;
    }
    requireValue(!info.isSymbolicLink(), `文件路径不允许链接：${relative}`);
  }
  const info = await lstat(current);
  requireValue(info.isFile() && info.size <= 4 * 1024 * 1024, `文件类型或大小非法：${relative}`);
  return readFile(current);
}

export function validateBatch(plan, filename) {
  requireValue(plan.schemaVersion === 1 && plan.repository === 'wuying-team/wuying-sdk'
    && BATCH.test(plan.batchId) && filename === `releases/${plan.batchId}.json`
    && plan.status === 'planned' && Array.isArray(plan.packages) && plan.packages.length > 0
    && Array.isArray(plan.fragments) && plan.fragments.length > 0, `发布计划身份非法：${filename}`);
  const units = new Set();
  for (const unit of plan.packages) {
    requireValue(UNITS.includes(unit.unit) && !units.has(unit.unit)
      && typeof unit.name === 'string' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(unit.version), '发布单元重复或版本非法');
    if (!plan.initialRelease) {
      requireValue(plan.releaseTag === `release/${plan.batchId}` && unit.tag === plan.releaseTag
        && typeof unit.publishRequired === 'boolean' && Array.isArray(unit.requiredChannels)
        && new Set(unit.requiredChannels).size === unit.requiredChannels.length
        && JSON.stringify(unit.requiredChannels) === JSON.stringify(unit.publishRequired ? REQUIRED_CHANNELS[unit.unit] : []), '批次标签或渠道非法');
    }
    units.add(unit.unit);
  }
  const ids = new Set();
  for (const fragment of plan.fragments) {
    requireValue(ID.test(fragment.id) && !ids.has(fragment.id) && fragment.path === `.changes/${fragment.id}.md`
      && SHA.test(fragment.sha256) && Array.isArray(fragment.includedUnits) && fragment.includedUnits.length > 0
      && new Set(fragment.includedUnits).size === fragment.includedUnits.length
      && fragment.includedUnits.every((unit) => units.has(unit)), '计划片段身份非法');
    ids.add(fragment.id);
  }
  return plan;
}

// 生产使用固定 Git 提交；纯文件读取仅供离线夹具及当前计划正文校验。
export async function historyIndex(root, { ref, excludeBatch, onRead = () => {} } = {}) {
  let names;
  const read = async (name) => {
    onRead(name);
    if (!ref) return readSafe(root, name);
    requireValue(COMMIT.test(ref), '历史来源必须是完整提交');
    const type = execFileSync('git', ['ls-tree', ref, '--', name], { cwd: root, encoding: 'utf8' });
    requireValue(type.startsWith('100644 blob ') || type.startsWith('100755 blob '), '历史记录不是普通文件');
    return execFileSync('git', ['show', `${ref}:${name}`], { cwd: root, maxBuffer: 4 * 1024 * 1024 });
  };
  if (ref) {
    requireValue(COMMIT.test(ref), '历史来源必须是完整提交');
    names = execFileSync('git', ['ls-tree', '-r', '--name-only', ref, '--', 'releases'], { cwd: root, encoding: 'utf8' }).trim().split('\n');
  } else {
    let entries;
    try { entries = await readdir(path.join(root, 'releases')); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      entries = [];
    }
    names = entries.map((name) => `releases/${name}`);
    for (const batch of entries.filter((name) => BATCH.test(name))) {
      for (const file of await readdir(path.join(root, 'releases', batch))) {
        if (['plan.json', 'result.json'].includes(file)) names.push(`releases/${batch}/${file}`);
      }
    }
    const archiveRoot = path.join(root, 'releases/archive');
    try {
      for (const batch of await readdir(archiveRoot)) {
        if (BATCH.test(batch)) names.push(`releases/archive/${batch}/manifest.json`);
      }
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const plans = new Map(), consumed = new Map(), identities = new Map(), archives = new Map(), completed = new Map();
  const batchOf = (name) => name.match(/^releases\/(\d{8}\.[1-9]\d*)/)[1];
  const planNames = names.filter((name) => /^releases\/\d{8}\.[1-9]\d*(?:\.json|\/plan\.json)$/.test(name));
  for (const name of planNames.sort((a, b) => batchOf(a).localeCompare(batchOf(b), 'en', { numeric: true }))) {
    const bytes = await read(name);
    const value = JSON.parse(bytes);
    if (value.status === 'draft') continue;
    let plan = value, result, resultSha256;
    if (name.endsWith('/plan.json')) {
      const resultPath = name.replace(/plan\.json$/, 'result.json');
      if (names.includes(resultPath)) {
        const resultBytes = await read(resultPath);
        result = JSON.parse(resultBytes);
        resultSha256 = hash(resultBytes);
      }
      try {
        execFileSync('python3', [V2_VALIDATOR, 'verify-history-stdin'], {
          input: JSON.stringify({ batchId: batchOf(name), planBase64: bytes.toString('base64'), result }),
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      } catch {
        throw new Error(`v2 历史 Plan/Result 校验失败：${name}`);
      }
    } else plan = validateBatch(value, name);
    requireValue(!plans.has(plan.batchId), `同一批次同时存在多份计划：${plan.batchId}`);
    plans.set(plan.batchId, { plan, sha256: hash(bytes), path: name, result, resultSha256 });
    if (result?.status === 'completed') completed.set(plan.batchId, result);
    for (const fragment of plan.fragments) {
      const old = identities.get(fragment.id);
      requireValue(!old || old === fragment.sha256, `旧片段摘要改变：${fragment.id}`);
      identities.set(fragment.id, fragment.sha256);
      for (const unit of fragment.includedUnits) {
        const id = key(fragment.id, unit);
        requireValue(!consumed.has(id), `片段单元重复纳入批次：${fragment.id}/${unit}`);
        consumed.set(id, { ...fragment, batchId: plan.batchId, planSha256: hash(bytes), excluded: plan.batchId === excludeBatch });
      }
    }
  }
  for (const name of names.filter((name) => /^releases\/archive\/\d{8}\.[1-9]\d*\/manifest\.json$/.test(name)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))) {
    const manifest = JSON.parse(await read(name));
    requireValue(manifest.schemaVersion === 1 && name === `releases/archive/${manifest.batchId}/manifest.json`
      && Array.isArray(manifest.fragments) && manifest.fragments.length > 0
      && Array.isArray(manifest.evidence) && manifest.evidence.length > 0
      && manifest.evidence.every((item) => SHA.test(item.sha256)
        && item.path === `releases/archive/${manifest.batchId}/evidence/${item.sha256}.json`), '归档清单身份非法');
    for (const fragment of manifest.fragments) {
      requireValue(ID.test(fragment.id) && fragment.path === `.changes/${fragment.id}.md`
        && fragment.archivePath === `releases/archive/${manifest.batchId}/fragments/${fragment.id}.md`
        && identities.get(fragment.id) === fragment.sha256 && !archives.has(fragment.id)
        && Array.isArray(fragment.units) && fragment.units.length > 0
        && new Set(fragment.units).size === fragment.units.length
        && Array.isArray(fragment.batches) && fragment.batches.length === fragment.units.length
        && fragment.units.every((unit) => {
          const matches = fragment.batches.filter((item) => item.unit === unit);
          return UNITS.includes(unit) && matches.length === 1
            && consumed.get(key(fragment.id, unit))?.batchId === matches[0].batchId;
        }), '归档映射与历史计划冲突');
      archives.set(fragment.id, { ...fragment, manifestPath: name });
    }
  }
  return { plans, consumed, identities, archives, completed };
}

export async function fragmentBytes(root, fragment, index) {
  const active = await readSafe(root, fragment.path, { optional: true });
  const archived = index.archives.get(fragment.id);
  requireValue(!(active && archived), `旧分支带回已归档片段：${fragment.id}`);
  const bytes = active ?? (archived && await readSafe(root, archived.archivePath));
  requireValue(bytes && hash(bytes) === fragment.sha256, `片段缺失或摘要改变：${fragment.id}`);
  return bytes;
}
