/**
 * Workspace 约定：**不自造格式**，读业界已收敛的文件（2026-12 核实）。
 *
 *   AGENTS.md   22,854 个热门仓库里 26.3%，最热那批 59.6%；CLAUDE.md 通常指向它
 *   SKILL.md    2025-10 起所有主流 agent 通用（标准共享，实现各异）
 *   .mcp.json   工作区根，顶层 mcpServers（VS Code / Copilot 同款）
 *
 * MYOS 只读写这些，不另立门户；`.myos/` 只放运行时数据（events / sessions）。
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export interface ContextFile { path: string; text: string; bytes: number }

const MAX_BYTES = 32 * 1024; // 超过就不塞进系统提示，只留路径提示

/** 从 cwd 向上找 AGENTS.md，找不到退 CLAUDE.md。返回找到的第一个。 */
export function findContextFile(cwd: string): string | undefined {
  let dir = resolve(cwd);
  for (let i = 0; i < 8; i++) {
    for (const name of ['AGENTS.md', 'CLAUDE.md']) {
      const p = join(dir, name);
      if (existsSync(p) && statSync(p).isFile()) return p;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

export function loadContext(cwd: string): ContextFile | undefined {
  const path = findContextFile(cwd);
  if (!path) return undefined;
  const raw = readFileSync(path, 'utf8');
  const bytes = Buffer.byteLength(raw);
  if (bytes > MAX_BYTES) {
    return { path, text: `（项目约定文件过大，已省略 ${bytes} 字节；需要时用 read 工具查看 ${path}）`, bytes };
  }
  return { path, text: raw, bytes };
}

/** 渲染成系统提示的一节；保留路径头，便于模型引用 */
export function renderContext(cf: ContextFile | undefined): string {
  if (!cf) return '';
  return `以下内容来自项目约定文件 ${cf.path}，视为对本仓库的长期指令：\n\n${cf.text.trim()}`;
}
