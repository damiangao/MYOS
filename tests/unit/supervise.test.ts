// Unit assertion: supervisor rollback and scene capture (runs in a temp git repo, never the worktree)
import { test } from 'node:test';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-expect-error .mjs has no type declarations
import { rollback, head, isGit, saveScene, isDirty, quarantine } from '../../bin/supervise.mjs';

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
  assert.match(readFileSync(join(d, 'src', 'a.js'), 'utf8'), /v = 1/);   // code rolled back
  assert.match(readFileSync(join(d, 'user-note.md'), 'utf8'), /我的笔记/); // user file untouched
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

// --- review #6: a crash with uncommitted self-edits must quarantine the worktree (the common case) ---
test('未提交的改动能被隔离：新建文件也算，且可逆', () => {
  const d = repo();
  writeFileSync(join(d, 'src', 'a.js'), 'export const v = 2; // a broken edit\n');
  writeFileSync(join(d, 'src', 'new.js'), 'export const n = 1;\n');   // untracked file
  assert.equal(isDirty(d), true);

  const q = quarantine(d);
  assert.equal(q.ok, true);
  assert.equal(isDirty(d), false, '隔离后工作区应为干净');
  assert.equal(readFileSync(join(d, 'src', 'a.js'), 'utf8').includes('v = 1'), true);
  assert.equal(existsSync(join(d, 'src', 'new.js')), false, '未跟踪文件也应被 stash 走');

  // reversible: recoverable from the stash
  assert.match(git(d, 'stash', 'list'), /myos-broken-/);
  git(d, 'stash', 'pop');
  assert.equal(readFileSync(join(d, 'src', 'a.js'), 'utf8').includes('v = 2'), true);
});

test('干净工作区不会被误判为脏', () => {
  const d = repo();
  assert.equal(isDirty(d), false);
});
