#!/usr/bin/env node
/**
 * myos 监督者（spec/self-modification.md §5）。
 *
 * 全部要求只有一条：**它不能和它监督的东西一起坏掉。**
 *   - 零依赖：只用 node: 内置模块，不 import 仓库里任何代码
 *   - 单文件：可以整体拷到 ~/.myos/bin/，不随仓库改动而变
 *   - 只做四件事：自检 → 启动 → 判断是否健康 → 崩了就保存现场并回滚
 *
 * 用法：node bin/supervise.mjs [--root <repo>] [--] [myos 参数...]
 * 安装：node bin/supervise.mjs --install   → 拷到 ~/.myos/bin/，之后用 ~/.myos/bin/supervise.mjs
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

/** 自检：只跑单元测试（0.5s），太重的会拖慢每次启动 */
function selfCheck(root) {
  if (!existsSync(join(root, 'node_modules'))) {
    return { ok: false, detail: `依赖未安装：${join(root, 'node_modules')} 不存在（先 npm i）` };
  }
  // 注意：node --test 不接受目录参数（会让整个自检误判为失败），必须用 glob
  const r = spawnSync(process.execPath, ['--test', 'tests/unit/*.test.ts'], { cwd: root, encoding: 'utf8', timeout: 60_000 });
  if (r.status === 0) return { ok: true };
  return { ok: false, detail: ((r.stdout ?? '') + (r.stderr ?? '')).slice(-1200) };
}

/** 工作区有没有未提交改动（含未跟踪文件） */
function isDirty(root) {
  const r = git(root, ['status', '--porcelain']);
  return r.ok && r.out.length > 0;
}

/**
 * 把坏掉的自改**整体隔离**（`git stash -u`）：包含新建文件，且可逆。
 *
 * 为什么不是 checkout lastGood：agent 自改的代码通常还没提交，那时 HEAD === lastGood，
 * 「回滚到 lastGood」等于什么都不做——而这是最常见的崩溃场景。
 * `git diff` 保存现场也漏掉新建文件，所以连现场都留不全。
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

/** 只回滚我们自己的代码，不碰用户的其它文件 */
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
  // 健康判定：正常退出（0/130）或跑够 30 秒（说明起来了、只是被用户关掉）
  const healthy = code === 0 || code === 130 || ranMs > 30_000;
  if (healthy) {
    if (cur) { writeState({ ...state, lastGood: cur, lastGoodAt: new Date().toISOString() }); log(`标记 ${cur} 为可用`); }
    return code;
  }

  log(`异常退出 code=${code}，运行 ${(ranMs / 1000).toFixed(1)}s`);
  const patch = saveScene(root);

  // 顺序：先隔离未提交的改动（最常见），再谈按 commit 回滚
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

// 被 import 时只导出函数（便于单测），被直接执行时才跑主流程
export { selfCheck, saveScene, rollback, head, isGit, isDirty, quarantine };
if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) {
  process.exit(await main());
}
