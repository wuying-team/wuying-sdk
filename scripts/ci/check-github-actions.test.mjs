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
  '.aoneci', 'docs/archive/cicd/legacy-aoneci', 'scripts/ci/run-java-sdk-check.sh',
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

test('发布和消费下载保留预检审计，拒绝覆盖的下载器也能完成交接', async () => {
  await fixture(async root => {
    const text = await readFile(path.join(root, '.github/workflows/release.yml'), 'utf8');
    const consumer = text.split('  consumer:\n')[1].split('  finish:\n')[0];
    const finish = text.split('  finish:\n')[1];
    const downloadScript = consumer.split('      - name: 读取固定原包和发布回读结果\n')[1]
      .split('        run: |\n')[1].split('\n      - ')[0].split('\n').map(line => line.replace(/^          /, '')).join('\n');
    const finishDownloads = [...finish.matchAll(/        run: (gh run download[^\n]+)/g)].map(match => match[1]).join('\n');
    const bin = path.join(root, 'mock-bin'); await mkdir(bin);
    await writeFile(path.join(bin, 'gh'), `#!${process.execPath}\nconst fs=require('fs'),path=require('path');
const args=process.argv.slice(2),value=k=>args[args.indexOf(k)+1],name=value('--name');
const file=name==='batch-release-inputs'?path.join(value('--dir'),'.ci-results/batch-release/node-audit.json'):path.join(value('--dir'),'node-audit.json');
fs.mkdirSync(path.dirname(file),{recursive:true});
fs.writeFileSync(file,JSON.stringify({status:{'batch-release-inputs':'prepared','batch-node-publication-audit':'verified','batch-node-consumer-audit':'verified-consumer'}[name]}),{flag:'wx'});\n`, { mode: 0o755 });
    for (const [name, script, directory, status] of [
      ['consumer', downloadScript, 'batch-publication', 'verified'],
      ['finish', finishDownloads, 'batch-consumer', 'verified-consumer'],
    ]) {
      const cwd = path.join(root, name); await mkdir(cwd);
      const result = spawnSync('bash', ['-c', script], { cwd, encoding: 'utf8', env: { ...process.env,
        PATH: `${bin}:${process.env.PATH}`, GITHUB_RUN_ID: '100', GITHUB_REPOSITORY: 'wuying-team/wuying-sdk' } });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(JSON.parse(await readFile(path.join(cwd, '.ci-results/batch-release/node-audit.json'))).status, 'prepared');
      assert.equal(JSON.parse(await readFile(path.join(cwd, '.ci-results', directory, 'node-audit.json'))).status, status);
    }
  });
});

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

for (const [before, after] of [
  ['environment: promotion-bot', 'environment: unprotected'],
  ['PROMOTION_ACTOR: ${{ vars.WUYING_SDK_PROMOTION_ACTOR }}', 'PROMOTION_ACTOR: ${{ inputs.actor }}'],
  ['secrets.WUYING_GITHUB_APP_PRIVATE_KEY', 'secrets.WUYING_GITHUB_TRANSPORT_APP_PRIVATE_KEY'],
  ['ref: ${{ github.sha }}', 'ref: ${{ inputs.candidate_sha }}'],
  ['group: github-promotion', 'group: github-promotion-${{ github.run_id }}'],
  ["if: github.ref == 'refs/heads/main' && vars.PROMOTION_BACKEND == 'github'", "if: always()"],
]) {
  test(`恢复入口拒绝保护漂移 ${before}`, async () => {
    await fixture(async root => {
      await editText(root, '.github/workflows/promote.yml', before, after);
      const result = check(root);
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /promotion recovery: Bot writer/);
    });
  });
}

for (const entry of ['pipeline-ci.yml', 'bootstrap-github.yml', 'publish-node-anpm.yml']) {
  const entryPath = ['pipeline-ci.yml', 'bootstrap-github.yml'].includes(entry)
    ? `docs/archive/cicd/legacy-aoneci/${entry}` : `.aoneci/${entry}`;
  for (const name of ['node-sdk-compatibility', 'go-sdk-compatibility']) {
    test(`拒绝 ${entry} 漏接 ${name} 准入`, async () => {
      await fixture(async root => {
        await editText(root, entryPath, `      - ${name}\n`, '');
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
  const names = ['NODE', 'GO', 'JAVA', 'CLI', 'ANDROID', 'IOS', 'CONTRACTS', 'RELEASE', 'DOCS', 'DOCS_SITE'];
  const env = { ...process.env, CHANGES: 'success' };
  for (const name of names) { env[name] = 'success'; env[`${name}_SELECTED`] = 'true'; }
  const run = overrides => spawnSync('bash', ['-c', script], { env: { ...env, ...overrides }, encoding: 'utf8' });
  assert.equal(run({}).status, 0);
  for (const name of names) {
    for (const status of ['skipped', 'failure', 'cancelled', '']) assert.notEqual(run({ [name]: status }).status, 0, `${name}:${status}`);
    assert.equal(run({ [name]: 'skipped', [`${name}_SELECTED`]: 'false' }).status, 0);
    assert.notEqual(run({ [name]: 'failure', [`${name}_SELECTED`]: 'false' }).status, 0);
  }
  assert.notEqual(run({ CHANGES: 'skipped' }).status, 0);
});

for (const [name, replacement] of [
  ['遗漏任务环境绑定', ''],
  ['注释伪装任务环境绑定', '      # NODE_GYP_FORCE_PYTHON: python3.9\n'],
  ['任务环境绑定旧版本', '      NODE_GYP_FORCE_PYTHON: python3.6\n'],
  ['仅在单个步骤环境绑定', ''],
]) {
  test(`拒绝 GitHub CLI ${name}`, async () => {
    await fixture(async root => {
      const file = '.github/workflows/reusable-cli.yml';
      await editText(root, file, '      NODE_GYP_FORCE_PYTHON: python3.9\n', replacement);
      if (name === '仅在单个步骤环境绑定') {
        await editText(root, file, '      - name: Build and test CLI\n',
          '      - name: Build and test CLI\n        env:\n          NODE_GYP_FORCE_PYTHON: python3.9\n');
      }
      const result = check(root);
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stderr, /native Python must remain bound in the job environment/);
    });
  });
}

test('GitHub CLI 任务环境将原生 Python 绑定传给互相独立的步骤进程', async () => {
  const text = await readFile(path.join(repository, '.github/workflows/reusable-cli.yml'), 'utf8');
  const environment = text.split('    steps:')[0];
  const python = environment.match(/^      NODE_GYP_FORCE_PYTHON: (\S+)$/m)?.[1];
  assert.equal(python, 'python3.9');
  await fixture(async root => {
    const bin = path.join(root, 'consumer-python-bin');
    await mkdir(bin);
    await writeFile(path.join(bin, python), '#!/bin/bash\nexit 0\n', { mode: 0o755 });
    await writeFile(path.join(bin, 'npm'), '#!/bin/bash\n[[ "$NODE_GYP_FORCE_PYTHON" = "$EXPECTED_PYTHON" ]]\n', { mode: 0o755 });
    const env = { ...process.env, PATH: bin, NODE_GYP_FORCE_PYTHON: python };
    const start = text.indexOf('          NODE_GYP_FORCE_PYTHON="$(command -v python3.9)"\n');
    const end = text.indexOf('          node --version\n', start);
    assert.ok(start >= 0 && end > start);
    const install = `set -eu\n${text.slice(start, end).split('\n').map(line => line.trim()).join('\n')}\nnpm ci\n`;
    const first = spawnSync('/bin/bash', ['-c', install], { encoding: 'utf8',
      env: { ...env, EXPECTED_PYTHON: path.join(bin, python) } });
    assert.equal(first.status, 0, first.stderr);
    // 后续步骤启动新 shell，不继承前一步 export，但仍接收任务环境。
    const consumer = spawnSync('/bin/bash', ['-c', 'set -eu\ncommand -v "$NODE_GYP_FORCE_PYTHON"\nnpm install\n'],
      { encoding: 'utf8', env: { ...env, EXPECTED_PYTHON: python } });
    assert.equal(consumer.status, 0, consumer.stderr);
    assert.equal(consumer.stdout.trim(), path.join(bin, python));
  });
});

for (const [file, python, minor, indent] of [
  ['.github/workflows/reusable-cli.yml', 'python3.9', 9, '          '],
  ['.aoneci/include/jobs/cli-check.yaml', 'python3', 11, '        '],
]) {
  const binding = `NODE_GYP_FORCE_PYTHON="$(command -v ${python})"`;
  const versionCheck = `"$NODE_GYP_FORCE_PYTHON" -c 'import sys; assert sys.version_info[:2] == (3, ${minor}), sys.version'`;
  const setup = [binding, 'export NODE_GYP_FORCE_PYTHON', 'test -x "$NODE_GYP_FORCE_PYTHON"',
    versionCheck, '"$NODE_GYP_FORCE_PYTHON" --version'].map(line => `${indent}${line}\n`).join('');
  for (const [name, before, after] of [
    ['遗漏解释器绑定', `${indent}${binding}\n`, ''],
    ['注释伪装解释器绑定', binding, `# ${binding}`],
    ['只设置打包脚本解释器', 'export NODE_GYP_FORCE_PYTHON', 'export PYTHON_BIN="$NODE_GYP_FORCE_PYTHON"'],
    ['绑定错误解释器', binding, 'NODE_GYP_FORCE_PYTHON="$(command -v python3.6)"'],
    ['遗漏版本检查', `${indent}${versionCheck}\n`, ''],
    ['版本断言退回旧版本', versionCheck, versionCheck.replace(`(3, ${minor})`, '(3, 6)')],
    ['安装后才绑定解释器', setup, `${indent}npm ci --include=dev --prefix packages/js-sdk\n${setup}`],
  ]) {
    test(`拒绝 ${file} ${name}`, async () => {
      await fixture(async root => {
        await editText(root, file, before, after);
        const result = check(root);
        assert.equal(result.status, 1, result.stdout + result.stderr);
        assert.match(result.stderr, /native Python must be bound, exported and version-checked/);
      });
    });
  }
  test(`${file} 的真实 Python 前置脚本拒绝旧版本和缺失解释器，并将绑定传给安装子进程`, async () => {
    const text = await readFile(path.join(repository, file), 'utf8');
    const start = text.indexOf(`${indent}${binding}\n`);
    const end = text.indexOf(`${indent}node --version\n`, start);
    assert.ok(start >= 0 && end > start);
    const script = `set -eu\n${text.slice(start, end).split('\n').map(line => line.trim()).join('\n')}\nnpm ci\n`;
    await fixture(async root => {
      const bin = path.join(root, 'python-bin');
      const missing = path.join(root, 'missing-python-bin');
      await mkdir(bin);
      await mkdir(missing);
      await writeFile(path.join(bin, python), `#!/bin/bash\nif [[ "$1" = -c ]]; then\n  [[ "$MOCK_PYTHON_MINOR" = "${minor}" ]]\nelse\n  printf 'Python 3.%s.0\\n' "$MOCK_PYTHON_MINOR"\nfi\n`, { mode: 0o755 });
      const npmMock = '#!/bin/bash\n[[ "$NODE_GYP_FORCE_PYTHON" = "$EXPECTED_PYTHON" ]] || exit 1\nprintf "%s\\n" "$NODE_GYP_FORCE_PYTHON" > "$PYTHON_CALLS"\n';
      for (const dir of [bin, missing]) await writeFile(path.join(dir, 'npm'), npmMock, { mode: 0o755 });
      const calls = path.join(root, 'python-calls.log');
      const run = async overrides => {
        await writeFile(calls, '');
        return spawnSync('/bin/bash', ['-c', script], { encoding: 'utf8', env: { ...process.env,
          PATH: bin, MOCK_PYTHON_MINOR: String(minor), EXPECTED_PYTHON: path.join(bin, python),
          PYTHON_CALLS: calls, NODE_GYP_FORCE_PYTHON: '/invalid/inherited-python', ...overrides } });
      };
      assert.equal((await run({})).status, 0);
      assert.equal((await readFile(calls, 'utf8')).trim(), path.join(bin, python));
      assert.notEqual((await run({ MOCK_PYTHON_MINOR: '6' })).status, 0);
      assert.equal(await readFile(calls, 'utf8'), '');
      assert.notEqual((await run({ PATH: missing })).status, 0);
      assert.equal(await readFile(calls, 'utf8'), '');
    });
  });
}

const requestEntry = '.aoneci/request-github-promotion.yml';
const certifyEntry = '.aoneci/ci-certify.yml';
const certificateJob = '.aoneci/include/jobs/certification.yaml';
const promotionEntry = '.aoneci/promote-github.yml';
const promotionWhen = "when: ${{pipeline.inst.triggerMode == 'MANUAL' && params.promote_to_github";
for (const [name, file, before, after, expected] of [
  ['主干 push 误公开', certifyEntry, promotionWhen, promotionWhen.replace("'MANUAL'", "'PUSH'"), /ci-certify:/],
  ['普通手动补跑可公开', certifyEntry, promotionWhen, promotionWhen.replace(' && params.promote_to_github', ''), /ci-certify:/],
  ['默认打开公开授权', certifyEntry, '    default: false', '    default: true', /ci-certify:/],
  ['公开申请未绑定精确 SHA', certifyEntry, 'params.expected_source_sha == git.commitId', 'true', /ci-certify:/],
  ['公开申请接受非 master', certifyEntry, " && git.branch == 'master'", '', /ci-certify:/],
  ['未完成认证即调用公开子流程', certifyEntry, 'needs: [certification]', 'needs: [impact-selection]', /ci-certify:/],
  ['新增绕过门禁的调用', certifyEntry, 'jobs:\n', 'jobs:\n  ungated:\n    uses: use-pipeline\n', /ci-certify:/],
  ['公开子流程使用浮动提交', certifyEntry, 'commitId: "${{git.commitId}}"', 'commitId: master', /ci-certify:/],
  ['公开子流程改为异步', certifyEntry, 'waitCompletion: true', 'waitCompletion: false', /ci-certify:/],
  ['历史入口增加 push 触发', requestEntry, 'params:\n', 'triggers:\n  push:\n    branches: [master]\nparams:\n', /legacy request/],
  ['签发标记时伪造手动触发', certificateJob, 'CERTIFICATION_TRIGGER: "${{pipeline.inst.triggerMode}}"', 'CERTIFICATION_TRIGGER: "MANUAL"', /certification: manual marker/],
  ['签发标记时接受非 367038 流水线', certificateJob, 'test "$CERTIFICATION_PIPELINE_ID" = 367038', 'test "$CERTIFICATION_PIPELINE_ID" = 387386', /certification: manual marker/],
  ['签发标记时不校验批准的 SHA', certificateJob, 'test "$source_sha" = "$CI_PROMOTION_EXPECTED_SHA"', 'true', /certification: manual marker/],
  ['普通认证无条件签发标记', certificateJob, '"${authorization_args[@]}"', '--manual-promotion "${authorization_args[@]}"', /certification: manual marker/],
  ['子流程增加独立 push 触发', promotionEntry, 'params:\n', 'triggers:\n  push:\n    branches: [master]\nparams:\n', /credential-isolated/],
  ['只读计划从用户指定的父运行下载证书', promotionEntry, 'run-id: "${{pipeline.inst.parent.id}}"', 'run-id: "${{params.parent_run_id}}"', /promotion-plan:/],
  ['只读计划证书核验解绑父运行', promotionEntry, '--manual-promotion-parent-run-id "${{pipeline.inst.parent.id}}"', '--manual-promotion-parent-run-id "${{params.parent_run_id}}"', /promotion-plan:/],
  ['只读计划跳过 USED 校验', promotionEntry, '          test "${{pipeline.inst.triggerMode}}" = USED\n', '', /promotion-plan:/],
  ['只读计划不要求 CI 父运行', promotionEntry, 'test "${{pipeline.inst.parent.type}}" = CI', 'true', /promotion-plan:/],
  ['只读计划忽略证书核验失败', promotionEntry, 'certification-verification.json\n', 'certification-verification.json || true\n', /promotion-plan:/],
  ['只读计划引入 GitHub 私钥', promotionEntry, '    timeout: 15m\n', '    envs:\n      KEY: "${{secrets.WUYING_GITHUB_APP_PRIVATE_KEY}}"\n    timeout: 15m\n', /promotion-plan:/],
  ['只读计划不上传晋级证据', promotionEntry, 'name: github-promotion-plan', 'name: unrelated', /promotion-plan:/],
  ['预检绕过证据计划', promotionEntry, 'needs: [promotion-plan]', 'when: ${{always()}}', /credential-isolated/],
  ['写入绕过证据预检', promotionEntry, 'needs: [promotion-preflight]', 'needs: [promotion-plan]', /credential-isolated/],
]) {
  test(`拒绝${name}`, async () => {
    await fixture(async root => {
      await editText(root, file, before, after);
      const result = check(root);
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stderr, expected);
    });
  });
}

for (const [name, mutate, expected] of [
  ['导入伪造人工触发', root => editText(root, '.aoneci/include/jobs/import-github-pr.yaml',
    'AONE_TRIGGER_MODE: "${{pipeline.inst.triggerMode}}"', 'AONE_TRIGGER_MODE: "MANUAL"'), /import: preview|real trigger/],
  ['晋级预检泄漏私钥', root => editText(root, '.aoneci/include/jobs/promote-github.yaml',
    'envs:\n', 'envs:\n  GITHUB_APP_PRIVATE_KEY: "${{secrets.WUYING_GITHUB_APP_PRIVATE_KEY}}"\n'), /credential-isolated/],
  ['晋级写入退回预演', root => editText(root, '.aoneci/promote-github.yml',
    '      EXECUTE_PROMOTION: "true"\n', '      EXECUTE_PROMOTION: "false"\n'), /credential-isolated/],
  ['传输冒用共享晋级身份', root => editText(root, '.aoneci/promote-github.yml',
    'secrets.WUYING_GITHUB_TRANSPORT_APP_PRIVATE_KEY', 'secrets.WUYING_SHARED_GITHUB_APP_PRIVATE_KEY'), /separate identities/],
  ['晋级准入身份来自运行参数', root => editText(root, '.aoneci/promotion-admission.yml',
    'vars.WUYING_SDK_PROMOTION_ACTOR', 'params.actor'), /separate identities/],
  ['导入预演泄漏身份', root => editText(root, '.aoneci/include/jobs/import-github-pr.yaml',
    'envs:\n', 'envs:\n  WUYING_CODE_PAT: "${{secrets.WUYING_CODE_PAT}}"\n'), /preview must be credential-free/],
  ['anpm 上传失去执行条件', root => editText(root, '.aoneci/publish-node-anpm.yml',
    '    when: ${{params.execute_publish}}\n', ''), /explicit upload step/],
  ['安全显式扫描不核对提交', root => editText(root, '.github/workflows/security.yml',
    '          test "$GITHUB_SHA" = "$EXPECTED_SOURCE_SHA"\n', ''), /security dispatch: missing executable command/],
  ['依赖复核扩大到显式事件', root => editText(root, '.github/workflows/security.yml',
    "    if: github.event_name == 'pull_request'", "    if: github.event_name != 'schedule'"), /dependency review stays PR-only/],
  ['批次发布重新引入草稿', root => editText(root, '.github/workflows/release.yml',
    'batch-release.py finish', 'batch-release.py draft --draft'), /without draft/],
  ['公开文案验收被移除', root => editText(root, '.github/workflows/release.yml',
    ' --check-public-copy', ''), /public npm README readback/],
  ['npm 发布遗漏批次开关', root => editText(root, '.github/workflows/release.yml',
    '      BATCH_RELEASE_ENABLED: ${{ vars.WUYING_BATCH_RELEASE_ENABLED }}\n      NPM_PUBLISH_ENABLED:',
    '      NPM_PUBLISH_ENABLED:'), /publish-node: production write job must bind the batch release enable flag/],
  ['正式 Release 遗漏批次开关', root => editText(root, '.github/workflows/release.yml',
    '      BATCH_RELEASE_ENABLED: ${{ vars.WUYING_BATCH_RELEASE_ENABLED }}\n    permissions:',
    '    permissions:'), /finish: production write job must bind the batch release enable flag/],
  ['消费下载覆盖预检审计', root => editText(root, '.github/workflows/release.yml',
    '--name batch-node-publication-audit --dir .ci-results/batch-publication',
    '--name batch-node-publication-audit --dir .ci-results/batch-release'), /Release consumer: missing executable command/],
  ['Release 下载覆盖预检审计', root => editText(root, '.github/workflows/release.yml',
    '--name batch-node-consumer-audit --dir .ci-results/batch-consumer',
    '--name batch-node-consumer-audit --dir .ci-results/batch-release'), /Release finish: missing executable command/],
  ['消费回传错误阶段审计', root => editText(root, '.github/workflows/release.yml',
    '          path: .ci-results/batch-publication/*-audit.json',
    '          path: .ci-results/batch-release/*-audit.json'), /audits must use distinct paths/],
  ['CLI 单独发布被遗漏', root => editText(root, '.github/workflows/release.yml',
    "'npm' in item['requiredChannels']", "item['unit'] == 'js-sdk'"), /every selected npm unit/],
  ['CLI 消费验收被遗漏', root => editText(root, '.github/workflows/release.yml',
    ' --cli-audit .ci-results/batch-publication/cli-audit.json', ''), /audits must use distinct paths/],
  ['恢复时执行旧控制脚本', root => editText(root, '.github/workflows/release.yml',
    'python3 .release-control/scripts/release/batch-release.py finish',
    'python3 scripts/release/batch-release.py finish'), /finish: recovery must bind/],
  ['控制脚本检出绑定待发布源码', root => editText(root, '.github/workflows/release.yml',
    '          ref: ${{ github.sha }}',
    '          ref: ${{ needs.resolve.outputs.source_sha }}'), /preflight: recovery must bind/],
  ['Change CI 又监听主干', root => editText(root, '.aoneci/ci-change.yml',
    'branches-ignore: [master]', 'branches: ["**"]'), /master must be excluded/],
  ['质量聚合不检查选择器', root => editText(root, '.aoneci/include/jobs/change-gate.yaml',
    '      CHANGE_SELECTION_STATUS: "${{jobs.impact-selection.status}}"\n', ''), /actual selector\/security status/],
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
  ['Node 制品浅克隆缺少来源父提交', root => editText(root, '.github/workflows/reusable-node.yml',
    '          fetch-depth: 3', '          fetch-depth: 2'), /artifact build must fetch the merge snapshot parent/],
  ['CLI 制品浅克隆缺少来源父提交', root => editText(root, '.github/workflows/reusable-cli.yml',
    '          fetch-depth: 3', '          fetch-depth: 2'), /CLI artifact build must fetch the merge snapshot parent/],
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
  ['AlmaLinux 未启用新编译器', root => editText(root, '.github/workflows/reusable-cli.yml',
    '          . /opt/rh/gcc-toolset-13/enable\n', ''), /GCC Toolset 13/],
  ['CLI 容器信任全部目录', root => editText(root, '.github/workflows/reusable-cli.yml',
    'git config --global --add safe.directory "$GITHUB_WORKSPACE"',
    "git config --global --add safe.directory '*'"), /trust only GITHUB_WORKSPACE/],
  ['Android 非零测试断言遗漏', root => editText(root, '.github/workflows/reusable-android.yml',
    "          grep -Eq '^OK \\([1-9][0-9]* tests?\\)' .ci-results/android-host-check/test.log", ''), /GitHub Android: missing executable command/],
  ['Java runner 漂移到不含 JDK8 的 latest', root => editText(root, '.github/workflows/reusable-java.yml',
    'runs-on: ubuntu-24.04', 'runs-on: ubuntu-latest'), /hosted JDKs/],
  ['Java 忽略预装工具链校验', root => editText(root, '.github/workflows/reusable-java.yml',
    'run: bash scripts/ci/use-hosted-java.sh', 'run: true'), /use-hosted-java/],
  ['Java 报告断言遗漏', root => editText(root, '.github/workflows/reusable-java.yml',
    '            test -s "${reports[0]}"', ''), /GitHub Java: missing executable command/],
  ['GitHub Java 遗漏运行时 8', root => editText(root, '.github/workflows/reusable-java.yml',
    "runtime: ['8', '11']", "runtime: ['11']"), /runtime 8\/11 coverage/],
  ['Aone Java 遗漏运行时 8', root => editText(root, '.aoneci/include/jobs/java-sdk-check.yaml',
    'JAVA_SDK_RUNTIME: "8"', 'JAVA_SDK_RUNTIME: "11"'), /runtime 8\/11 coverage/],
  ['Aone 汇总遗漏状态断言', root => editText(root, '.aoneci/include/jobs/admission-gate.yaml',
    '      test "$NODE_COMPATIBILITY_STATUS" = SUCCESS', ''), /Aone gate: missing executable command/],
  ['Aone 兼容任务条件跳过', root => editText(root, 'docs/archive/cicd/legacy-aoneci/pipeline-ci.yml',
    '  node-sdk-compatibility:\n', '  node-sdk-compatibility:\n    when: false\n'), /without bypass conditions/],
  ['Aone 汇总仅剩依赖而无执行脚本', root => editText(root, 'docs/archive/cicd/legacy-aoneci/pipeline-ci.yml',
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
  ['自动提交错误地强制全量', root => editText(root, '.github/workflows/ci.yml',
    "CI_FORCE_FULL: ${{ github.event_name == 'workflow_dispatch' }}", "CI_FORCE_FULL: ${{ github.event_name == 'push' }}"), /only manual validation/],
  ['汇总允许已选中跳过', root => editText(root, '.github/workflows/ci.yml',
    'true:success|false:skipped) ;;', 'true:success|true:skipped|false:skipped) ;;'), /GitHub aggregate: missing executable command/],
  ['汇总选择条件漂移', root => editText(root, '.github/workflows/ci.yml',
    "          NODE_SELECTED: ${{ needs.changes.outputs.node == 'true'", "          NODE_SELECTED: ${{ needs.changes.outputs.node == 'false'"), /selected aggregate mismatch for node/],
  ['质量汇总重新依赖晋级资格', root => editText(root, '.github/workflows/ci.yml',
    'needs: [changes, node, go, java, cli, android, ios, contracts, release-contracts, docs, docs-site]',
    'needs: [changes, promotion-policy, node, go, java, cli, android, ios, contracts, release-contracts, docs, docs-site]'), /quality aggregate must not depend/],
  ['普通 PR 跳过晋级资格失败', root => editText(root, '.github/workflows/ci.yml',
    '    name: Promotion eligibility\n    runs-on:', "    name: Promotion eligibility\n    if: startsWith(github.head_ref, 'promote/')\n    runs-on:"), /promotion eligibility must be independent/],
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
