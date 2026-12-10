/**
 * TUI 的交互习惯对齐（2026-12-09）。
 *
 * 为什么单独一个文件：功能对标只说明「能做」，手感对标决定「愿不愿意用」。
 * 这里的每一项都照 pi / Claude Code 的既有约定，不自创：
 *   - `Editor` 自带上下方向键翻历史，只要提交后 `addToHistory`
 *   - `Editor` 自带 shift+enter / ctrl+j 换行、tab 补全，只要给它 autocompleteProvider
 *   - 工具调用要**看得见**（pi 在对话流里直接渲染工具名与关键参数）
 *   - 底部要有状态行（模型 / 档位 / 目录），否则用户不知道自己在跟谁说话
 */
import { statSync } from 'node:fs';
import type { AutocompleteItem, AutocompleteProvider, SlashCommand } from '@earendil-works/pi-tui';
import { HELP } from './commands.ts';

/** 斜杠命令清单：名字 + 一句说明 + 参数提示。与 `HELP` 同源，避免两处维护。 */
export const SLASH_COMMANDS: SlashCommand[] = [
  { name: 'init', description: '读仓库并写 AGENTS.md' },
  { name: 'model', description: '换模型（不带参数列全部）', argumentHint: '[名字|provider/model]' },
  { name: 'thinking', description: '查看或设置思考档位', argumentHint: '[档位]' },
  { name: 'new', description: '开一个新会话' },
  { name: 'resume', description: '切到第 n 个会话', argumentHint: '<n>' },
  { name: 'reload', description: '重载扩展与 skills' },
  { name: 'trust', description: '记住这个目录的项目信任' },
  { name: 'note', description: '记下判断', argumentHint: '<一句话>' },
  { name: 'state', description: '看 STATE.md 的机器段' },
  { name: 'exit', description: '退出' },
];

/**
 * 只补全斜杠命令的最小 provider。
 *
 * 为什么不用 `CombinedAutocompleteProvider`：它还会补全文件路径，而 MYOS 的输入框
 * 只发一句话，混进路径建议反而干扰。等真需要文件补全再加。
 */
export class SlashAutocomplete implements AutocompleteProvider {
  triggerCharacters = ['/'];
  private readonly commands: SlashCommand[];

  constructor(commands: SlashCommand[] = SLASH_COMMANDS) {
    this.commands = commands;
  }

  async getSuggestions(lines: string[], cursorLine: number, _cursorCol: number): Promise<{ items: AutocompleteItem[]; prefix: string } | null> {
    const line = lines[cursorLine] ?? '';
    if (!line.startsWith('/')) return null;
    // 已经打了空格就是在写参数，别再弹命令列表
    if (/\s/.test(line)) return null;
    const prefix = line.slice(1).toLowerCase();
    const items = this.commands
      .filter((c) => c.name.startsWith(prefix))
      .map((c) => ({ value: c.name, label: `/${c.name}`, description: c.description }));
    return items.length ? { items, prefix } : null;
  }

  applyCompletion(lines: string[], cursorLine: number, _cursorCol: number, item: AutocompleteItem): { lines: string[]; cursorLine: number; cursorCol: number } {
    const next = [...lines];
    next[cursorLine] = `/${item.value} `;
    return { lines: next, cursorLine, cursorCol: next[cursorLine].length };
  }
}

/**
 * 底部状态行：`目录 · 模型 · 档位 · 会话 id`。
 * 会话 id 也放进来：退出时会打印 `myos --resume <id>`，让人当场对得上号。
 */
export function statusLine(parts: { dir: string; model?: string; thinking?: string; session?: string }): string {
  const bits = [
    parts.dir,
    parts.model,
    parts.thinking ? `thinking ${parts.thinking}` : undefined,
    parts.session,
  ].filter(Boolean);
  return bits.join(' · ');
}

/** 工具调用的一行摘要：名字 + 关键参数，超过宽度就截断（完整内容仍在事件里）。 */
export function toolLine(name: string, args?: string): string {
  const brief = (args ?? '')
    .replace(/\s+/g, ' ')
    .replace(/^\{|\}$/g, '')
    .slice(0, 120);
  return brief ? `⏺ ${name}  ${brief}` : `⏺ ${name}`;
}

/**
 * 状态行里的模型名：能对上档位就写 `weak(deepseek-flash)`，对不上就写 `provider/model`。
 * 只写 provider/model 会丢掉"我现在在用哪一档"这个最常问的信息。
 */
export function modelLabel(
  profile: { tiers: Record<string, { provider: string; model: string } | null> },
  model: { provider: string; modelId: string } | undefined,
): string | undefined {
  if (!model) return undefined;
  for (const tier of ['strong', 'weak', 'local'] as const) {
    const ref = profile.tiers[tier];
    if (ref && ref.provider === model.provider && ref.model === model.modelId) {
      return `${tier}(${model.modelId})`;
    }
  }
  return `${model.provider}/${model.modelId}`;
}

/** `HELP` 的第一行用作提示，保证两处文案不会分叉 */
export const HELP_HEADER = HELP.split('\n')[0];

/**
 * 文件补全需要一个 `fd` 可执行文件（pi 的 `CombinedAutocompleteProvider` 就是这么设计的：
 * 有 fdPath 才给建议，没有就返回空）。这里探测一次，找不到就只补命令。
 */
export function findFd(): string | undefined {
  for (const bin of ['fd', 'fdfind']) {
    const found = whichSync(bin);
    if (found) return found;
  }
  return undefined;
}

function whichSync(bin: string): string | undefined {
  const paths = (process.env.PATH ?? '').split(':').filter(Boolean);
  for (const dir of paths) {
    const candidate = `${dir}/${bin}`;
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch { /* 不在这个目录 */ }
  }
  return undefined;
}
