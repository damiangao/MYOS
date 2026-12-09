/**
 * 项目信任（对照 pi 的 Project Trust，见 docs/reviews/pi-parity.md §4）。
 *
 * pi 的划分值得照抄：
 * - **受保护**：设置、MCP、扩展、skills、prompts、system 文件 —— 能改变 agent 行为的可执行/配置资源
 * - **不受保护**：AGENTS.md / CLAUDE.md —— 只是文本指令，照样加载，但当作不可信输入
 *
 * MYOS 不执行项目提供的代码（没有项目级扩展/MCP），所以受保护面更小：
 * 主要是**项目级 skills**（能指挥模型、能引用本地脚本）。AGENTS.md 与 pi 一致：不拦，但标注。
 *
 * 与 pi 的一处有意差异：**默认拒绝而不是 ask**。
 * TUI/管道里弹不出可靠的选择提示，"问"会退化成"静默放行"或"静默拒绝"，两者都糟。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export type TrustSource = 'flag' | 'saved' | 'default';
export interface TrustDecision {
  granted: boolean;
  source: TrustSource;
  /** 有项目级受保护资源才会给出决定 */
  hasProtected: boolean;
  protectedPaths: string[];
  /** 命中的保存决定在哪个目录 */
  savedFor?: string;
  /** 这个决定能保存到哪个目录（有受保护资源时=父目录链上最近的含资源目录） */
  saveDir?: string;
}

export function trustFile(home = join(homedir(), '.myos')): string {
  return join(home, 'trust.json');
}

function readTrust(home?: string): Record<string, { granted: boolean }> {
  const f = trustFile(home);
  if (!existsSync(f)) return {};
  try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return {}; }
}

/**
 * 祖先链（由深到浅），**不含 homedir 及以上**。
 *
 * 为什么必须截断在 homedir：`~/.claude/skills`、`~/.agents/skills` 是**用户级**资源，
 * 不是项目资源。不截断时，任何 `~` 下的目录都会被判定为「有受保护资源」，
 * 于是默认拒绝 → 项目扩展永不加载，`/trust` 也存不到能查到的地方（实测存到 ~/.claude，查不到）。
 */
function ancestors(cwd: string): string[] {
  const home = resolve(homedir());
  const out: string[] = [];
  let dir = resolve(cwd);
  for (let i = 0; i < 12; i++) {
    if (dir === home) break;
    out.push(dir);
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return out;
}

/** 从 cwd 向上找带项目级 skills / 扩展的目录 */
export function findProtected(cwd: string): { dirs: string[]; saveDir?: string } {
  const dirs: string[] = [];
  for (const dir of ancestors(cwd)) {
    for (const rel of ['skills', '.claude/skills', '.agents/skills', '.myos/extensions']) {
      const p = join(dir, rel);
      if (!existsSync(p) || !statSync(p).isDirectory()) continue;
      const hasThing = readdirSync(p).some((e) =>
        rel === '.myos/extensions' ? /\.(ts|js|mjs)$/.test(e) : existsSync(join(p, e, 'SKILL.md')),
      );
      if (hasThing) dirs.push(p);
    }
  }
  // 决定要存到「能查到它的那个祖先」：查找时是从 cwd 往上走，
  // 所以必须是 cwd 自身或其祖先。`<proj>/.myos/extensions` 的保存点是 `<proj>`，不是 `<proj>/.myos`。
  const saveDir = dirs.length
    ? ancestors(cwd).find((a) => dirs.some((p) => p === a || p.startsWith(a + '/')))
    : undefined;
  return { dirs, saveDir };
}

export function resolveTrust(
  cwd: string,
  opts: { approve?: boolean; noApprove?: boolean; home?: string } = {},
): TrustDecision {
  const { dirs, saveDir } = findProtected(cwd);
  const hasProtected = dirs.length > 0;

  if (opts.approve) return { granted: true, source: 'flag', hasProtected, protectedPaths: dirs, saveDir };
  if (opts.noApprove) return { granted: false, source: 'flag', hasProtected, protectedPaths: dirs, saveDir };

  if (hasProtected) {
    const saved = readTrust(opts.home);
    // 最近的祖先目录优先（同样不含 homedir：用户级目录的决定不该管到项目）
    for (const dir of ancestors(cwd)) {
      const hit = saved[dir];
      if (hit) return { granted: Boolean(hit.granted), source: 'saved', hasProtected, protectedPaths: dirs, savedFor: dir, saveDir };
    }
  }
  return { granted: false, source: 'default', hasProtected, protectedPaths: dirs, saveDir };
}

export function saveTrust(dir: string, granted: boolean, home?: string): void {
  const f = trustFile(home);
  mkdirSync(dirname(f), { recursive: true });
  const all = readTrust(home);
  all[resolve(dir)] = { granted };
  writeFileSync(f, JSON.stringify(all, null, 2));
}
