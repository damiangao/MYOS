#!/usr/bin/env node
/**
 * myos supervisor (spec/self-modification.md §5).
 *
 * One requirement covers all: **it must not break together with what it supervises.**
 * - Zero dependencies: only `node:` builtins, importing nothing from the repo
 * - Single file: copyable to ~/.myos/bin/ and unaffected by repo changes
 * - Four jobs only: self-check, spawn, judge health, and on a crash save the scene and roll back
 *
 * Usage: node bin/supervise.mjs [--root <repo>] [--] [myos args...]
 * Install: node bin/supervise.mjs --install copies it to ~/.myos/bin/, then run ~/.myos/bin/supervise.mjs
 */
import { spawnSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const HOME = join(homedir(), '.myos');
const STATE = join(HOME, 'state.json');
const LOG = join(HOME, 'sup.log');
const PATCH_DIR = join(HOME, 'broken');

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  try { mkdirSync(HOME, { recursive: true }); writeFileSync(LOG, line + '\n', { flag: 'a' }); } catch { /* 日志失败不影响主流程 */ }
  process.stderr.write(line + '\n');
}

function readState() {
  try { return JSON.parse(readFileSync(STATE, 'utf8')); } catch { return {}; }
}
function writeState(s) {
  try { mkdirSync(HOME, { recursive: true }); writeFileSync(STATE, JSON.stringify(s, null, 2)); } catch { /* ignore */ }
}

function git(root, args) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
}

function head(root) {
  const r = git(root, ['rev-parse', '--short', 'HEAD']);
  return r.ok ? r.out : undefined;
}

function isGit(root) {
  return git(root, ['rev-parse', '--is-inside-work-tree']).ok;
}

/** Self-check: unit tests only (0.5s); anything heavier slows every launch */
function selfCheck(root) {
  if (!existsSync(join(root, 'node_modules'))) {
    return { ok: false, detail: `依赖未安装：${join(root, 'node_modules')} 不存在（先 npm i）` };
  }
  // Note: `node --test` does not accept a directory (it would fail the whole self-check); use a glob
  const r = spawnSync(process.execPath, ['--test', 'tests/unit/*.test.ts'], { cwd: root, encoding: 'utf8', timeout: 60_000 });
  if (r.status === 0) return { ok: true };
  return { ok: false, detail: ((r.stdout ?? '') + (r.stderr ?? '')).slice(-1200) };
}

/** Whether the worktree has uncommitted changes, untracked files included */
function isDirty(root) {
  const r = git(root, ['status', '--porcelain']);
  return r.ok && r.out.length > 0;
}

/**
 * Quarantine a broken self-edit wholesale (`git stash -u`): includes new files and is reversible.
 *
 * Why not checkout lastGood: self-edits are usually uncommitted, so HEAD === lastGood and
 * "roll back to lastGood" does nothing — and that is the most common crash case.
 * `git diff` also misses new files, so even the scene is incomplete.
 */
function quarantine(root) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const msg = `myos-broken-${stamp}`;
  const r = git(root, ['stash', 'push', '-u', '-m', msg]);
  if (!r.ok) return { ok: false, detail: r.err || 'git stash 失败' };
  log(`已隔离未提交改动：git stash（${msg}）。恢复：git stash pop`);
  return { ok: true, message: msg };
}

function saveScene(root) {
  try {
    mkdirSync(PATCH_DIR, { recursive: true });
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const patch = git(root, ['diff']);
    const p = join(PATCH_DIR, `${ts}.patch`);
    writeFileSync(p, patch.out || '(工作区没有未提交改动)');
    log(`现场已保存：${p}`);
    return p;
  } catch (e) {
    log(`保存现场失败：${e.message}`);
    return undefined;
  }
}

/** Roll back only our own code, never other files of the user */
function rollback(root, commit) {
  const paths = ['src', 'profiles', 'package.json'];
  for (const p of paths) {
    if (!existsSync(join(root, p))) continue;
    const r = git(root, ['checkout', commit, '--', p]);
    log(`回滚 ${p} → ${commit}：${r.ok ? 'ok' : r.err}`);
  }
}

function install() {
  const dst = join(HOME, 'bin');
  mkdirSync(dst, { recursive: true });
  const target = join(dst, 'supervise.mjs');
  copyFileSync(new URL(import.meta.url).pathname, target);
  log(`已安装到 ${target}（零依赖单文件，不随仓库改动）`);
  process.stdout.write(`以后用：node ${target} --root ${process.cwd()}\n`);
}

async function main() {
  let args = process.argv.slice(2);
  if (args[0] === '--install') return install();

  let root = process.cwd();
  const rIdx = args.indexOf('--root');
  if (rIdx >= 0) { root = resolve(args[rIdx + 1]); args = args.filter((_, i) => i !== rIdx && i !== rIdx + 1); }
  if (args[0] === '--') args = args.slice(1);

  const state = readState();
  const cur = isGit(root) ? head(root) : undefined;
  if (cur) log(`启动于 ${cur}（上次验证通过：${state.lastGood ?? '无'}）`);

  const check = selfCheck(root);
  if (!check.ok) {
    log('自检失败，不启动。');
    process.stderr.write(check.detail + '\n');
    if (state.lastGood && cur && state.lastGood !== cur) {
      saveScene(root);
      process.stderr.write(`\n回滚命令：git -C ${root} checkout ${state.lastGood} -- src profiles package.json\n`);
    }
    return 1;
  }

  const child = spawn(process.execPath, [join(root, 'src/cli.ts'), ...args], { cwd: process.cwd(), stdio: 'inherit' });
  const startedAt = Date.now();
  const code = await new Promise((res) => child.on('close', (c, sig) => res(sig ? 130 : (c ?? 1))));

  const ranMs = Date.now() - startedAt;
  // Health: a clean exit (0/130) or 30 seconds of runtime (it started; the user closed it)
  const healthy = code === 0 || code === 130 || ranMs > 30_000;
  if (healthy) {
    if (cur) { writeState({ ...state, lastGood: cur, lastGoodAt: new Date().toISOString() }); log(`标记 ${cur} 为可用`); }
    return code;
  }

  log(`异常退出 code=${code}，运行 ${(ranMs / 1000).toFixed(1)}s`);
  const patch = saveScene(root);

  // Order: quarantine uncommitted changes first (the common case), then consider commit rollback
  if (isDirty(root)) {
    const q = quarantine(root);
    if (q.ok) {
      process.stderr.write(`已把坏掉的自改 stash 起来（${q.message}），现在回到 ${cur ?? '当前提交'} 的干净状态。\n`);
      process.stderr.write(`确认无用就丢弃：git -C ${root} stash drop；还要看：git -C ${root} stash list\n`);
      return 1;
    }
    log(`隔离失败：${q.detail}`);
  }

  if (state.lastGood && cur && state.lastGood !== cur) {
    rollback(root, state.lastGood);
    log(`已回滚到 ${state.lastGood}。现场补丁：${patch ?? '无'}`);
    process.stderr.write('要我重启吗？直接再运行一次即可。\n');
  } else if (state.lastGood && cur && state.lastGood === cur) {
    log(`当前版本 ${cur} 就是上次验证通过的版本，没有可回滚的目标；先看现场补丁与日志。`);
  } else {
    log('还没有任何 lastGood（首次启动就失败），需要人工介入。');
  }
  return 1;
}

// Exports functions when imported (for tests) and runs the main flow only when executed
export { selfCheck, saveScene, rollback, head, isGit, isDirty, quarantine };
if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) {
  process.exit(await main());
}
