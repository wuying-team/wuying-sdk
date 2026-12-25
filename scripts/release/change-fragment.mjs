import { execFile } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const RELEASE_UNITS = Object.freeze(['js-sdk', 'cli', 'java-sdk', 'go-mobile']);
export const BUMP_TYPES = Object.freeze(['major', 'minor', 'patch', 'none']);
export const CATEGORIES = Object.freeze([
  'added',
  'changed',
  'fixed',
  'deprecated',
  'removed',
  'security',
  'docs',
  'internal',
]);

const RESERVED_FILES = new Set(['README.md', 'template.md']);
const TOP_LEVEL_FIELDS = new Set(['schema', 'packages', 'category', 'breaking', 'issues']);
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*\.md$/;
const NONE_REASON = /无需(?:单独)?(?:发布|发版)|不需要(?:发布|发版)|不(?:会)?(?:改变|影响)|没有(?:改变|影响)/;
const MEANINGLESS_SUMMARIES = new Set([
  '优化若干问题',
  '修复若干问题',
  '更新代码',
  '优化代码',
  '问题修复',
  '功能更新',
  '常规更新',
]);
const CONVENTIONAL_COMMIT = /^(?:feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(?:\([^)]+\))?!?:\s*\S.*$/i;
const SECURITY_SENSITIVE = [
  /未(?:公开|披露)/,
  /\b(?:0day|0-day|zero[- ]day)\b/i,
  /(?:利用|攻击)(?:细节|方法|步骤|载荷)/,
  /(?:复现步骤|概念验证)/,
  /\b(?:exploit|payload|proof[- ]of[- ]concept|poc)\b/i,
];

function withoutComments(source) {
  return source.replace(/<!--[\s\S]*?-->/g, '').trim();
}

function compactText(source) {
  return source.replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
}

function summaryText(body) {
  return withoutComments(body).split(/^#{1,6}\s+.*$/m, 1)[0].trim();
}

function migrationText(body) {
  const source = withoutComments(body);
  const heading = /^## Migration\s*$/m.exec(source);
  if (!heading) return undefined;
  const remainder = source.slice(heading.index + heading[0].length);
  const nextHeading = /^#{1,2}\s+\S.*$/m.exec(remainder);
  const section = nextHeading ? remainder.slice(0, nextHeading.index) : remainder;
  return section.replace(/^#{1,6}\s+.*$/gm, '').trim();
}

function scalar(raw) {
  const value = raw.trim();
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^[0-9]+$/.test(value)) return Number(value);
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1);
  }
  return value;
}

function pushDuplicate(errors, field) {
  errors.push(`字段 ${field} 重复`);
}

export function validateFragmentText(source, fileName = '<fragment>') {
  const errors = [];
  const normalized = source.replaceAll('\r\n', '\n');
  const lines = normalized.split('\n');
  if (lines[0] !== '---') {
    return { errors: ['文件必须以 YAML front matter 分隔符 --- 开始'] };
  }
  const closing = lines.indexOf('---', 1);
  if (closing === -1) {
    return { errors: ['缺少结束 YAML front matter 的 ---'] };
  }

  const data = {};
  let section;
  for (const [offset, line] of lines.slice(1, closing).entries()) {
    const lineNumber = offset + 2;
    if (!line.trim()) continue;
    const top = line.match(/^([a-z][a-z0-9_-]*):(?:\s*(.*))?$/);
    if (top) {
      const [, key, raw = ''] = top;
      if (!TOP_LEVEL_FIELDS.has(key)) {
        errors.push(`第 ${lineNumber} 行：未知字段 ${key}`);
        section = undefined;
        continue;
      }
      if (Object.hasOwn(data, key)) pushDuplicate(errors, key);
      if (key === 'packages') {
        if (raw.trim()) errors.push(`第 ${lineNumber} 行：packages 必须使用缩进映射`);
        data.packages = {};
        section = 'packages';
      } else if (key === 'issues') {
        if (raw.trim()) errors.push(`第 ${lineNumber} 行：issues 必须使用缩进列表`);
        data.issues = [];
        section = 'issues';
      } else {
        data[key] = scalar(raw);
        section = undefined;
      }
      continue;
    }

    if (section === 'packages') {
      const item = line.match(/^  ([a-z][a-z0-9-]*):\s*([a-z]+)\s*$/);
      if (!item) {
        errors.push(`第 ${lineNumber} 行：packages 项必须是两个空格缩进的 <unit>: <bump>`);
        continue;
      }
      const [, unit, bump] = item;
      if (Object.hasOwn(data.packages, unit)) pushDuplicate(errors, `packages.${unit}`);
      data.packages[unit] = bump;
      continue;
    }

    if (section === 'issues') {
      const item = line.match(/^  -\s+(.+?)\s*$/);
      if (!item) {
        errors.push(`第 ${lineNumber} 行：issues 项必须是两个空格缩进的 - <id>`);
        continue;
      }
      data.issues.push(scalar(item[1]));
      continue;
    }

    errors.push(`第 ${lineNumber} 行：无法解析 front matter`);
  }

  const body = lines.slice(closing + 1).join('\n').trim();
  if (data.schema !== 1) errors.push('schema 必须为 1');
  if (!data.packages || Object.keys(data.packages).length === 0) {
    errors.push('packages 至少声明一个发布单元');
  } else {
    for (const [unit, bump] of Object.entries(data.packages)) {
      if (!RELEASE_UNITS.includes(unit)) errors.push(`未知发布单元：${unit}`);
      if (!BUMP_TYPES.includes(bump)) errors.push(`${unit} 的 bump 非法：${bump}`);
    }
  }
  if (!CATEGORIES.includes(data.category)) errors.push(`category 非法：${data.category ?? '<missing>'}`);
  if (typeof data.breaking !== 'boolean') errors.push('breaking 必须是 true 或 false');
  if (data.issues && data.issues.some((issue) => typeof issue !== 'string' || !issue.trim())) {
    errors.push('issues 只能包含非空字符串');
  }
  const summary = summaryText(body);
  if (!summary) {
    errors.push('正文第一段不能为空，必须说明用户可见变化或无需发布的原因');
  } else {
    const withoutIssueIds = summary
      .replace(/\b[A-Za-z][A-Za-z0-9]+-\d+\b/g, '')
      .replace(/#\d+/g, '');
    if (!compactText(withoutIssueIds)) errors.push('正文第一段不能只有需求号或 Issue 编号');
    if (MEANINGLESS_SUMMARIES.has(compactText(summary))) {
      errors.push('正文过于笼统，必须说明具体用户影响');
    }
    if (CONVENTIONAL_COMMIT.test(summary)) errors.push('正文第一段不能只使用 commit 标题');
  }
  if (data.packages && Object.keys(data.packages).length > 0
      && Object.values(data.packages).every((bump) => bump === 'none')
      && !NONE_REASON.test(withoutComments(body))) {
    errors.push('所有发布单元的 bump 均为 none 时，正文必须明确说明无需发布或不改变现有行为的原因');
  }
  if (data.category === 'security' && SECURITY_SENSITIVE.some((pattern) => pattern.test(body))) {
    errors.push('category=security 时正文不得包含未公开状态、漏洞利用细节、复现步骤或攻击载荷，请先脱敏并仅描述已公开影响');
  }
  if (data.breaking === true && !migrationText(body)) {
    errors.push('breaking=true 时正文必须包含非空的 ## Migration 小节');
  }
  if (data.category === 'internal' && data.packages
      && Object.values(data.packages).some((bump) => bump !== 'none')) {
    errors.push('category=internal 时所有发布单元的 bump 必须为 none');
  }
  if (fileName !== '<fragment>') {
    const base = path.basename(fileName);
    if (!FILE_NAME.test(base) || RESERVED_FILES.has(base)) errors.push(`片段文件名非法：${base}`);
  }

  return { errors, fragment: { ...data, body, fileName } };
}

export async function listFragmentFiles(root) {
  const directory = path.join(root, '.changes');
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('缺少 .changes 目录');
    throw error;
  }
  if (entries.some((entry) => entry.isSymbolicLink() && entry.name.endsWith('.md'))) throw new Error('活跃片段不允许符号链接');
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md') && !RESERVED_FILES.has(entry.name))
    .map((entry) => path.join(directory, entry.name))
    .sort();
}

async function diffEntries(root, base, head) {
  const { stdout } = await execFileAsync(
    'git',
    ['-C', root, 'diff', '--name-status', '-z', '--find-renames', `${base}...${head}`],
    { encoding: 'utf8' },
  );
  const fields = stdout.split('\0');
  const entries = [];
  for (let index = 0; index < fields.length;) {
    const status = fields[index++];
    if (!status) continue;
    const oldPath = fields[index++];
    if (/^[RC]/.test(status)) {
      entries.push({ status, oldPath, path: fields[index++] });
    } else {
      entries.push({ status, path: oldPath });
    }
  }
  return entries;
}

function isFragment(relativePath) {
  if (!relativePath.startsWith('.changes/') || !relativePath.endsWith('.md')) return false;
  const name = relativePath.slice('.changes/'.length);
  return !name.includes('/') && !RESERVED_FILES.has(name);
}

function isNestedFragment(relativePath) {
  return relativePath.startsWith('.changes/')
    && relativePath.endsWith('.md')
    && relativePath.slice('.changes/'.length).includes('/');
}

function requiresFragment(relativePath) {
  if (relativePath.startsWith('.changes/') || relativePath.startsWith('releases/')) return false;
  if (relativePath.endsWith('/CHANGELOG.md')) return false;
  return relativePath.startsWith('packages/')
    || relativePath.startsWith('.aoneci/')
    || relativePath.startsWith('.github/workflows/')
    || relativePath.startsWith('.github/actions/')
    || relativePath.startsWith('scripts/release/')
    || relativePath.startsWith('scripts/ci/')
    || relativePath === 'package.json'
    || relativePath === 'Makefile';
}

export async function validateRepository({ root = process.cwd(), base, head = 'HEAD', verifyEvidence } = {}) {
  const errors = [];
  const files = await listFragmentFiles(root);
  for (const file of files) {
    const relative = path.relative(root, file);
    const result = validateFragmentText(await readFile(file, 'utf8'), relative);
    errors.push(...result.errors.map((error) => `${relative}: ${error}`));
  }

  let changed = [];
  if (base) {
    try {
      changed = await diffEntries(root, base, head);
    } catch (error) {
      errors.push(`无法比较 ${base}...${head}：${error.stderr?.trim() || error.message}`);
    }
    let generated = false;
    try {
      const { validateGeneratedRequest } = await import('./release-plan.mjs');
      generated = await validateGeneratedRequest({ root, base, changed, verifyEvidence });
      const { historyIndex, hash } = await import('./release-history.mjs');
      const { stdout } = await execFileAsync('git', ['rev-parse', `${base}^{commit}`], { cwd: root, encoding: 'utf8' });
      const index = await historyIndex(root, { ref: stdout.trim() });
      for (const file of files) {
        const id = path.basename(file, '.md');
        if (index.archives.has(id)) errors.push(`旧分支带回已归档片段：${id}`);
        if (index.identities.has(id) && index.identities.get(id) !== hash(await readFile(file))) errors.push(`旧片段摘要改变：${id}`);
      }
      if (!generated && changed.some((item) => item.path.startsWith('releases/archive/') || item.oldPath?.startsWith('releases/archive/'))) {
        errors.push('历史归档不得修改；归档申请必须包含可重新生成的清单及验收证据');
      }
    } catch (error) { errors.push(`发布或归档申请校验失败：${error.message}`); }
    const relevant = changed.filter(({ oldPath, path: changedPath }) =>
      (oldPath && requiresFragment(oldPath)) || requiresFragment(changedPath));
    const validatedPaths = new Set(files.map((file) => path.relative(root, file).split(path.sep).join('/')));
    const fragments = changed.filter(({ status, path: changedPath }) =>
      status.startsWith('A') && isFragment(changedPath) && validatedPaths.has(changedPath));
    for (const { status, path: changedPath } of changed) {
      if (status.startsWith('A') && isNestedFragment(changedPath)) {
        errors.push(`变更片段必须直接位于 .changes/ 下，不能使用嵌套路径：${changedPath}`);
      }
    }
    if (!generated && relevant.length > 0 && fragments.length === 0) {
      errors.push(
        '当前变更影响 SDK、构建或发布内容，但未提交 .changes/*.md。'
        + '请运行 npm run change:add；无需发版时选择 bump=none、category=internal 并说明原因。',
      );
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    fragmentCount: files.length,
    changed,
  };
}

export function renderFragment({ packages, category, breaking, issues = [], summary, details = '', migration = '' }) {
  const packageLines = RELEASE_UNITS
    .filter((unit) => Object.hasOwn(packages, unit))
    .map((unit) => `  ${unit}: ${packages[unit]}`);
  const issueLines = issues.length ? `\nissues:\n${issues.map((issue) => `  - ${issue}`).join('\n')}` : '';
  const sections = [summary.trim(), details.trim()].filter(Boolean);
  if (breaking) sections.push(`## Migration\n\n${migration.trim()}`);
  return `---\nschema: 1\npackages:\n${packageLines.join('\n')}\ncategory: ${category}\nbreaking: ${breaking}${issueLines}\n---\n\n${sections.join('\n\n')}\n`;
}
