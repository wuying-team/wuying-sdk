#!/usr/bin/env node
/**
 * Build a reviewed, complete offline SDK delivery without touching an old one.
 * Run only after the API and migration documents have been reviewed/frozen.
 *
 *   node scripts/build-delivery-bundle.mjs
 *   node scripts/build-delivery-bundle.mjs --output artifacts/nodejs-sdk-YYYYMMDD-reviewed
 *   node scripts/build-delivery-bundle.mjs --v1-baseline origin/master
 *
 * Existing Node build artifacts and local developer dependencies are required.
 * Python 3's standard zipfile module writes and reads Unicode ZIP names; some
 * macOS zip/unzip binaries do not support the standard UTF-8 filename flag.
 * This script does not build, publish, install repository dependencies, or call
 * services. It packs offline, runs the package verifier serially, copies only
 * public delivery files, and verifies the ZIP after extracting it locally.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  copyFileSync, constants, existsSync, lstatSync, mkdirSync, mkdtempSync,
  readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = realpathSync(fileURLToPath(new URL('../', import.meta.url)));
const artifactRoot = join(root, 'artifacts');
const parts = Object.fromEntries(new Intl.DateTimeFormat('en', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
}).formatToParts(new Date()).filter(part => ['year', 'month', 'day'].includes(part.type)).map(part => [part.type, part.value]));
const date = `${parts.year}-${parts.month}-${parts.day}`;
const compactDate = date.replaceAll('-', '');
const args = process.argv.slice(2);
const options = new Map();
for (let index = 0; index < args.length; index += 2) {
  const option = args[index];
  assert(['--output', '--v1-baseline'].includes(option) && args[index + 1] && !options.has(option),
    'Usage: build-delivery-bundle.mjs [--output artifacts/new-directory] [--v1-baseline git-ref]');
  options.set(option, args[index + 1]);
}
const output = options.has('--output') ? resolve(options.get('--output')) : join(artifactRoot, `nodejs-sdk-${compactDate}-reviewed`);
const v1Reference = options.get('--v1-baseline') ?? 'origin/master';
const apiDocument = 'docs/NodeJS-SDK-API-V3.md';
const migrationDocument = 'docs/V1-V3-迁移接口对照.md';
const reviewDocument = 'docs/NodeJS-SDK-API-V3-核验记录.md';
const streamDocument = 'docs/流式消息接入指南-v1.md';
const publicDocuments = [apiDocument, migrationDocument, reviewDocument, streamDocument];
const sourceDocuments = ['README.md', ...publicDocuments];

function sha256(file) { return createHash('sha256').update(readFileSync(file)).digest('hex'); }
function json(file) { return JSON.parse(readFileSync(file, 'utf8')); }
function git(args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, 'Could not inspect the source Git snapshot');
  return result.stdout.trim();
}
function run(label, command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: root, encoding: 'utf8', timeout: 120_000, maxBuffer: 4 * 1024 * 1024, ...options,
  });
  if (result.error || result.status !== 0) {
    const detail = result.error?.message ?? (result.stderr || result.stdout || '').trim().slice(0, 1800);
    throw new Error(`${label} failed (exit ${result.status ?? 'n/a'}): ${detail}`);
  }
  console.log(`${label}: passed`);
  return result.stdout;
}
function writeNew(file, value) {
  writeFileSync(join(output, file), typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
}
function walk(directory, prefix = '') {
  return readdirSync(directory).flatMap(name => {
    const file = join(directory, name);
    const portable = prefix ? `${prefix}/${name}` : name;
    const metadata = lstatSync(file);
    assert(!metadata.isSymbolicLink(), `Unexpected symlink in delivery: ${portable}`);
    return metadata.isDirectory() ? walk(file, portable) : [portable];
  }).sort();
}

function inspectZipUtf8Headers(file, expectedFiles) {
  const bytes = readFileSync(file);
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  let end = -1;
  // Locate the actual end record, not a signature inside compressed bytes.
  for (let offset = bytes.length - 22; offset >= Math.max(0, bytes.length - 22 - 65535); offset--) {
    if (bytes.readUInt32LE(offset) === 0x06054b50 && offset + 22 + bytes.readUInt16LE(offset + 20) === bytes.length) {
      end = offset; break;
    }
  }
  assert(end >= 0, 'ZIP end-of-directory record is missing');
  assert.equal(bytes.readUInt16LE(end + 4), 0, 'Multi-disk ZIP is not supported');
  assert.equal(bytes.readUInt16LE(end + 6), 0, 'Multi-disk central directory is not supported');
  const count = bytes.readUInt16LE(end + 10);
  assert.equal(bytes.readUInt16LE(end + 8), count, 'ZIP disk entry counts differ');
  assert.equal(count, expectedFiles.length, 'ZIP header entry count differs');
  const centralSize = bytes.readUInt32LE(end + 12);
  const centralStart = bytes.readUInt32LE(end + 16);
  assert.equal(centralStart + centralSize, end, 'Unexpected ZIP central directory span');
  let cursor = centralStart;
  const headers = [];
  for (let index = 0; index < count; index++) {
    assert(cursor + 46 <= end, 'Truncated ZIP central header');
    assert.equal(bytes.readUInt32LE(cursor), 0x02014b50, 'ZIP central header signature differs');
    const centralFlags = bytes.readUInt16LE(cursor + 8);
    const nameLength = bytes.readUInt16LE(cursor + 28);
    const extraLength = bytes.readUInt16LE(cursor + 30);
    const commentLength = bytes.readUInt16LE(cursor + 32);
    const next = cursor + 46 + nameLength + extraLength + commentLength;
    assert(next <= end, 'Truncated ZIP central entry');
    const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameLength);
    const name = utf8.decode(nameBytes);
    const local = bytes.readUInt32LE(cursor + 42);
    assert(local + 30 <= centralStart, 'Invalid ZIP local header offset');
    assert.equal(bytes.readUInt32LE(local), 0x04034b50, 'ZIP local header signature differs');
    const localFlags = bytes.readUInt16LE(local + 6);
    const localNameLength = bytes.readUInt16LE(local + 26);
    assert(local + 30 + localNameLength <= centralStart, 'Truncated ZIP local name');
    assert(nameBytes.equals(bytes.subarray(local + 30, local + 30 + localNameLength)), 'Local and central ZIP filename bytes differ');
    assert.equal(localFlags, centralFlags, 'Local and central ZIP flags differ');
    const nonAscii = /[^\x00-\x7f]/.test(name);
    if (nonAscii) assert.equal(centralFlags & 0x0800, 0x0800, `Missing standard UTF-8 flag in local/central headers: ${name}`);
    headers.push({ file: name, localFlags, centralFlags, utf8Flag: Boolean(centralFlags & 0x0800), nonAscii });
    cursor = next;
  }
  assert.equal(cursor, end, 'ZIP central directory has unexpected trailing records');
  assert.deepEqual(headers.map(header => header.file).sort(), expectedFiles, 'Raw ZIP UTF-8 names differ from the allowlist');
  return headers;
}

const createZipProgram = `
import json, sys, zipfile
files = json.loads(sys.stdin.read())
with zipfile.ZipFile(sys.argv[1], "x", compression=zipfile.ZIP_DEFLATED, compresslevel=6, allowZip64=False) as archive:
    for name in files:
        archive.write(name, arcname=name)
`;

const listZipProgram = `
import json, sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as archive:
    print(json.dumps(archive.namelist(), ensure_ascii=False))
`;

const extractZipProgram = `
import json, sys, zipfile
expected = sorted(json.loads(sys.stdin.read()))
with zipfile.ZipFile(sys.argv[1]) as archive:
    assert sorted(archive.namelist()) == expected, "ZIP allowlist changed before extraction"
    assert archive.testzip() is None, "ZIP payload CRC verification failed"
    archive.extractall(sys.argv[2])
`;
function inspectText(file, content) {
  for (const [kind, pattern] of [
    ['developer absolute path', /\/Users\/[^\s"'<>]+|\/home\/[^\s"'<>]+|[A-Za-z]:\\(?:Users|Documents)\\/],
    ['access key', /\bLTAI[A-Za-z0-9]{12,}\b/],
    ['private key', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
    ['JWT', /\beyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\b/],
  ]) assert(!pattern.test(content), `${kind} detected in ${file}`);
  const literal = /["']?(?:authCode|loginToken|accessKeySecret|imToken)["']?\s*[:=]\s*["']([^"'\r\n]*)["']/gi;
  for (const match of content.matchAll(literal)) {
    const value = match[1];
    const placeholder = !value || /^(?:fixture[-_]|test[-_]|mock[-_]|YOUR_|your[-_]|<|\[|\$\{|authCode$|loginToken$|accessKeySecret$)/i.test(value)
      || /^(?:initial|current|token|undefined)$/.test(value) || /占位|示例|令牌|凭证|填写|替换/.test(value);
    assert(placeholder, `Hardcoded credential detected in ${file}`);
  }
}

function readme(pkg, packageValidation) {
  return `# 无影 Node.js SDK 完整测试交付包\n\n`
    + `本包提供 \`${pkg.name}@${pkg.version}\` 的本地 npm 安装包、对客 API 文档、V1→V3 迁移对照和验证记录。V3 指接口代际，npm 版本仍为 ${pkg.version}；没有发布到 npm。\n\n`
    + `## 内容\n\n`
    + `- \`sdk/${packageValidation.tarball.file}\`：CJS、ESM 和 TypeScript 声明的 npm 安装包。\n`
    + `- [API 文档](${apiDocument})：参数、返回、示例、订阅、错误和运行限制。\n`
    + `- [V1→V3 迁移接口对照](${migrationDocument})：旧文档与当前接口的对应关系和差异。\n`
    + `- [API 核验记录](${reviewDocument})：逐模块问题、修订和核验依据。\n`
    + `- [流式消息接入指南 v1](${streamDocument})：原始流事件、补拉、结束条件、窗口限制与升级验收。\n`
    + `- \`manifest.json\`、\`SHA256SUMS\`、\`validation/\`：源码基线、各文件校验和及验证结果。\n\n`
    + `## 安装\n\n`
    + `在应用项目中执行，把下方路径替换为实际解压目录；SDK 没有需要联网下载的运行时 npm 依赖。\n\n`
    + '```sh\n'
    + `npm install --offline --ignore-scripts --no-audit --no-fund '<解压目录>/sdk/${packageValidation.tarball.file}'\n`
    + '```\n\n'
    + '```js\n'
    + `// CommonJS\nconst { Client } = require('${pkg.name}');\n\n`
    + `// ES Modules / TypeScript\n// import { Client } from '${pkg.name}';\n`
    + '```\n\n'
    + `唯一公开入口为 \`${pkg.name}\`；旧 /mindcenter、/ag-message、/relay 及包内 dist 子路径均不导出。LegacyAgentManager、LegacyConversationManager、SingleAgentManager 和旧 Session / Message 合同已退休；云实例、FOTA、场景 URL 与兼容积分入口改用 buildRuntimeManager。CloudBusinessError 是云错误类，LegacyBusinessError 仅是同一类的兼容别名。Manager 返回值推荐类型推断，或使用 \`Awaited<ReturnType<Client['buildAgentManager']>>\` 等工厂返回类型。新增 Web 接口的完整 V3 文档同步尚未完成，不能据本包说明宣称全部能力已验收。\n\n`
    + `ClientOptions.loginRegionId 可选；有值时透传至 IM 凭证兑换 ConsumerUserGetExtToken、授权 Runtime 目录 ListAgentInstances 及 RuntimeData 查询。RuntimeData 原已透传；本次没有为 GetStsToken / RefreshLoginToken 新增该参数。它是登录服务地域，不是目标 Runtime 地域；未提供时保持省略，不从设备或 Runtime 猜测。\n\n`
    + `## 验证与运行前提\n\n`
    + `已在 ${packageValidation.verifiedWith.node}、npm ${packageValidation.verifiedWith.npm}、TypeScript ${packageValidation.verifiedWith.typescript} 中验证空缓存离线安装、实际安装包的根入口 CJS/ESM、云错误别名、退休 API 不再导出、旧子入口拒绝、严格 TypeScript 消费者、.d.mts，以及 API 文档完整示例的类型/语法。具体结果见 validation/package-validation.json。此前源码测试记录见 validation/repository-validation.json（若本包包含）；它是记录时间的独立测试结果，不表示本次打包又执行了源码测试。\n\n`
    + `Node 声明为 ${pkg.engines.node}，构建目标 node18；本次离线包验证没有请求真实云服务、Runtime 或模型，也未执行其它 Node 版本。开发阶段的新登录态 IM 凭证兑换与授权 Runtime 目录查询成功，只覆盖该身份和请求链路；此前 NOT_LOGIN 异常未稳定复现，不能据此宣称原线上异常已修复。真实 Gateway 的 Agent 查询、会话、消息、审批、附件和恢复仍需在对应部署中验证，详见 API 核验记录。\n\n`
    + `Agent/Conversation 同步、本地副本查询与订阅需要可工作的全局 IndexedDB；Node 默认不提供。Runtime 目录及独立网盘、知识库等云 HTTP 查询不依赖该数据库。同步传输还需要 WebSocket；上下文/副本使用 crypto.randomUUID、structuredClone，会话写入和附件摘要使用 crypto.subtle。支持 Node >=22.12.0，默认提供 WebSocket 与适用的 Web API，但仍须补齐持久化 IndexedDB；Node 18/20 不再属于支持范围。fake-indexeddb 仅用于测试，不能作为生产持久化方案。资源目录/选择、审批映射、附件及恢复等具体能力边界以 API 文档和迁移对照为准，构建 Manager 成功不等于完整业务链路通过。\n\n`
    + `## 解压与校验\n\n`
    + `本包文档名包含中文，请使用支持标准 UTF-8 ZIP 文件名的解压器；没有 Unicode 支持的旧 unzip 可能显示乱码。也可使用已安装的 Python 3 标准库解压：\n\n`
    + "```sh\npython3 -m zipfile -e '<完整交付ZIP路径>' './wuying-nodejs-sdk'\n```\n\n"
    + `本次归档展开在 macOS 使用标准 ZIP 库验证，未进行 Windows 解压实测。\n\n`
    + `解压目录下的 SHA256SUMS 校验 SDK、文档、manifest 和验证信息。发布 ZIP 的外部 ZIP-SHA256SUMS 校验压缩包本身；压缩包不可能包含自身最终校验值。\n\n`
    + '```sh\nshasum -a 256 -c SHA256SUMS\n```\n\n'
    + `本次交付只带明确列出的文件，没有 Jenkins 截图、日志、.env、消费者临时目录或源码仓库。SDK 构建产物按 npm 包规则包含源码映射。\n`;
}

function main() {
  const startedAt = new Date().toISOString();
  assert(output.startsWith(`${artifactRoot}${sep}`), 'Output must be inside this SDK artifacts directory');
  assert.equal(dirname(output), artifactRoot, 'Use a new direct child of the SDK artifacts directory');
  assert(!existsSync(output), 'Output already exists; use a new directory instead of overwriting a delivery');
  assert(!existsSync(artifactRoot) || realpathSync(artifactRoot) === artifactRoot, 'Artifacts must not be a symlink');
  for (const file of sourceDocuments) {
    assert(existsSync(join(root, file)), `Reviewed document is missing: ${file}`);
    assert(!lstatSync(join(root, file)).isSymbolicLink(), `Source document must not be a symlink: ${file}`);
    inspectText(file, readFileSync(join(root, file), 'utf8'));
  }
  assert(existsSync(join(root, 'dist', 'index.js')), 'Build Node SDK artifacts before creating a delivery');
  const frozenHashes = Object.fromEntries(sourceDocuments.map(file => [file, sha256(join(root, file))]));
  const pkg = json(join(root, 'package.json'));
  const sourceSHA = git(['rev-parse', 'HEAD']);
  const branch = git(['branch', '--show-current']);
  const v1BaselineSHA = git(['rev-parse', `${v1Reference}^{commit}`]);
  const sourceBusinessChanges = git(['diff', '--name-only', 'HEAD', '--', 'src']);
  const deliveryChanges = git(['status', '--porcelain', '--untracked-files=normal', '--',
    'README.md', ...publicDocuments, 'package.json', 'tsup.node.config.ts',
    'scripts/test-package-artifacts.mjs', 'scripts/build-delivery-bundle.mjs']);
  if (!existsSync(artifactRoot)) mkdirSync(artifactRoot);
  mkdirSync(output);
  assert.equal(realpathSync(output), output, 'Resolved output must stay in this SDK');
  for (const directory of ['sdk', 'docs', 'validation']) mkdirSync(join(output, directory));

  const packOutput = run('Offline npm pack into new reviewed delivery', 'npm', [
    'pack', '--offline', '--ignore-scripts', '--json', '--pack-destination', join(output, 'sdk'),
  ]);
  const [packed] = JSON.parse(packOutput);
  assert(packed?.filename && basename(packed.filename) === packed.filename, 'Unsafe npm pack filename');
  const tarball = join(output, 'sdk', packed.filename);
  run('Clean offline package and documentation verification', process.execPath, [
    join(root, 'scripts', 'test-package-artifacts.mjs'), tarball,
  ]);
  const packageValidation = json(join(output, 'sdk', 'manifest.json'));
  assert(packageValidation.checks.every(check => check.status === 'passed'), 'Package validation did not pass');
  packageValidation.checks.unshift({ name: 'Offline npm pack into new reviewed delivery', status: 'passed' });
  packageValidation.tarball.npmIntegrity = packed.integrity;
  packageValidation.tarball.npmShasum = packed.shasum;
  for (const file of sourceDocuments) assert.equal(sha256(join(root, file)), frozenHashes[file], `Document changed during packing: ${file}`);
  for (const file of sourceDocuments) assert.equal(packageValidation.documentationSha256[file], frozenHashes[file], `npm package document differs: ${file}`);
  for (const file of publicDocuments) copyFileSync(join(root, file), join(output, file), constants.COPYFILE_EXCL);
  writeNew('validation/package-validation.json', packageValidation);

  const previousValidation = join(artifactRoot, `nodejs-sdk-${compactDate}`, 'repository-validation.json');
  let repositoryValidation;
  if (existsSync(previousValidation)) {
    const recorded = json(previousValidation);
    if (recorded.sourceSHA === sourceSHA && !sourceBusinessChanges) {
      repositoryValidation = recorded;
      for (const [file, hash] of Object.entries(recorded.unchangedSha256 ?? {})) assert.equal(sha256(join(root, file)), hash, `Protected repository file changed: ${file}`);
      copyFileSync(previousValidation, join(output, 'validation', 'repository-validation.json'), constants.COPYFILE_EXCL);
    }
  }
  writeNew('README.md', readme(pkg, packageValidation));
  const payloadFiles = [
    `sdk/${packed.filename}`, ...publicDocuments, 'README.md',
    'validation/package-validation.json',
    ...(repositoryValidation ? ['validation/repository-validation.json'] : []),
  ].sort();
  for (const file of payloadFiles) {
    assert(!/(?:^|\/)(?:\.env(?:\..*)?|\.git|node_modules|src|artifacts|tests?|\.offline-consumer[^/]*)(?:\/|$)/i.test(file), `Private delivery path: ${file}`);
    assert(!/\.(?:log|png|jpe?g|gif|webp)$/i.test(file), `Log or screenshot in delivery: ${file}`);
    if (!file.endsWith('.tgz')) inspectText(file, readFileSync(join(output, file), 'utf8'));
  }
  const payload = payloadFiles.map(file => ({ file, bytes: statSync(join(output, file)).size, sha256: sha256(join(output, file)) }));
  const entryFiles = [...payloadFiles, 'manifest.json', 'SHA256SUMS'].sort();
  writeNew('manifest.json', {
    schemaVersion: 1, releaseKind: 'reviewed-complete-local-test-delivery', name: pkg.name, version: pkg.version,
    publicEntry: pkg.name,
    date, branch, baselineSourceSHA: sourceSHA, v1ComparisonBaseline: { ref: v1Reference, sha: v1BaselineSHA },
    sourceSnapshot: 'The baseline Git SHA identifies business source. Reviewed documents and delivery configuration may be uncommitted; this ZIP includes the current frozen document bytes and local built npm package.',
    sourceBusinessHasUncommittedChanges: Boolean(sourceBusinessChanges),
    deliveryHasUncommittedChanges: Boolean(deliveryChanges),
    frozenSourceDocumentationSha256: frozenHashes, files: payload, archiveEntries: entryFiles,
    sdk: { file: `sdk/${packed.filename}`, bytes: statSync(tarball).size, sha256: sha256(tarball), npmIntegrity: packed.integrity, npmShasum: packed.shasum },
    validation: { package: 'validation/package-validation.json', checksPassed: packageValidation.checks.length,
      ...(repositoryValidation ? { repository: 'validation/repository-validation.json', repositoryTestsReexecuted: false } : {}),
      liveServiceRequests: 0, modelRequests: 0 },
    verifiedWith: packageValidation.verifiedWith, limitations: packageValidation.limitations,
    startedAt, completedAt: new Date().toISOString(),
  });
  const checksumEntries = [...payloadFiles, 'manifest.json'].sort();
  writeNew('SHA256SUMS', checksumEntries.map(file => `${sha256(join(output, file))}  ${file}`).join('\n') + '\n');
  const expectedHashes = Object.fromEntries(entryFiles.map(file => [file, sha256(join(output, file))]));
  const zipName = `wuying-nodejs-sdk-${pkg.version}-${basename(output).replace(/^nodejs-sdk-/, '')}.zip`;
  assert.equal(basename(zipName), zipName, 'Unsafe ZIP filename');
  const zip = join(output, zipName);
  run('Create explicit-file UTF-8 ZIP', 'python3', ['-c', createZipProgram, zip], { cwd: output, input: JSON.stringify(entryFiles) });
  const utf8Headers = inspectZipUtf8Headers(zip, entryFiles);
  console.log('ZIP local/central UTF-8 filename flags: passed');
  const listed = JSON.parse(run('List final UTF-8 ZIP', 'python3', ['-c', listZipProgram, zip]));
  for (const file of listed) {
    assert(!file.startsWith('/') && !file.includes('\\') && !file.split('/').includes('..') && !/^[A-Za-z]:/.test(file), `Unsafe ZIP entry: ${file}`);
  }
  assert.deepEqual([...listed].sort(), entryFiles, 'ZIP entries differ from the explicit allowlist');
  // Record the host's legacy reader as a compatibility diagnostic. The
  // canonical assertions above use standards-aware decoding plus independent
  // raw header validation; no filename is renamed to fit a broken reader.
  const nativeVersion = spawnSync('unzip', ['-v'], { encoding: 'utf8' });
  const nativeListing = spawnSync('unzip', ['-Z1', zip], { encoding: 'utf8' });
  const nativeReader = {
    tool: 'unzip', available: nativeVersion.status === 0,
    version: (nativeVersion.stdout ?? '').trim().split('\n')[0],
    advertisesUnicodeSupport: /^\s+UNICODE_SUPPORT/m.test(nativeVersion.stdout ?? ''),
    listingMatchesUtf8Allowlist: nativeListing.status === 0
      && JSON.stringify((nativeListing.stdout ?? '').trim().split('\n').sort()) === JSON.stringify(entryFiles),
    usedForCanonicalValidation: false,
  };
  const work = mkdtempSync(join(output, '.zip-verification-'));
  assert(realpathSync(work).startsWith(`${output}${sep}.zip-verification-`), 'Unsafe ZIP verification directory');
  try {
    run('Extract final UTF-8 ZIP and verify payload CRC', 'python3', ['-c', extractZipProgram, zip, work], { input: JSON.stringify(entryFiles) });
    assert.deepEqual(walk(work), entryFiles, 'Extracted ZIP has unexpected files or symlinks');
    for (const file of entryFiles) assert.equal(sha256(join(work, file)), expectedHashes[file], `ZIP byte mismatch: ${file}`);
    for (const file of publicDocuments) assert.equal(sha256(join(work, file)), frozenHashes[file], `Extracted public document mismatch: ${file}`);
    const checksumLines = readFileSync(join(work, 'SHA256SUMS'), 'utf8').trim().split('\n');
    assert.equal(checksumLines.length, checksumEntries.length, 'Checksum inventory differs');
    for (const line of checksumLines) {
      const match = /^([a-f0-9]{64})  (.+)$/.exec(line);
      assert(match && checksumEntries.includes(match[2]), 'Invalid checksum entry');
      assert.equal(sha256(join(work, match[2])), match[1], `Expanded checksum mismatch: ${match[2]}`);
    }
  } finally {
    // Only this exact, newly created verification directory is disposable.
    rmSync(work, { recursive: true, force: true });
  }
  const archiveSHA256 = sha256(zip);
  writeNew('ZIP-SHA256SUMS', `${archiveSHA256}  ${zipName}\n`);
  writeNew('archive-manifest.json', {
    schemaVersion: 1, archive: zipName, bytes: statSync(zip).size, sha256: archiveSHA256,
    entries: entryFiles, entrySha256: expectedHashes, baselineSourceSHA: sourceSHA, branch,
    v1ComparisonBaseline: { ref: v1Reference, sha: v1BaselineSHA },
    zipEncoding: { standard: 'ZIP general-purpose bit 11 indicates UTF-8 for every non-ASCII filename', headers: utf8Headers,
      writerAndReader: 'Python standard library zipfile', python: run('Inspect ZIP library runtime', 'python3', ['-c', 'import sys; print(sys.version.split()[0])']).trim() },
    nativeReader,
    verificationScope: { archiveExpandedOn: process.platform, windowsExtractionTested: process.platform === 'win32',
      statement: 'Standard ZIP UTF-8 headers and actual expanded bytes were verified on the recorded host. Other operating systems were not executed by this validation.' },
    checks: [
      'Every non-ASCII filename has standard UTF-8 bit 11 in matching local and central ZIP headers',
      'Explicit ZIP file allowlist and safe relative archive paths',
      'ZIP payload CRC verification using the standard UTF-8-aware ZIP reader',
      'No extracted symlinks, screenshots, logs, .env, source repository, or temporary consumers',
      'Every expanded file exactly matches its staged SHA-256',
      'Expanded SHA256SUMS validates every listed SDK/document/validation/manifest file',
      'Expanded API, migration, and review documents exactly match frozen source bytes',
    ].map(name => ({ name, status: 'passed' })),
    packageChecksPassed: packageValidation.checks.length, verifiedWith: packageValidation.verifiedWith,
    repositoryTestsReexecuted: false, completedAt: new Date().toISOString(),
  });
  console.log(`ZIP: ${relative(root, zip)}`);
  console.log(`ZIP bytes: ${statSync(zip).size}`);
  console.log(`ZIP SHA-256: ${archiveSHA256}`);
}

try { main(); }
catch (error) { console.error(error.message); process.exitCode = 1; }
