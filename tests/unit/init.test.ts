// 单元断言：init 幂等、isInitialized 判定
import { test } from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initProject, isInitialized } from '../../src/harness/init.ts';

test('空目录 → 未初始化；init 后 → 已初始化', () => {
  const d = mkdtempSync(join(tmpdir(), 'init-'));
  assert.equal(isInitialized(d), false);
  const r = initProject(d);
  assert.equal(r.created.length, 3);
  assert.equal(isInitialized(d), true);
});

test('init 幂等：第二次不覆盖已有内容', () => {
  const d = mkdtempSync(join(tmpdir(), 'init2-'));
  initProject(d);
  writeFileSync(join(d, 'AGENTS.md'), '# 我手写的\n别覆盖我\n');
  const r2 = initProject(d);
  assert.equal(r2.created.length, 0);
  assert.match(readFileSync(join(d, 'AGENTS.md'), 'utf8'), /别覆盖我/);
});

test('STATE.md 自带机器段标记与 300 行提示', () => {
  const d = mkdtempSync(join(tmpdir(), 'init3-'));
  initProject(d);
  const s = readFileSync(join(d, 'STATE.md'), 'utf8');
  assert.match(s, /myos:auto:start/);
  assert.match(s, /300 行/);
});
