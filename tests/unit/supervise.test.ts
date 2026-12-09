// 单元断言：监督者的回滚与现场保存（在临时 git 仓库里跑，不碰工作区）
import { test } from 'node:test';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-expect-error .mjs 无类型声明
import { rollback, head, isGit, saveScene } from '../../bin/supervise.mjs';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

function repo() {
  const d = mkdtempSync(join(tmpdir(), 'sup-'));
  git(d, 'init', '-q');
  git(d, 'config', 'user.email', 't@t');
  git(d, 'config', 'user.name', 't');
  mkdirSync(join(d, 'src'), { recursive: true });
  writeFileSync(join(d, 'src', 'a.js'), 'export const v = 1;\n');
  git(d, 'add', '-A');
  git(d, 'commit', '-qm', 'v1');
  return d;
}

test('回滚只恢复我们自己的路径', () => {
  const d = repo();
  const v1 = head(d)!;
  writeFileSync(join(d, 'src', 'a.js'), 'broken(\n');
  writeFileSync(join(d, 'user-note.md'), '我的笔记\n');
  git(d, 'add', '-A');
  git(d, 'commit', '-qm', 'v2');

  rollback(d, v1);
  assert.match(readFileSync(join(d, 'src', 'a.js'), 'utf8'), /v = 1/);   // 代码回滚
  assert.match(readFileSync(join(d, 'user-note.md'), 'utf8'), /我的笔记/); // 用户文件不动
});

test('现场保存成 patch，不丢改动', () => {
  const d = repo();
  writeFileSync(join(d, 'src', 'a.js'), 'export const v = 2;\n');
  const p = saveScene(d)!;
  assert.ok(p);
  const dir = join(p, '..');
  const files = readdirSync(dir);
  assert.ok(files.some((f) => f.endsWith('.patch')));
});

test('isGit 能识别仓库', () => {
  assert.equal(isGit(repo()), true);
  assert.equal(isGit(mkdtempSync(join(tmpdir(), 'nogit-'))), false);
});
