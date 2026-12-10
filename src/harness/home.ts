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
  // 取**尾部**而不是开头：uuidv7 前 8 位是时间高位，同一毫秒内生成会撞号（实测分叉拿到了和原会话一样的 id）
  return uuidv7().replace(/-/g, '').slice(-8);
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
  return listSessionInfo(home).map((s) => s.id).reverse();
}

/** 项目级共享存储：所有新会话都在这个文件里（durable 的会话可以在其中分叉） */
export function storeDbPath(home: string): string {
  return join(home, 'harness', 'store.sqlite');
}

export interface SessionRecord {
  /** 对外 id（uuidv7 前 8 位，用户可见/可输入） */
  id: string;
  /** durable 内部的会话号 */
  convId: number;
  createdAt: number;
  /** 从哪个会话分叉来的（/fork、/clone） */
  parent?: string;
}

interface SessionIndex {
  version: 1;
  sessions: SessionRecord[];
}

function indexPath(home: string): string {
  return join(home, 'harness', 'sessions.json');
}

function readIndex(home: string): SessionIndex {
  const f = indexPath(home);
  if (!existsSync(f)) return { version: 1, sessions: [] };
  try {
    const raw = JSON.parse(readFileSync(f, 'utf8')) as SessionIndex;
    return { version: 1, sessions: Array.isArray(raw.sessions) ? raw.sessions : [] };
  } catch {
    return { version: 1, sessions: [] };
  }
}

function writeIndex(home: string, idx: SessionIndex): void {
  mkdirSync(join(home, 'harness'), { recursive: true });
  writeFileSync(indexPath(home), JSON.stringify(idx, null, 2));
}

/** 记一个会话（id 由调用方生成，convId 来自 durable） */
export function recordSession(home: string, rec: Omit<SessionRecord, 'createdAt'> & { createdAt?: number }): SessionRecord {
  const idx = readIndex(home);
  const full: SessionRecord = { createdAt: Date.now(), ...rec };
  idx.sessions = [...idx.sessions.filter((s) => s.id !== full.id), full];
  writeIndex(home, idx);
  return full;
}

export function findSession(home: string, id: string): SessionRecord | undefined {
  return readIndex(home).sessions.find((s) => s.id === id);
}

/** 老版本：一会话一个 sqlite 文件。仍然可读，用于兼容升级前的会话 */
export function legacyDbPath(home: string, id: string): string | undefined {
  const f = join(home, 'harness', `session-${id}.sqlite`);
  return existsSync(f) ? f : undefined;
}

/** 会话列表（带修改时间），供 `/resume` 选择用 */
export function listSessionInfo(home: string): { id: string; mtimeMs: number }[] {
  const out = new Map<string, number>();
  // 新模型：索引里的会话（时间取 store.sqlite 的 mtime 做兜底）
  const idx = readIndex(home);
  const store = storeDbPath(home);
  const storeMtime = existsSync(store) ? statSync(store).mtimeMs : 0;
  for (const s of idx.sessions) out.set(s.id, storeMtime || s.createdAt);
  // 老模型：session-<id>.sqlite
  const dir = join(home, 'harness');
  if (existsSync(dir)) {
    for (const f of readdirSync(dir)) {
      const m = /^session-(.+)\.sqlite$/.exec(f);
      if (!m) continue;
      const id = m[1]!;
      if (!out.has(id)) out.set(id, statSync(join(dir, f)).mtimeMs);
    }
  }
  return [...out.entries()].map(([id, mtimeMs]) => ({ id, mtimeMs })).sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/** 会话名（配置项：不进事件流）。返回新名字或 undefined */
export function setSessionName(home: string, id: string, name: string | undefined): void {
  const f = join(home, 'harness', `session-${id}.meta.json`);
  const cur = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {};
  const next = { ...cur, ...(name ? { name } : {}) };
  if (!name) delete next.name;
  writeFileSync(f, JSON.stringify(next, null, 2));
}

export function getSessionName(home: string, id: string): string | undefined {
  const f = join(home, 'harness', `session-${id}.meta.json`);
  if (!existsSync(f)) return undefined;
  try { return JSON.parse(readFileSync(f, 'utf8')).name; } catch { return undefined; }
}

export interface SessionSummary {
  id: string;
  /** 用户起的名字（/name） */
  name?: string;
  /** 这个会话的第一句话（事件流里的 task_input） */
  firstText?: string;
  /** 最后一次活动时间 */
  lastUsedAt: number;
  runs: number;
}

/**
 * 会话摘要：**从事件流算出来**，不新增任何状态文件。
 * `run.started` 里记了会话 id；首条 task_input 就是"这个会话在聊什么"。
 * 老会话（事件里没有 session 字段）退回文件 mtime，只是没有预览文本。
 */
export function sessionSummaries(home: string): SessionSummary[] {
  const dir = join(home, 'events');
  const byId = new Map<string, SessionSummary>();
  for (const s of listSessionInfo(home)) {
    byId.set(s.id, { id: s.id, name: getSessionName(home, s.id), lastUsedAt: s.mtimeMs, runs: 0 });
  }
  if (existsSync(dir)) {
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.jsonl'))) {
      const lines = readFileSync(join(dir, f), 'utf8').split('\n');
      let sessionId: string | undefined;
      let firstText: string | undefined;
      let lastTs = 0;
      for (const line of lines) {
        if (!line.trim()) continue;
        let e: any;
        try { e = JSON.parse(line); } catch { continue; }
        if (e.type === 'run.started') {
          sessionId = e.payload?.session;
          if (e.ts) lastTs = Math.max(lastTs, Date.parse(e.ts) || 0);
        } else if (e.type === 'judgment.recorded' && e.payload?.kind === 'task_input' && !firstText) {
          firstText = String(e.payload.text ?? '').slice(0, 80);
        }
      }
      if (!sessionId) continue;
      const cur = byId.get(sessionId) ?? { id: sessionId, lastUsedAt: lastTs, runs: 0 };
      cur.runs += 1;
      cur.lastUsedAt = Math.max(cur.lastUsedAt, lastTs);
      if (!cur.firstText && firstText) cur.firstText = firstText;
      byId.set(sessionId, cur);
    }
  }
  return [...byId.values()].sort((a, b) => b.lastUsedAt - a.lastUsedAt);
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
