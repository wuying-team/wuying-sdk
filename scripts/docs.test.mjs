import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { checkDocs, links, localTarget, root } from './check-docs.mjs';
import { main, render, sourceFiles } from './build-llms-txt.mjs';
import validator from '../docs-site/scripts/validate-site.cjs';

const index = body => `# 示例仓库\n\n> 文档摘要。\n\n${body}\n`;

test('两侧文档准入使用固定 framework 的完整严格构建', () => {
  const { scripts, config, devDependencies } = JSON.parse(readFileSync(resolve(root, 'docs-site/package.json'), 'utf8'));
  assert.equal(devDependencies.mint, '4.3.8');
  assert.equal(config.mintlifyFrameworkVersion, '0.0.4475');
  assert.equal(scripts['docs:validate'], 'node scripts/validate-site.cjs');
  const github = readFileSync(resolve(root, '.github/workflows/reusable-docs-site.yml'), 'utf8');
  const aone = readFileSync(resolve(root, '.aoneci/include/jobs/docs-site-check.yaml'), 'utf8');
  assert.match(github, /run: npm run --prefix docs-site docs:validate/);
  assert.match(aone, /image: hub\.docker\.alibaba-inc\.com\/aone-base-global\/wuying-ci-docs@sha256:12290ab023a9826325772b154825dca479637137791520063e0e028f3b2e484d/);
  assert.doesNotMatch(aone, /attempts=3|retrying|timeout --signal/);
  assert.match(aone, /for check in check-api check-examples validate links; do/);
  assert.match(aone, /npm run --prefix docs-site "docs:\$\{check\}"/);
});

test('文档验证隔离缓存、传播失败并拒绝未运行的构建或无效报告', () => {
  // 只模拟 CLI 的参数与报告，不依赖安装目录、不访问网络或执行 SDK。
  const passed = { passed: true, build: { ran: true, passed: true } };
  const homes = new Set();
  for (const [status, stdout, expected] of [
    [0, JSON.stringify(passed), 0],
    [1, JSON.stringify(passed), 1], [2, '', 2], [null, '', 1],
    [0, '{}', 1], [0, 'invalid JSON', 1],
    [0, JSON.stringify({ ...passed, passed: false }), 1],
    [0, JSON.stringify({ ...passed, build: { ran: false, passed: true } }), 1],
    [0, JSON.stringify({ ...passed, build: { ran: true, passed: false } }), 1],
  ]) {
    let home;
    const result = validator.validateSite({ cli: '/mock/mint/index.js', output: () => {},
      spawn: (command, args, options) => {
        assert.equal(command, process.execPath);
        assert.deepEqual(args, ['/mock/mint/index.js', 'validate', '--client-version', '0.0.4475', '--format', 'json']);
        assert.equal(options.cwd, resolve(root, 'docs-site/docs'));
        home = options.env.HOME;
        assert.ok(existsSync(home));
        assert.notEqual(home, process.env.HOME);
        assert.equal(options.env.USERPROFILE, home);
        assert.equal(homes.has(home), false);
        homes.add(home);
        return { status, stdout, stderr: '' };
      } });
    assert.equal(result, expected);
    assert.equal(existsSync(home), false);
  }
});

test('文档验证可从已校验的本地 framework 填充隔离缓存，并在离线模式失败关闭', t => {
  const runtime = mkdtempSync(resolve(tmpdir(), 'wuying-mint-runtime-'));
  t.after(() => rmSync(runtime, { recursive: true, force: true }));
  writeFileSync(resolve(runtime, 'mint-version.txt'), '0.0.4475\n');
  mkdirSync(resolve(runtime, 'apps/client'), { recursive: true });
  writeFileSync(resolve(runtime, 'apps/client/runtime.txt'), 'fixture');
  let seeded;
  const status = validator.validateSite({ cli: '/mock/mint/index.js', frameworkDir: runtime, offlineRequired: true,
    output: () => {}, spawn: (_command, _args, options) => {
      seeded = resolve(options.env.HOME, '.mintlify/previews/shared/mint');
      assert.equal(readFileSync(resolve(seeded, 'mint-version.txt'), 'utf8').trim(), '0.0.4475');
      assert.equal(readFileSync(resolve(seeded, 'apps/client/runtime.txt'), 'utf8'), 'fixture');
      return { status: 0, stdout: JSON.stringify({ passed: true, build: { ran: true, passed: true } }), stderr: '' };
    } });
  assert.equal(status, 0);
  assert.equal(existsSync(seeded), false);
  assert.throws(() => validator.validateSite({ cli: '/mock/mint/index.js', frameworkDir: '', offlineRequired: true,
    output: () => {}, spawn: () => assert.fail('离线 framework 缺失时不应启动 CLI') }), /未提供本地 Mintlify framework/);
  writeFileSync(resolve(runtime, 'mint-version.txt'), '0.0.4476\n');
  assert.throws(() => validator.validateSite({ cli: '/mock/mint/index.js', frameworkDir: runtime,
    output: () => {}, spawn: () => assert.fail('错误版本不应启动 CLI') }), /锁定版本不匹配/);
});

test('文档验证拒绝外部参数关闭构建或改回 latest', () => {
  const script = resolve(root, 'docs-site/scripts/validate-site.cjs');
  for (const args of [['--no-build'], ['--client-version', 'latest']]) {
    const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /不接受关闭检查或覆盖版本的参数/);
  }
});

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

test('公开索引可独立生成，内网维护资料按顺序合并并排除历史文档', t => {
  const repository = mkdtempSync(resolve(tmpdir(), 'wuying-llms-test-'));
  t.after(() => rmSync(repository, { recursive: true, force: true }));
  const publicIndex = index('## 接入\n[首页](README.md)');
  const read = name => name;
  assert.doesNotMatch(render(publicIndex, read, repository), /FILE: docs\//);
  mkdirSync(resolve(repository, 'docs'));
  writeFileSync(resolve(repository, 'docs/llms-maintenance.md'),
    index('## 维护\n[首页](../README.md)\n[流程](ci.md)\n## Optional\n[历史](archive/old.md)'));
  const bundle = render(publicIndex, read, repository);
  assert.deepEqual(bundle.match(/^FILE: .*$/gm), ['FILE: README.md', 'FILE: docs/ci.md']);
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
