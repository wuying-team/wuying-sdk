import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// 移除示例代码，保留换行，确保报错行号仍对应原文。
export function prose(text) {
  let fence;
  return text.split('\n').map(line => {
    const marker = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length &&
          line.slice(marker[0].length).trim() === '') fence = undefined;
      return '';
    }
    if (marker) { fence = marker[1]; return ''; }
    if (/^(?: {4}|\t)/.test(line)) return '';
    // 链接文字中也可能有 inline code，只抹去 code 本身，不影响后面的目标。
    return line.replace(/(`+)[\s\S]*?\1/g, m => ' '.repeat(m.length));
  }).join('\n').replace(/<!--[\s\S]*?-->/g, m => m.replace(/[^\n]/g, ' '));
}

export function links(text) {
  const source = prose(text), result = [];
  const add = (target, index) => result.push({ target, line: source.slice(0, index).split('\n').length });
  // 目标支持 <含空格的路径>、括号嵌套及可选 title；不检查标题锚点。
  for (const match of source.matchAll(/\]\(/g)) {
    let i = match.index + 2;
    while (/[ \t]/.test(source[i] || '') && i < source.length) i++;
    const start = i;
    if (source[i] === '<') {
      const end = source.indexOf('>', i + 1);
      if (end >= 0) add(source.slice(i + 1, end), match.index);
      continue;
    }
    let depth = 0;
    for (; i < source.length; i++) {
      if (source[i] === '\\') { i++; continue; }
      if (source[i] === '(') depth++;
      else if (source[i] === ')') { if (depth === 0) break; depth--; }
      else if (/\s/.test(source[i]) && depth === 0) break;
    }
    if (i > start) add(source.slice(start, i), match.index);
  }
  for (const match of source.matchAll(/^\s{0,3}\[[^\]\n]+\]:\s*(?:<([^>]+)>|(\S+))/gm)) {
    add(match[1] || match[2], match.index);
  }
  return result;
}

export function localTarget(file, target, repository = root) {
  if (!target || target.startsWith('#') || target.startsWith('//') ||
      /^[a-z][a-z\d+.-]*:/i.test(target)) return undefined;
  const path = decodeURIComponent(target.split(/[?#]/, 1)[0].replace(/\\([() ])/g, '$1'));
  if (!path) return undefined;
  // /path 是仓库根路径，不依赖当前开发机上的绝对路径是否存在。
  const resolved = isAbsolute(path) ? resolve(repository, `.${path}`) : resolve(dirname(file), path);
  const inside = relative(repository, resolved);
  if (inside === '..' || inside.startsWith(`..${sep}`)) throw new Error('链接越出仓库');
  return resolved;
}

export function checkDocs(repository = root) {
  // 用 Git 的文件列表排除 node_modules、构建产物与本地缓存，也覆盖尚未提交的新文档。
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '*.md', 'llms.txt'],
    { cwd: repository, encoding: 'utf8' }).split('\0').filter(Boolean);
  const errors = [];
  let count = 0, checked = 0;
  for (const name of [...new Set(files)].sort()) {
    const file = resolve(repository, name);
    if (!existsSync(file)) continue; // 已在工作区删除但尚未从索引移除。
    checked++;
    for (const { target, line } of links(readFileSync(file, 'utf8'))) {
      try {
        const path = localTarget(file, target, repository);
        if (!path) continue;
        count++;
        if (!existsSync(path)) errors.push(`${name}:${line}: ${target}`);
      } catch (error) { errors.push(`${name}:${line}: ${target} (${error.message})`); }
    }
  }
  if (errors.length) {
    console.error(`发现 ${errors.length} 个失效文档链接：\n${errors.join('\n')}`);
    return false;
  }
  console.log(`文档检查通过：${checked} 份文档、${count} 个本地链接（不校验外网与标题锚点）。`);
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = checkDocs() ? 0 : 1;
}
