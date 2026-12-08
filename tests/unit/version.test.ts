// 单元断言（agent 所有）：版本号只有一处来源，CLI 与 package.json 不得分叉
// proves: CLI 的 --version 与 package.json 同源；不证明任何对外能力
import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { main } from '../../src/cli.ts';

test('version 与 package.json 一致', async () => {
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  const chunks: string[] = [];
  const orig = process.stdout.write.bind(process.stdout);
  // @ts-expect-error 测试替身
  process.stdout.write = (c: string) => (chunks.push(String(c)), true);
  let code: number;
  try {
    code = await main(['node', 'myos', '--version']);
  } finally {
    process.stdout.write = orig;
  }
  assert.equal(code, 0);
  assert.equal(chunks.join('').trim(), pkg.version);
});
