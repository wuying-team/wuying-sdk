#!/usr/bin/env node
// 版本与片段只在内网规划；默认只写预演产物，不修改源码或远端。
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { listFragmentFiles, validateFragmentText } from './change-fragment.mjs';
import { BATCH, COMMIT, UNITS, fragmentBytes, hash, historyIndex, key, readSafe, requireValue, validateBatch } from './release-history.mjs';

const SCRIPT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CONFIG = JSON.parse(await readSafe(SCRIPT_ROOT, 'scripts/release/release-units.json'));
const encode = (value) => Buffer.from(JSON.stringify(value, null, 2) + '\n');
const completionPath = (batch) => `.aoneci/release-evidence/${batch}.json`;
const rank = { none: 0, patch: 1, minor: 2, major: 3 };

export function versionParts(value) {
  requireValue(typeof value === 'string' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value), `正式版本非法：${value}`);
  const parts = value.split('.').map(Number);
  requireValue(parts.every(Number.isSafeInteger), '版本数字超出安全范围');
  return parts;
}
export function bumpVersion(value, bump) {
  const parts = versionParts(value);
  requireValue(Object.hasOwn(rank, bump), '升级级别非法');
  const increment = (index) => {
    requireValue(Number.isSafeInteger(parts[index] + 1), '升级后的版本数字超出安全范围');
    return parts[index] + 1;
  };
  if (bump === 'major') return `${increment(0)}.0.0`;
  if (bump === 'minor') return `${parts[0]}.${increment(1)}.0`;
  if (bump === 'patch') return `${parts[0]}.${parts[1]}.${increment(2)}`;
  return value;
}

function sourceDate(root, source) {
  const timestamp = Number(execFileSync('git', ['show', '-s', '--format=%ct', source], { cwd: root, encoding: 'utf8' }).trim());
  requireValue(Number.isSafeInteger(timestamp) && timestamp > 0, '来源提交时间非法');
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date(timestamp * 1000));
  const field = (type) => parts.find((item) => item.type === type)?.value;
  return `${field('year')}${field('month')}${field('day')}`;
}

export async function discover({ root, source, historyRef = source }) {
  requireValue(COMMIT.test(source), '必须指定完整来源提交');
  const index = await historyIndex(root, { ref: historyRef });
  const pending = [];
  for (const file of await listFragmentFiles(root)) {
    const relative = path.relative(root, file).split(path.sep).join('/');
    const bytes = await readSafe(root, relative);
    const checked = validateFragmentText(bytes.toString(), relative);
    requireValue(!checked.errors.length, `${relative}：${checked.errors.join('；')}`);
    const id = path.basename(file, '.md'), sha256 = hash(bytes);
    requireValue(!index.archives.has(id), `旧分支带回已归档片段：${id}`);
    requireValue(!index.identities.has(id) || index.identities.get(id) === sha256, `旧片段摘要改变：${id}`);
    const packages = Object.fromEntries(Object.entries(checked.fragment.packages)
      .filter(([unit]) => !index.consumed.has(key(id, unit))));
    if (Object.keys(packages).length) pending.push({ id, path: relative, sha256, packages });
  }
  const selected = new Set();
  for (const fragment of pending) {
    for (const [unit, bump] of Object.entries(fragment.packages)) if (bump !== 'none') selected.add(unit);
  }
  const previousCli = [...index.plans.values()].some(({ plan }) => plan.packages.some((item) => item.unit === 'cli'));
  if (selected.has('js-sdk') && previousCli) selected.add('cli');
  const units = UNITS.filter((unit) => selected.has(unit));
  const date = sourceDate(root, source);
  const sequence = Math.max(0, ...[...index.plans.keys()]
    .filter((batch) => batch.startsWith(date + '.')).map((batch) => Number(batch.split('.')[1]))) + 1;
  return {
    schemaVersion: 1,
    status: units.length ? 'release-required' : 'no-release',
    sourceCommit: source,
    batchId: units.length ? `${date}.${sequence}` : null,
    selectedUnits: units,
    fragmentCount: pending.length,
    fragments: pending,
  };
}

export async function packageMetadata(root, unit, config = CONFIG) {
  const definition = config.units[unit];
  requireValue(definition && UNITS.includes(unit), '发布单元非法');
  const bytes = await readSafe(root, definition.versionFile, { optional: definition.kind === 'source' });
  if (definition.kind === 'npm') {
    const value = JSON.parse(bytes);
    requireValue(value.name === definition.name, '源码包名与配置不一致');
    versionParts(value.version);
    return { version: value.version, bytes, value, definition };
  }
  if (definition.kind === 'maven') {
    const text = bytes.toString();
    const header = text.slice(0, text.indexOf('<properties>') === -1 ? text.length : text.indexOf('<properties>'));
    const fields = ['groupId', 'artifactId', 'version'].map((name) => header.match(new RegExp(`<${name}>([^<]+)</${name}>`))?.[1]);
    requireValue(`${fields[0]}:${fields[1]}` === definition.name, 'Java 坐标不一致');
    const version = fields[2]?.replace(/-SNAPSHOT$/, '');
    versionParts(version);
    return { version, bytes, value: fields[2], definition };
  }
  const module = (await readSafe(root, `${definition.directory}/go.mod`)).toString().match(/^module\s+(\S+)\s*$/m)?.[1];
  requireValue(module === definition.name, 'Go 模块路径不一致');
  const version = bytes?.toString().trim();
  if (version) versionParts(version);
  return { version, bytes, definition };
}

// A CLI-only request must never implicitly authorize more packages.
const RENEWALS = {
  reauthorize: { purpose: 'reauthorize-unpublished-cli', units: ['cli'] },
  'reauthorize-mixed': { purpose: 'reauthorize-unpublished-js-cli-go-mobile', units: ['js-sdk', 'cli', 'go-mobile'] },
};

export async function reauthorize({ root, source, batch, historyRef, gitRoot = root, operation = 'reauthorize' }) {
  requireValue(COMMIT.test(source) && BATCH.test(batch) && Object.hasOwn(RENEWALS, operation), '重新授权来源或批次非法');
  const { purpose, units } = RENEWALS[operation];
  const mixed = operation === 'reauthorize-mixed';
  const index = await historyIndex(root, { ref: historyRef });
  const entry = index.plans.get(batch);
  requireValue(entry && !entry.result && !index.completed.has(batch), '重新授权必须引用尚未完成的原批次');
  requireValue(![...index.archives.values()].some((item) => item.batches.some((binding) => binding.batchId === batch)),
    '原批次已有完成归档，不能重新授权');
  const plan = entry.plan;
  requireValue(plan.schemaVersion === 1 && plan.initialRelease === false && plan.packages.length === units.length
    && plan.packages.every((item, i) => item.unit === units[i] && item.publishRequired === true),
  mixed ? '混合重新授权只支持 JS SDK、CLI、Go 移动端全部发布的批次' : '重新授权只支持 CLI 单独发布批次');
  for (const unit of units) {
    const latest = [...index.plans.values()].findLast(({ plan }) => plan.packages.some((item) => item.unit === unit));
    requireValue(latest === entry, `${unit} 已有更新批次，不能重新授权`);
  }
  const planPath = `releases/${batch}.json`;
  const git = (...args) => execFileSync('git', args, { cwd: gitRoot, encoding: 'utf8' }).trim();
  const blob = (ref, file) => execFileSync('git', ['show', `${ref}:${file}`], { cwd: gitRoot, maxBuffer: 4 * 1024 * 1024 });
  const admitted = git('log', '--first-parent', '--diff-filter=A', '--format=%H', source, '--', planPath).split('\n');
  requireValue(admitted.length === 1 && COMMIT.test(admitted[0]), '原计划缺少唯一纳入提交');
  const first = admitted[0];
  let approved = blob(first, planPath);
  if (mixed && plan.preparation?.completedSha256 !== undefined) {
    const evidence = await readSafe(root, completionPath(batch), { optional: true });
    requireValue(evidence && hash(evidence) === plan.preparation.completedSha256, '内网完成回执缺失或摘要改变');
    if (hash(approved) !== entry.sha256) {
      // Only the reviewed move from inline receipts to their exact private bytes is equivalent.
      const original = JSON.parse(approved);
      const { completed, ...preparation } = original.preparation;
      requireValue(encode(original).equals(approved) && !Object.hasOwn(preparation, 'completedSha256')
        && Array.isArray(completed) && completed.length > 0 && encode(completed).equals(evidence), '原计划回执迁移不一致');
      approved = encode({ ...original, preparation: { ...preparation, completedSha256: hash(evidence) } });
    }
  }
  requireValue(hash(approved) === entry.sha256 && hash(await readSafe(root, planPath)) === entry.sha256,
    '重新授权不能改写原批次已经纳入的计划');
  await validatePlan({ root, batch, historyRef });
  const originalSource = plan.preparation?.sourceCommit;
  requireValue(COMMIT.test(originalSource), '原计划缺少固定准备来源');
  execFileSync('git', ['merge-base', '--is-ancestor', originalSource, source], { cwd: gitRoot });
  const paths = (from, to) => execFileSync('git', ['diff', '--name-only', '-z', '--no-renames', from, to],
    { cwd: gitRoot, encoding: 'utf8' }).split('\0').filter(Boolean);
  if (mixed) {
    requireValue(git('rev-parse', `${first}^1`) === originalSource, '混合批次未绑定原准备基线');
    requireValue(plan.preparation.completed === undefined || (Array.isArray(plan.preparation.completed)
      && !plan.preparation.completed.length), '发布计划不得内嵌完成回执');
    // The original release merge advanced versions and locks. Only that merge may do so.
    const generated = new Set([planPath, completionPath(batch)]);
    for (const { unit, version } of plan.packages) {
      const { directory, versionFile, kind } = CONFIG.units[unit];
      generated.add(`${directory}/CHANGELOG.md`);
      generated.add(versionFile);
      if (kind === 'npm') {
        const lockPath = `${directory}/package-lock.json`;
        generated.add(lockPath);
        const pkg = JSON.parse(blob(originalSource, versionFile));
        const lock = JSON.parse(blob(originalSource, lockPath));
        pkg.version = lock.version = lock.packages[''].version = version;
        if (unit === 'cli') lock.packages[`node_modules/${CONFIG.units['js-sdk'].name}`].version = plan.packages[0].version;
        requireValue(encode(pkg).equals(blob(first, versionFile)) && encode(lock).equals(blob(first, lockPath)),
          '原发布提交包含版本同步以外的依赖变更');
      }
    }
    requireValue(paths(originalSource, first).every((file) => generated.has(file)), '原发布提交夹带非生成文件');
  }
  // A mixed renewal may update the root CI recovery instructions, not the rest of the
  // project rules. Compare regular Git blobs at both fixed revisions, not local files.
  const outsideRecoveryGuide = (ref) => {
    requireValue(git('ls-tree', ref, '--', 'AGENTS.md').startsWith('100644 blob '),
      '根 AGENTS.md 必须是原有普通文档');
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(blob(ref, 'AGENTS.md'));
    const parts = text.split(/^## 本地恢复 GitHub 晋级\n/m);
    const guide = parts[1]?.match(/^(?:- [^\r\n]+\n)+?(?=- 缺少该文件时停止新增写入)/);
    requireValue(parts.length === 2 && guide, '根 AGENTS.md 晋级操作说明范围不明确');
    return [parts[0], parts[1].slice(guide[0].length)];
  };
  const maintenance = (relative) => {
    if (mixed && relative === 'AGENTS.md') {
      const [before, after] = outsideRecoveryGuide(first);
      const [newBefore, newAfter] = outsideRecoveryGuide(source);
      return before === newBefore && after === newAfter;
    }
    return ['.aoneci/', '.github/', 'scripts/ci/', 'scripts/release/', 'ci/', 'docs/', '.changes/', 'releases/']
      .some((prefix) => relative.startsWith(prefix)) || ['Makefile', 'llms.txt', 'llms-full.txt'].includes(relative)
      || (!mixed && relative === 'packages/cli/CHANGELOG.md');
  };
  const unexpected = paths(mixed ? first : originalSource, source).filter((file) => !maintenance(file));
  requireValue(!unexpected.length,
    `重新授权仅允许 CI/发布维护修复，客户包、内嵌 SDK 或工具链已经改变，或存在范围外文件：${unexpected.slice(0, 5).join('、')}`);
  const relative = `releases/reauthorizations/${batch}/${source}.json`;
  requireValue(!(await readSafe(root, relative, { optional: true })), '同一来源已有重新授权申请');
  const request = { schemaVersion: 1, purpose, batchId: batch,
    preparation: { sourceCommit: source }, planSha256: entry.sha256 };
  const content = encode(request);
  return { schemaVersion: 1, operation, sourceCommit: source, batchId: batch, plan,
    files: [{ path: relative, beforeSha256: null, afterSha256: hash(content), contentBase64: content.toString('base64') }] };
}

export async function prepare({ root, source, batch, units, initialVersions = {}, completed = [], verifyEvidence = verifyCompletion, historyRef, config = CONFIG, onRead, documentation, gitRoot = root }) {
  requireValue(COMMIT.test(source) && BATCH.test(batch), '来源或批次非法');
  requireValue(Array.isArray(units) && units.length && new Set(units).size === units.length
    && units.every((unit) => UNITS.includes(unit)), '选中单元非法或重复');
  for (const [unit, version] of Object.entries(initialVersions)) {
    requireValue(units.includes(unit), '初版输入不属于选中单元');
    versionParts(version);
  }
  const index = await historyIndex(root, { ref: historyRef, onRead });
  requireValue(!index.plans.has(batch), '批次已纳入 master，应恢复原批次而不是重新准备');
  const completions = new Map();
  for (const receipt of completed) {
    requireValue(receipt.schemaVersion === 1 && receipt.status === 'completed' && !completions.has(receipt.batchId), '正式完成输入非法或重复');
    requireValue(index.plans.get(receipt.batchId)?.sha256 === receipt.planSha256, '正式完成输入不对应已合入计划');
    await verifyEvidence(receipt);
    completions.set(receipt.batchId, receipt);
  }
  const selected = new Set(units);
  let fragments = [], documentationEvidence;
  for (const file of await listFragmentFiles(root)) {
    const relative = path.relative(root, file).split(path.sep).join('/');
    const bytes = await readSafe(root, relative);
    const checked = validateFragmentText(bytes.toString(), relative);
    requireValue(!checked.errors.length, `${relative}：${checked.errors.join('；')}`);
    const id = path.basename(file, '.md'), sha256 = hash(bytes);
    requireValue(!index.archives.has(id), `旧分支带回已归档片段：${id}`);
    requireValue(!index.identities.has(id) || index.identities.get(id) === sha256, `旧片段摘要改变：${id}`);
    fragments.push({ id, path: relative, sha256, parsed: checked.fragment });
  }
  if (documentation !== undefined) {
    requireValue(documentation && Object.keys(documentation).sort().join(',') === 'baselineBatch,fragmentId'
      && BATCH.test(documentation.baselineBatch) && typeof documentation.fragmentId === 'string'
      && units.length === 1 && units[0] === 'js-sdk' && !Object.keys(initialVersions).length,
    '文档 patch 必须只选择 js-sdk、明确基线批次与片段，不得指定初版');
    const baseline = index.plans.get(documentation.baselineBatch);
    const latest = [...index.plans.values()].filter(({ plan }) => plan.packages.some((item) => item.unit === 'js-sdk' && item.publishRequired !== false)).at(-1);
    const released = baseline?.result?.packages?.find((item) => item.unit === 'js-sdk');
    requireValue(baseline && latest === baseline && baseline.result?.status === 'completed'
      && released && baseline.plan.packages.find((item) => item.unit === 'js-sdk')?.version === released.version,
    '文档 patch 必须引用最近已完成并归档 Result 的 JS 发布基线');
    const fragment = fragments.find((item) => item.id === documentation.fragmentId);
    requireValue(fragment?.parsed.category === 'docs' && fragment.parsed.breaking === false
      && JSON.stringify(fragment.parsed.packages) === JSON.stringify({ 'js-sdk': 'patch' })
      && !index.consumed.has(key(fragment.id, 'js-sdk')), '文档 patch 仅允许一个未消费的 docs/js-sdk:patch 片段');
    const metadata = await packageMetadata(root, 'js-sdk', config);
    requireValue(metadata.version === released.version, '文档 patch 源码版本与已发布基线不一致');
    const publishedSource = baseline.result.source.internalCommit;
    execFileSync('git', ['merge-base', '--is-ancestor', publishedSource, source], { cwd: gitRoot, stdio: ['ignore', 'pipe', 'pipe'] });
    const changedInputs = execFileSync('git', ['diff', '--no-renames', '--name-only', '-z', publishedSource, source, '--',
      'packages/js-sdk', '.tool-versions', '.ci/toolchains/toolchain-lock.json', 'package.json', 'package-lock.json'],
    { cwd: gitRoot }).toString().split('\0').filter(Boolean);
    requireValue(changedInputs.every((file) => ['packages/js-sdk/README.md', 'packages/js-sdk/CHANGELOG.md'].includes(file)),
      '文档 patch 的 SDK 源码、依赖、工具链或构建输入已改变，必须走普通发布');
    documentationEvidence = { baselineBatch: baseline.plan.batchId, version: released.version, sourceCommit: publishedSource,
      planSha256: baseline.sha256, resultSha256: baseline.resultSha256 };
    fragments = [fragment];
  }
  const previous = (unit) => [...index.plans.values()].flatMap(({ plan }) => plan.packages).filter((item) => item.unit === unit);
  const pending = (unit) => fragments.filter((fragment) => Object.hasOwn(fragment.parsed.packages, unit) && !index.consumed.has(key(fragment.id, unit)));
  const nodePending = selected.has('js-sdk') && pending('js-sdk').some((fragment) => fragment.parsed.packages['js-sdk'] !== 'none');
  const linkedCli = !documentation && nodePending && previous('cli').length > 0;
  if (linkedCli) selected.add('cli');
  const packages = [], changes = new Map(), included = new Map();
  const addChange = async (relative, after) => {
    const before = await readSafe(root, relative, { optional: true });
    if (!before || !before.equals(after)) changes.set(relative, { path: relative, beforeSha256: before ? hash(before) : null, content: after });
  };
  for (const unit of UNITS.filter((unit) => selected.has(unit))) {
    const metadata = await packageMetadata(root, unit, config);
    const prior = previous(unit);
    const firstRelease = prior.length === 0;
    if (!firstRelease) {
      requireValue(metadata.version === prior.at(-1).version, '包版本与最近已纳入的批次不一致');
      const latest = [...index.plans.values()].filter(({ plan }) => plan.packages.some((item) => item.unit === unit && item.publishRequired !== false)).at(-1);
      if (latest) {
        const { plan } = latest, previousUnit = plan.packages.find((item) => item.unit === unit);
        const relevant = plan.fragments.filter((item) => item.includedUnits.includes(unit)
          || (previousUnit.linkedFrom && item.includedUnits.includes(previousUnit.linkedFrom)));
        const archived = relevant.length > 0 && relevant.every((item) => index.archives.has(item.id));
        const proof = completions.get(plan.batchId)?.units?.find((item) => item.unit === unit)
          ?? index.completed.get(plan.batchId)?.packages.find((item) => item.unit === unit);
        const channels = previousUnit.requiredChannels ?? CONFIG.units[unit].channels;
        requireValue(archived || (proof?.version === previousUnit.version
          && channels.every((channel) => proof.channels?.[channel]?.status === 'verified')), `${unit} 旧批次 ${plan.batchId} 尚未正式完成，应恢复原批次`);
      }
    }
    const items = pending(unit);
    requireValue(items.length || (unit === 'cli' && linkedCli), `${unit} 没有尚未纳入批次的片段`);
    let bump = items.reduce((value, fragment) => rank[fragment.parsed.packages[unit]] > rank[value] ? fragment.parsed.packages[unit] : value, 'none');
    if (unit === 'cli' && linkedCli && rank[bump] < rank.patch) bump = 'patch';
    const baseline = metadata.version ?? initialVersions[unit];
    requireValue(baseline, `${unit} 缺少版本基线，必须明确输入初版版本`);
    versionParts(baseline);
    requireValue(firstRelease || !Object.hasOwn(initialVersions, unit), '已纳入批次的单元不得重新指定初版');
    const version = firstRelease ? (initialVersions[unit] ?? metadata.definition.initialVersion ?? baseline) : bumpVersion(baseline, bump);
    versionParts(version);
    const publishRequired = firstRelease || bump !== 'none';
    const npm = metadata.definition.channels.includes('npm') && publishRequired;
    const distribution = { githubRelease: publishRequired, npm };
    if (npm) Object.assign(distribution, { npmRegistry: 'https://registry.npmjs.org', npmTag: 'latest' });
    if (unit === 'js-sdk') Object.assign(distribution, { anpm: {
      name: '@ali/wuying-sdk', registry: 'https://registry.anpm.alibaba-inc.com', stableVersion: version,
      stableTag: 'latest', previewTag: 'next', enabled: false, authentication: 'blocked-pending-official-noninteractive-auth',
    } });
    packages.push({ unit, name: metadata.definition.name, previousVersion: baseline, version, bump, firstRelease,
      ...(unit === 'cli' && linkedCli ? { linkedFrom: 'js-sdk' } : {}),
      publishRequired, tag: `release/${batch}`, changelog: `${metadata.definition.directory}/CHANGELOG.md`,
      requiredChannels: publishRequired ? [...metadata.definition.channels] : [], distribution });
    if (metadata.definition.kind === 'npm') {
      await addChange(metadata.definition.versionFile, encode({ ...metadata.value, version }));
      const lockPath = `${metadata.definition.directory}/package-lock.json`;
      const lock = JSON.parse(await readSafe(root, lockPath));
      requireValue(lock.name === metadata.definition.name && lock.packages?.['']?.name === metadata.definition.name, '锁文件包身份不匹配');
      lock.version = version;
      lock.packages[''].version = version;
      await addChange(lockPath, encode(lock));
    } else if (metadata.definition.kind === 'maven') {
      await addChange(metadata.definition.versionFile, Buffer.from(metadata.bytes.toString().replace(`<version>${metadata.value}</version>`, `<version>${version}</version>`)));
    } else await addChange(metadata.definition.versionFile, Buffer.from(version + '\n'));
    const notes = items.filter((fragment) => fragment.parsed.packages[unit] !== 'none')
      .map((fragment) => `### ${fragment.parsed.category} (${fragment.id})\n\n${fragment.parsed.body}`);
    if (unit === 'cli' && linkedCli) notes.push('### changed\n\n更新内嵌 Node SDK，命令行能力及本地 SDK 引用规则保持不变。');
    const scope = publishRequired
      ? `本批计划发布 ${metadata.definition.name} ${version}；正式渠道：${packages.at(-1).requiredChannels.join('、')}。`
      : '本单元没有需要单独发布的变更，本批不发布新版本。';
    const context = notes.length
      ? '\n\n以下为本批选中变更片段的历史记录；文中的“当前”“暂时”等时间限定属于片段编写时背景，不替代本批的包、版本、渠道和发布授权。'
      : '';
    notes.unshift(`### 本批发布范围\n\n${scope}${context}`);
    packages.at(-1).releaseNotes = notes.join('\n\n');
    if (publishRequired) {
      const logPath = `${metadata.definition.directory}/CHANGELOG.md`;
      const old = await readSafe(root, logPath, { optional: true });
      const text = old?.toString() ?? '# CHANGELOG\n';
      const heading = new RegExp(`^## ${version.replaceAll('.', '\\.')}\\s*$`, 'm');
      requireValue(firstRelease || !heading.test(text), `版本 ${version} 已有日志，请恢复原批次`);
      // 尚未首发的审核基线可以已有日志；本次说明追加在该节，保留已有说明。
      const updated = heading.test(text)
        ? text.replace(heading, `## ${version}\n\n${notes.join('\n\n')}`)
        : `# CHANGELOG\n\n## ${version}\n\n${notes.join('\n\n')}\n\n${text.replace(/^# CHANGELOG\s*/i, '')}`;
      await addChange(logPath, Buffer.from(updated));
    }
    for (const fragment of items) {
      const entry = included.get(fragment.id) ?? { id: fragment.id, path: fragment.path, sha256: fragment.sha256, includedUnits: [], retained: true };
      entry.includedUnits.push(unit);
      included.set(fragment.id, entry);
    }
  }
  const nodeVersion = packages.find((item) => item.unit === 'js-sdk')?.version;
  if (nodeVersion) {
    // 保留 file: 引用，只同步内嵌包版本；未首发 CLI 不因锁条目同步而隐式首发。
    const lockPath = `${config.units.cli.directory}/package-lock.json`;
    const pendingLock = changes.get(lockPath)?.content ?? await readSafe(root, lockPath);
    const lock = JSON.parse(pendingLock);
    const embedded = lock.packages?.[`node_modules/${config.units['js-sdk'].name}`];
    requireValue(embedded?.resolved === 'file:../js-sdk', 'CLI 锁文件缺少固定本地 SDK 引用');
    embedded.version = nodeVersion;
    await addChange(lockPath, encode(lock));
  }
  requireValue(included.size > 0, '批次没有合法片段');
  requireValue(packages.some((item) => item.publishRequired), '所有选中单元均无需发布，不创建空批次');
  const preparation = { sourceCommit: source, selectedUnits: units, initialVersions };
  if (completed.length) {
    const bytes = encode(completed);
    preparation.completedSha256 = hash(bytes);
    await addChange(completionPath(batch), bytes);
  } else preparation.completed = [];
  const plan = { schemaVersion: 1, batchId: batch, status: 'planned', initialRelease: false, repository: config.repository,
    releaseTag: `release/${batch}`, preparation: { ...preparation,
      ...(documentation ? { documentation, documentationEvidence } : {}) },
    packages, fragments: [...included.values()], deferredUnits: UNITS.filter((unit) => !selected.has(unit)) };
  validateBatch(plan, `releases/${batch}.json`);
  await addChange(`releases/${batch}.json`, encode(plan));
  return { schemaVersion: 1, operation: 'prepare', sourceCommit: source, batchId: batch, plan,
    files: [...changes.values()].map(({ content, ...row }) => ({ ...row, afterSha256: hash(content), contentBase64: content.toString('base64') })) };
}

export async function validatePlan({ root, batch, historyRef }) {
  requireValue(BATCH.test(batch), '批次非法');
  const bytes = await readSafe(root, `releases/${batch}.json`);
  const plan = validateBatch(JSON.parse(bytes), `releases/${batch}.json`);
  const index = await historyIndex(root, { ref: historyRef, excludeBatch: batch });
  for (const fragment of plan.fragments) {
    const source = await fragmentBytes(root, fragment, index);
    const parsed = validateFragmentText(source.toString(), fragment.path);
    requireValue(!parsed.errors.length, '计划片段正文非法');
    for (const unit of fragment.includedUnits) {
      requireValue(Object.hasOwn(parsed.fragment.packages, unit), '计划纳入了片段未声明的单元');
      const consumed = index.consumed.get(key(fragment.id, unit));
      requireValue(!consumed || consumed.batchId === batch, '片段已经纳入其他批次');
    }
  }
  for (const unit of plan.packages) {
    const metadata = await packageMetadata(root, unit.unit);
    requireValue(metadata.version === unit.version && metadata.definition.name === unit.name, '计划与包元数据版本不一致');
  }
  return plan;
}

export async function archive({ root, source, batch, evidence, verifyEvidence, historyRef }) {
  requireValue(COMMIT.test(source) && BATCH.test(batch) && typeof verifyEvidence === 'function', '归档缺少固定来源或权威验收读取器');
  const index = await historyIndex(root, { ref: historyRef });
  const existing = await readSafe(root, `releases/archive/${batch}/manifest.json`, { optional: true });
  if (existing) {
    const manifest = JSON.parse(existing);
    requireValue(manifest.preparation?.sourceCommit === source, '归档批次来源改变');
    requireValue(JSON.stringify(manifest.evidence.map((item) => item.sha256).sort())
      === JSON.stringify(evidence.map((item) => hash(encode(item))).sort()), '归档重跑证据改变');
    for (const receipt of evidence) await verifyEvidence(receipt);
    for (const fragment of manifest.fragments) await fragmentBytes(root, fragment, index);
    return { schemaVersion: 1, operation: 'archive', sourceCommit: source, batchId: batch, files: [], reused: true };
  }
  const completion = new Map();
  for (const receipt of evidence) {
    await verifyEvidence(receipt);
    requireValue(receipt.schemaVersion === 1 && BATCH.test(receipt.batchId) && receipt.status === 'completed'
      && COMMIT.test(receipt.internalCommit) && COMMIT.test(receipt.publicCommit), '归档验收状态或来源非法');
    const entry = index.plans.get(receipt.batchId);
    requireValue(entry?.sha256 === receipt.planSha256, '验收记录不对应当前历史计划');
    for (const unit of entry.plan.packages) {
      const found = receipt.units?.find((item) => item.unit === unit.unit);
      const channels = unit.requiredChannels ?? CONFIG.units[unit.unit].channels;
      requireValue(found?.version === unit.version && channels.every((channel) => found.channels?.[channel]?.status === 'verified'), '正式渠道验收不完整');
      requireValue(!completion.has(`${receipt.batchId}\0${unit.unit}`), '验收批次重复');
      completion.set(`${receipt.batchId}\0${unit.unit}`, receipt);
    }
  }
  const files = [], entries = [];
  for (const file of await listFragmentFiles(root)) {
    const relative = path.relative(root, file).split(path.sep).join('/');
    const bytes = await readSafe(root, relative), id = path.basename(file, '.md');
    const checked = validateFragmentText(bytes.toString(), relative);
    requireValue(!checked.errors.length && !index.archives.has(id), '活跃片段非法或重复归档');
    const consumedUnits = Object.keys(checked.fragment.packages).filter((unit) => index.consumed.has(key(id, unit)));
    if (!consumedUnits.length || !consumedUnits.every((unit) => {
      const entry = index.consumed.get(key(id, unit));
      return entry && entry.sha256 === hash(bytes) && completion.has(`${entry.batchId}\0${unit}`);
    })) continue;
    const archivePath = `releases/archive/${batch}/fragments/${id}.md`;
    requireValue(!(await readSafe(root, archivePath, { optional: true })), '归档目的已存在，请核查重跑');
    files.push({ path: relative, beforeSha256: hash(bytes), afterSha256: null, contentBase64: null });
    files.push({ path: archivePath, beforeSha256: null, afterSha256: hash(bytes), contentBase64: bytes.toString('base64') });
    entries.push({ id, path: relative, archivePath, sha256: hash(bytes), units: consumedUnits,
      batches: consumedUnits.map((unit) => ({ unit, batchId: index.consumed.get(key(id, unit)).batchId })) });
  }
  requireValue(entries.length, '没有全部完成且可以归档的片段');
  const manifestPath = `releases/archive/${batch}/manifest.json`;
  requireValue(!(await readSafe(root, manifestPath, { optional: true })), '归档批次已存在');
  const proofFiles = evidence.map((receipt) => {
    const content = encode(receipt), relative = `releases/archive/${batch}/evidence/${hash(content)}.json`;
    files.push({ path: relative, beforeSha256: null, afterSha256: hash(content), contentBase64: content.toString('base64') });
    return { path: relative, sha256: hash(content) };
  });
  const manifest = encode({ schemaVersion: 1, batchId: batch, preparation: { sourceCommit: source }, fragments: entries, evidence: proofFiles });
  files.push({ path: manifestPath, beforeSha256: null, afterSha256: hash(manifest), contentBase64: manifest.toString('base64') });
  return { schemaVersion: 1, operation: 'archive', sourceCommit: source, batchId: batch, files };
}

export async function writeReport(root, output, report) {
  const destination = path.resolve(root, output), relative = path.relative(root, destination);
  requireValue(relative.startsWith('_output/') || relative.startsWith('.ci-results/'), '预演产物只能写入忽略的输出目录');
  await mkdir(destination, { recursive: true });
  await writeFile(path.join(destination, 'report.json'), encode(report));
  const patches = [];
  for (const file of report.files) {
    const before = await readSafe(root, file.path, { optional: true });
    const after = file.contentBase64 === null ? undefined : Buffer.from(file.contentBase64, 'base64');
    requireValue((before ? hash(before) : null) === file.beforeSha256
      && (after ? hash(after) : null) === file.afterSha256, '报告文件摘要不一致');
    const lines = (bytes) => {
      if (!bytes?.length) return [];
      const rows = bytes.toString().split('\n');
      if (rows.at(-1) === '') rows.pop();
      return rows;
    };
    const oldLines = lines(before), newLines = lines(after);
    const body = (rows, bytes, prefix) => rows.map((line, index) => prefix + line + '\n'
      + (index === rows.length - 1 && !bytes.toString().endsWith('\n') ? '\\ No newline at end of file\n' : '')).join('');
    patches.push(`diff --git a/${file.path} b/${file.path}\n${before ? '' : 'new file mode 100644\n'}${after ? '' : 'deleted file mode 100644\n'}--- ${before ? 'a/' + file.path : '/dev/null'}\n+++ ${after ? 'b/' + file.path : '/dev/null'}\n@@ -${oldLines.length ? 1 : 0},${oldLines.length} +${newLines.length ? 1 : 0},${newLines.length} @@\n${body(oldLines, before, '-')}${body(newLines, after, '+')}`);
  }
  await writeFile(path.join(destination, 'changes.patch'), patches.join(''));
  const summary = Object.hasOwn(RENEWALS, report.operation)
    ? `重新审核原批次；计划 SHA-256：${hash(encode(report.plan))}。只授权新来源 ${report.sourceCommit} 经新认证和公开 CI 生成的原包；任何已发布的其他来源包、Release 或标签均阻断。相同新来源上传后的幂等回读仍须摘要和来源一致。\n\n${report.plan.packages.map((unit) => `${unit.name}@${unit.version}`).join(', ')}\n\n${report.plan.packages.map((unit) => unit.releaseNotes).join('\n\n')}`
    : report.plan ? report.plan.packages.map((unit) => `## ${unit.unit}: ${unit.previousVersion} → ${unit.version} (${unit.bump})\n\n${unit.releaseNotes}`).join('\n\n') : '仅归档已验收的原文，不改变版本。';
  await writeFile(path.join(destination, 'preview.md'), `# 批次 ${report.batchId}\n\n${summary}\n\n${report.plan ? report.plan.fragments.map((item) => `- ${item.path}: ${item.includedUnits.join(', ')}`).join('\n') : ''}\n`);
  // 明确的原/新内容快照用于审核；写入任务重新计算，不直接信任此报告。
  for (const file of report.files) {
    if (file.contentBase64 === null) continue;
    const target = path.join(destination, 'files', file.path);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, Buffer.from(file.contentBase64, 'base64'));
  }
}

export async function verifyCompletion(receipt, root = SCRIPT_ROOT, execute = execFileSync) {
  const home = process.env.RELEASE_ARCHIVE_READONLY_HOME;
  requireValue(process.env.RELEASE_ARCHIVE_READONLY_AUTH_CONFIRMED === 'true' && home && path.isAbsolute(home)
    && path.resolve(process.env.HOME ?? '') === path.resolve(home), '正式证据校验缺少隔离只读身份；禁止使用个人登录配置或业务 MR 密钥');
  const env = Object.fromEntries(['PATH', 'TMPDIR', 'SYSTEMROOT', 'HOME', 'GH_TOKEN']
    .filter((name) => process.env[name] !== undefined).map((name) => [name, process.env[name]]));
  env.GIT_CONFIG_NOSYSTEM = '1';
  execute('python3', [path.join(SCRIPT_ROOT, 'scripts/release/batch-release.py'), 'verify-completion', '--receipt-stdin'],
    { cwd: root, env, input: encode(receipt), stdio: ['pipe', 'pipe', 'pipe'] });
}

export async function regenerate({ root, report, verifyEvidence = verifyCompletion }) {
  requireValue(report.schemaVersion === 1 && COMMIT.test(report.sourceCommit) && BATCH.test(report.batchId), '报告身份非法');
  const snapshot = await mkdtemp(path.join(os.tmpdir(), 'wuying-release-source-'));
  // 来源是仓库中的固定 commit，不接受上传的源码；readSafe 会拒绝版本/片段链接。
  try {
    const data = execFileSync('git', ['archive', report.sourceCommit], { cwd: root, maxBuffer: 256 * 1024 * 1024 });
    execFileSync('tar', ['-xf', '-', '-C', snapshot], { input: data });
    const options = { root: snapshot, source: report.sourceCommit, batch: report.batchId };
    if (Object.hasOwn(RENEWALS, report.operation)) return await reauthorize({ ...options, gitRoot: root, operation: report.operation });
    if (report.operation === 'prepare') {
      const preparation = report.plan?.preparation;
      requireValue(preparation?.sourceCommit === report.sourceCommit, '报告来源与计划不一致');
      requireValue(preparation.completed === undefined || (Array.isArray(preparation.completed) && !preparation.completed.length),
        '发布计划不得内嵌完成回执');
      let completed = [];
      if (preparation.completedSha256 !== undefined) {
        const relative = completionPath(report.batchId);
        const supplied = report.files?.find((item) => item.path === relative);
        const bytes = supplied ? Buffer.from(supplied.contentBase64, 'base64') : await readSafe(root, relative, { optional: true });
        requireValue(bytes && hash(bytes) === preparation.completedSha256, '内网完成回执缺失或摘要改变');
        completed = JSON.parse(bytes);
        requireValue(Array.isArray(completed) && completed.length > 0, '内网完成回执格式非法');
      }
      return await prepare({ ...options, units: preparation.selectedUnits, initialVersions: preparation.initialVersions, completed, verifyEvidence,
        documentation: preparation.documentation, gitRoot: root });
    }
    requireValue(report.operation === 'archive', '报告操作非法');
    const evidence = report.files.filter((item) => /^releases\/archive\/[^/]+\/evidence\/[a-f0-9]{64}\.json$/.test(item.path))
      .map((item) => JSON.parse(Buffer.from(item.contentBase64, 'base64')));
    return await archive({ ...options, evidence, verifyEvidence });
  } finally {
    await rm(snapshot, { recursive: true, force: true });
  }
}

export async function validateGeneratedRequest({ root, base, changed, verifyEvidence = verifyCompletion }) {
  const planFiles = changed.filter((item) => item.status === 'A' && /^releases\/\d{8}\.[1-9]\d*\.json$/.test(item.path));
  const manifests = changed.filter((item) => item.status === 'A' && /^releases\/archive\/\d{8}\.[1-9]\d*\/manifest\.json$/.test(item.path));
  const renewals = changed.filter((item) => item.status === 'A' && /^releases\/reauthorizations\/\d{8}\.[1-9]\d*\/[a-f0-9]{40}\.json$/.test(item.path));
  if (!planFiles.length && !manifests.length && !renewals.length) return false;
  requireValue(planFiles.length + manifests.length + renewals.length === 1, '一次申请只能准备一个批次、一份归档或一次重新授权');
  const origin = execFileSync('git', ['rev-parse', `${base}^{commit}`], { cwd: root, encoding: 'utf8' }).trim();
  let report;
  if (renewals.length) {
    const renewal = JSON.parse(await readSafe(root, renewals[0].path));
    requireValue(renewal.preparation?.sourceCommit === origin, 'master 已前进，请重新准备发布申请');
    const operation = Object.keys(RENEWALS).find((key) => RENEWALS[key].purpose === renewal.purpose);
    requireValue(operation, '重新授权用途非法');
    report = { schemaVersion: 1, operation, sourceCommit: origin, batchId: renewal.batchId };
  } else if (planFiles.length) {
    const plan = JSON.parse(await readSafe(root, planFiles[0].path));
    // 保留此前审核的手工 Node 首版入口，它仍须遵守普通片段准入。
    if (plan.initialRelease === true) return false;
    requireValue(plan.preparation?.sourceCommit === origin, 'master 已前进，请重新准备发布申请');
    report = { schemaVersion: 1, operation: 'prepare', sourceCommit: origin, batchId: plan.batchId, plan };
  } else {
    const manifest = JSON.parse(await readSafe(root, manifests[0].path));
    requireValue(manifest.preparation?.sourceCommit === origin, 'master 已前进，请重新准备归档申请');
    const files = [];
    for (const proof of manifest.evidence) {
      const bytes = await readSafe(root, proof.path);
      requireValue(hash(bytes) === proof.sha256, '归档验收证据摘要改变');
      files.push({ path: proof.path, contentBase64: bytes.toString('base64') });
    }
    report = { schemaVersion: 1, operation: 'archive', sourceCommit: origin, batchId: manifest.batchId, files };
  }
  const generated = await regenerate({ root, report, verifyEvidence });
  const touched = new Set(changed.flatMap((item) => item.oldPath ? [item.oldPath, item.path] : [item.path]));
  requireValue(touched.size === generated.files.length && generated.files.every((item) => touched.has(item.path)), '发布申请含越界修改或缺少生成文件');
  for (const item of generated.files) {
    const bytes = await readSafe(root, item.path, { optional: true });
    requireValue((bytes ? hash(bytes) : null) === item.afterSha256, `生成文件不一致：${item.path}`);
  }
  return true;
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    source: { type: 'string' }, batch: { type: 'string' }, units: { type: 'string' },
    initial: { type: 'string', default: '{}' }, output: { type: 'string', default: '_output/release-preparation' },
    evidence: { type: 'string', multiple: true }, completed: { type: 'string', multiple: true }, base: { type: 'string' }, report: { type: 'string' },
    'documentation-fragment': { type: 'string' }, 'baseline-batch': { type: 'string' },
  } });
  const mode = positionals[0];
  requireValue(positionals.length === 1 && ['discover', 'prepare', ...Object.keys(RENEWALS), 'validate', 'validate-request', 'archive', 'verify-report'].includes(mode), '用法：release-plan.mjs discover|prepare|reauthorize|reauthorize-mixed|validate|archive --source <完整 master SHA> --batch <批次>');
  requireValue(mode === 'prepare' || (!values['documentation-fragment'] && !values['baseline-batch']), '文档 patch 选择参数仅用于 prepare');
  const root = process.cwd();
  if (mode === 'validate-request') {
    requireValue(COMMIT.test(values.base), '必须指定完整申请基线');
    const rows = execFileSync('git', ['diff', '--name-status', '--no-renames', values.base, 'HEAD'], { cwd: root, encoding: 'utf8' }).trim().split('\n');
    const changed = rows.filter(Boolean).map((row) => { const [status, relative] = row.split('\t'); return { status, path: relative }; });
    requireValue(await validateGeneratedRequest({ root, base: values.base, changed }), '不是确定性生成的发布申请');
    console.log('确定性发布申请验证通过。');
    return;
  }
  if (mode === 'discover') {
    requireValue(COMMIT.test(values.source), '必须指定完整来源提交');
    const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
    requireValue(git('rev-parse', 'HEAD') === values.source, '发现任务必须检出固定来源提交');
    console.log(JSON.stringify(await discover({ root, source: values.source }), null, 2));
    return;
  }
  if (mode === 'validate') { await validatePlan({ root, batch: values.batch, historyRef: values.base }); return; }
  if (mode === 'verify-report') {
    const report = JSON.parse(await readSafe(root, values.report));
    const generated = await regenerate({ root, report });
    requireValue(JSON.stringify(report) === JSON.stringify(generated), '上传报告与固定来源重新生成的内容不同');
    console.log('报告来源及允许文件验证通过。');
    return;
  }
  requireValue(COMMIT.test(values.source), '必须指定完整来源提交');
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  requireValue(git('rev-parse', 'HEAD') === values.source && git('rev-parse', 'origin/master') === values.source
    && !git('status', '--porcelain', '--untracked-files=no'), '准备需要干净且与固定 master 一致的工作区');
  const options = { root, source: values.source, batch: values.batch, historyRef: values.source };
  let report;
  if (Object.hasOwn(RENEWALS, mode)) {
    requireValue(!values.units && values.initial === '{}' && !values.completed && !values.evidence,
      '重新授权仅使用原计划，不能指定单元、版本或回执');
    report = await reauthorize({ ...options, operation: mode });
  } else if (mode === 'prepare') {
    const completed = [];
    for (const filename of values.completed ?? []) completed.push(JSON.parse(await readSafe(root, filename)));
    requireValue(Boolean(values['documentation-fragment']) === Boolean(values['baseline-batch']), '文档 patch 的片段与基线批次必须同时提供');
    const documentation = values['documentation-fragment'] ? { fragmentId: values['documentation-fragment'], baselineBatch: values['baseline-batch'] } : undefined;
    report = await prepare({ ...options, units: values.units?.split(','), initialVersions: JSON.parse(values.initial), completed, documentation });
  }
  else {
    const evidence = [];
    for (const filename of values.evidence ?? []) evidence.push(JSON.parse(await readSafe(root, filename)));
    report = await archive({ ...options, evidence, verifyEvidence: verifyCompletion });
  }
  await writeReport(root, values.output, report);
  console.log('发布预演通过；源码、分支及远端尚未修改。');
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((error) => {
  console.error(error instanceof Error && !Object.hasOwn(error, 'stderr') ? error.message : '发布准备失败；未输出第三方响应。');
  process.exitCode = 1;
});
