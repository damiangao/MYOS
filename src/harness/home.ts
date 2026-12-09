/**
 * 项目级 home（spec/layout.md）。
 *
 * 为什么不一锅端：全局 `~/.myos` 会让所有项目的 chat 共享同一个 conversation——
 * A 项目的上下文会污染 B 项目。按 cwd 分目录，会话天然隔离，`myos ls` 也有东西可列。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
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

/** 当前会话序号：`--new` 时 +1。会话 = 一个 sqlite 文件，落盘可见、可备份、可删 */
export function currentSession(home: string): number {
  const f = join(home, 'harness', 'current');
  if (!existsSync(f)) return 0;
  const n = Number(readFileSync(f, 'utf8').trim());
  return Number.isFinite(n) ? n : 0;
}

export function setCurrentSession(home: string, index: number): void {
  mkdirSync(join(home, 'harness'), { recursive: true });
  writeFileSync(join(home, 'harness', 'current'), String(index));
}

/** 已存在的会话序号（有 session-<n>.sqlite 的） */
export function listSessions(home: string): number[] {
  const dir = join(home, 'harness');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .map((f) => /^session-(\d+)\.sqlite$/.exec(f)?.[1])
    .filter(Boolean)
    .map((n) => Number(n))
    .sort((a, b) => a - b);
}

export function bumpSession(home: string): number {
  mkdirSync(join(home, 'harness'), { recursive: true });
  const next = currentSession(home) + 1;
  writeFileSync(join(home, 'harness', 'current'), String(next));
  return next;
}

export function sessionDbPath(home: string, index: number | string): string {
  return join(home, 'harness', `session-${index}.sqlite`);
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
