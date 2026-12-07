import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { checkDocs, links, localTarget, root } from './check-docs.mjs';
import { main, render, sourceFiles } from './build-llms-txt.mjs';

const index = body => `# 示例仓库\n\n> 文档摘要。\n\n${body}\n`;

test('解析中文、图片、引用定义、括号和空格路径，并保留行号', () => {
  const text = '[文档](中文.md#章节)\n![图](image.png)\n[另一个][ref]\n[ref]: docs/ref.md "标题"\n' +
    '[括号](docs/a(b).md)\n[空格](<docs/a b.md>)';
  assert.deepEqual(links(text).map(link => link.target),
    ['中文.md#章节', 'image.png', 'docs/a(b).md', 'docs/a b.md', 'docs/ref.md']);
  assert.equal(links(text)[0].line, 1);
  assert.equal(links(text).at(-1).line, 4);
});

test('忽略 fenced、缩进代码、inline code 与注释里的假链接', () => {
  const text = '```md\n[x](fake.md)\n```\n~~~md\n[x](fake2.md)\n~~~\n' +
    '    [x](fake3.md)\n`[x](fake4.md)`\n<!-- [x](fake5.md) -->\n[`真实`](real.md)';
  assert.deepEqual(links(text), [{ target: 'real.md', line: 10 }]);
});

test('本地路径去掉查询与锚点，解码字符，拒绝越出仓库', () => {
  const file = resolve(root, 'docs/README.md');
  assert.equal(localTarget(file, '../README.md?view=1#标题'), resolve(root, 'README.md'));
  assert.equal(localTarget(file, '/README.md'), resolve(root, 'README.md'));
  assert.equal(localTarget(file, 'a%20b.md'), resolve(root, 'docs/a b.md'));
  assert.throws(() => localTarget(file, '../../outside.md'), /越出仓库/);
  assert.throws(() => localTarget(file, '%GG.md'), URIError);
  for (const url of ['https://example.com', 'mailto:someone@example.com', '//example.com', '#标题']) {
    assert.equal(localTarget(file, url), undefined);
  }
});

test('关键清单固定顺序去重，Optional 资料不读取，随后现行分组仍有效', () => {
  const text = index('## 当前\n[a](docs/b.md)\n[b](docs/a.md)\n[c](docs/b.md)\n' +
    '## Optional\n[旧](docs/archive/old.md)\n## 后续\n[d](README.md)');
  assert.deepEqual(sourceFiles(text), ['docs/b.md', 'docs/a.md', 'README.md']);
});

test('清单拒绝无标题摘要、空清单、源码、外链、历史资料与越界链接', () => {
  for (const path of ['file.ts', 'https://example.com/x.md', 'docs/archive/old.md', 'docs/design/README.md', 'demos/demo.md', '../outside.md']) {
    assert.throws(() => sourceFiles(index(`## 当前\n[禁止](${path})`)));
  }
  assert.throws(() => sourceFiles('## 当前\n[x](README.md)'));
  assert.throws(() => sourceFiles(index('## Optional\n[旧](docs/archive/old.md)')));
});

test('合集输出无时间戳、包含完整文档；缺来源文件不能静默跳过', () => {
  const text = index('## 当前\n[x](README.md)');
  const read = () => '# 完整文档\r\n\r\n正文\r\n';
  const first = render(text, read);
  assert.equal(first, render(text, read));
  assert.match(first, /FILE: README\.md/);
  assert.match(first, /# 完整文档\n\n正文\n$/);
  assert.throws(() => render(text, () => { throw new Error('来源缺失'); }), /来源缺失/);
});

test('--check 对缺失或过期文件只读失败，生成可重复且拒绝未知参数', t => {
  const repository = mkdtempSync(resolve(tmpdir(), 'wuying-llms-test-'));
  t.after(() => rmSync(repository, { recursive: true, force: true }));
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  const output = resolve(repository, 'llms-full.txt');
  const document = resolve(repository, 'README.md');
  writeFileSync(resolve(repository, 'llms.txt'), index('## 当前\n[x](README.md)'));
  writeFileSync(document, '# 文档\n');
  assert.equal(main(['--check'], repository), false);
  assert.equal(existsSync(output), false);
  writeFileSync(output, '过期文件\n');
  assert.equal(main(['--check'], repository), false);
  assert.equal(readFileSync(output, 'utf8'), '过期文件\n');
  assert.equal(main([], repository), true);
  const generated = readFileSync(output, 'utf8');
  assert.equal(main(['--check'], repository), true);
  assert.equal(main([], repository), true);
  assert.equal(readFileSync(output, 'utf8'), generated);
  writeFileSync(document, '# 更新后的文档\n');
  assert.equal(main(['--check'], repository), false);
  assert.equal(readFileSync(output, 'utf8'), generated);
  assert.throws(() => main(['--unknown'], repository), /用法/);
});

test('全仓检查覆盖未跟踪文档，忽略依赖目录并对失效链接失败', t => {
  const repository = mkdtempSync(resolve(tmpdir(), 'wuying-docs-test-'));
  t.after(() => rmSync(repository, { recursive: true, force: true }));
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  execFileSync('git', ['init', '-q', repository]);
  writeFileSync(resolve(repository, '.gitignore'), 'node_modules/\n');
  mkdirSync(resolve(repository, 'node_modules'));
  writeFileSync(resolve(repository, 'node_modules/README.md'), '[忽略](missing.md)');
  writeFileSync(resolve(repository, 'README.md'), '[存在](.gitignore)');
  assert.equal(checkDocs(repository), true);
  writeFileSync(resolve(repository, 'new.md'), '[缺失](missing.md)');
  assert.equal(checkDocs(repository), false);
  writeFileSync(resolve(repository, 'missing.md'), '# 已补文档\n');
  assert.equal(checkDocs(repository), true);
});
