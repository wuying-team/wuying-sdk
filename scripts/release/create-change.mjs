#!/usr/bin/env node

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import {
  BUMP_TYPES,
  CATEGORIES,
  RELEASE_UNITS,
  renderFragment,
  validateFragmentText,
} from './change-fragment.mjs';

function usage() {
  return [
    '用法：npm run change:add',
    '或：node scripts/release/create-change.mjs --id <id> --package <unit:bump> --category <category> --summary <text>',
    '可重复：--package、--issue；breaking change 增加 --breaking --migration <text>',
  ].join('\n');
}

function parsePackages(items) {
  const packages = {};
  for (const item of items) {
    const match = item.trim().match(/^([a-z][a-z0-9-]*):(major|minor|patch|none)$/);
    if (!match) throw new Error(`发布单元格式非法：${item}；应为 <unit>:<major|minor|patch|none>`);
    const [, unit, bump] = match;
    if (!RELEASE_UNITS.includes(unit)) throw new Error(`未知发布单元：${unit}`);
    if (!BUMP_TYPES.includes(bump)) throw new Error(`未知 bump：${bump}`);
    packages[unit] = bump;
  }
  if (Object.keys(packages).length === 0) throw new Error('至少选择一个发布单元');
  return packages;
}

async function promptMissing(values) {
  if (values.id && values.package?.length && values.category && values.summary) return values;
  if (!process.stdin.isTTY) throw new Error(`非交互环境缺少必填参数。\n${usage()}`);
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    values.id ||= await prompt.question('片段标识（如 WUYING-1234-history-pagination）：');
    if (!values.package?.length) {
      const answer = await prompt.question('发布单元与 bump（逗号分隔，如 js-sdk:minor,cli:none）：');
      values.package = answer.split(',').map((item) => item.trim()).filter(Boolean);
    }
    values.category ||= await prompt.question(`分类（${CATEGORIES.join('/')}）：`);
    if (values.breaking === undefined) {
      values.breaking = /^(y|yes|true)$/i.test(await prompt.question('是否为 breaking change？(y/N)：'));
    }
    values.summary ||= await prompt.question('用户可见变化或无需发布的原因：');
    values.details ||= await prompt.question('补充说明（可空）：');
    if (values.breaking && !values.migration) {
      values.migration = await prompt.question('迁移说明：');
    }
    return values;
  } finally {
    prompt.close();
  }
}

export async function main(argv = process.argv.slice(2), root = process.cwd()) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        id: { type: 'string' },
        package: { type: 'string', multiple: true },
        category: { type: 'string' },
        breaking: { type: 'boolean' },
        summary: { type: 'string' },
        details: { type: 'string' },
        migration: { type: 'string' },
        issue: { type: 'string', multiple: true },
        help: { type: 'boolean', short: 'h' },
      },
      strict: true,
    }));
  } catch (error) {
    throw new Error(`${error.message}\n${usage()}`);
  }
  if (values.help) {
    console.log(usage());
    return;
  }
  await promptMissing(values);
  const id = values.id.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) {
    throw new Error('片段标识只能包含字母、数字、点、下划线和连字符');
  }
  if (!CATEGORIES.includes(values.category)) throw new Error(`未知分类：${values.category}`);
  const contents = renderFragment({
    packages: parsePackages(values.package),
    category: values.category,
    breaking: values.breaking ?? false,
    issues: values.issue ?? [],
    summary: values.summary,
    details: values.details,
    migration: values.migration,
  });
  const relative = `.changes/${id}.md`;
  const result = validateFragmentText(contents, relative);
  if (result.errors.length) throw new Error(result.errors.join('\n'));
  const target = path.join(root, relative);
  await mkdir(path.dirname(target), { recursive: true });
  try {
    await writeFile(target, contents, { encoding: 'utf8', flag: 'wx' });
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error(`${relative} 已存在，请使用新的片段标识`);
    throw error;
  }
  console.log(`Created ${relative}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
