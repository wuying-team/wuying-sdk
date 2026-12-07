// 人工首发的元数据校验与摘要生成；不升版本、不发布、不改原始来源记录。
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile, lstat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { validateFragmentText } from './change-fragment.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const PLAN_PATH = 'releases/20261202.1.json';
export const LEGACY_SCOPE_EXCEPTIONS = Object.freeze({
  'demos/agentshell-web-demo/': '固定旧提交的 Demo，不能只替换 scope 升级其 SDK。',
  'docs/archive/': '历史归档，不作为当前安装说明。',
  'packages/js-sdk/docs/mindcenter-development/': '历史设计与验收记录。',
  'docs-site/SOURCE.json': '原始文档快照的文件名和摘要记录。',
  'docs-site/api-operation-manifest.json': '原始归档的 API 来源身份，不升级来源。',
});

export const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const json = async (root, name) => JSON.parse(await readFile(path.join(root, name), 'utf8'));
const require = (condition, message) => { if (!condition) throw new Error(message); };

export async function validateMetadata(root = ROOT) {
  const sdk = await json(root, 'packages/js-sdk/package.json');
  const cli = await json(root, 'packages/cli/package.json');
  const integration = await json(root, 'integrations/deepseek-harness/package.json');
  require(sdk.name === '@wuying-team/wuying-sdk' && sdk.version === '1.0.0', 'SDK 首发包名或版本不匹配');
  require(cli.name === '@wuying-team/wuying-cli' && cli.version === '0.1.0', 'CLI 包名或版本不匹配');
  require(cli.bin.wuying === 'bin/wuying.mjs', 'CLI 命令发生变化');
  require(cli.dependencies[sdk.name] === 'file:../js-sdk', 'CLI 本地 SDK 引用不匹配');
  require(JSON.stringify(cli.bundleDependencies) === JSON.stringify([sdk.name]), 'CLI 内嵌 SDK 不匹配');
  require(integration.dependencies[sdk.name] === 'file:./vendor/wuying-sdk', '集成 SDK 引用不匹配');
  require(sdk.repository.url === 'https://github.com/wuying-team/wuying-sdk'
    && sdk.repository.directory === 'packages/js-sdk', 'SDK repository 不匹配');
  require(Object.keys(sdk.exports).join() === '.', '首发不允许新增或恢复子入口');
  for (const directory of ['packages/js-sdk', 'packages/cli', 'integrations/deepseek-harness']) {
    const metadata = await json(root, directory + '/package.json');
    const lock = await json(root, directory + '/package-lock.json');
    require(lock.name === metadata.name && lock.version === metadata.version
      && lock.packages[''].name === metadata.name && lock.packages[''].version === metadata.version,
    directory + ' 锁文件身份不匹配');
    require(isDeepStrictEqual(lock.packages[''].dependencies ?? {}, metadata.dependencies ?? {}),
      directory + ' 锁文件依赖不匹配');
    for (const name of Object.keys(metadata.dependencies ?? {})) {
      require(lock.packages['node_modules/' + name], directory + ' 缺少锁定依赖：' + name);
    }
  }
}

export async function validatePlan(root = ROOT, update = false) {
  const plan = await json(root, PLAN_PATH);
  require(plan.schemaVersion === 1 && plan.batchId === '20261202.1'
    && plan.status === 'planned' && plan.initialRelease === true, '首发计划身份不匹配');
  require(plan.repository === 'wuying-team/wuying-sdk', '首发目标仓库不匹配');
  require(plan.packages.length === 1, '首发只能发布 Node SDK');
  const unit = plan.packages[0];
  require(unit.unit === 'js-sdk' && unit.name === '@wuying-team/wuying-sdk'
    && unit.version === '1.0.0' && unit.tag === 'js/v1.0.0'
    && unit.changelog === 'packages/js-sdk/CHANGELOG.md', '首发发布单元不匹配');
  require(unit.distribution.githubRelease === true && unit.distribution.npm === true
    && unit.distribution.npmRegistry === 'https://registry.npmjs.org' && unit.distribution.npmTag === 'latest'
    && unit.distribution.anpm?.name === '@ali/wuying-sdk'
    && unit.distribution.anpm.registry === 'https://registry.anpm.alibaba-inc.com'
    && unit.distribution.anpm.stableVersion === unit.version
    && unit.distribution.anpm.stableTag === 'latest' && unit.distribution.anpm.previewTag === 'next'
    && unit.distribution.anpm.enabled === false
    && unit.distribution.anpm.authentication === 'blocked-pending-official-noninteractive-auth'
    && unit.distribution.packageFilenameSource === 'npm-pack-json'
    && JSON.stringify(unit.distribution.attachments) === JSON.stringify(['<npm-pack-filename>', 'manifest.tsv', 'SHA256SUMS']),
  '首发分发方式不匹配');
  const changelog = await readFile(path.join(root, unit.changelog), 'utf8');
  require(changelog.includes('## 1.0.0') && changelog.includes('### Migration'), '首版 CHANGELOG 缺少版本或迁移说明');
  require(plan.fragments.length > 0, '必须记录本批片段来源');
  for (const fragment of plan.fragments) {
    require(fragment.id === 'node-first-release' && fragment.path === '.changes/' + fragment.id + '.md', '片段路径不匹配');
    const bytes = await readFile(path.join(root, fragment.path));
    const checked = validateFragmentText(bytes.toString('utf8'), fragment.path);
    require(checked.errors.length === 0, '首发片段格式不合法');
    require(fragment.retained === true && JSON.stringify(fragment.includedUnits) === JSON.stringify(['js-sdk'])
      && checked.fragment.packages.cli === 'none', '跨包片段必须保留未发布的 CLI 内容');
    if (update) fragment.sha256 = hash(bytes);
    else require(fragment.sha256 === hash(bytes), '片段摘要已变化，请重新审核并生成');
  }
  // 发布计划不能包含自身最终 commit，最终映射由 CI/发布审计单独记录。
  require(!Object.keys(plan).some((key) => /^(source|internal|public)?commit(sha)?$/i.test(key)), '计划禁止自引用提交');
  if (update) await writeFile(path.join(root, PLAN_PATH), JSON.stringify(plan, null, 2) + '\n');
  return plan;
}

export async function deriveDocumentation(root = ROOT) {
  const source = await json(root, 'docs-site/SOURCE.json');
  require(source.source_files === Object.keys(source.file_sha256).length, '文档原始来源文件数不匹配');
  const changed = {};
  for (const relative of Object.keys(source.file_sha256).sort()) {
    require(!path.isAbsolute(relative) && !relative.split('/').includes('..'), '文档来源路径非法');
    const file = path.join(root, 'docs-site', relative);
    require((await lstat(file)).isFile(), '原始文档文件缺失或是符号链接：' + relative);
    const current = hash(await readFile(file));
    if (current !== source.file_sha256[relative]) {
      changed[relative] = { sourceSha256: source.file_sha256[relative], currentSha256: current };
    }
  }
  return {
    schemaVersion: 1,
    originalSource: { repository: source.repository, commit: source.commit, tree: source.tree,
      manifest: 'SOURCE.json', manifestSha256: hash(await readFile(path.join(root, 'docs-site/SOURCE.json'))) },
    transformations: ['首发包名、当前安装示例与公开仓下载路径适配', '同步语言示例分类摘要，不升级原始 API 归档身份'],
    changedFiles: changed,
    legacyScopeExceptions: LEGACY_SCOPE_EXCEPTIONS,
    note: '原始来源摘要保持不变；仅记录当前派生文件摘要，不宣称当前 API 已全量重生成或版本已发布。',
  };
}

export function hasLegacyScope(text) {
  // npm 安装包必须具有版本和 .tgz 后缀；Go/Java 路由中的 aliyun 不属于 npm scope。
  return ['@aliyun', '@wuying'].some((prefix) => ['sdk', 'cli'].some((unit) => text.includes(prefix + '/wuying-' + unit)))
    || /(?:^|[^A-Za-z0-9_-])(?:aliyun|wuying)-wuying-(?:sdk|cli)-\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?\.tgz\b/.test(text);
}

export async function validateLegacyScope(root = ROOT) {
  const paths = execFileSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
  for (const relative of paths) {
    if (Object.keys(LEGACY_SCOPE_EXCEPTIONS).some((rule) => rule.endsWith('/') ? relative.startsWith(rule) : relative === rule)) continue;
    const bytes = await readFile(path.join(root, relative));
    require(!hasLegacyScope(bytes.toString('utf8')), '维护文件残留旧包名：' + relative);
  }
}

export async function main(args = process.argv.slice(2)) {
  require(args.length === 0 || (args.length === 1 && args[0] === '--write'), '只支持默认校验或 --write');
  const update = args[0] === '--write';
  await validateMetadata();
  await validateLegacyScope();
  await validatePlan(ROOT, update);
  const derived = await deriveDocumentation();
  const output = path.join(ROOT, 'docs-site/SOURCE-DERIVED.json');
  if (update) await writeFile(output, JSON.stringify(derived, null, 2) + '\n');
  else require(JSON.stringify(await json(ROOT, 'docs-site/SOURCE-DERIVED.json')) === JSON.stringify(derived), '文档派生摘要已过期');
  console.log('首发准备校验通过；许可、文档站点、远端写入与正式发布仍需人工确认。');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
