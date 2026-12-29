import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

const workflowDir = path.resolve('.github/workflows');
const files = (await readdir(workflowDir))
  .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
  .sort();

const violations = [];
const nodeMinimum = '22.12.0';
const nodeBaseline = '22.22.2';
const nodeLatest = '24.23.0';
const goMinimum = '1.22.12';
const goBaseline = '1.24.3';
const archivedAoneEntries = new Set(['pipeline-ci.yml', 'bootstrap-github.yml']);

// 只检查实际任务和执行块，避免注释中的命令掩盖遗漏。
function withoutComments(text) {
  return text.split('\n').filter(line => !/^\s*#/.test(line)).join('\n');
}
function job(text, name) {
  const lines = text.split('\n');
  const start = lines.indexOf(`  ${name}:`);
  if (start < 0) return '';
  let end = start + 1;
  while (end < lines.length && !/^  [\w-]+:/.test(lines[end])) end++;
  return withoutComments(lines.slice(start, end).join('\n'));
}
function runs(text) {
  const lines = text.split('\n');
  const blocks = [];
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(/^(\s*)run: (.*)$/);
    if (!match) continue;
    if (!/^[|>][-+]?$/.test(match[2])) { blocks.push(match[2]); continue; }
    const body = [];
    while (i + 1 < lines.length && (lines[i + 1].trim() === ''
        || lines[i + 1].match(/^\s*/)[0].length > match[1].length)) body.push(lines[++i].trim());
    blocks.push(withoutComments(body.join('\n')));
  }
  return blocks;
}
function commands(text) { return runs(text).flatMap(block => block.split('\n')); }
function requireCommands(file, text, expected) {
  const actual = commands(text);
  for (const command of expected) {
    if (!actual.some(line => line === command || line.startsWith(`${command} 2>&1`)
        || line === `${command} \\`)) violations.push(`${file}: missing executable command ${command}`);
  }
}
const sdk = JSON.parse(await readFile('packages/js-sdk/package.json', 'utf8'));
const sdkLock = JSON.parse(await readFile('packages/js-sdk/package-lock.json', 'utf8'));
if (sdk.engines?.node !== `>=${nodeMinimum}` || sdkLock.packages?.['']?.engines?.node !== sdk.engines.node) {
  violations.push('js-sdk: package and lock must declare the same minimum supported Node');
}
for (const [name, patchedVersion] of Object.entries({ vite: '6.4.6', vitest: '4.1.12' })) {
  if (sdk.devDependencies[name] !== patchedVersion
      || sdkLock.packages?.['']?.devDependencies?.[name] !== sdk.devDependencies[name]
      || sdkLock.packages?.[`node_modules/${name}`]?.version !== sdk.devDependencies[name]) {
    violations.push(`js-sdk: ${name} must match its exact declared and locked version`);
  }
}
for (const [name, entry] of Object.entries(sdkLock.packages ?? {})) {
  if (/node_modules\/@vitest\/[^/]+$/.test(name) && entry.version !== sdk.devDependencies.vitest) {
    violations.push(`js-sdk: ${name} must match Vitest's patched version`);
  }
  if (/node_modules\/esbuild$/.test(name) && !['0.28.2', '0.25.12'].includes(entry.version)) {
    violations.push(`js-sdk: ${name} must use a validated patched esbuild version`);
  }
  if (/node_modules\/source-map-js$/.test(name) && entry.version !== '1.2.2') {
    violations.push(`js-sdk: ${name} must use patched source-map-js`);
  }
}
// 支持声明不自动改写显式 CI 版本；校验现有基线，避免两侧漂移。
const toolVersions = await readFile('.tool-versions', 'utf8');
if (!toolVersions.split('\n').includes(`nodejs ${nodeBaseline}`)) violations.push('.tool-versions: Node baseline drift');
for (const file of ['.aoneci/include/jobs/node-sdk-check.yaml', '.aoneci/include/jobs/publish-node-anpm.yaml',
  '.aoneci/publish-node-anpm.yml']) {
  const contents = await readFile(file, 'utf8');
  if (!contents.includes(`node-version: "${nodeBaseline}"`)) violations.push(`${file}: Node baseline drift`);
}
const cliLock = JSON.parse(await readFile('packages/cli/package-lock.json', 'utf8'));
if (cliLock.packages?.['node_modules/@wuying-team/wuying-sdk']?.engines?.node !== sdk.engines.node) {
  violations.push('cli: bundled SDK lock must preserve the SDK minimum Node declaration');
}
for (const file of files) {
  const contents = await readFile(path.join(workflowDir, file), 'utf8');
  const lines = contents.split('\n');
  lines.forEach((line, index) => {
    const match = line.match(/^\s*-?\s*uses:\s*([^\s#]+)/);
    if (match && !match[1].startsWith('./')) {
      const separator = match[1].lastIndexOf('@');
      const ref = separator === -1 ? '' : match[1].slice(separator + 1);
      if (!/^[0-9a-f]{40}$/.test(ref)) {
        violations.push(`${file}:${index + 1}: external action is not pinned to a full commit SHA: ${match[1]}`);
      }
    }
    const container = line.match(/^\s*container:\s*([^\s#]+)/);
    if (container && !container[1].includes('@sha256:')) {
      violations.push(`${file}:${index + 1}: job container is not pinned by digest: ${container[1]}`);
    }
  });
  if (/^\s*pull_request_target\s*:/m.test(contents)) {
    violations.push(`${file}: pull_request_target is forbidden for untrusted public contributions`);
  }
  if (file === 'security.yml') {
    const setup = contents.indexOf('uses: actions/setup-go@');
    const init = contents.indexOf('uses: github/codeql-action/init@');
    const build = contents.indexOf('run: go build ./...');
    const analyze = contents.indexOf('uses: github/codeql-action/analyze@');
    if (!(setup >= 0 && setup < init && init < build && build < analyze)
        || !contents.includes("build-mode: ${{ matrix.language == 'go' && 'manual' || 'none' }}")
        || !contents.includes('go-version: 1.24.3')
        || !contents.includes("if: needs.changes.outputs[matrix.language] == 'true' && matrix.language == 'go'\n        working-directory: packages/go-sdk\n        env:\n          GOWORK: 'off'")) {
      violations.push(`${file}: Go CodeQL must use fixed Go, manual module build, then analyze; JS/Java remain none`);
    }
  }
  if (file === 'reusable-go.yml' && (/go mod tidy\s+-diff/.test(contents)
      || !/go mod tidy\n +git diff --exit-code -- go.mod go.sum/.test(contents))) {
    violations.push(`${file}: Go 1.22 requires tidy followed by a dependency diff check`);
  }
  if (file === 'reusable-cli.yml') {
    if (!job(contents, 'test').includes('fetch-depth: 3')) {
      violations.push(`${file}: CLI artifact build must fetch the merge snapshot parent for Internal-Commit provenance`);
    }
    if (!/dnf -y install dnf-plugins-core\n +dnf config-manager --set-enabled powertools\n +dnf -y install/.test(contents)) {
      violations.push(`${file}: AlmaLinux 8 native prerequisites require official powertools`);
    }
    const nativeBuild = runs(job(contents, 'test'))
      .find(body => body.split('\n').includes('npm run ci:build-native-sqlite --prefix packages/cli')) ?? '';
    const activateToolset = nativeBuild.indexOf('. /opt/rh/gcc-toolset-13/enable');
    const verifyCompiler = nativeBuild.indexOf('test "$(g++ -dumpfullversion -dumpversion | cut -d. -f1)" -ge 13');
    const buildSqlite = nativeBuild.indexOf('npm run ci:build-native-sqlite --prefix packages/cli');
    if (!contents.includes('gcc-toolset-13-gcc-c++') || activateToolset < 0
        || verifyCompiler < activateToolset || buildSqlite < verifyCompiler) {
      violations.push(`${file}: AlmaLinux 8 must activate and verify GCC Toolset 13 before the C++20 SQLite build`);
    }
    const checkout = contents.indexOf('uses: actions/checkout@');
    const safeDirectory = contents.indexOf('git config --global --add safe.directory "$GITHUB_WORKSPACE"');
    const packageBegin = contents.indexOf('bash scripts/ci/package-artifacts.sh begin cli');
    if (safeDirectory < checkout || packageBegin < safeDirectory
        || !contents.includes('git config --global --get-all safe.directory | grep -Fx "$GITHUB_WORKSPACE"')
        || /safe\.directory\s+['"]?\*/.test(contents)) {
      violations.push(`${file}: container steps must trust only GITHUB_WORKSPACE before Git-backed artifact collection`);
    }
  }
  if (file === 'reusable-ios.yml' && !contents.includes('runs-on: macos-15')) {
    violations.push(`${file}: iOS host runner must use the validated fixed macos-15 label`);
  }
  if (file === 'reusable-node.yml') {
    const matrix = contents.match(/node: \[([^\]]+)\]/)?.[1]?.replaceAll("'", '').split(',').map(value => value.trim());
    if (JSON.stringify(matrix) !== JSON.stringify([nodeMinimum, nodeBaseline, nodeLatest])
        || !contents.includes(`node-version: ${nodeBaseline}`)
        || !contents.includes('fail-fast: false') || /continue-on-error:\s*true/.test(contents)) {
      violations.push(`${file}: minimum, baseline and Node 24 checks must remain blocking`);
    }
    const compatibility = job(contents, 'compatibility');
    for (const command of ['typecheck', 'build', 'typecheck:examples', 'test:workflow', 'test:smoke']) {
      if (!commands(compatibility).includes(`npm run ${command}`)) violations.push(`${file}: compatibility is missing ${command}`);
    }
    if (!commands(compatibility).includes('npm test')) violations.push(`${file}: compatibility must retain the full test suite`);
    requireCommands(file, compatibility, ['test "$(node --version)" = "v${{ matrix.node }}"']);
    const build = job(contents, 'build');
    requireCommands(file, build, ['test "$(node --version)" = v22.22.2']);
    if (!build.includes('fetch-depth: 3')) {
      violations.push(`${file}: artifact build must fetch the merge snapshot parent for Internal-Commit provenance`);
    }
  }
  if (file === 'ci.yml') {
    const changes = job(contents, 'changes');
    if (!changes.includes('run: python3 scripts/ci/select_ci.py') || !changes.includes('fetch-depth: 0')
        || !changes.includes('name: ci-selection') || !changes.includes('include-hidden-files: true')) {
      violations.push(`${file}: fixed complete diff selection and evidence required`);
    }
  }
}

// 内外网可共同执行的检查覆盖与准入必须保持一致。
const aone = async file => withoutComments(await readFile(
  archivedAoneEntries.has(file) ? `docs/archive/cicd/legacy-aoneci/${file}` : `.aoneci/${file}`, 'utf8'));
const nodeExtra = await aone('include/jobs/node-sdk-compatibility.yaml');
const goExtra = await aone('include/jobs/go-sdk-compatibility.yaml');
const goBuild = await aone('include/jobs/go-sdk-check.yaml');
const nodeBuild = await aone('include/jobs/node-sdk-check.yaml');
const nodeCompatibilityStep = await aone('include/steps/node-sdk-compatibility-check.yaml');
const nodeSteps = nodeExtra.split('  - name: "上传分版本失败日志"')[0];
const installations = [...nodeSteps.matchAll(/node-version: "([^"]+)"/g)].map(match => match[1]);
const checks = [...nodeSteps.matchAll(/  - <<: !include steps\/node-sdk-compatibility-check\.yaml\n    envs:\n      NODE_COMPATIBILITY_VERSION: "([^"]+)"/g)].map(match => match[1]);
if (JSON.stringify(installations) !== JSON.stringify([nodeMinimum, nodeLatest])
    || JSON.stringify(checks) !== JSON.stringify(installations) || /^matrix:/m.test(nodeExtra)
    || /(?:when|if|continue-on-error):/.test(nodeSteps + nodeCompatibilityStep)
    || !nodeSteps.includes(`node-version: "${nodeMinimum}"\n      python-version: "3.11"\n  - <<:`)
    || !nodeSteps.includes(`node-version: "${nodeLatest}"\n      python-version: "3.11"\n  - <<:`)) {
  violations.push('Aone: Node compatibility exact sequential coverage drift or bypass');
}
requireCommands('Aone Node compatibility', nodeCompatibilityStep, [
  'set -euo pipefail', 'test "$(node --version)" = "v$NODE_COMPATIBILITY_VERSION"',
  'npm ci --include=dev', 'npm run typecheck', 'npm test', 'npm run build',
  'npm run typecheck:examples', 'npm run test:workflow', 'npm run test:smoke',
]);
requireCommands('Aone Node baseline', nodeBuild, ['test "$(node --version)" = v22.22.2']);
for (const [file, text, version] of [['Go compatibility', goExtra, goMinimum], ['Go baseline', goBuild, goBaseline]]) {
  if (!text.includes(`go-version: "${version}"`) || !text.includes('  GOTOOLCHAIN: local')
      || !text.includes('!include steps/guard-local-only.yaml')) violations.push(`Aone ${file}: fixed local Go toolchain required`);
  requireCommands(`Aone ${file}`, text, [`test "$(go env GOVERSION)" = go${version}`,
    'go mod download', 'go mod verify', 'go mod tidy', 'git diff --exit-code -- go.mod go.sum',
    'go build ./...', 'go vet ./...', 'CGO_ENABLED=1 go test -race -count=1 -timeout=20m ./...']);
}
for (const [name, text] of [['Node', `${nodeExtra}\n${nodeCompatibilityStep}`], ['Go', goExtra]]) {
  if (/package-artifacts\.sh\s+(begin|collect)/.test(runs(text).join('\n'))
      || !text.includes('retention-days: 7') || /continue-on-error|allow-failure/.test(text)) {
    violations.push(`Aone ${name}: compatibility must block and only archive versioned logs`);
  }
}
const githubGo = job(await readFile(path.join(workflowDir, 'reusable-go.yml'), 'utf8'), 'test');
if (!githubGo.includes(`go: ['${goMinimum}', '${goBaseline}']`) || !githubGo.includes('GOTOOLCHAIN: local')
    || !githubGo.includes('fail-fast: false') || /continue-on-error:\s*true/.test(githubGo)) {
  violations.push('GitHub Go: exact blocking matrix and local toolchain required');
}
requireCommands('GitHub Go', githubGo, ['test "$(go env GOVERSION)" = "go${{ matrix.go }}"',
  'go mod download', 'go mod verify', 'go mod tidy', 'git diff --exit-code -- go.mod go.sum',
  'go build ./...', 'go vet ./...', 'CGO_ENABLED=1 go test -race -count=1 -timeout=20m ./...']);
const extraJobs = ['node-sdk-compatibility', 'go-sdk-compatibility'];
const aoneGate = await aone('include/jobs/admission-gate.yaml');
for (const [variable, name] of [['NODE_COMPATIBILITY_STATUS', extraJobs[0]], ['GO_COMPATIBILITY_STATUS', extraJobs[1]]]) {
  if (!aoneGate.includes(`${variable}: "\${{jobs.${name}.status}}"`)) violations.push(`Aone gate: missing status binding ${name}`);
  requireCommands('Aone gate', aoneGate, [`test "$${variable}" = SUCCESS`]);
}
const baseJobs = ['node-sdk-check', 'go-sdk-check', ...extraJobs, 'java-sdk-check', 'java-sdk-check-11', 'cli-check',
  'android-host-check', 'local-contract-check', 'docs-check', 'docs-site-check', 'changelog-check'];
for (const entry of ['pipeline-ci.yml', 'bootstrap-github.yml', 'publish-node-anpm.yml']) {
  const text = await aone(entry);
  for (const name of extraJobs) {
    const compatibility = job(text, name);
    if (!compatibility.includes(`<<: !include jobs/${name}.yaml`)) violations.push(`${entry}: missing compatibility job ${name}`);
    if (/^    (?:when|if|continue-on-error):/m.test(compatibility)) violations.push(`${entry}: compatibility must execute without bypass conditions`);
  }
  const gateJob = job(text, 'admission-gate');
  if (!gateJob.includes('<<: !include jobs/admission-gate.yaml')) violations.push(`${entry}: missing executable admission gate`);
  const gate = gateJob.split('    <<:')[0];
  const expected = [...baseJobs, ...(entry === 'pipeline-ci.yml' ? [] : ['yy-sensitive-scan'])];
  const needs = [...gate.matchAll(/^      - (\S+)$/gm)].map(match => match[1]);
  if (needs.length !== expected.length || expected.some(name => !needs.includes(name))
      || !text.includes('fast-fail: false')) violations.push(`${entry}: incomplete blocking admission dependencies`);
  if (entry === 'publish-node-anpm.yml') {
    const prepare = job(text, 'prepare-node-anpm');
    for (const name of [...expected, 'admission-gate']) {
      if (!prepare.split('\n').find(line => line.trim().startsWith('needs:'))?.includes(name)) {
        violations.push(`${entry}: prepare admission missing ${name}`);
      }
    }
  }
}
for (const [file, text] of [['publish-node-anpm.yml', job(await aone('publish-node-anpm.yml'), 'publish-node-anpm')],
  ['include/jobs/publish-node-anpm.yaml', await aone('include/jobs/publish-node-anpm.yaml')]]) {
  const mapping = text.match(/AONE_ADMISSION_STATUSES: >-\n +([^\n]+)/)?.[1];
  let statuses = {};
  try { statuses = JSON.parse(mapping); } catch { violations.push(`${file}: invalid admission status JSON`); }
  for (const name of [...baseJobs, 'yy-sensitive-scan', 'admission-gate']) {
    if (statuses[name] !== '${{jobs.' + name + '.status}}') violations.push(`${file}: admission status missing ${name}`);
  }
}
for (const [file, python, minor] of [
  ['.github/workflows/reusable-cli.yml', 'python3.9', 9],
  ['.aoneci/include/jobs/cli-check.yaml', 'python3', 11],
]) {
  const text = withoutComments(await readFile(file, 'utf8'));
  // GitHub 的步骤 export 不会延续到独立消费者，绑定必须同时声明在任务环境中。
  if (file.startsWith('.github/')) {
    const environment = job(text, 'test').split('    steps:')[0].match(/^    env:\n((?:      [^\n]*\n)+)/m)?.[1] ?? '';
    if (!environment.split('\n').includes(`      NODE_GYP_FORCE_PYTHON: ${python}`)) {
      violations.push(`${file}: native Python must remain bound in the job environment for later consumer steps`);
    }
  }
  const block = runs(text).find(body => body.split('\n').includes('npm run ci:build-native-sqlite --prefix packages/cli'));
  const script = runs(text).join('\n');
  const native = script.indexOf('npm run ci:build-native-sqlite');
  const ordered = block && ['npm ci --include=dev --prefix packages/js-sdk',
    'npm ci --include=dev --install-links --prefix packages/cli'].every(command =>
    block.split('\n').includes(command) && block.indexOf(command) < block.indexOf('npm run ci:build-native-sqlite'));
  if (!block || !block.split('\n').includes('export npm_config_nodedir="$node_prefix"')
      || !block.split('\n').includes('export npm_config_build_from_source=true') || !ordered
      || ['npm run build:sdk', 'npm test --prefix packages/cli'].some(command =>
        script.indexOf(command) < 0 || script.indexOf(command) < native)) {
    violations.push(`${file}: SQLite source build requires same-step headers and locked install before build/test`);
  }
  // 必须在首次安装（包括依赖安装钩子）前绑定原生编译解释器，不能只设置 PYTHON_BIN。
  const firstInstall = script.indexOf('npm ci ');
  const pythonCommands = [
    `NODE_GYP_FORCE_PYTHON="$(command -v ${python})"`,
    'export NODE_GYP_FORCE_PYTHON',
    'test -x "$NODE_GYP_FORCE_PYTHON"',
    `"$NODE_GYP_FORCE_PYTHON" -c 'import sys; assert sys.version_info[:2] == (3, ${minor}), sys.version'`,
    '"$NODE_GYP_FORCE_PYTHON" --version',
  ];
  let previous = -1;
  if (!block || !pythonCommands.every(command => {
    const index = script.indexOf(command);
    const valid = block.split('\n').includes(command) && index > previous && index < firstInstall;
    previous = index;
    return valid;
  })) {
    violations.push(`${file}: native Python must be bound, exported and version-checked before the first locked install`);
  }
}
requireCommands('Aone mobile source archives', goBuild, [
  'bash scripts/ci/package-artifacts.sh begin "$unit" --platform aone --run-id "${{pipeline.inst.id}}"',
  'bash scripts/ci/package-artifacts.sh collect "$unit" --platform aone --run-id "${{pipeline.inst.id}}"',
]);
for (const unit of ['android', 'ios']) {
  if (!goBuild.includes(`name: ${unit}-sdk-source\n      workspace: "$AONE_CI_SOURCE/_output/ci-artifacts/${unit}"\n      path: "**"\n      retention-days: 30\n      if-no-files-found: error`)) {
    violations.push(`Aone: missing ${unit} source-only archive`);
  }
}
const android = job(await readFile(path.join(workflowDir, 'reusable-android.yml'), 'utf8'), 'host');
requireCommands('GitHub Android', android, ['set -euo pipefail',
  "grep -Eq '^OK \\([1-9][0-9]* tests?\\)' .ci-results/android-host-check/test.log"]);
const java = job(await readFile(path.join(workflowDir, 'reusable-java.yml'), 'utf8'), 'test');
if (!java.includes('runs-on: ubuntu-24.04') || /uses: actions\/setup-java@/.test(java)) {
  violations.push('GitHub Java: use the Ubuntu 24.04 hosted JDKs without a runtime JDK download');
}
requireCommands('GitHub Java', java, ['bash scripts/ci/use-hosted-java.sh']);
const aoneJava8 = await aone('include/jobs/java-sdk-check.yaml');
const aoneJava11 = await aone('include/jobs/java-sdk-check-11.yaml');
const aoneJavaRunner = withoutComments(await readFile(path.resolve('scripts/ci/run-java-sdk-check.sh'), 'utf8'));
if (!java.includes("runtime: ['8', '11']") || !java.includes('JAVA_SDK_RUNTIME: ${{ matrix.runtime }}')
    || !java.includes('fail-fast: false') || /continue-on-error:\s*true/.test(java)
    || !aoneJava8.includes('JAVA_SDK_RUNTIME: "8"') || !aoneJava11.includes('JAVA_SDK_RUNTIME: "11"')
    || !aoneJava8.includes('run-java-sdk-check.sh') || !aoneJava11.includes('run-java-sdk-check.sh')
    || aoneJava8.includes('matrix:') || aoneJava11.includes('matrix:')) {
  violations.push('Java: both platforms must retain blocking runtime 8/11 coverage');
}
requireCommands('GitHub Java', java, ['python3 packages/java-sdk/scripts/ci-verify.py',
  'for report_dir in target/surefire-reports target/failsafe-reports; do', 'test -s "${reports[0]}"']);
for (const command of ['python3 packages/java-sdk/scripts/ci-verify.py',
  'for report_dir in packages/java-sdk/target/surefire-reports packages/java-sdk/target/failsafe-reports; do',
  'test -s "${reports[0]}"']) {
  if (!aoneJavaRunner.includes(command)) violations.push(`Aone Java runner: missing command ${command}`);
}
for (const file of ['reusable-docs.yml', 'reusable-docs-site.yml']) {
  const text = withoutComments(await readFile(path.join(workflowDir, file), 'utf8'));
  if (!text.includes('uses: actions/setup-python@') || !text.includes("python-version: '3.11'")) violations.push(`${file}: fixed Python 3.11 required`);
}
const docs = await readFile(path.join(workflowDir, 'reusable-docs.yml'), 'utf8');
requireCommands('GitHub docs', job(docs, 'docs'), ['python3 scripts/ci/check_whitespace.py --base "$BASE_SHA"', 'make check-ci-public']);
if (!docs.includes('inputs.whitespace_base_sha') || /HEAD\^|git show --check/.test(runs(docs).join('\n'))) {
  violations.push('GitHub docs: explicit whitespace baseline required without guessed fallback');
}
const ci = await readFile(path.join(workflowDir, 'ci.yml'), 'utf8');
const promotionWorkflow = await readFile(path.join(workflowDir, 'promote.yml'), 'utf8');
if (!promotionWorkflow.includes('  workflow_dispatch:')
    || !promotionWorkflow.includes('  repository_dispatch:')
    || !promotionWorkflow.includes('types: [wuying-sdk-promotion]')
    || !promotionWorkflow.includes("if: github.ref == 'refs/heads/main' && vars.PROMOTION_BACKEND == 'github'")
    || !promotionWorkflow.includes('environment: promotion-bot')
    || !promotionWorkflow.includes('PROMOTION_ACTOR: ${{ vars.WUYING_SDK_PROMOTION_ACTOR }}')
    || !promotionWorkflow.includes('GITHUB_APP_PRIVATE_KEY: ${{ secrets.WUYING_GITHUB_APP_PRIVATE_KEY }}')
    || promotionWorkflow.includes('WUYING_GITHUB_TRANSPORT_APP_')
    || !/^  group: github-promotion$/m.test(promotionWorkflow)
    || !promotionWorkflow.includes('cancel-in-progress: false')
    || !promotionWorkflow.includes('ref: ${{ github.sha }}')
    || !promotionWorkflow.includes('persist-credentials: false')
    || !promotionWorkflow.includes('python3 scripts/ci/github_promotion_writer.py')
    || /^  (?:push|pull_request|pull_request_target):/m.test(promotionWorkflow)
    || /ref:.*candidate/.test(promotionWorkflow)
    || !promotionWorkflow.includes('  contents: read')) {
  violations.push('promotion recovery: Bot writer must use protected main, signed candidates and one serial entry');
}
const selectionJob = job(ci, 'changes');
if (!selectionJob.includes("CI_FORCE_FULL: ${{ github.event_name == 'workflow_dispatch' }}")
    || selectionJob.includes("startsWith(github.head_ref, 'promote/')")
    || selectionJob.includes("github.event_name == 'push'")) {
  violations.push('GitHub CI: only manual validation may force full selection');
}
const certificationJobs = await aone('include/certification-jobs.yaml');
for (const entry of ['ci-change.yml', 'ci-certify.yml']) {
  const text = (await aone(entry)).replace('  <<: !include certification-jobs.yaml',
    () => certificationJobs.replace(/^./gm, '  $&'));
  if (!job(text, 'impact-selection').includes('<<: !include jobs/impact-selection.yaml')) {
    violations.push(`${entry}: impact selection job is required`);
  }
  for (const name of baseJobs) {
    const selected = job(text, name);
    if (!selected.includes('needs: [impact-selection]')
        || !selected.includes("jobs.impact-selection.status == 'SUCCESS'")) {
      violations.push(`${entry}: ${name} must require successful impact selection`);
    }
  }
}
if (!(await aone('ci-change.yml')).includes('branches-ignore: [master]')) {
  violations.push('Aone Change CI: master must be excluded to avoid duplicate certification');
}
const changeGate = await aone('include/jobs/change-gate.yaml');
if (!changeGate.includes('CHANGE_SELECTION_STATUS: "${{jobs.impact-selection.status}}"')
    || !changeGate.includes('CHANGE_SECURITY_STATUS: "${{jobs.yy-sensitive-scan.status}}"')
    || changeGate.includes('"${{params.run_')) {
  violations.push('Aone Change gate: must validate actual selector/security status and selected outputs');
}
if (!job(ci, 'docs').includes("whitespace_base_sha: ${{ inputs.whitespace_base_sha || '' }}")) violations.push('GitHub CI: manual whitespace input must reach docs');
const promotionPolicy = job(ci, 'promotion-policy');
if (!promotionPolicy.includes("name: Promotion eligibility")
    || /^    if:/m.test(promotionPolicy)
    || !promotionPolicy.includes('[[ "$HEAD_BRANCH" == promote/* ]] || exit 1')
    || !promotionPolicy.includes("test \"$BASE_BRANCH\" = main")
    || !promotionPolicy.includes("PROMOTION_ACTOR: ${{ vars.WUYING_SDK_PROMOTION_ACTOR || 'wuying-sdk-promotion[bot]' }}")
    || !promotionPolicy.includes('test "$AUTHOR_LOGIN" = "$PROMOTION_ACTOR"')
    || !promotionPolicy.includes('HEAD_SHA: ${{ github.event.pull_request.head.sha }}')
    || !promotionPolicy.includes(`if [[ "$PROMOTION_ACTOR" != 'wuying-sdk-promotion[bot]' ]]; then
            test "$PROMOTION_ACTOR" = 'wuying-team-publisher[bot]'
            [[ "$HEAD_SHA" =~ ^[0-9a-f]{40}$ ]] || exit 1
            test "$HEAD_BRANCH" = "promote/$HEAD_SHA"
          fi`)
    || !promotionPolicy.includes('for marker in Internal-Commit Internal-Tree Public-Tree Projection-Policy Aone-Pipeline; do')
    || !promotionPolicy.includes("test \"$(git rev-parse 'HEAD^{tree}')\" = \"$public_tree\"")) {
  violations.push('GitHub CI: promotion eligibility must be independent from ordinary PR quality');
}
const aggregate = job(ci, 'required');
if (!aggregate.includes('name: CI / Quality') || aggregate.includes('promotion-policy') || aggregate.includes('PROMOTION_POLICY')) {
  violations.push('GitHub CI: quality aggregate must not depend on promotion eligibility');
}
for (const [name, area] of [['node', 'node'], ['go', 'go'], ['java', 'java'], ['cli', 'cli'], ['android', 'android'],
  ['ios', 'ios'], ['contracts', 'contracts'], ['release-contracts', 'release'], ['docs', 'docs'], ['docs-site', 'docs_site']]) {
  const condition = job(ci, name).match(/^    if: (.*)$/m)?.[1];
  const variable = area.toUpperCase();
  if (!condition || !aggregate.includes(`${variable}_SELECTED: \${{ ${condition} }}`)
      || !aggregate.includes(`${variable}: \${{ needs.${name}.result }}`)) {
    violations.push(`GitHub CI: selected aggregate mismatch for ${name}`);
  }
}
requireCommands('GitHub aggregate', aggregate, ['test "$CHANGES" = success',
  'for name in NODE GO JAVA CLI ANDROID IOS CONTRACTS RELEASE DOCS DOCS_SITE; do', 'case "${!selected}:${!name}" in',
  'true:success|false:skipped) ;;']);

// Agent 授权仅代表当前任务；默认预演和写身份边界必须落实到实际步骤。
for (const entry of ['import-github-pr.yml', 'publish-node-anpm.yml']) {
  const text = await aone(entry);
  const bindings = text + (entry === 'import-github-pr.yml' ? await aone('include/jobs/import-github-pr.yaml') : '');
  const parameters = text.split(/^params:\n/m)[1]?.split(/^strategy:|^jobs:/m)[0] ?? '';
  const approved = parameters.match(/^  agent_task_approved:\n((?:    [^\n]*\n)+)/m)?.[1] ?? '';
  if (!approved.includes('type: boolean') || !approved.includes('default: false')
      || !parameters.includes('  expected_source_sha:')
      || !bindings.includes('AGENT_TASK_APPROVED: "${{params.agent_task_approved}}"')
      || !bindings.includes('EXPECTED_SOURCE_SHA: "${{params.expected_source_sha}}"')) {
    violations.push(`${entry}: explicit Agent authorization and fixed source required`);
  }
  if (/^triggers:/m.test(text)) {
    violations.push(`${entry}: task writes must not acquire automatic triggers`);
  }
  if (bindings.includes('TRIGGER_MODE: "MANUAL"') || bindings.includes('TRIGGER_MODE: "AGENT"')) {
    violations.push(`${entry}: real trigger must not be rewritten`);
  }
}
const promotion = await aone('promote-github.yml');
const certification = await aone('ci-certify.yml');
const request = await aone('request-github-promotion.yml');
const nonblank = text => text.split('\n').filter(line => line.trim()).join('\n');
const aoneJobSection = text => text.match(/^jobs:\n([\s\S]*)$/m)?.[1] ?? '';
const manualOptIn = "pipeline.inst.triggerMode == 'MANUAL' && params.promote_to_github";
const certificationCaller = job(certification, 'promote-github').split('\n');
if (!certification.includes('branches: [master]') || !certification.includes('CI_CERTIFICATION_ISSUER: ci-certify')
    || !/^  promote_to_github:\n    name: [^\n]+\n    type: boolean\n    default: false$/m.test(certification)
    || !/^  expected_source_sha:\n    name: [^\n]+\n    default: ""$/m.test(certification)
    || !certification.split('\n').includes(`  CI_MANUAL_PROMOTION: "\${{${manualOptIn}}}"`)
    || !certification.includes('CI_PROMOTION_EXPECTED_SHA: "${{params.expected_source_sha}}"')
    || !certification.match(/^  CI_FORCE_FULL: .*$/m)?.[0].endsWith(` || (${manualOptIn})}}"`)
    || ![
      '    needs: [certification]',
      `    when: \${{${manualOptIn} && git.branch == 'master' && params.expected_source_sha == git.commitId}}`,
      '    uses: use-pipeline', '      path: .aoneci/promote-github.yml',
      '      commitId: "${{git.commitId}}"', '      waitCompletion: true',
    ].every(line => certificationCaller.includes(line))
    || /(?:secrets[.\[]|allow-failure:|continue-on-error:)/.test(certification + certificationJobs)
    || ((certification + certificationJobs).match(/\buse-pipeline\b/g) ?? []).length !== 1) {
  violations.push('ci-certify: only explicit MANUAL opt-in for the exact master commit may call promotion after certification');
}
if (/^(?:triggers|envs):|!include|CI_CERTIFICATION_ISSUER|secrets[.\[]/m.test(request)
    || !/^  agent_task_approved:\n    name: [^\n]*\n    type: boolean\n    default: false$/m.test(request)) {
  violations.push('promotion: legacy request must remain untriggered and unable to issue certification');
}
const certificateJob = await aone('include/jobs/certification.yaml');
const certificateStep = certificateJob.split(/^  - /m).find(step => step.includes('cicd_v2.py cert-create')) ?? '';
const certificateRun = runs(certificateStep)[0] ?? '';
const [beforeCreate, createArgs = ''] = certificateRun.split('python3 scripts/ci/cicd_v2.py cert-create', 2);
if (!certificateStep.includes('CERTIFICATION_TRIGGER: "${{pipeline.inst.triggerMode}}"')
    || !certificateStep.includes('CERTIFICATION_PIPELINE_ID: "${{pipeline.id}}"')
    || !beforeCreate.startsWith('set -euo pipefail\n')
    || !beforeCreate.includes([
      'if [ "${CI_MANUAL_PROMOTION:-false}" = true ]; then',
      'test "$CERTIFICATION_TRIGGER" = MANUAL',
      'test "$CERTIFICATION_PIPELINE_ID" = 367038',
      'test "$source_sha" = "$CI_PROMOTION_EXPECTED_SHA"',
      'authorization_args+=(--manual-promotion)',
      'fi',
    ].join('\n')) || !createArgs.includes('"${authorization_args[@]}"')
    || (certificateRun.match(/--manual-promotion\b/g) ?? []).length !== 1) {
  violations.push('certification: manual marker must come from trusted trigger, pipeline and exact commit');
}
const promotionPreflight = await aone('include/jobs/promote-github.yaml');
const promotionPlan = job(promotion, 'promotion-plan');
const promotionWriter = job(promotion, 'promote-github');
const planSteps = promotionPlan.split(/^      - /m);
const download = planSteps.findIndex(step => /^        uses: download-artifact@0\.1\.7$/m.test(step));
const verify = planSteps.findIndex(step => runs(step).some(block => block.includes('cicd_v2.py cert-verify')));
const upload = planSteps.findIndex(step => /^        uses: upload-artifact@1\.1\.4$/m.test(step));
const verifyStep = planSteps[verify] ?? '';
const verifyLines = commands(verifyStep);
const verifyCommand = verifyLines.join('\n').replace(/\\\n/g, '').split('\n');
if (/^ {4,8}(?:when|if|needs|allow-failure|continue-on-error):|!include|secrets[.\[]/m.test(promotionPlan)
    || !(download > 0 && download < verify && verify < upload)
    || !['name: wuying-sdk-certification', 'path: .ci-results/certification', 'run-id: "${{pipeline.inst.parent.id}}"']
      .every(line => planSteps[download].split('\n').includes(`          ${line}`))
    || !['set -euo pipefail', 'test "${{pipeline.inst.triggerMode}}" = USED',
      'test "${{pipeline.inst.parent.type}}" = CI', 'test "${{git.branch}}" = master',
      'source_sha="$(git rev-parse HEAD)"', 'source_tree="$(git rev-parse \'HEAD^{tree}\')"',
      'test "$source_sha" = "${{git.commitId}}"'].every(line => verifyLines.includes(line))
    || !verifyCommand.includes([
      'python3 -B scripts/ci/cicd_v2.py cert-verify', '--file .ci-results/certification/certification.json',
      '--manual-promotion-parent-run-id "${{pipeline.inst.parent.id}}"',
      '--source-commit "$source_sha" --source-tree "$source_tree" --repository "${{git.repo}}"',
      '--output .ci-results/promotion-v2/certification-verification.json',
    ].join(' '))
    || !['name: github-promotion-plan', 'workspace: "$AONE_CI_SOURCE/.ci-results/promotion-v2"',
      'if-no-files-found: error'].every(line => planSteps[upload].split('\n').includes(`          ${line}`))) {
  violations.push('promotion-plan: require same-parent certification and a credential-free audit before promotion');
}
const [legacyWriter, transportWriter = ''] = promotionWriter.split('      - name: "传输公开候选');
const actorBinding = "PROMOTION_ACTOR: \"${{vars.WUYING_SDK_PROMOTION_ACTOR ?: ''}}\"";
const admission = await aone('promotion-admission.yml');
if (![promotionPreflight, promotionWriter, admission].every(text => text.includes(actorBinding)
    && text.includes('AONE_SOURCE_REPOSITORY: "${{git.repo}}"')
    && text.includes("PROMOTION_BACKEND: \"${{vars.PROMOTION_BACKEND ?: 'legacy'}}\""))
    || /secrets\./.test(admission)
    || !legacyWriter.includes("when: ${{envs.PROMOTION_BACKEND == 'legacy'}}")
    || legacyWriter.includes('WUYING_GITHUB_TRANSPORT_APP_')
    || !transportWriter.includes("when: ${{envs.PROMOTION_BACKEND == 'github'}}")
    || /secrets\.(?!WUYING_GITHUB_TRANSPORT_APP_)/.test(transportWriter)
    || !['ID', 'INSTALLATION_ID', 'PRIVATE_KEY'].every(key =>
      transportWriter.includes(`GITHUB_APP_${key}: "\${{secrets.WUYING_GITHUB_TRANSPORT_APP_${key}}}"`))) {
  violations.push('promotion: admission, legacy writer and GitHub transport require separate identities');
}
const promotionJobNames = [...aoneJobSection(promotion).matchAll(/^  (\S[^:\n]*):/gm)].map(match => match[1]);
const writerHeader = promotionWriter.split(/^    steps:\n/m)[0];
if (/^(?:triggers|envs):/m.test(promotion) || promotion.includes('agent_task_approved:')
    || promotion.includes('execute_promotion:') || promotion.includes('enable_auto_merge:') || promotion.includes('approval-card')
    || promotionJobNames.join(' ') !== 'promotion-plan promotion-preflight promote-github'
    || nonblank(job(promotion, 'promotion-preflight')) !== [
      '  promotion-preflight:', '    needs: [promotion-plan]', '    <<: !include jobs/promote-github.yaml',
    ].join('\n')
    || !/^    needs: \[promotion-preflight\]$/m.test(writerHeader)
    || /^    (?:when|if|allow-failure|continue-on-error):/m.test(writerHeader)
    || /^(?:when|if|needs|allow-failure|continue-on-error):/m.test(promotionPreflight)
    || !promotionWriter.includes('EXECUTE_PROMOTION: "true"')
    || !promotionWriter.includes('ENABLE_AUTO_MERGE: "true"')
    || !promotionWriter.includes('EXPECTED_SOURCE_SHA: "${{git.commitId}}"')
    || !promotionPreflight.includes('EXECUTE_PROMOTION: "false"')
    || !promotionPreflight.includes('ENABLE_AUTO_MERGE: "false"')
    || /secrets[.\[]/.test(promotionPreflight)
    || /secrets[.\[]/.test(promotionWriter.split('      - name: "创建 Bot PR')[0])) {
  violations.push('promotion: explicit request must drive one credential-isolated projection');
}
const importing = await aone('import-github-pr.yml');
const importJob = await aone('include/jobs/import-github-pr.yaml');
const importPreview = importJob.split('  - name: "授权执行后')[0];
if (!new RegExp('^  execute_import:\\n(?:    [^\\n]*\\n)*?    type: boolean\\n    default: false', 'm').test(importing)
    || !importPreview.includes('EXECUTE_IMPORT: "false"') || /secrets\./.test(importPreview)
    || !importJob.includes('when: ${{params.execute_import}}')
    || !importJob.includes('WUYING_CODE_PAT: "${{secrets.WUYING_CODE_PAT}}"')) {
  violations.push('import: preview must be credential-free and writes explicitly conditional');
}
const anpm = await aone('publish-node-anpm.yml');
const anpmPublish = job(anpm, 'publish-node-anpm');
if (/secrets\./.test(anpmPublish.split('      - name: "受控上传')[0])
    || !anpmPublish.split('    steps:')[0].includes('when: ${{params.execute_publish}}')) {
  violations.push('anpm: write credentials must only enter the explicit upload step');
}
const security = withoutComments(await readFile(path.join(workflowDir, 'security.yml'), 'utf8'));
const codeql = job(security, 'codeql');
if (!security.includes('  workflow_dispatch:\n    inputs:\n      source_sha:')
    || !job(security, 'dependency-review').includes("if: github.event_name == 'pull_request'")
    || !codeql.includes("if: github.event_name == 'workflow_dispatch'")
    || codeql.indexOf('test "$GITHUB_REF" = refs/heads/main') < 0
    || codeql.indexOf('test "$GITHUB_REF" = refs/heads/main') > codeql.indexOf('uses: actions/checkout@')) {
  violations.push('security: explicit scans must bind main before checkout, dependency review stays PR-only');
}
requireCommands('security dispatch', codeql, ['test "$GITHUB_REF" = refs/heads/main',
  '[[ "$EXPECTED_SOURCE_SHA" =~ ^[0-9a-f]{40}$ ]]', 'test "$GITHUB_SHA" = "$EXPECTED_SOURCE_SHA"',
  'test "$(git rev-parse HEAD)" = "$EXPECTED_SOURCE_SHA"']);
const release = withoutComments(await readFile(path.join(workflowDir, 'release.yml'), 'utf8'));
if (!job(release, 'consumer').includes('--check-public-copy')) {
  violations.push('Release consumer: public npm README readback must be checked');
}
const releaseResolve = job(release, 'resolve');
const releasePreflight = job(release, 'preflight');
const releaseFinish = job(release, 'finish');
const releaseConsumer = job(release, 'consumer');
for (const name of ['preflight', 'publish-node', 'consumer', 'finish']) {
  const stage = job(release, name);
  if (!stage.includes('ref: ${{ github.sha }}\n          path: .release-control\n          fetch-depth: 1\n          persist-credentials: false')
      || !stage.includes('python3 .release-control/scripts/release/')
      || !stage.includes('--release-root "$GITHUB_WORKSPACE"')) {
    violations.push(`release.yml ${name}: recovery must bind main control scripts to the fixed source workspace`);
  }
}
requireCommands('Release consumer', releaseConsumer, [
  'gh run download "$GITHUB_RUN_ID" --repo "$GITHUB_REPOSITORY" --name batch-node-publication-audit --dir .ci-results/batch-publication',
]);
requireCommands('Release finish', releaseFinish, [
  'gh run download "$GITHUB_RUN_ID" --repo "$GITHUB_REPOSITORY" --name batch-node-consumer-audit --dir .ci-results/batch-consumer',
]);
if (!releaseConsumer.includes('--node-audit .ci-results/batch-publication/node-audit.json')
    || !releaseConsumer.includes('--cli-audit .ci-results/batch-publication/cli-audit.json')
    || !releaseConsumer.includes('path: .ci-results/batch-publication/*-audit.json')
    || !releaseFinish.includes('--node-audit .ci-results/batch-consumer/node-audit.json')
    || !releaseFinish.includes('--cli-audit .ci-results/batch-consumer/cli-audit.json')) {
  violations.push('release.yml: prepared, published and consumed audits must use distinct paths');
}
if (!releasePreflight.includes("'npm' in item['requiredChannels']")
    || !job(release, 'publish-node').includes("if: needs.preflight.outputs.has_npm == 'true'")
    || !releaseFinish.includes("needs.preflight.outputs.has_npm != 'true'")
    || !job(release, 'publish-node').includes('path: .ci-results/batch-release/*-audit.json')
    || !releaseConsumer.includes('batch-release.py verify-npm')) {
  violations.push('release.yml: every selected npm unit must publish and pass consumer verification before Release');
}
for (const name of ['publish-node', 'finish']) {
  if (!job(release, name).includes('BATCH_RELEASE_ENABLED: ${{ vars.WUYING_BATCH_RELEASE_ENABLED }}')) {
    violations.push(`release.yml ${name}: production write job must bind the batch release enable flag`);
  }
}
if (release.includes('WUYING_ARCHIVE_GH_READ_TOKEN') || release.includes('PROTECTION_READ_TOKEN')
    || /^      (execute|approved|authentication):/m.test(release)
    || release.includes('batch-release.py draft') || release.includes('--draft')
    || !release.includes('workflow_run:') || !release.includes('workflows: [CI]')
    || !releaseResolve.includes("github.event.workflow_run.conclusion == 'success'")
    || !releaseResolve.includes('scripts/release/release-authorization.py detect --commit "$source_sha"')
    || !releaseResolve.includes('has_release=false') || !releaseResolve.includes('has_release=true')
    || !releasePreflight.includes("if: needs.resolve.outputs.has_release == 'true'")
    || !release.includes('id-token: write') || !release.includes('npm@11.5.2')
    || !releaseFinish.includes('正式批次 Release 与附件')
    || !releaseFinish.includes('batch-release.py finish')) {
  violations.push('release.yml: Release CR authorization must flow to OIDC and one formal Release without draft/auditor gates');
}
requireCommands('release.yml', releasePreflight, ['test "$(git rev-parse HEAD)" = "$SOURCE_SHA"',
  'test "$BATCH_RELEASE_ENABLED" = true']);

// 仅校验公开 CI 实际安装的两个包；不访问网络，不扩面修改历史 Demo。
for (const packageName of ['js-sdk', 'cli']) {
  const file = `packages/${packageName}/package-lock.json`;
  const lock = JSON.parse(await readFile(file, 'utf8'));
  for (const [name, entry] of Object.entries(lock.packages ?? {})) {
    if (!entry.resolved || entry.resolved.startsWith('file:')) continue;
    try {
      const url = new URL(entry.resolved);
      if (url.protocol !== 'https:' || url.hostname !== 'registry.npmjs.org'
          || url.username || url.password || url.port || url.search || url.hash) {
        violations.push(`${file}: ${name}: resolved must use the public npm HTTPS registry`);
      }
    } catch {
      violations.push(`${file}: ${name}: invalid resolved URL`);
    }
  }
}

if (violations.length) {
  console.error(violations.join('\n'));
  process.exitCode = 1;
} else {
  console.log(`GitHub workflow policy passed: ${files.length} workflows, all external actions pinned.`);
}
