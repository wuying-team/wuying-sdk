#!/usr/bin/env node

import { parseArgs } from 'node:util';
import process from 'node:process';
import { validateRepository } from './change-fragment.mjs';

function usage() {
  return '用法：node scripts/release/validate-changes.mjs [--base <git-ref>] [--head <git-ref>] [--root <path>] [--offline-evidence]';
}

export async function main(argv = process.argv.slice(2)) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        base: { type: 'string' },
        head: { type: 'string', default: 'HEAD' },
        root: { type: 'string', default: process.cwd() },
        'offline-evidence': { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
      strict: true,
    }));
  } catch (error) {
    throw new Error(`${error.message}\n${usage()}`);
  }
  if (values.help) {
    console.log(usage());
    return true;
  }
  const result = await validateRepository({
    ...values,
    verifyEvidence: values['offline-evidence'] ? async () => {} : undefined,
  });
  if (!result.ok) {
    console.error(result.errors.map((error) => `- ${error}`).join('\n'));
    return false;
  }
  const diffMessage = values.base ? `；已检查 ${values.base}...${values.head} 的 MR 变更` : '';
  console.log(`Change fragments passed: ${result.fragmentCount} active fragment(s)${diffMessage}.`);
  return true;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().then((ok) => {
    if (!ok) process.exitCode = 1;
  }).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
