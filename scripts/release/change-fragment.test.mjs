import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { validateFragmentText, validateRepository } from './change-fragment.mjs';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const createScript = path.join(scriptDirectory, 'create-change.mjs');

const valid = `---
schema: 1
packages:
  js-sdk: minor
  cli: none
category: added
breaking: false
issues:
  - WUYING-1234
---

新增会话历史分页查询，并保留覆盖范围和游标语义。
`;

function repository(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'wuying-changes-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', root]);
  execFileSync('git', ['-C', root, 'config', 'user.name', 'Test']);
  execFileSync('git', ['-C', root, 'config', 'user.email', 'test@example.com']);
  execFileSync('git', ['-C', root, 'config', 'core.hooksPath', '/dev/null']);
  mkdirSync(path.join(root, '.changes'));
  writeFileSync(path.join(root, '.changes', 'README.md'), '# Changes\n');
  mkdirSync(path.join(root, 'packages', 'js-sdk'), { recursive: true });
  writeFileSync(path.join(root, 'packages', 'js-sdk', 'source.ts'), 'export const value = 1;\n');
  execFileSync('git', ['-C', root, 'add', '.']);
  execFileSync('git', ['-C', root, 'commit', '-qm', 'baseline']);
  return root;
}

function commit(root, message) {
  execFileSync('git', ['-C', root, 'add', '-A']);
  execFileSync('git', ['-C', root, 'commit', '-qm', message]);
}

function withBody(source, body) {
  return source.replace('新增会话历史分页查询，并保留覆盖范围和游标语义。', body);
}

test('accepts the documented schema', () => {
  const result = validateFragmentText(valid, '.changes/WUYING-1234-history-pagination.md');
  assert.deepEqual(result.errors, []);
  assert.equal(result.fragment.packages['js-sdk'], 'minor');
  assert.equal(result.fragment.breaking, false);
});

test('rejects unknown units, bumps and categories', () => {
  const source = valid
    .replace('js-sdk: minor', 'python-sdk: tiny')
    .replace('category: added', 'category: surprise');
  const result = validateFragmentText(source, '.changes/invalid.md');
  assert(result.errors.some((error) => error.includes('未知发布单元')));
  assert(result.errors.some((error) => error.includes('bump 非法')));
  assert(result.errors.some((error) => error.includes('category 非法')));
});

test('requires Migration for breaking changes and none for internal changes', () => {
  const breaking = validateFragmentText(valid.replace('breaking: false', 'breaking: true'));
  assert(breaking.errors.some((error) => error.includes('## Migration')));
  const internal = validateFragmentText(valid.replace('category: added', 'category: internal'));
  assert(internal.errors.some((error) => error.includes('bump 必须为 none')));
});

test('requires a meaningful first paragraph and an explicit reason for none changes', () => {
  const issueOnly = validateFragmentText(withBody(valid, 'WUYING-1234'));
  assert(issueOnly.errors.some((error) => error.includes('不能只有需求号')));

  const generic = validateFragmentText(withBody(valid, '优化若干问题。'));
  assert(generic.errors.some((error) => error.includes('正文过于笼统')));

  const commitTitle = validateFragmentText(withBody(valid, 'fix: update session handling'));
  assert(commitTitle.errors.some((error) => error.includes('commit 标题')));

  const internal = valid
    .replace('js-sdk: minor', 'js-sdk: none')
    .replace('category: added', 'category: internal');
  const noReason = validateFragmentText(withBody(internal, '仅调整内部实现。'));
  assert(noReason.errors.some((error) => error.includes('bump 均为 none')));
});

test('rejects sensitive security details but accepts a public security summary', () => {
  const security = valid.replace('category: added', 'category: security');
  const sensitive = validateFragmentText(withBody(security, '此处记录未公开漏洞的利用细节。'));
  assert(sensitive.errors.some((error) => error.includes('category=security')));

  const publicSummary = validateFragmentText(
    withBody(security, '修复已公开安全公告所述的输入校验问题，建议用户升级。'),
  );
  assert.deepEqual(publicSummary.errors, []);
});

test('requires real Migration content and a user-facing first paragraph', () => {
  const breaking = valid.replace('breaking: false', 'breaking: true');
  const emptyMigration = validateFragmentText(withBody(
    breaking,
    '调整会话初始化接口，调用方需要迁移。\n\n## Migration\n\n## Notes\n\n后续说明。',
  ));
  assert(emptyMigration.errors.some((error) => error.includes('非空的 ## Migration')));

  const missingSummary = validateFragmentText(withBody(
    breaking,
    '## Migration\n\n请在初始化时传入新的会话配置。',
  ));
  assert(missingSummary.errors.some((error) => error.includes('正文第一段不能为空')));

  const complete = validateFragmentText(withBody(
    breaking,
    '调整会话初始化接口，调用方需要迁移。\n\n## Migration\n\n请在初始化时传入新的会话配置。',
  ));
  assert.deepEqual(complete.errors, []);
});

test('requires a changed fragment when release-relevant files change', async (t) => {
  const root = repository(t);
  writeFileSync(path.join(root, 'packages', 'js-sdk', 'source.ts'), 'export const value = 2;\n');
  let result = await validateRepository({ root, base: 'HEAD', head: 'HEAD' });
  assert.equal(result.ok, true, 'HEAD...HEAD intentionally has no diff');
  execFileSync('git', ['-C', root, 'add', '.']);
  execFileSync('git', ['-C', root, 'commit', '-qm', 'source change']);
  result = await validateRepository({ root, base: 'HEAD^', head: 'HEAD' });
  assert.equal(result.ok, false);
  assert(result.errors.some((error) => error.includes('未提交 .changes/*.md')));
  writeFileSync(path.join(root, '.changes', 'feature.md'), valid);
  execFileSync('git', ['-C', root, 'add', '.']);
  execFileSync('git', ['-C', root, 'commit', '-qm', 'add fragment']);
  result = await validateRepository({ root, base: 'HEAD^^', head: 'HEAD' });
  assert.equal(result.ok, true, result.errors.join('\n'));
});

test('does not count a modified existing fragment as a new fragment', async (t) => {
  const root = repository(t);
  const fragment = path.join(root, '.changes', 'existing.md');
  writeFileSync(fragment, valid);
  commit(root, 'add existing fragment');

  writeFileSync(path.join(root, 'packages', 'js-sdk', 'source.ts'), 'export const value = 2;\n');
  writeFileSync(fragment, withBody(valid, '新增另一项会话能力，并说明实际用户影响。'));
  commit(root, 'modify source and existing fragment');

  const result = await validateRepository({ root, base: 'HEAD^', head: 'HEAD' });
  assert.equal(result.ok, false);
  assert(result.errors.some((error) => error.includes('未提交 .changes/*.md')));
});

test('rejects nested fragments instead of letting them bypass validation', async (t) => {
  const root = repository(t);
  writeFileSync(path.join(root, 'packages', 'js-sdk', 'source.ts'), 'export const value = 2;\n');
  mkdirSync(path.join(root, '.changes', 'nested'));
  writeFileSync(path.join(root, '.changes', 'nested', 'feature.md'), valid);
  commit(root, 'add nested fragment');

  const result = await validateRepository({ root, base: 'HEAD^', head: 'HEAD' });
  assert.equal(result.ok, false);
  assert(result.errors.some((error) => error.includes('不能使用嵌套路径')));
  assert(result.errors.some((error) => error.includes('未提交 .changes/*.md')));
});

test('requires a fragment for deleted and renamed release files', async (t) => {
  const deletedRoot = repository(t);
  rmSync(path.join(deletedRoot, 'packages', 'js-sdk', 'source.ts'));
  commit(deletedRoot, 'delete source');
  const deleted = await validateRepository({ root: deletedRoot, base: 'HEAD^', head: 'HEAD' });
  assert.equal(deleted.ok, false);
  assert(deleted.errors.some((error) => error.includes('未提交 .changes/*.md')));

  const renamedRoot = repository(t);
  mkdirSync(path.join(renamedRoot, 'docs'));
  execFileSync('git', [
    '-C', renamedRoot, 'mv', 'packages/js-sdk/source.ts', 'docs/source.md',
  ]);
  commit(renamedRoot, 'move source out of package');
  const renamed = await validateRepository({ root: renamedRoot, base: 'HEAD^', head: 'HEAD' });
  assert.equal(renamed.ok, false);
  assert(renamed.errors.some((error) => error.includes('未提交 .changes/*.md')));
  assert.equal(renamed.changed[0].oldPath, 'packages/js-sdk/source.ts');
  assert.equal(renamed.changed[0].path, 'docs/source.md');
});

test('detects release changes with Chinese file names', async (t) => {
  const root = repository(t);
  const chinesePath = 'packages/js-sdk/中文说明.md';
  writeFileSync(path.join(root, chinesePath), '# 中文说明\n');
  commit(root, 'add Chinese document');

  const result = await validateRepository({ root, base: 'HEAD^', head: 'HEAD' });
  assert.equal(result.ok, false);
  assert(result.errors.some((error) => error.includes('未提交 .changes/*.md')));
  assert(result.changed.some((entry) => entry.path === chinesePath));
});

test('includes existing CI scripts in release-relevant changes', async (t) => {
  const root = repository(t);
  mkdirSync(path.join(root, 'scripts', 'ci'), { recursive: true });
  writeFileSync(path.join(root, 'scripts', 'ci', 'promote-github.sh'), '#!/bin/sh\n');
  commit(root, 'add promotion script');

  const result = await validateRepository({ root, base: 'HEAD^', head: 'HEAD' });
  assert.equal(result.ok, false);
  assert(result.errors.some((error) => error.includes('未提交 .changes/*.md')));
});

test('create-change supports non-interactive generation', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'wuying-change-create-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync(process.execPath, [
    createScript,
    '--id', 'WUYING-88-offline-check',
    '--package', 'go-mobile:none',
    '--category', 'internal',
    '--summary', '仅调整离线校验，不改变公开制品行为。',
    '--issue', 'WUYING-88',
  ], { cwd: root });
  const file = path.join(root, '.changes', 'WUYING-88-offline-check.md');
  const result = validateFragmentText(readFileSync(file, 'utf8'), file);
  assert.deepEqual(result.errors, []);
});
