/**
 * 项目级 home（spec/layout.md）。
 *
 * 为什么不一锅端：全局 `~/.myos` 会让所有项目的 chat 共享同一个 conversation——
 * A 项目的上下文会污染 B 项目。按 cwd 分目录，会话天然隔离，`myos ls` 也有东西可列。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { uuidv7 } from '@earendil-works/pi-ai';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export function baseDir(): string {
  return process.env.MYOS_HOME ?? join(homedir(), '.myos');
}

/** 绝对路径 → 目录名；保持可读，便于人肉排查 */
export function slugOf(cwd: string): string {
  return resolve(cwd).replace(/^\/+/, '').replace(/[^A-Za-z0-9._-]+/g, '-');
}

export function projectHome(cwd: string): string {
  const p = join(baseDir(), 'projects', slugOf(cwd));
  mkdirSync(p, { recursive: true });
  return p;
}

/**
 * 会话身份是**一串 id**，不是递增序号。
 *
 * 为什么：序号 `#3` 只在同一个项目里唯一，一旦要跨目录/跨机器引用就撞车；
 * pi 用 UUIDv7、Claude Code 用 UUID。这里取 uuidv7 的前 8 位十六进制——
 * 够短、能按时间大致排序、也能在命令行里手打。
 */
export function newSessionId(): string {
  return uuidv7().replace(/-/g, '').slice(0, 8);
}

/** 当前会话 id：`--new` 时换一个新的。会话 = 一个 sqlite 文件，落盘可见、可备份、可删 */
export function currentSession(home: string): string | undefined {
  const f = join(home, 'harness', 'current');
  if (!existsSync(f)) return undefined;
  const id = readFileSync(f, 'utf8').trim();
  return id || undefined;
}

export function setCurrentSession(home: string, id: string): void {
  mkdirSync(join(home, 'harness'), { recursive: true });
  writeFileSync(join(home, 'harness', 'current'), id);
}

/** 已存在的会话 id（按修改时间，旧 → 新）。老的纯数字序号也算合法 id */
export function listSessions(home: string): string[] {
  const dir = join(home, 'harness');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .map((f) => /^session-(.+)\.sqlite$/.exec(f)?.[1])
    .filter((x): x is string => Boolean(x))
    .map((id) => ({ id, mtime: statSync(join(dir, `session-${id}.sqlite`)).mtimeMs }))
    .sort((a, b) => a.mtime - b.mtime)
    .map((x) => x.id);
}

/** 会话列表（带修改时间），供 `/resume` 选择用 */
export function listSessionInfo(home: string): { id: string; mtimeMs: number }[] {
  const dir = join(home, 'harness');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .map((f) => /^session-(.+)\.sqlite$/.exec(f)?.[1])
    .filter((x): x is string => Boolean(x))
    .map((id) => ({ id, mtimeMs: statSync(join(dir, `session-${id}.sqlite`)).mtimeMs }))
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/** 新建会话 id 并设为当前 */
export function bumpSession(home: string): string {
  const id = newSessionId();
  setCurrentSession(home, id);
  return id;
}

/**
 * 把用户输入解析成会话 id：完整 id、唯一前缀、或 `#` 前缀都接受。
 * 找一个不区分大小写；歧义时返回候选，让调用方报错而不是猜。
 */
export function resolveSession(home: string, query: string): { id?: string; ambiguous?: string[] } {
  const q = query.trim().replace(/^#/, '').toLowerCase();
  if (!q) return {};
  const all = listSessions(home);
  const exact = all.find((id) => id.toLowerCase() === q);
  if (exact) return { id: exact };
  const matches = all.filter((id) => id.toLowerCase().startsWith(q));
  if (matches.length === 1) return { id: matches[0] };
  if (matches.length > 1) return { ambiguous: matches };
  return {};
}

export function sessionDbPath(home: string, id: string): string {
  return join(home, 'harness', `session-${id}.sqlite`);
}

/**
 * run 落在哪个 home。`myos ls` 列出的 run 都在项目目录下，
 * 只查全局 `~/.myos` 会「列得出、打不开」（review #9）。
 */
export function locateRun(id: string, opts: { home: string; cwd: string; base?: string }): string | undefined {
  const base = opts.base ?? baseDir();
  const candidates = [opts.home, join(base), ...listProjects(base).map((p) => p.home)];
  const seen = new Set<string>();
  for (const h of candidates) {
    if (seen.has(h)) continue;
    seen.add(h);
    if (existsSync(join(h, 'events', `${id}.jsonl`))) return h;
  }
  return undefined;
}

export interface ProjectInfo {
  slug: string;
  home: string;
  runs: number;
  lastRun?: { id: string; ts: string; status: string; input: string };
}

export function listProjects(base?: string): ProjectInfo[] {
  const root = join(base ?? baseDir(), 'projects');
  if (!existsSync(root)) return [];
  const out: ProjectInfo[] = [];
  for (const slug of readdirSync(root)) {
    const home = join(root, slug);
    if (!statSync(home).isDirectory()) continue;
    const evDir = join(home, 'events');
    const files = existsSync(evDir) ? readdirSync(evDir).filter((f) => f.endsWith('.jsonl')) : [];
    let last: ProjectInfo['lastRun'];
    let latest = 0;
    for (const f of files) {
      const m = statSync(join(evDir, f)).mtimeMs;
      if (m <= latest) continue;
      latest = m;
      const lines = readFileSync(join(evDir, f), 'utf8').split('\n').filter(Boolean);
      const evs = lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
      const started = evs.find((e) => e.type === 'run.started');
      const fin = evs.find((e) => e.type === 'run.finished');
      const task = evs.find((e) => e.type === 'judgment.recorded' && e.payload?.kind === 'task_input');
      last = {
        id: f.replace(/\.jsonl$/, ''),
        ts: String(started?.ts ?? '').slice(0, 19),
        status: String(fin?.payload?.status ?? '?'),
        input: String(task?.payload?.text ?? '').slice(0, 60),
      };
    }
    out.push({ slug, home, runs: files.length, lastRun: last });
  }
  return out.sort((a, b) => String(b.lastRun?.ts ?? '').localeCompare(String(a.lastRun?.ts ?? '')));
}
