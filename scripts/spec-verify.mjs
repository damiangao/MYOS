#!/usr/bin/env node
/**
 * L00 验收 #1/#2：从外部观察测试套件。
 * 写成外部脚本而不是测试，是为了避免「测试在套件内断言套件」的自我递归（见 loops/0000-scaffold/design.md）。
 */
import { spawnSync } from 'node:child_process';

const BUDGET_MS = 5 * 60 * 1000;
const t0 = performance.now();
const r = spawnSync('npm', ['test'], { encoding: 'utf8' });
const ms = performance.now() - t0;
const out = (r.stdout ?? '') + (r.stderr ?? '');

// assert: npm test 退出 0 且输出 pass >= 1
// assert: 全量测试在 5 分钟内完成
// assert: 通过软链调用（npm link / bin）也能正常执行
// 用临时软链模拟 `npm link` 的结果：argv[1] 是软链、import.meta.url 是真路径
import { mkdtempSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

let linkOk = false;
let linkOut = '';
try {
  const dir = mkdtempSync(join(tmpdir(), 'myos-link-'));
  const link = join(dir, 'myos');
  symlinkSync(resolve('src/cli.ts'), link);
  linkOut = execFileSync(process.execPath, [link, '--version'], { encoding: 'utf8' }).trim();
  linkOk = /^\d+\.\d+\.\d+$/.test(linkOut);
} catch (e) {
  linkOut = String(e.message).slice(0, 120);
}

const checks = [
  ['#1 npm test 退出 0', r.status === 0],
  ['#1 pass ≥ 1', (out.match(/(?:^# pass |ℹ pass )(\d+)/m)?.[1] ?? '0') !== '0'],
  [`#2 全量在 5 分钟内（实际 ${(ms / 1000).toFixed(1)}s）`, ms < BUDGET_MS],
  ['#3 软链调用可执行（npm link / bin）', linkOk],
];

let ok = true;
for (const [name, pass] of checks) {
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}`);
  if (!pass) ok = false;
}
if (!ok) console.log('\n--- npm test 输出 ---\n' + out.slice(-2000));
process.exit(ok ? 0 : 1);
