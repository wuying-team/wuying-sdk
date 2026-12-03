import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

const workflowDir = path.resolve('.github/workflows');
const files = (await readdir(workflowDir))
  .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
  .sort();

const violations = [];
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
  if (file === 'ci.yml') {
    // 发布工具、计划及片段变化必须触发共享检查，不能只检查文档。
    const common = contents.match(/^            common:\n((?:              - .*\n)+)/m)?.[1] ?? '';
    for (const pattern of ['scripts/release/**', 'releases/**', '.changes/**']) {
      if (!common.includes(`- '${pattern}'`)) violations.push(`${file}: common filter is missing ${pattern}`);
    }
  }
}

if (violations.length) {
  console.error(violations.join('\n'));
  process.exitCode = 1;
} else {
  console.log(`GitHub workflow policy passed: ${files.length} workflows, all external actions pinned.`);
}
