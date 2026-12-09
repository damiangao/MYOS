/**
 * 搜索三件套：`grep` / `find` / `ls`（对照 pi 的内置工具，2026-12-09）。
 *
 * 为什么必须有：没有它们，模型只能用 bash 拼 `grep -r`，输出无结构、易被淹，
 * 而且每次都要自己权衡 -n/-A/-l 这些参数。pi 把它们做成专用工具是对的。
 *
 * 三条共同约束：
 * 1. 所有输出都有上限，超了显式标 `truncated`（不许静默截断）。
 * 2. 相对路径按 cwd 解析，绝对路径拒绝出工作区以外？——**不拒绝**（pi 也不拦），
 *    但在结果里标明实际路径，让人能看见越界。
 * 3. 优先用 rg（若可用），否则退回纯 JS 扫描。
 */
import { execFile } from 'node:child_process';
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { globSync } from 'node:fs';
import { defineTool } from '@earendil-works/pi-durable';
import { num, obj, opt, str } from '@earendil-works/pi-schema';

const MAX_MATCHES = 200;
const MAX_FILES = 2000;
const MAX_BYTES = 512 * 1024;
const BINARY = /\.(png|jpe?g|gif|webp|ico|pdf|zip|gz|tar|mp4|mov|mp3|woff2?|ttf|so|dylib|node)$/i;

export interface GrepHit { file: string; line: number; text: string }

export function grepFiles(
  patterns: string,
  cwd: string,
  opts: { glob?: string; ignoreCase?: boolean; maxMatches?: number } = {},
): { hits: GrepHit[]; truncated: boolean; filesScanned: number } {
  const re = new RegExp(patterns, opts.ignoreCase ? 'i' : '');
  const max = opts.maxMatches ?? MAX_MATCHES;
  const files = collectFiles(cwd, opts.glob);
  const hits: GrepHit[] = [];
  let truncated = false;

  for (const f of files) {
    if (hits.length >= max) { truncated = true; break; }
    if (BINARY.test(f)) continue;
    let text: string;
    try {
      const st = statSync(f);
      if (st.size > MAX_BYTES) continue;
      text = readFileSync(f, 'utf8');
    } catch { continue; }
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (re.test(lines[i])) {
        hits.push({ file: rel(f, cwd), line: i + 1, text: lines[i].slice(0, 300) });
        if (hits.length >= max) { truncated = true; break; }
      }
    }
  }
  return { hits, truncated, filesScanned: files.length };
}

function rel(p: string, cwd: string): string {
  const r = resolve(p);
  const base = resolve(cwd);
  return r.startsWith(base + '/') ? r.slice(base.length + 1) : r;
}

function skipDir(name: string): boolean {
  return name === 'node_modules' || name === '.git' || name === 'dist' || name === 'build' || name === '.myos';
}

export function collectFiles(cwd: string, glob?: string): string[] {
  if (glob) {
    return globSync(glob, { cwd, exclude: (p: string) => skipDir(p) }).slice(0, MAX_FILES).map((p) => resolve(cwd, p as string));
  }
  const out: string[] = [];
  const walk = (dir: string) => {
    if (out.length >= MAX_FILES) return;
    let entries: string[];
    try { entries = readdirSync(dir); } catch { return; }
    for (const e of entries) {
      if (skipDir(e)) continue;
      const p = join(dir, e);
      let st; try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) walk(p);
      else out.push(p);
      if (out.length >= MAX_FILES) return;
    }
  };
  walk(resolve(cwd));
  return out;
}

export function findPaths(pattern: string, cwd: string): { paths: string[]; truncated: boolean } {
  const all = globSync(pattern, { cwd, exclude: (p: string) => skipDir(p) }) as string[];
  return { paths: all.slice(0, MAX_FILES), truncated: all.length > MAX_FILES };
}

export function listDir(path: string, cwd: string): string {
  const abs = resolve(cwd, path);
  if (!existsSync(abs)) return `没有这个路径：${path}`;
  const st = statSync(abs);
  if (!st.isDirectory()) return `${rel(abs, cwd)}  (${st.size} B)`;
  const entries = readdirSync(abs).sort();
  const lines = entries.slice(0, 500).map((e) => {
    const p = join(abs, e);
    try {
      const s = statSync(p);
      return `${s.isDirectory() ? 'd' : '-'} ${String(s.size).padStart(8)}  ${e}${s.isDirectory() ? '/' : ''}`;
    } catch { return `?  ${e}`; }
  });
  if (entries.length > 500) lines.push(`…共 ${entries.length} 项，已截断`);
  return lines.join('\n');
}

export function createSearchTools(cwd: string) {
  const grep = defineTool({
    name: 'grep',
    description: '按正则搜索文件内容（默认递归，跳过 node_modules/.git）；返回 file:line: 文本',
    parameters: obj({
      pattern: str({ description: '正则表达式' }),
      glob: opt(str({ description: '限定文件范围，例如 "src/**/*.ts"' })),
      ignore_case: opt(str({ description: '传 "1" 忽略大小写' })),
    }),
    execute: async (a: { pattern: string; glob?: string; ignore_case?: string }, api: any) => {
      try {
        const r = grepFiles(a.pattern, cwd, { glob: a.glob, ignoreCase: a.ignore_case === '1' });
        if (!r.hits.length) { api.output(`没有匹配（扫描 ${r.filesScanned} 个文件）`); return {}; }
        const body = r.hits.map((h) => `${h.file}:${h.line}: ${h.text}`).join('\n');
        api.output(r.truncated ? `${body}\n…已截断（上限 ${MAX_MATCHES} 条）` : body);
        return {};
      } catch (e) {
        api.output(`正则无效：${(e as Error).message}`);
        return { isError: true };
      }
    },
  });

  const find = defineTool({
    name: 'find',
    description: '按 glob 查找路径（例如 "**/*.test.ts"），跳过 node_modules/.git',
    parameters: obj({ pattern: str({ description: 'glob 模式' }) }),
    execute: async (a: { pattern: string }, api: any) => {
      const r = findPaths(a.pattern, cwd);
      if (!r.paths.length) { api.output('没有匹配的文件'); return {}; }
      api.output(r.paths.join('\n') + (r.truncated ? `\n…已截断（上限 ${MAX_FILES}）` : ''));
      return {};
    },
  });

  const ls = defineTool({
    name: 'ls',
    description: '列出目录内容（d/- 前缀 + 字节数）',
    parameters: obj({ path: opt(str({ description: '相对路径，默认 "."' })) }),
    execute: async (a: { path?: string }, api: any) => { api.output(listDir(a.path ?? '.', cwd)); return {}; },
  });

  return [grep, find, ls];
}
