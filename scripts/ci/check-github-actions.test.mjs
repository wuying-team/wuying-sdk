import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repository = fileURLToPath(new URL('../../', import.meta.url));
const checker = path.join(repository, 'scripts/ci/check-github-actions.mjs');
const inputs = [
  '.github/workflows', '.tool-versions', 'packages/js-sdk/package.json',
  'packages/js-sdk/package-lock.json', 'packages/cli/package-lock.json',
  '.aoneci',
];

async function fixture(action) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wuying-workflow-policy-'));
  try {
    for (const file of inputs) {
      await mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await cp(path.join(repository, file), path.join(root, file), { recursive: true });
    }
    await action(root);
  } finally { await rm(root, { recursive: true, force: true }); }
}

function check(root) {
  return spawnSync(process.execPath, [checker], { cwd: root, encoding: 'utf8', timeout: 10000 });
}

async function editJson(root, file, edit) {
  const target = path.join(root, file);
  const data = JSON.parse(await readFile(target, 'utf8'));
  edit(data);
  await writeFile(target, JSON.stringify(data));
}

async function editText(root, file, before, after) {
  const target = path.join(root, file);
  const text = await readFile(target, 'utf8');
  assert.ok(text.includes(before), `测试前提缺失：${before}`);
  await writeFile(target, text.replace(before, after));
}

test('当前支持声明、锁文件、两侧覆盖与准入配置一致', async () => {
  await fixture(async root => {
    const result = check(root);
    assert.equal(result.status, 0, result.stderr);
  });
});

for (const [dependency, version] of [['vite', '6.4.4'], ['vitest', '4.1.11']]) {
  test(`拒绝 ${dependency} 声明与锁文件同步退回旧版本`, async () => {
    await fixture(async root => {
      await editJson(root, 'packages/js-sdk/package.json', data => {
        data.devDependencies[dependency] = version;
      });
      await editJson(root, 'packages/js-sdk/package-lock.json', data => {
        data.packages[''].devDependencies[dependency] = version;
        data.packages[`node_modules/${dependency}`].version = version;
        if (dependency === 'vitest') {
          for (const [name, entry] of Object.entries(data.packages)) {
            if (/node_modules\/@vitest\/[^/]+$/.test(name)) entry.version = version;
          }
        }
      });
      const result = check(root);
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stderr, new RegExp(`${dependency} must match its exact declared and locked version`));
    });
  });
}

for (const entry of ['pipeline-ci.yml', 'bootstrap-github.yml', 'promote-github.yml', 'publish-node-anpm.yml']) {
  for (const name of ['node-sdk-compatibility', 'go-sdk-compatibility']) {
    test(`拒绝 ${entry} 漏接 ${name} 准入`, async () => {
      await fixture(async root => {
        await editText(root, `.aoneci/${entry}`, `      - ${name}\n`, '');
        const result = check(root);
        assert.equal(result.status, 1, result.stderr);
        assert.match(result.stderr, /incomplete blocking admission dependencies/);
      });
    });
  }
}
for (const file of ['.aoneci/publish-node-anpm.yml', '.aoneci/include/jobs/publish-node-anpm.yaml']) {
  test(`拒绝 ${file} 遗漏发布状态映射`, async () => {
    await fixture(async root => {
      await editText(root, file, '"node-sdk-compatibility":"${{jobs.node-sdk-compatibility.status}}",', '');
      const result = check(root);
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /admission status missing node-sdk-compatibility/);
    });
  });
  test(`拒绝 ${file} 发布状态映射 JSON 不完整`, async () => {
    await fixture(async root => {
      await editText(root, file, '"admission-gate":"${{jobs.admission-gate.status}}"}',
        '"admission-gate":"${{jobs.admission-gate.status}}"');
      const result = check(root);
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /invalid admission status JSON/);
    });
  });
}

test('Aone 汇总真实脚本拒绝兼容任务所有非 SUCCESS 状态', async () => {
  const text = await readFile(path.join(repository, '.aoneci/include/jobs/admission-gate.yaml'), 'utf8');
  const script = text.split('    run: |\n')[1].split('\n').map(line => line.replace(/^      /, '')).join('\n');
  const revision = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repository, encoding: 'utf8' });
  assert.equal(revision.status, 0, revision.stderr);
  const env = { ...process.env, AONE_CI_SOURCE: repository, EXPECTED_COMMIT: revision.stdout.trim(),
    NODE_COMPATIBILITY_STATUS: 'SUCCESS', GO_COMPATIBILITY_STATUS: 'SUCCESS' };
  const run = overrides => spawnSync('bash', ['-c', script], { env: { ...env, ...overrides }, encoding: 'utf8' });
  const success = run({});
  assert.equal(success.status, 0, success.stderr);
  assert.match(success.stdout, /准入诊断：actual=[0-9a-f]{40} expected=[0-9a-f]{40}/);
  assert.match(success.stdout, /准入诊断：Node env=SUCCESS Go env=SUCCESS/);
  assert.match(success.stdout, /准入诊断：Node run=.* Go run=.*/);
  for (const name of ['NODE_COMPATIBILITY_STATUS', 'GO_COMPATIBILITY_STATUS']) {
    for (const status of ['FAILED', 'ERROR', 'CANCELED', 'TIMEOUT', 'NOT_RUN', 'COMPLETE', 'UNKNOWN', 'PENDING', '',
      '["PENDING","RUNNING","RUNNING","COMPLETE","SUCCESS","COMPLETE","SUCCESS"]']) {
      const failure = run({ [name]: status });
      assert.notEqual(failure.status, 0, `${name}:${status}`);
      assert.match(failure.stderr, /准入断言失败：行号=[0-9]+/);
      assert.doesNotMatch(failure.stdout, /所有必需.*均已通过/);
    }
  }
  const wrongCommit = run({ EXPECTED_COMMIT: '0'.repeat(40) });
  assert.notEqual(wrongCommit.status, 0);
  assert.match(wrongCommit.stderr, /准入断言失败：行号=[0-9]+/);
  assert.doesNotMatch(wrongCommit.stdout, /所有必需.*均已通过/);
});

test('Node 共享兼容脚本在两个版本逐项执行，并传播每个命令及版本断言的失败', async () => {
  const text = await readFile(path.join(repository, '.aoneci/include/steps/node-sdk-compatibility-check.yaml'), 'utf8');
  const script = text.split('run: |\n')[1].split('\n').map(line => line.replace(/^  /, '')).join('\n');
  // 模拟命令只验证步骤顺序和失败传播；实际工具链覆盖由远端日志验收。
  await fixture(async root => {
    const bin = path.join(root, 'mock-bin');
    await mkdir(bin);
    await writeFile(path.join(bin, 'git'), '#!/bin/bash\nprintf "%040d\\n" 1\n', { mode: 0o755 });
    await writeFile(path.join(bin, 'node'), '#!/bin/bash\nprintf "v%s\\n" "${ACTUAL_NODE_VERSION:-$NODE_COMPATIBILITY_VERSION}"\n', { mode: 0o755 });
    await writeFile(path.join(bin, 'npm'), '#!/bin/bash\nprintf "%s\\n" "$*" >> "$CI_CALLS"\n[[ "$*" != "$FAIL_NPM_COMMAND" ]]\n', { mode: 0o755 });
    const calls = path.join(root, 'calls.log');
    const expected = ['--version', 'ci --include=dev', 'run typecheck', 'test', 'run build',
      'run typecheck:examples', 'run test:workflow', 'run test:smoke'];
    for (const version of ['22.12.0', '24.23.0']) {
      const run = async overrides => {
        await writeFile(calls, '');
        return spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { ...process.env,
          PATH: `${bin}:${process.env.PATH}`, AONE_CI_SOURCE: root, CI_CALLS: calls,
          NODE_COMPATIBILITY_VERSION: version, FAIL_NPM_COMMAND: '', ACTUAL_NODE_VERSION: '', ...overrides } });
      };
      const success = await run({});
      assert.equal(success.status, 0, success.stderr);
      assert.deepEqual((await readFile(calls, 'utf8')).trim().split('\n'), expected);
      for (const [index, command] of expected.entries()) {
        const failure = await run({ FAIL_NPM_COMMAND: command });
        assert.notEqual(failure.status, 0, `${version}:${command}`);
        assert.deepEqual((await readFile(calls, 'utf8')).trim().split('\n'), expected.slice(0, index + 1));
      }
      assert.notEqual((await run({ ACTUAL_NODE_VERSION: '22.22.2' })).status, 0);
      assert.equal(await readFile(calls, 'utf8'), '');
      assert.notEqual((await run({ NODE_COMPATIBILITY_VERSION: '18.20.8' })).status, 0);
    }
  });
});

test('汇总真实执行脚本拒绝每个已选中任务的失败、取消及跳过', async () => {
  const text = await readFile(path.join(repository, '.github/workflows/ci.yml'), 'utf8');
  const script = text.split('  required:\n')[1].split('        run: |\n')[1]
    .split('\n').map(line => line.replace(/^          /, '')).join('\n');
  const names = ['NODE', 'GO', 'JAVA', 'CLI', 'ANDROID', 'IOS', 'CONTRACTS', 'DOCS', 'DOCS_SITE'];
  const env = { ...process.env, CHANGES: 'success', PROMOTION_POLICY: 'success' };
  for (const name of names) { env[name] = 'success'; env[`${name}_SELECTED`] = 'true'; }
  const run = overrides => spawnSync('bash', ['-c', script], { env: { ...env, ...overrides }, encoding: 'utf8' });
  assert.equal(run({}).status, 0);
  for (const name of names) {
    for (const status of ['skipped', 'failure', 'cancelled', '']) assert.notEqual(run({ [name]: status }).status, 0, `${name}:${status}`);
    assert.equal(run({ [name]: 'skipped', [`${name}_SELECTED`]: 'false' }).status, 0);
    assert.notEqual(run({ [name]: 'failure', [`${name}_SELECTED`]: 'false' }).status, 0);
  }
  assert.notEqual(run({ CHANGES: 'skipped' }).status, 0);
  assert.notEqual(run({ PROMOTION_POLICY: 'skipped' }).status, 0);
});

for (const [name, mutate, expected] of [
  ['包声明与锁文件不一致', root => editJson(root, 'packages/js-sdk/package.json', data => {
    data.engines.node = '>=18';
  }), /minimum supported Node/],
  ['遗漏最低版本矩阵', root => editText(root, '.github/workflows/reusable-node.yml',
    "['22.12.0', '22.22.2', '24.23.0']", "['22.22.2', '24.23.0']"), /checks must remain blocking/],
  ['Aone 基线漂移', root => editText(root, '.aoneci/include/jobs/node-sdk-check.yaml',
    'node-version: "22.22.2"', 'node-version: "22"'), /Node baseline drift/],
  ['锁定旧 mocker', root => editJson(root, 'packages/js-sdk/package-lock.json', data => {
    const name = Object.keys(data.packages).find(key => key.endsWith('node_modules/@vitest/mocker'));
    assert.ok(name);
    data.packages[name].version = '4.1.11';
  }), /patched version/],
  ['锁定漏洞 esbuild', root => editJson(root, 'packages/js-sdk/package-lock.json', data => {
    data.packages['node_modules/esbuild'].version = '0.27.7';
  }), /patched esbuild/],
  ['矩阵允许失败', root => editText(root, '.github/workflows/reusable-node.yml',
    'fail-fast: false', 'fail-fast: false\n    continue-on-error: true'), /checks must remain blocking/],
  ['CLI 内嵌 SDK 声明未同步', root => editJson(root, 'packages/cli/package-lock.json', data => {
    data.packages['node_modules/@wuying-team/wuying-sdk'].engines.node = '>=18';
  }), /bundled SDK lock/],
  ['兼容矩阵遗漏构建', root => editText(root, '.github/workflows/reusable-node.yml',
    '          npm run build\n', ''), /compatibility is missing build/],
  ['Aone 遗漏最低版本', root => editText(root, '.aoneci/include/jobs/node-sdk-compatibility.yaml',
    'node-version: "22.12.0"', 'node-version: "24.23.0"'), /Node compatibility exact sequential coverage/],
  ['Aone 遗漏 Node 24 检查', root => editText(root, '.aoneci/include/jobs/node-sdk-compatibility.yaml',
    '  - <<: !include steps/node-sdk-compatibility-check.yaml\n    envs:\n      NODE_COMPATIBILITY_VERSION: "24.23.0"', ''), /exact sequential coverage/],
  ['Aone 版本安装与断言错配', root => editText(root, '.aoneci/include/jobs/node-sdk-compatibility.yaml',
    'NODE_COMPATIBILITY_VERSION: "24.23.0"', 'NODE_COMPATIBILITY_VERSION: "22.12.0"'), /exact sequential coverage/],
  ['Aone 重新引入不可靠矩阵状态', root => editText(root, '.aoneci/include/jobs/node-sdk-compatibility.yaml',
    'steps:\n', 'matrix:\n  params:\n    - name: node\n      value: ["22.12.0", "24.23.0"]\nsteps:\n'), /exact sequential coverage/],
  ['Aone 兼容步骤条件跳过', root => editText(root, '.aoneci/include/steps/node-sdk-compatibility-check.yaml',
    'shell: bash', 'shell: bash\nwhen: false'), /exact sequential coverage/],
  ['Aone 兼容步骤吞掉失败', root => editText(root, '.aoneci/include/steps/node-sdk-compatibility-check.yaml',
    '  set -euo pipefail', '  set -eu'), /missing executable command set -euo pipefail/],
  ['Aone 注释伪装单测', root => editText(root, '.aoneci/include/steps/node-sdk-compatibility-check.yaml',
    '    npm test\n', '    # npm test\n'), /missing executable command npm test/],
  ['Aone Go 工具链自动升级', root => editText(root, '.aoneci/include/jobs/go-sdk-compatibility.yaml',
    'GOTOOLCHAIN: local', 'GOTOOLCHAIN: auto'), /fixed local Go toolchain/],
  ['GitHub Go 漂浮版本', root => editText(root, '.github/workflows/reusable-go.yml',
    "['1.22.12', '1.24.3']", "['1.22.x', '1.24.3']"), /exact blocking matrix/],
  ['SQLite 命令遗漏', root => editText(root, '.github/workflows/reusable-cli.yml',
    '          npm run ci:build-native-sqlite --prefix packages/cli\n', ''), /SQLite source build/],
  ['SQLite 头文件环境丢失', root => editText(root, '.github/workflows/reusable-cli.yml',
    'export npm_config_nodedir="$node_prefix"', '# export npm_config_nodedir="$node_prefix"'), /same-step headers/],
  ['SQLite 早于锁定安装', root => editText(root, '.github/workflows/reusable-cli.yml',
    '          npm ci --include=dev --install-links --prefix packages/cli\n          npm run ci:build-native-sqlite --prefix packages/cli',
    '          npm run ci:build-native-sqlite --prefix packages/cli\n          npm ci --include=dev --install-links --prefix packages/cli'), /SQLite source build/],
  ['SQLite 被移到新步骤', root => editText(root, '.github/workflows/reusable-cli.yml',
    '          npm run ci:build-native-sqlite --prefix packages/cli\n',
    '      - name: 错误的独立编译步骤\n        run: npm run ci:build-native-sqlite --prefix packages/cli\n'), /same-step headers/],
  ['Android 非零测试断言遗漏', root => editText(root, '.github/workflows/reusable-android.yml',
    "          grep -Eq '^OK \\([1-9][0-9]* tests?\\)' .ci-results/android-host-check/test.log", ''), /GitHub Android: missing executable command/],
  ['Java 报告断言遗漏', root => editText(root, '.github/workflows/reusable-java.yml',
    '            test -s "${reports[0]}"', ''), /GitHub Java: missing executable command/],
  ['GitHub Java 遗漏运行时 8', root => editText(root, '.github/workflows/reusable-java.yml',
    "runtime: ['8', '11']", "runtime: ['11']"), /runtime 8\/11 coverage/],
  ['Aone Java 遗漏运行时 8', root => editText(root, '.aoneci/include/jobs/java-sdk-check.yaml',
    'value: ["8", "11"]', 'value: ["11"]'), /runtime 8\/11 coverage/],
  ['Aone 汇总遗漏状态断言', root => editText(root, '.aoneci/include/jobs/admission-gate.yaml',
    '      test "$NODE_COMPATIBILITY_STATUS" = SUCCESS', ''), /Aone gate: missing executable command/],
  ['Aone 兼容任务条件跳过', root => editText(root, '.aoneci/pipeline-ci.yml',
    '  node-sdk-compatibility:\n', '  node-sdk-compatibility:\n    when: false\n'), /without bypass conditions/],
  ['Aone 汇总仅剩依赖而无执行脚本', root => editText(root, '.aoneci/pipeline-ci.yml',
    '    <<: !include jobs/admission-gate.yaml', ''), /missing executable admission gate/],
  ['候选准备遗漏兼容依赖', root => editText(root, '.aoneci/publish-node-anpm.yml',
    'needs: [node-sdk-check, go-sdk-check, node-sdk-compatibility, go-sdk-compatibility,',
    'needs: [node-sdk-check, go-sdk-check,'), /prepare admission missing/],
  ['文档站 Python 漂移', root => editText(root, '.github/workflows/reusable-docs-site.yml',
    "python-version: '3.11'", "python-version: '3.13'"), /fixed Python 3.11/],
  ['空白检查回退猜测', root => editText(root, '.github/workflows/reusable-docs.yml',
    'python3 scripts/ci/check_whitespace.py --base "$BASE_SHA"', 'git diff --check HEAD^'), /explicit whitespace baseline/],
  ['手动基线传递遗漏', root => editText(root, '.github/workflows/ci.yml',
    "      whitespace_base_sha: ${{ inputs.whitespace_base_sha || '' }}", ''), /manual whitespace input/],
  ['晋级未执行全量', root => editText(root, '.github/workflows/ci.yml',
    "startsWith(github.head_ref, 'promote/')", "startsWith(github.head_ref, 'other/')"), /validation must be full/],
  ['汇总允许已选中跳过', root => editText(root, '.github/workflows/ci.yml',
    'true:success|false:success|false:skipped) ;;', 'true:success|true:skipped|false:success|false:skipped) ;;'), /GitHub aggregate: missing executable command/],
  ['汇总选择条件漂移', root => editText(root, '.github/workflows/ci.yml',
    "          NODE_SELECTED: ${{ needs.changes.outputs.node == 'true'", "          NODE_SELECTED: ${{ needs.changes.outputs.node == 'false'"), /selected aggregate mismatch for node/],
  ['移动源码归档遗漏', root => editText(root, '.aoneci/include/jobs/go-sdk-check.yaml',
    '      name: android-sdk-source', '      name: disabled-android'), /missing android source-only archive/],
]) {
  test(`拒绝${name}`, async () => {
    await fixture(async root => {
      await mutate(root);
      const result = check(root);
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stderr, expected);
    });
  });
}
