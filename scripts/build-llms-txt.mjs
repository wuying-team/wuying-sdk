import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { links, localTarget, root } from './check-docs.mjs';

// 公开索引与内网维护索引各自按非 Optional 分组收录，不递归跟随链接。
export function sourceFiles(index, repository = root, indexPath = 'llms.txt') {
  if (!/^# .+/m.test(index) || !/^> .+/m.test(index)) throw new Error('llms.txt 缺少标题或摘要');
  let optional = false;
  const curated = index.split('\n').map(line => {
    const heading = line.match(/^##\s+(.+?)\s*$/);
    if (heading) optional = heading[1].toLowerCase() === 'optional';
    return optional ? '' : line;
  }).join('\n');
  const files = [];
  for (const { target } of links(curated)) {
    const path = localTarget(resolve(repository, indexPath), target, repository);
    if (!path) throw new Error(`合集清单只允许本地 Markdown：${target}`);
    const name = relative(repository, path).replaceAll('\\', '/');
    if (!name.endsWith('.md') || /^(?:docs\/(?:archive|design)\/|demos\/)/.test(name)) {
      throw new Error(`不允许将源码、历史资料或 Demo 放入关键文档合集：${target}`);
    }
    if (!files.includes(name)) files.push(name);
  }
  if (!files.length) throw new Error('llms.txt 没有关键文档');
  return files;
}

export function render(index, readDocument = name => readFileSync(resolve(root, name), 'utf8'), repository = root) {
  const publicFiles = sourceFiles(index, repository);
  const maintenance = resolve(repository, 'docs/llms-maintenance.md');
  const internalFiles = existsSync(maintenance)
    ? sourceFiles(readFileSync(maintenance, 'utf8'), repository, maintenance)
    : [];
  const files = [...new Set([...internalFiles, ...publicFiles])];
  const sections = files.map(name => {
    const content = readDocument(name).replaceAll('\r\n', '\n').trimEnd();
    return `================================================\nFILE: ${name}\n================================================\n${content}\n`;
  });
  return '# 无影 SDK 关键文档合集\n\n' +
    '> 自动生成：node scripts/build-llms-txt.mjs。请修改来源文档或索引，不要手改本文件。\n' +
    '> 各段 FILE 路径相对仓库根，正文相对链接以各自来源文件所在目录解析。\n' +
    '> 现行接口以公开源码、测试及对应包接入指南为准；历史设计与 Demo 不纳入合集。\n\n' +
    `文档数：${files.length}。\n\n` + sections.join('\n');
}

export function main(args = process.argv.slice(2), repository = root) {
  if (args.some(arg => arg !== '--check')) throw new Error('用法：node scripts/build-llms-txt.mjs [--check]');
  const output = resolve(repository, 'llms-full.txt');
  const content = render(readFileSync(resolve(repository, 'llms.txt'), 'utf8'),
    name => readFileSync(resolve(repository, name), 'utf8'), repository);
  if (args.includes('--check')) {
    // 一致性检查只读；缺失或过期都失败，不能静默生成后宣称通过。
    if (!existsSync(output) || readFileSync(output, 'utf8') !== content) {
      console.error('llms-full.txt 缺失或过期，请运行 make llms 后提交更新。');
      return false;
    }
    console.log('llms-full.txt 一致性检查通过。');
  } else {
    writeFileSync(output, content, 'utf8');
    console.log(`已生成 llms-full.txt（${Buffer.byteLength(content)} 字节）。`);
  }
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { process.exitCode = main() ? 0 : 1; }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
