import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { deriveDocumentation, hash, hasLegacyScope, PLAN_PATH, validateLegacyScope, validateMetadata, validatePlan } from './first-release.mjs';

const scope = '@wuying-team/wuying-sdk';
const oldScope = '@aliyun' + '/wuying-sdk';
const fragment = `---
schema: 1
packages:
  js-sdk: none
  cli: none
category: changed
breaking: false
---

首次公开前调整包名与安装方式，不改变运行接口、协议或依赖版本。
`;

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'wuying-first-release-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const put = async (relative, value) => {
    const file = path.join(root, relative);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, typeof value === 'string' ? value : JSON.stringify(value));
  };
  const sdk = { name: scope, version: '1.0.0', exports: { '.': {} },
    repository: { url: 'https://github.com/wuying-team/wuying-sdk', directory: 'packages/js-sdk' } };
  const cli = { name: '@wuying-team/wuying-cli', version: '0.1.0', bin: { wuying: 'bin/wuying.mjs' },
    dependencies: { [scope]: 'file:../js-sdk' }, bundleDependencies: [scope] };
  const integration = { name: 'fixture-integration', version: '0.3.1',
    dependencies: { react: '^19.0.0', [scope]: 'file:./vendor/wuying-sdk' } };
  for (const [directory, metadata] of [['packages/js-sdk', sdk], ['packages/cli', cli], ['integrations/deepseek-harness', integration]]) {
    await put(directory + '/package.json', metadata);
    const dependencies = Object.fromEntries(Object.entries(metadata.dependencies ?? {}).reverse());
    await put(directory + '/package-lock.json', { name: metadata.name, version: metadata.version,
      packages: { '': { ...metadata, dependencies }, ...Object.fromEntries(Object.keys(dependencies).map((name) => ['node_modules/' + name, { version: '1.0.0' }])) } });
  }
  await put('.changes/node-first-release.md', fragment);
  await put('packages/js-sdk/CHANGELOG.md', '## 1.0.0\n### Migration\n首次公开前的包名适配。\n');
  const plan = { schemaVersion: 1, batchId: '20261202.1', status: 'planned', initialRelease: true,
    repository: 'wuying-team/wuying-sdk', packages: [{ unit: 'js-sdk', name: scope, version: '1.0.0', tag: 'js/v1.0.0',
      changelog: 'packages/js-sdk/CHANGELOG.md', distribution: { githubRelease: true, npm: true, npmRegistry: 'https://registry.npmjs.org', npmTag: 'latest',
        anpm: { name: '@ali/wuying-sdk', registry: 'https://registry.anpm.alibaba-inc.com', stableVersion: '1.0.0',
          stableTag: 'latest', previewTag: 'next', enabled: false, authentication: 'blocked-pending-official-noninteractive-auth' },
        packageFilenameSource: 'npm-pack-json', attachments: ['<npm-pack-filename>', 'manifest.tsv', 'SHA256SUMS'] } }],
    fragments: [{ id: 'node-first-release', path: '.changes/node-first-release.md', sha256: hash(fragment), retained: true, includedUnits: ['js-sdk'] }] };
  await put(PLAN_PATH, plan);
  await put('docs-site/docs/page.mdx', '当前派生文档\n');
  const source = { source_files: 1, repository: 'fixture/docs', commit: 'a'.repeat(40), tree: 'b'.repeat(40),
    file_sha256: { 'docs/page.mdx': hash('原始文档\n') } };
  await put('docs-site/SOURCE.json', source);
  return { root, put, plan, sdk, cli, source };
}

test('旧 npm 标识检查接受 Go/Java 路径，只拒绝旧 scope 和 tgz', () => {
  for (const text of [oldScope, '@aliyun' + '/wuying-cli', '@wuying' + '/wuying-sdk', '@wuying' + '/wuying-cli', './aliyun-' + 'wuying-sdk-1.0.0.tgz', 'aliyun-' + 'wuying-cli-0.1.0-beta.1.tgz', 'wuying-' + 'wuying-sdk-1.0.0.tgz']) {
    assert.equal(hasLegacyScope(text), true, text);
  }
  for (const text of [scope, 'github-com-aliyun-wuying-sdk-go-client', 'com-aliyun-wuying-sdk-manager-agent-manager', './wuying-team-wuying-sdk-1.0.0.tgz']) {
    assert.equal(hasLegacyScope(text), false, text);
  }
});

test('元数据与锁文件依赖比较不受 JSON 键顺序影响', async (t) => {
  const { root } = await fixture(t);
  await validateMetadata(root);
});

test('拒绝更改版本、命令、依赖、repository 或新增子入口', async (t) => {
  const { root, put, sdk, cli } = await fixture(t);
  for (const change of [{ name: oldScope }, { version: '2.0.0' }, { exports: { '.': {}, './internal': {} } },
    { repository: { url: 'https://github.com/other/repo', directory: 'packages/js-sdk' } }]) {
    await put('packages/js-sdk/package.json', { ...sdk, ...change });
    await assert.rejects(validateMetadata(root));
  }
  await put('packages/js-sdk/package.json', sdk);
  for (const change of [{ bin: { renamed: 'bin/wuying.mjs' } }, { dependencies: { [scope]: '^1.0.0' } }, { bundleDependencies: [] }]) {
    await put('packages/cli/package.json', { ...cli, ...change });
    await assert.rejects(validateMetadata(root));
  }
  await put('packages/cli/package.json', cli);
  const lock = JSON.parse(await readFile(path.join(root, 'packages/js-sdk/package-lock.json'), 'utf8'));
  lock.packages[''].name = oldScope;
  await put('packages/js-sdk/package-lock.json', lock);
  await assert.rejects(validateMetadata(root), /锁文件身份/);
});

test('首发计划保留跨包片段且不写回最终提交', async (t) => {
  const { root, plan } = await fixture(t);
  assert.deepEqual(await validatePlan(root), plan);
});

test('拒绝错误 registry、未授权 anpm、多包分发、缺失附件与片段越界', async (t) => {
  const { root, put, plan } = await fixture(t);
  for (const mutate of [
    (value) => { value.packages[0].distribution.npm = false; },
    (value) => { value.packages[0].distribution.npmRegistry = 'https://registry.anpm.alibaba-inc.com'; },
    (value) => { value.packages[0].distribution.anpm.previewTag = 'latest'; },
    (value) => { value.packages[0].distribution.anpm.name = scope; },
    (value) => { value.packages[0].distribution.anpm.enabled = true; },
    (value) => { value.packages[0].changelog = '../outside.md'; },
    (value) => { value.fragments[0].id = '../outside'; value.fragments[0].path = '.changes/../outside.md'; },
    (value) => { value.packages.push(value.packages[0]); },
    (value) => { value.packages[0].distribution.attachments.pop(); },
    (value) => { value.internalCommit = 'a'.repeat(40); },
    (value) => { value.fragments[0].retained = false; },
  ]) {
    const invalid = structuredClone(plan);
    mutate(invalid);
    await put(PLAN_PATH, invalid);
    await assert.rejects(validatePlan(root));
  }
});

test('片段修改需要显式刷新摘要，默认校验不修改文件', async (t) => {
  const { root, put } = await fixture(t);
  await put('.changes/node-first-release.md', fragment + '\n补充首发说明。\n');
  const before = await readFile(path.join(root, PLAN_PATH), 'utf8');
  await assert.rejects(validatePlan(root), /摘要已变化/);
  assert.equal(await readFile(path.join(root, PLAN_PATH), 'utf8'), before);
  await validatePlan(root, true);
  await validatePlan(root);
});

test('派生文档记录原始与当前摘要，不改 SOURCE.json', async (t) => {
  const { root, source } = await fixture(t);
  const before = await readFile(path.join(root, 'docs-site/SOURCE.json'));
  const derived = await deriveDocumentation(root);
  assert.deepEqual(derived.changedFiles['docs/page.mdx'], { sourceSha256: source.file_sha256['docs/page.mdx'], currentSha256: hash('当前派生文档\n') });
  assert.equal(derived.originalSource.manifestSha256, hash(before));
  assert.deepEqual(await readFile(path.join(root, 'docs-site/SOURCE.json')), before);
});

test('拒绝来源文档路径穿越、缺失文件与符号链接', async (t) => {
  const { root, put, source } = await fixture(t);
  await put('docs-site/SOURCE.json', { ...source, file_sha256: { '../outside.mdx': hash('x') } });
  await assert.rejects(deriveDocumentation(root), /路径非法/);
  await put('docs-site/SOURCE.json', { ...source, file_sha256: { 'docs/missing.mdx': hash('x') } });
  await assert.rejects(deriveDocumentation(root));
  await symlink('page.mdx', path.join(root, 'docs-site/docs/link.mdx'));
  await put('docs-site/SOURCE.json', { ...source, file_sha256: { 'docs/link.mdx': hash('x') } });
  await assert.rejects(deriveDocumentation(root), /符号链接/);
});

test('历史豁免不扩散到当前维护文件', async (t) => {
  const { root, put } = await fixture(t);
  execFileSync('git', ['init', '-q', root]);
  await put('docs/archive/legacy.md', oldScope);
  execFileSync('git', ['-C', root, 'add', '.']);
  await validateLegacyScope(root);
  await put('README.md', oldScope);
  execFileSync('git', ['-C', root, 'add', 'README.md']);
  await assert.rejects(validateLegacyScope(root), /README.md/);
});
