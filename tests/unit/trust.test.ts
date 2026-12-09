// 单元断言：项目信任的默认拒绝、祖先继承、显式覆盖
import { test } from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveTrust, saveTrust, findProtected } from '../../src/harness/trust.ts';

function project() {
  const root = mkdtempSync(join(tmpdir(), 'trust-'));
  const home = mkdtempSync(join(tmpdir(), 'trust-home-'));
  mkdirSync(join(root, 'skills', 'alpha'), { recursive: true });
  writeFileSync(join(root, 'skills', 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: x\n---\nbody');
  return { root, home };
}

test('有项目 skills 但未授权 → 默认拒绝', () => {
  const { root, home } = project();
  const d = resolveTrust(root, { home });
  assert.equal(d.hasProtected, true);
  assert.equal(d.granted, false);
  assert.equal(d.source, 'default');
});

test('--approve 覆盖', () => {
  const { root, home } = project();
  assert.equal(resolveTrust(root, { home, approve: true }).granted, true);
});

test('保存后，子目录继承最近的祖先决定', () => {
  const { root, home } = project();
  saveTrust(root, true, home);
  const sub = join(root, 'a', 'b');
  mkdirSync(sub, { recursive: true });
  const d = resolveTrust(sub, { home });
  assert.equal(d.granted, true);
  assert.equal(d.source, 'saved');
});

test('没有项目 skills → 无需信任，不算受保护', () => {
  const empty = mkdtempSync(join(tmpdir(), 'trust-empty-'));
  const d = resolveTrust(empty, { home: mkdtempSync(join(tmpdir(), 'th-')) });
  assert.equal(d.hasProtected, false);
});

test('findProtected 能定位 skills 目录', () => {
  const { root } = project();
  assert.equal(findProtected(root).dirs.length, 1);
});
