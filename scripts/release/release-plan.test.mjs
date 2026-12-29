import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile, rm, unlink } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { test } from 'node:test';
import { archive, bumpVersion, discover, prepare, reauthorize, regenerate, validateGeneratedRequest, validatePlan, verifyCompletion, writeReport } from './release-plan.mjs';
import { fragmentBytes, hash, historyIndex, key } from './release-history.mjs';
import { renderFragment, validateRepository } from './change-fragment.mjs';
const SOURCE = 'a'.repeat(40);
const CONFIG = JSON.parse(await readFile(new URL('./release-units.json', import.meta.url)));
const encode = (value) => Buffer.from(JSON.stringify(value, null, 2) + '\n');
async function put(root, file, content) {
  await mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await writeFile(path.join(root, file), content);
}
async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wuying-release-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await put(root, '.changes/README.md', '# 活跃片段\n');
  for (const unit of ['js-sdk', 'cli']) {
    const { directory, name, initialVersion: version } = CONFIG.units[unit];
    await put(root, `${directory}/package.json`, encode({ name, version }));
    await put(root, `${directory}/package-lock.json`, encode({ name, version, packages: {
      '': { name, version }, ...(unit === 'cli' ? { 'node_modules/@wuying-team/wuying-sdk': { version: '1.0.0', resolved: 'file:../js-sdk', inBundle: true } } : {}),
    } }));
  }
  await put(root, 'packages/java-sdk/pom.xml', '<project><groupId>com.aliyun</groupId><artifactId>wuying-sdk-java</artifactId><version>0.1.0-SNAPSHOT</version></project>');
  await put(root, 'packages/go-sdk/go.mod', 'module github.com/aliyun/wuying-sdk-go\n');
  return root;
}
async function fragment(root, id, packages) {
  await put(root, `.changes/${id}.md`, renderFragment({ packages, category: 'changed', breaking: false,
    summary: '更新会话查询能力，不改变现有调用方式，无需发布的单元保持原行为。' }));
}
async function apply(root, report) {
  for (const file of report.files) {
    if (file.contentBase64 === null) await unlink(path.join(root, file.path));
    else await put(root, file.path, Buffer.from(file.contentBase64, 'base64'));
  }
}
const opts = (root, batch, units, extra = {}) => ({ root, source: SOURCE, batch, units, ...extra });
function receipt(report) {
  const plan = report.plan;
  return { schemaVersion: 1, status: 'completed', batchId: plan.batchId, internalCommit: SOURCE,
    publicCommit: 'b'.repeat(40), planSha256: hash(encode(plan)), units: plan.packages.map((unit) => ({
      unit: unit.unit, version: unit.version, channels: Object.fromEntries(unit.requiredChannels.map((channel) => [channel, { status: 'verified' }])) })) };
}

async function publishedV2(t, { cli = false } = {}) {
  const root = await fixture(t);
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q');
  const commit = () => {
    git('add', '.');
    git('-c', 'user.name=离线测试', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', '固定来源');
    return git('rev-parse', 'HEAD');
  };
  await fragment(root, 'initial', { 'js-sdk': 'none', ...(cli ? { cli: 'none' } : {}) });
  await put(root, 'packages/js-sdk/src/index.ts', 'export const original = true;\n');
  await put(root, '.tool-versions', 'nodejs 22.22.2\n');
  const publishedSource = commit();
  const first = await prepare(opts(root, '20261202.1', ['js-sdk', ...(cli ? ['cli'] : [])]));
  const plan = { ...first.plan, schemaVersion: 2, source: { preparationBaseCommit: publishedSource },
    packages: first.plan.packages.map((item) => ({ ...item, tag: (item.unit === 'js-sdk' ? 'js/v' : 'cli/v') + item.version })) };
  const result = { schemaVersion: 2, batchId: plan.batchId, status: 'completed', planSha256: hash(encode(plan)),
    source: { internalCommit: publishedSource, promotionCommit: SOURCE, publicCommit: 'b'.repeat(40), tree: 'c'.repeat(40) },
    packages: plan.packages.map((item) => ({ unit: item.unit, version: item.version, tag: item.tag,
      channels: Object.fromEntries(item.requiredChannels.map((channel) => [channel,
        { status: 'verified', url: 'https://example.invalid/' + channel, sha256: 'd'.repeat(64) }])) })),
    completedAt: '2026-12-15T14:30:56Z' };
  await put(root, 'releases/20261202.1/plan.json', encode(plan));
  await put(root, 'releases/20261202.1/result.json', encode(result));
  await fragment(root, 'pending-major', { 'js-sdk': 'major', cli: 'patch' });
  await fragment(root, 'pending-go', { 'go-mobile': 'minor' });
  await put(root, '.changes/public-docs.md', renderFragment({ packages: { 'js-sdk': 'patch' }, category: 'docs',
    breaking: false, summary: '更新安装说明及公开文档。' }));
  await put(root, 'packages/js-sdk/README.md', '# 公共安装说明\n');
  const source = commit();
  return { root, git, commit, source, publishedSource, plan, result,
    documentation: { baselineBatch: '20261202.1', fragmentId: 'public-docs' } };
}

test('原 CLI 批次重新授权只增加来源记录，重生成及 MR 校验拒绝篡改和夹带', async (t) => {
  const root = await fixture(t);
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'core.hooksPath', '/dev/null');
  const commit = () => { git('add', '.'); git('commit', '-qm', 'fixture'); return git('rev-parse', 'HEAD'); };
  await fragment(root, 'cli-first', { cli: 'minor' });
  const base = commit();
  const first = await prepare({ root, source: base, batch: '20261224.1', units: ['cli'] });
  await apply(root, first); const source = commit();
  const planBefore = await readFile(path.join(root, 'releases/20261224.1.json'));
  const report = await reauthorize({ root, source, batch: '20261224.1', historyRef: source });
  assert.equal(report.files.length, 1);
  assert.equal(report.files[0].path, `releases/reauthorizations/20261224.1/${source}.json`);
  const record = JSON.parse(Buffer.from(report.files[0].contentBase64, 'base64'));
  assert.equal(record.planSha256, hash(planBefore));
  assert.equal(report.plan.packages[0].version, '0.1.0');
  assert.deepEqual(await regenerate({ root, report }), report);
  await apply(root, report);
  assert.deepEqual(await readFile(path.join(root, 'releases/20261224.1.json')), planBefore);
  const changed = [{ status: 'A', path: report.files[0].path }];
  assert.equal(await validateGeneratedRequest({ root, base: source, changed }), true);
  await assert.rejects(validateGeneratedRequest({ root, base: source, changed: [...changed, { status: 'M', path: 'packages/cli/package.json' }] }), /越界/);
  record.planSha256 = '0'.repeat(64); await put(root, changed[0].path, encode(record));
  await assert.rejects(validateGeneratedRequest({ root, base: source, changed }), /生成文件不一致/);
  await assert.rejects(reauthorize({ root, source, batch: '20261224.2', historyRef: source }), /尚未完成/);
  await unlink(path.join(root, changed[0].path));
  await put(root, 'packages/cli/src/runtime.mjs', 'export const changed = true;\n');
  const runtimeSource = commit();
  await assert.rejects(reauthorize({ root, source: runtimeSource, batch: '20261224.1', historyRef: runtimeSource }), /客户包、内嵌 SDK 或工具链已经改变/);
  const altered = JSON.parse(planBefore); altered.packages[0].releaseNotes += '\n修改已纳入文案';
  await put(root, 'releases/20261224.1.json', encode(altered)); const alteredSource = commit();
  await assert.rejects(reauthorize({ root, source: alteredSource, batch: '20261224.1', historyRef: alteredSource }), /改写原批次已经纳入的计划/);
});

test('重新授权不能把混合批次或非 CLI 批次当作 CLI 恢复', async (t) => {
  const root = await fixture(t);
  await fragment(root, 'initial-both', { cli: 'minor', 'js-sdk': 'patch' });
  await apply(root, await prepare(opts(root, '20261224.1', ['js-sdk', 'cli'])));
  await assert.rejects(reauthorize({ root, source: SOURCE, batch: '20261224.1' }), /CLI 单独发布/);
});

const guidance = '# 项目\n\n## 本地恢复 GitHub 晋级\n- 读取晋级指引。\n- 缺少该文件时停止新增写入。\n- 保留原认证。\n\n## 开发与本地验证\n';

async function mixedHistory(t, withGuide = true) {
  const root = await fixture(t), batch = '20261225.1';
  if (withGuide) await put(root, 'AGENTS.md', guidance);
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q');
  const commit = () => {
    git('add', '.');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture');
    return git('rev-parse', 'HEAD');
  };
  await fragment(root, 'initial', { 'js-sdk': 'minor', cli: 'minor' });
  const previous = await prepare(opts(root, '20261224.1', ['js-sdk', 'cli']));
  await apply(root, previous);
  await fragment(root, 'linked', { 'js-sdk': 'minor', 'go-mobile': 'minor' });
  const completed = [{ ...receipt(previous), internalRunUrl: 'https://internal.example.invalid/old-run' }];
  const report = await prepare({ root, source: commit(), batch, units: ['js-sdk', 'cli', 'go-mobile'],
    initialVersions: { 'go-mobile': '0.1.0' }, completed, verifyEvidence: async () => {} });
  const planPath = `releases/${batch}.json`, evidence = `.aoneci/release-evidence/${batch}.json`;
  // First admission predates the reviewed migration from inline receipts to the private file.
  const { completedSha256, ...preparation } = report.plan.preparation;
  assert.equal(completedSha256, hash(encode(completed)));
  await apply(root, { files: report.files.filter((item) => item.path !== evidence && item.path !== planPath) });
  await put(root, planPath, encode({ ...report.plan, preparation: { ...preparation, completed } }));
  commit();
  await apply(root, report);
  await put(root, 'scripts/ci/check.py', '# CI maintenance\n');
  const renew = (source) => reauthorize({ root, batch, source, historyRef: source, operation: 'reauthorize-mixed' });
  return { root, batch, plan: report.plan, planPath, evidence, completed, commit, renew, source: commit() };
}

test('混合重授权保留原版本和迁移后的计划，只新增一份绑定 S0 的申请', async (t) => {
  const { root, batch, source, renew, plan, planPath, completed } = await mixedHistory(t);
  await assert.rejects(reauthorize({ root, batch, source, historyRef: source }), /CLI 单独发布/);
  const report = await renew(source);
  assert.deepEqual(report.plan.packages.map((item) => item.version), ['1.1.0', '0.1.1', '0.1.0']);
  assert.deepEqual(report.files.map((file) => file.path), [`releases/reauthorizations/${batch}/${source}.json`]);
  const request = JSON.parse(Buffer.from(report.files[0].contentBase64, 'base64'));
  assert.equal(request.purpose, 'reauthorize-unpublished-js-cli-go-mobile');
  assert.equal(request.planSha256, hash(encode(plan)));
  assert.ok(!JSON.stringify(report).includes(completed[0].internalRunUrl));
  assert.deepEqual(await regenerate({ root, report }), report);
  await apply(root, report);
  const changed = [{ status: 'A', path: report.files[0].path }];
  assert.equal(await validateGeneratedRequest({ root, base: source, changed }), true);
  assert.deepEqual(await readFile(path.join(root, planPath)), encode(plan));
  await assert.rejects(validateGeneratedRequest({ root, base: source, changed: [...changed, { status: 'M', path: planPath }] }), /越界/);
  await assert.rejects(renew(source), /已有重新授权申请/);
});

test('混合重授权只接受根文档晋级指引，保留授权边界且按固定 Git 对象复验', async (t) => {
  const { root, plan, commit, renew } = await mixedHistory(t);
  const updated = guidance.replace('读取晋级指引。', '读取晋级指引并定位当前来源。\n- 有歧义时要求提供链接。');
  await put(root, 'AGENTS.md', updated);
  const source = commit();
  const report = await renew(source);
  assert.deepEqual(report.plan, plan);
  assert.deepEqual(report.files.map((file) => file.path), [`releases/reauthorizations/${plan.batchId}/${source}.json`]);
  await put(root, 'AGENTS.md', '未提交的本地内容不能参与验证');
  assert.deepEqual(await regenerate({ root, report }), report);
  for (const text of [updated.replace('# 项目', '# 修改其他规则'), updated.replace('保留原认证。', '修改授权。'),
    updated.replace('停止新增写入', '改变停写边界'), updated + '## 本地恢复 GitHub 晋级\n', updated.replace('## 开发', '## 新标题\n## 开发')]) {
    await put(root, 'AGENTS.md', text);
    await assert.rejects(renew(commit()), /AGENTS\.md/);
  }
  await put(root, 'AGENTS.md', updated);
  for (const file of ['packages/cli/AGENTS.md', 'packages/js-sdk/src/index.ts', '.tool-versions']) {
    await put(root, file, 'changed');
    const changed = commit();
    await assert.rejects(renew(changed), (error) => error.message.includes(file));
  }
});

test('混合重授权拒绝新增根指引或文件模式变化', async (t) => {
  const absent = await mixedHistory(t, false);
  await put(absent.root, 'AGENTS.md', guidance);
  await assert.rejects(absent.renew(absent.commit()), /原有普通文档/);
  const { root, renew } = await mixedHistory(t);
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('update-index', '--chmod=+x', 'AGENTS.md');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'mode');
  await assert.rejects(renew(git('rev-parse', 'HEAD')), /原有普通文档/);
});

test('混合重授权拒绝锁文件、私有回执、迁移摘要和原计划文案变化', async (t) => {
  const { root, plan, planPath, evidence, completed, renew, commit } = await mixedHistory(t);
  const lock = 'packages/cli/package-lock.json';
  const original = await readFile(path.join(root, lock));
  await put(root, lock, encode({ ...JSON.parse(original), dependencies: { other: '1.0.0' } }));
  await assert.rejects(renew(commit()), /工具链已经改变/);
  await put(root, lock, original);
  const changed = encode([{ ...completed[0], internalRunUrl: 'https://internal.example.invalid/other' }]);
  await put(root, evidence, changed);
  await assert.rejects(renew(commit()), /回执缺失或摘要改变/);
  await put(root, planPath, encode({ ...plan, preparation: { ...plan.preparation, completedSha256: hash(changed) } }));
  await assert.rejects(renew(commit()), /回执迁移不一致/);
  await put(root, evidence, encode(completed));
  plan.packages[0].releaseNotes += 'edited';
  await put(root, planPath, encode(plan));
  await assert.rejects(renew(commit()), /改写原批次/);
});

test('v1 CLI 完成归档后不能再生成重新授权申请', async (t) => {
  const root = await fixture(t);
  await fragment(root, 'completed-cli', { cli: 'minor' });
  const first = await prepare(opts(root, '20261224.1', ['cli']));
  await apply(root, first);
  const archived = await archive({ root, source: SOURCE, batch: '20261224.2', evidence: [receipt(first)],
    verifyEvidence: async () => {} });
  await apply(root, archived);
  await assert.rejects(reauthorize({ root, source: SOURCE, batch: '20261224.1' }), /已有完成归档/);
});

test('v2 历史纳入版本和片段索引，完成 Result 允许下一次升级而非重复首发', async (t) => {
  const { root, source } = await publishedV2(t);
  const reads = [];
  const index = await historyIndex(root, { ref: source, onRead: (file) => reads.push(file) });
  assert.equal(index.consumed.has(key('initial', 'js-sdk')), true);
  assert.equal(index.completed.get('20261202.1').status, 'completed');
  assert.equal(new Set(reads).size, reads.length);
  const normal = await prepare({ root, source, batch: '20261216.1', units: ['js-sdk'], historyRef: source });
  assert.equal(normal.plan.packages[0].version, '2.0.0');
  assert.equal(normal.plan.packages[0].firstRelease, false);
  assert.equal(normal.plan.fragments.some((item) => item.id === 'initial'), false);
});

test('v2 Result 缺失、部分完成、摘要错误与 v1/v2 重复批次均不能视为已完成', async (t) => {
  const { root, source, result, plan } = await publishedV2(t);
  const options = { root, source, batch: '20261216.1', units: ['js-sdk'] };
  await unlink(path.join(root, 'releases/20261202.1/result.json'));
  await assert.rejects(prepare(options), /恢复原批次/);
  const partial = structuredClone(result);
  partial.status = 'partial'; partial.packages[0].channels.npm.status = 'failed';
  await put(root, 'releases/20261202.1/result.json', encode(partial));
  await assert.rejects(prepare(options), /恢复原批次/);
  await put(root, 'releases/20261202.1/result.json', encode({ ...result, planSha256: '0'.repeat(64) }));
  await assert.rejects(historyIndex(root));
  await put(root, 'releases/20261202.1/result.json', encode(result));
  const legacy = { ...plan, schemaVersion: 1, packages: plan.packages.map((item) => ({ ...item, tag: plan.releaseTag })) };
  await put(root, 'releases/20261202.1.json', encode(legacy));
  await assert.rejects(historyIndex(root), /多份计划/);
});

test('文档 patch 只纳入指定片段，保留待发 major 和 Go，已发布 CLI 也不隐式发布', async (t) => {
  const { root, source, documentation } = await publishedV2(t, { cli: true });
  const report = await prepare({ root, source, batch: '20261216.1', units: ['js-sdk'], historyRef: source, documentation });
  assert.deepEqual(report.plan.packages.map((item) => [item.unit, item.previousVersion, item.version]), [['js-sdk', '1.0.0', '1.0.1']]);
  assert.deepEqual(report.plan.fragments.map((item) => item.id), ['public-docs']);
  assert.equal(report.plan.preparation.documentationEvidence.version, '1.0.0');
  const normal = await discover({ root, source });
  assert.deepEqual(normal.selectedUnits, ['js-sdk', 'cli', 'go-mobile']);
  await apply(root, report);
  const changed = report.files.map((item) => ({ path: item.path, status: item.beforeSha256 ? 'M' : 'A' }));
  assert.equal(await validateGeneratedRequest({ root, base: source, changed }), true);
  report.plan.preparation.documentationEvidence.sourceCommit = SOURCE;
  await put(root, 'releases/20261216.1.json', encode(report.plan));
  await assert.rejects(validateGeneratedRequest({ root, base: source, changed }), /生成文件不一致/);
});

test('文档 patch 拒绝代码、依赖、工具链、删除和重命名输入变化', async (t) => {
  for (const file of ['packages/js-sdk/src/index.ts', 'packages/js-sdk/package-lock.json', '.tool-versions', 'packages/js-sdk/AGENTS.md']) {
    const context = await publishedV2(t);
    await put(context.root, file, '输入发生变化\n');
    const source = context.commit();
    await assert.rejects(prepare({ ...context, source, batch: '20261216.1', units: ['js-sdk'] }), /构建输入已改变/);
  }
  for (const rename of [false, true]) {
    const context = await publishedV2(t);
    await unlink(path.join(context.root, 'packages/js-sdk/src/index.ts'));
    if (rename) await put(context.root, 'packages/js-sdk/src/renamed.ts', 'export const original = true;\n');
    const source = context.commit();
    await assert.rejects(prepare({ ...context, source, batch: '20261216.1', units: ['js-sdk'] }), /构建输入已改变/);
  }
});

test('文档 patch 拒绝额外单元、非 docs 片段、无完成基线与伪造初版', async (t) => {
  const context = await publishedV2(t);
  const options = { ...context, batch: '20261216.1', units: ['js-sdk'] };
  await assert.rejects(prepare({ ...options, units: ['js-sdk', 'cli'] }), /只选择 js-sdk/);
  await assert.rejects(prepare({ ...options, initialVersions: { 'js-sdk': '9.0.0' } }), /不得指定初版/);
  await assert.rejects(prepare({ ...options, documentation: { ...context.documentation, fragmentId: 'pending-major' } }), /docs\/js-sdk:patch/);
  await assert.rejects(prepare({ ...options, documentation: { ...context.documentation, baselineBatch: '20261201.1' } }), /最近已完成/);
  await unlink(path.join(context.root, 'releases/20261202.1/result.json'));
  await assert.rejects(prepare(options), /最近已完成/);
});

test('正式版本最高级别仅升一次，0.x 的 major 不降级', () => {
  assert.equal(bumpVersion('0.2.4', 'major'), '1.0.0');
  assert.equal(bumpVersion('1.2.4', 'minor'), '1.3.0');
  assert.equal(bumpVersion('1.2.4', 'none'), '1.2.4');
  assert.throws(() => bumpVersion('01.0.0', 'patch'));
  assert.throws(() => bumpVersion('1.0.9007199254740991', 'patch'), /安全范围/);
});
test('单元说明排除 none 正文，保留片段台账并明确本批范围与历史背景', async (t) => {
  const root = await fixture(t);
  const old = renderFragment({ packages: { 'js-sdk': 'patch', cli: 'none' }, category: 'changed', breaking: false,
    summary: '历史上 CLI 不发包，仅人工发布；此项无需发布 CLI。' });
  await put(root, '.changes/a-old-node.md', old);
  await put(root, '.changes/b-cli-feature.md', renderFragment({ packages: { cli: 'minor' }, category: 'added', breaking: false,
    summary: '新增客户安装和会话 Skill，随 CLI 正式分发。' }));
  await put(root, '.changes/c-cli-runtime.md', renderFragment({ packages: { cli: 'patch' }, category: 'changed', breaking: false,
    summary: '更新运行时支持；当前尚未发布，由后续计划决定。' }));
  const report = await prepare(opts(root, '20261224.1', ['cli']));
  const unit = report.plan.packages[0];
  assert.equal(unit.version, '0.1.0');
  assert.equal(unit.bump, 'minor');
  assert.deepEqual(unit.requiredChannels, ['npm', 'githubRelease']);
  assert.match(unit.releaseNotes, /^### 本批发布范围\n\n本批计划发布 @wuying-team\/wuying-cli 0\.1\.0/);
  assert.doesNotMatch(unit.releaseNotes, /历史上 CLI 不发包/);
  assert.match(unit.releaseNotes, /新增客户安装和会话 Skill/);
  assert.ok(unit.releaseNotes.indexOf('时间限定属于片段编写时背景') < unit.releaseNotes.indexOf('当前尚未发布'));
  assert.equal(report.plan.fragments.find(item => item.id === 'a-old-node').sha256, hash(Buffer.from(old)));
  assert.equal(report.plan.fragments.length, 3);
  await apply(root, report);
  assert.doesNotMatch(await readFile(path.join(root, 'packages/cli/CHANGELOG.md'), 'utf8'), /历史上 CLI 不发包/);
  assert.equal(await readFile(path.join(root, '.changes/a-old-node.md'), 'utf8'), old);
  const index = await historyIndex(root);
  assert.equal(index.consumed.has(key('a-old-node', 'cli')), true);
  assert.equal(index.consumed.has(key('a-old-node', 'js-sdk')), false);
});
test('仅 none 片段的首次交付仍有准确说明，不伪造功能变更', async (t) => {
  const root = await fixture(t);
  await fragment(root, 'initial', { cli: 'none' });
  const report = await prepare(opts(root, '20261224.1', ['cli']));
  assert.equal(report.plan.packages[0].firstRelease, true);
  assert.equal(report.plan.packages[0].publishRequired, true);
  assert.match(report.plan.packages[0].releaseNotes, /本批计划发布 @wuying-team\/wuying-cli 0\.1\.0；正式渠道：npm、githubRelease/);
  assert.doesNotMatch(report.plan.packages[0].releaseNotes, /更新会话查询能力/);
  assert.equal(report.plan.fragments.length, 1);
});
test('首次沿用审核基线，日志保留，Java 去除 SNAPSHOT，Go 必须输入初版', async (t) => {
  const root = await fixture(t);
  await fragment(root, 'initial', { cli: 'minor', 'java-sdk': 'patch', 'go-mobile': 'major' });
  await put(root, 'packages/cli/CHANGELOG.md', '# CHANGELOG\n\n## 0.1.0\n\n已有审核说明。\n');
  await assert.rejects(prepare(opts(root, '20261203.1', ['go-mobile'])), /缺少版本基线/);
  const report = await prepare(opts(root, '20261203.1', ['cli', 'java-sdk', 'go-mobile'], { initialVersions: { 'go-mobile': '0.1.0' } }));
  assert.deepEqual(report.plan.packages.map((unit) => unit.version), ['0.1.0', '0.1.0', '0.1.0']);
  assert.deepEqual(report.plan.packages[0].requiredChannels, ['npm', 'githubRelease']);
  assert.deepEqual(report.plan.packages[0].distribution, {
    githubRelease: true, npm: true, npmRegistry: 'https://registry.npmjs.org', npmTag: 'latest',
  });
  await apply(root, report);
  assert.match(await readFile(path.join(root, 'packages/cli/CHANGELOG.md'), 'utf8'), /已有审核说明/);
  assert.doesNotMatch(await readFile(path.join(root, 'packages/java-sdk/pom.xml'), 'utf8'), /SNAPSHOT/);
  assert.equal(await readFile(path.join(root, 'packages/go-sdk/VERSION'), 'utf8'), '0.1.0\n');
});
test('一次索引、跨包逐单元去重、草稿不占用、已纳入未成功不重复升版', async (t) => {
  const root = await fixture(t);
  await fragment(root, 'cross', { 'js-sdk': 'minor', cli: 'none' });
  const first = await prepare(opts(root, '20261203.1', ['js-sdk']));
  assert.deepEqual(first.plan.packages[0].requiredChannels, ['npm', 'githubRelease']);
  await apply(root, first);
  await put(root, 'releases/20261204.1.json', encode({ status: 'draft' }));
  const reads = [];
  const index = await historyIndex(root, { onRead: (file) => reads.push(file) });
  assert.equal(index.consumed.has(key('cross', 'js-sdk')), true);
  assert.equal(index.consumed.has(key('cross', 'cli')), false);
  assert.equal(new Set(reads).size, reads.length);
  await assert.rejects(prepare(opts(root, '20261205.1', ['js-sdk'])), /恢复原批次/);
  const cli = await prepare(opts(root, '20261205.1', ['cli']));
  assert.equal(cli.plan.packages[0].version, '0.1.0');
  assert.deepEqual(cli.plan.fragments[0].includedUnits, ['cli']);
  await assert.rejects(prepare(opts(root, '20261203.1', ['cli'])), /恢复原批次/);
});
test('已发布基线最高 bump 和 CLI 联动，确定性输出及 patch', async (t) => {
  const root = await fixture(t);
  await fragment(root, 'initial', { 'js-sdk': 'none', cli: 'none' });
  const initial = await prepare(opts(root, '20261203.1', ['js-sdk', 'cli']));
  await apply(root, initial);
  const proofs = { completed: [receipt(initial)], verifyEvidence: async () => {} };
  await fragment(root, 'fix', { 'js-sdk': 'patch' });
  await fragment(root, 'feature', { 'js-sdk': 'minor' });
  await assert.rejects(prepare(opts(root, '20261204.1', ['js-sdk'])), /恢复原批次/);
  const report = await prepare(opts(root, '20261204.1', ['js-sdk'], proofs));
  assert.deepEqual(report.plan.packages.map((item) => [item.unit, item.version]), [['js-sdk', '1.1.0'], ['cli', '0.1.1']]);
  assert.deepEqual(report, await prepare(opts(root, '20261204.1', ['js-sdk'], proofs)));
  const lock = report.files.find((item) => item.path === 'packages/cli/package-lock.json');
  const embedded = JSON.parse(Buffer.from(lock.contentBase64, 'base64')).packages['node_modules/@wuying-team/wuying-sdk'];
  assert.equal(embedded.version, '1.1.0');
  assert.equal(embedded.resolved, 'file:../js-sdk');
  await writeReport(root, '_output/test', report);
  assert.match(await readFile(path.join(root, '_output/test/changes.patch'), 'utf8'), /diff --git/);
});
test('新计划只记录回执摘要，重新生成时核验内网原件', async (t) => {
  const root = await fixture(t);
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q');
  await fragment(root, 'initial', { 'js-sdk': 'none' });
  const first = await prepare(opts(root, '20261203.1', ['js-sdk']));
  await apply(root, first);
  await fragment(root, 'patch', { 'js-sdk': 'patch' });
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture');
  const source = git('rev-parse', 'HEAD');
  const proof = { ...receipt(first), internalRunUrl: 'https://internal.example.invalid/run/123' };
  const seen = [];
  const verifyEvidence = async (value) => { seen.push(value); };
  const report = await prepare({ root, source, batch: '20261204.1', units: ['js-sdk'], completed: [proof], verifyEvidence });
  const relative = '.aoneci/release-evidence/20261204.1.json';
  const bytes = encode([proof]);
  assert.equal(report.plan.preparation.completed, undefined);
  assert.equal(report.plan.preparation.completedSha256, hash(bytes));
  assert.ok(!JSON.stringify(report.plan).includes(proof.internalRunUrl));
  assert.deepEqual(Buffer.from(report.files.find((item) => item.path === relative).contentBase64, 'base64'), bytes);
  assert.deepEqual(await regenerate({ root, report, verifyEvidence }), report);
  const changed = report.files.map((item) => ({ path: item.path, status: item.beforeSha256 ? 'M' : 'A' }));
  await apply(root, report);
  assert.equal(await validateGeneratedRequest({ root, base: source, changed, verifyEvidence }), true);
  assert.deepEqual(seen, [proof, proof, proof]);
  await put(root, relative, encode([]));
  await assert.rejects(validateGeneratedRequest({ root, base: source, changed, verifyEvidence }), /摘要改变/);
  await unlink(path.join(root, relative));
  await assert.rejects(validateGeneratedRequest({ root, base: source, changed, verifyEvidence }), /缺失/);
});

test('跨包部分完成保留，全部正式渠道完成原样归档，归档后定位及旧分支带回拒绝', async (t) => {
  const root = await fixture(t);
  await fragment(root, 'cross', { 'js-sdk': 'patch', cli: 'none' });
  const bytes = await readFile(path.join(root, '.changes/cross.md'));
  const node = await prepare(opts(root, '20261203.1', ['js-sdk']));
  await apply(root, node);
  const cli = await prepare(opts(root, '20261204.1', ['cli']));
  await apply(root, cli);
  const base = { root, source: SOURCE, batch: '20261205.1', verifyEvidence: async () => {} };
  await assert.rejects(archive({ ...base, evidence: [receipt(node)] }), /没有全部完成/);
  const bad = receipt(node); bad.units[0].channels.npm.status = 'planned';
  await assert.rejects(archive({ ...base, evidence: [bad, receipt(cli)] }), /渠道验收不完整/);
  const evidence = [receipt(node), receipt(cli)];
  const report = await archive({ ...base, evidence });
  await apply(root, report);
  const index = await historyIndex(root);
  assert.deepEqual(await fragmentBytes(root, node.plan.fragments[0], index), bytes);
  await validatePlan({ root, batch: node.plan.batchId });
  assert.equal((await archive({ ...base, evidence })).reused, true);
  await put(root, '.changes/cross.md', bytes);
  await assert.rejects(prepare(opts(root, '20261206.1', ['cli'])), /带回已归档/);
});
test('未消费的 none 声明不阻断已发布单元归档', async (t) => {
  const root = await fixture(t);
  await fragment(root, 'cross-none', { 'js-sdk': 'patch', cli: 'none' });
  const node = await prepare(opts(root, '20261203.1', ['js-sdk']));
  await apply(root, node);
  const report = await archive({ root, source: SOURCE, batch: '20261204.1', evidence: [receipt(node)], verifyEvidence: async () => {} });
  const manifestFile = report.files.find((item) => item.path === 'releases/archive/20261204.1/manifest.json');
  const manifest = JSON.parse(Buffer.from(manifestFile.contentBase64, 'base64'));
  assert.deepEqual(manifest.fragments[0].units, ['js-sdk']);
  assert.deepEqual(manifest.fragments[0].batches, [{ unit: 'js-sdk', batchId: '20261203.1' }]);
});
test('冲突历史、片段篡改和凭空完成被拒绝', async (t) => {
  const root = await fixture(t);
  await fragment(root, 'initial', { 'js-sdk': 'none' });
  const report = await prepare(opts(root, '20261203.1', ['js-sdk']));
  await apply(root, report);
  await assert.rejects(archive({ root, source: SOURCE, batch: '20261204.1', evidence: [receipt(report)] }), /权威验收/);
  await put(root, '.changes/initial.md', '篡改正文');
  await assert.rejects(validatePlan({ root, batch: '20261203.1' }), /摘要改变/);
  const conflict = structuredClone(report.plan);
  conflict.batchId = '20261204.1'; conflict.releaseTag = 'release/20261204.1';
  conflict.packages[0].tag = conflict.releaseTag;
  await put(root, 'releases/20261204.1.json', encode(conflict));
  await assert.rejects(historyIndex(root), /重复纳入/);
});
test('无末尾换行的 patch 可应用且原文不丢失', async (t) => {
  const root = await fixture(t);
  await put(root, 'plain.txt', '旧内容');
  const report = { batchId: '20261203.1', files: [{ path: 'plain.txt', beforeSha256: hash(Buffer.from('旧内容')),
    afterSha256: hash(Buffer.from('新内容')), contentBase64: Buffer.from('新内容').toString('base64') }] };
  await writeReport(root, '_output/test', report);
  execFileSync('git', ['apply', '_output/test/changes.patch'], { cwd: root });
  assert.equal(await readFile(path.join(root, 'plain.txt'), 'utf8'), '新内容');
});
test('固定 Git 来源重新生成准备及归档申请，拒绝业务夹带和 master 前进', async (t) => {
  const root = await fixture(t);
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q');
  const commit = () => {
    git('add', '.');
    git('-c', 'user.name=离线测试', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', '离线夹具');
    return git('rev-parse', 'HEAD');
  };
  await fragment(root, 'initial', { 'js-sdk': 'patch' });
  const source = commit();
  const report = await prepare({ root, source, batch: '20261203.1', units: ['js-sdk'], historyRef: source });
  await apply(root, report);
  const changed = report.files.map((item) => ({ path: item.path, status: item.beforeSha256 ? 'M' : 'A' }));
  assert.equal(await validateGeneratedRequest({ root, base: source, changed }), true);
  await put(root, 'packages/js-sdk/business.ts', '业务夹带');
  await assert.rejects(validateGeneratedRequest({ root, base: source, changed: [...changed, { path: 'packages/js-sdk/business.ts', status: 'A' }] }), /越界修改/);
  await unlink(path.join(root, 'packages/js-sdk/business.ts'));
  const prepared = commit();
  await assert.rejects(validateGeneratedRequest({ root, base: prepared, changed }), /master 已前进/);
  const archiveReport = await archive({ root, source: prepared, batch: '20261204.1', historyRef: prepared,
    evidence: [receipt(report)], verifyEvidence: async () => {} });
  await apply(root, archiveReport);
  const moved = archiveReport.files.map((item) => ({ path: item.path, status: item.afterSha256 === null ? 'D' : 'A' }));
  assert.equal(await validateGeneratedRequest({ root, base: prepared, changed: moved, verifyEvidence: async () => {} }), true);
  const movedFile = archiveReport.files.find((item) => item.path.endsWith('/fragments/initial.md'));
  await put(root, movedFile.path, '归档篡改');
  await assert.rejects(validateGeneratedRequest({ root, base: prepared, changed: moved, verifyEvidence: async () => {} }), /生成文件不一致/);
});

test('发现任务只选择需要发布的单元并按来源日期生成下一批次', async (t) => {
  const root = await fixture(t);
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q');
  await fragment(root, 'business', { 'js-sdk': 'minor', 'go-mobile': 'patch' });
  await fragment(root, 'internal-only', { cli: 'none' });
  git('add', '.');
  git('-c', 'user.name=离线测试', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', '固定来源');
  const source = git('rev-parse', 'HEAD');
  const result = await discover({ root, source });
  assert.equal(result.status, 'release-required');
  assert.deepEqual(result.selectedUnits, ['js-sdk', 'go-mobile']);
  assert.match(result.batchId, /^\d{8}\.1$/);
  assert.equal(result.fragments.length, 2);
  assert.equal(result.fragments.every((item) => /^[a-f0-9]{64}$/.test(item.sha256)), true);
});

test('普通 MR A、B 跨天复用待审核批次，合并说明并按最高级别联动 CLI', async (t) => {
  const root = await fixture(t);
  const env = { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', env }).trim();
  git('init', '-q', '-b', 'master');
  const commit = (day, message) => {
    env.GIT_COMMITTER_DATE = env.GIT_AUTHOR_DATE = `2026-12-${day}T12:00:00+08:00`;
    git('add', '.');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  await fragment(root, 'initial', { 'js-sdk': 'minor', cli: 'minor' });
  const initial = await prepare(opts(root, '20261223.1', ['js-sdk', 'cli']));
  await apply(root, initial);
  await apply(root, await archive({ root, source: SOURCE, batch: '20261224.1', evidence: [receipt(initial)], verifyEvidence: async () => {} }));
  commit(24, '已完成 JS 和 CLI 首发');
  const merge = async (day, id, bump, summary) => {
    await put(root, `.changes/${id}.md`, renderFragment({ packages: { 'js-sdk': bump }, category: 'changed', breaking: false, summary }));
    const source = commit(day, id);
    const { batchId, selectedUnits } = await discover({ root, source });
    assert.deepEqual(selectedUnits, ['js-sdk', 'cli']);
    return opts(root, batchId, selectedUnits, { source, historyRef: source });
  };
  const fix = '修复会话查询超时后未释放连接的问题。', feature = '新增按标签筛选会话的能力。';
  const a = await merge(25, 'mr-a', 'patch', fix);
  const draft = await prepare(a);
  assert.equal(draft.plan.preparation.sourceCommit, a.source);
  assert.deepEqual(draft.plan.packages.map((item) => item.version), ['1.0.1', '0.1.1']);
  const b = await merge(26, 'mr-b', 'minor', feature);
  assert.notEqual(b.batch, draft.batchId);
  const options = { ...b, batch: draft.batchId };
  const report = await prepare(options);
  assert.equal(report.plan.batchId, a.batch);
  assert.equal(report.sourceCommit, b.source);
  assert.equal(report.plan.preparation.sourceCommit, b.source);
  assert.deepEqual(report.plan.fragments.map((item) => item.id), ['mr-a', 'mr-b']);
  assert.deepEqual(report.plan.packages.map(({ unit, previousVersion, bump, version }) => [unit, previousVersion, bump, version]),
    [['js-sdk', '1.0.0', 'minor', '1.1.0'], ['cli', '0.1.0', 'patch', '0.1.1']]);
  const [js, cli] = report.plan.packages;
  assert.equal(cli.linkedFrom, 'js-sdk');
  const log = Buffer.from(report.files.find((file) => file.path === js.changelog).contentBase64, 'base64').toString();
  for (const text of [js.releaseNotes, log]) for (const summary of [fix, feature]) assert.ok(text.includes(summary), summary);
  assert.deepEqual(await prepare(options), report);
});

test('仅 none 片段发现为 no-op，不创建空批次', async (t) => {
  const root = await fixture(t);
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q');
  await fragment(root, 'internal-only', { 'js-sdk': 'none', cli: 'none' });
  git('add', '.');
  git('-c', 'user.name=离线测试', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', '固定来源');
  const result = await discover({ root, source: git('rev-parse', 'HEAD') });
  assert.equal(result.status, 'no-release');
  assert.equal(result.batchId, null);
  assert.deepEqual(result.selectedUnits, []);
});

test('历史规模增加仍每份只读一次，按数字批次排序且不读取归档正文', async (t) => {
  const root = await fixture(t);
  await fragment(root, 'seed', { cli: 'none' });
  const initial = await prepare(opts(root, '20261203.1', ['cli']));
  for (let count = 1; count <= 120; count++) {
    const plan = structuredClone(initial.plan);
    plan.batchId = `20261203.${count}`; plan.releaseTag = `release/${plan.batchId}`;
    plan.packages[0].tag = plan.releaseTag;
    plan.fragments[0].id = `fragment-${count}`; plan.fragments[0].path = `.changes/fragment-${count}.md`;
    await put(root, `releases/${plan.batchId}.json`, encode(plan));
  }
  const reads = [];
  const index = await historyIndex(root, { onRead: (file) => reads.push(file) });
  assert.equal(reads.length, 120);
  assert.equal(new Set(reads).size, 120);
  assert.equal([...index.plans.keys()].at(-1), '20261203.120');
  assert.equal(reads.some((file) => file.includes('/fragments/')), false);
});

test('归档前后同一活跃片段的选择和版本一致，旧首版只需公开必需渠道', async (t) => {
  const root = await fixture(t);
  await fragment(root, 'initial', { 'js-sdk': 'none' });
  const initial = await prepare(opts(root, '20261203.1', ['js-sdk']));
  await apply(root, initial);
  const proof = receipt(initial);
  await fragment(root, 'active', { 'js-sdk': 'minor' });
  const before = await prepare(opts(root, '20261205.1', ['js-sdk'], { completed: [proof], verifyEvidence: async () => {} }));
  const archived = await archive({ root, source: SOURCE, batch: '20261204.1', evidence: [proof], verifyEvidence: async () => {} });
  await apply(root, archived);
  const after = await prepare(opts(root, '20261205.1', ['js-sdk']));
  assert.deepEqual(after.plan.packages, before.plan.packages);
  assert.deepEqual(after.plan.fragments, before.plan.fragments);

  const legacyRoot = await fixture(t);
  await fragment(legacyRoot, 'legacy', { 'js-sdk': 'none' });
  const legacy = await prepare(opts(legacyRoot, '20261202.1', ['js-sdk']));
  legacy.plan.initialRelease = true;
  delete legacy.plan.packages[0].requiredChannels;
  await put(legacyRoot, 'releases/20261202.1.json', encode(legacy.plan));
  const receiptLegacy = receipt({ plan: { ...legacy.plan, packages: [{ ...legacy.plan.packages[0], requiredChannels: ['npm', 'githubRelease'] }] } });
  receiptLegacy.planSha256 = hash(encode(legacy.plan));
  const legacyArchive = await archive({ root: legacyRoot, source: SOURCE, batch: '20261204.1', evidence: [receiptLegacy], verifyEvidence: async () => {} });
  assert.equal(legacyArchive.files.some((item) => item.path.endsWith('/fragments/legacy.md')), true);
});

test('正式证据在缺少只读身份或 HOME 不一致时不启动回读进程', async (t) => {
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  let calls = 0;
  const execute = () => { calls++; };
  for (const context of [{}, { RELEASE_ARCHIVE_READONLY_AUTH_CONFIRMED: 'true', RELEASE_ARCHIVE_READONLY_HOME: 'relative' },
    { RELEASE_ARCHIVE_READONLY_AUTH_CONFIRMED: 'true', RELEASE_ARCHIVE_READONLY_HOME: '/受控测试/只读身份' }]) {
    process.env = { HOME: '/受控测试/原身份', ...context };
    await assert.rejects(verifyCompletion({}, '/受控测试', execute), /隔离只读身份/);
  }
  assert.equal(calls, 0);
});

test('正式证据仅传入受控 HOME、只读 token 和工具路径', async (t) => {
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  process.env = { HOME: '/受控测试/只读身份', PATH: '/bin', TMPDIR: '/tmp',
    RELEASE_ARCHIVE_READONLY_AUTH_CONFIRMED: 'true', RELEASE_ARCHIVE_READONLY_HOME: '/受控测试/只读身份',
    GH_TOKEN: '测试只读身份', NODE_AUTH_TOKEN: '测试包仓身份', RELEASE_REPO_WRITER_HOME: '/受控测试/写身份',
    GIT_CONFIG_GLOBAL: '/受控测试/不允许继承的配置' };
  const proof = { status: 'completed' };
  let calls = 0;
  await verifyCompletion(proof, '/受控测试', (command, args, options) => {
    calls++;
    assert.equal(command, 'python3');
    assert.deepEqual(args.slice(1), ['verify-completion', '--receipt-stdin']);
    assert.equal(options.cwd, '/受控测试');
    assert.deepEqual(JSON.parse(options.input), proof);
    assert.deepEqual(options.env, { HOME: '/受控测试/只读身份', PATH: '/bin', TMPDIR: '/tmp',
      GH_TOKEN: '测试只读身份', GIT_CONFIG_NOSYSTEM: '1' });
  });
  assert.equal(calls, 1);
});

test('日常活跃检查不读取任何历史归档正文', async (t) => {
  const root = await fixture(t);
  await put(root, 'releases/archive/20261203.1/fragments/invalid.md', '不是合法片段');
  await fragment(root, 'active', { cli: 'none' });
  const result = await validateRepository({ root });
  assert.equal(result.ok, true);
  assert.equal(result.fragmentCount, 1);
});
