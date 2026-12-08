#!/usr/bin/env node
/**
 * MYOS CLI 入口。
 * 约束（spec/context.md §1）：启动不得发起任何网络请求——`--version` 必须在 200ms 内返回。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));

function version(): string {
  const pkg = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8')) as { version: string };
  return pkg.version;
}

export function main(argv: string[]): number {
  const cmd = argv[2];
  if (cmd === '--version' || cmd === '-v') {
    process.stdout.write(version() + '\n');
    return 0;
  }
  process.stderr.write('用法: myos --version\n');
  return 2;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exit(main(process.argv));
}
