/**
 * TUI interaction habits, aligned with existing harnesses (2026-12-09).
 *
 * Why its own file: feature parity proves "it can"; habit parity decides "will anyone use it".
 * Every item follows pi's and Claude Code's conventions; nothing invented:
 * - `Editor` already browses history with the arrow keys once submissions call `addToHistory`
 * - `Editor` already does shift+enter / ctrl+j newlines and tab completion once given an autocompleteProvider
 * - Tool calls must be **visible** (pi renders the tool name and key arguments inline)
 * - A footer must show model, thinking level and directory, or the user cannot tell who they are talking to
 */
import { statSync } from 'node:fs';
import type { AutocompleteItem, AutocompleteProvider, SlashCommand } from '@earendil-works/pi-tui';
import { HELP } from './commands.ts';

/** Slash command list: name, one-line description, argument hint. Shares its source with `HELP` to avoid double maintenance. */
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
 * A minimal provider that only completes slash commands.
 *
 * Why not `CombinedAutocompleteProvider`: it also completes file paths, while MYOS's input
 * sends a single sentence, so path suggestions only add noise. The combined provider is used now that file completion exists.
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
    // Once a space is typed the user is writing arguments: stop offering the command list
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
 * Footer: `directory | model | thinking level | session id`.
 * The session id is included so it matches the `myos --resume <id>` printed on exit.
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

/** One-line tool summary: name plus key arguments, truncated past the width (the full content stays in events). */
export function toolLine(name: string, args?: string): string {
  const brief = (args ?? '')
    .replace(/\s+/g, ' ')
    .replace(/^\{|\}$/g, '')
    .slice(0, 120);
  return brief ? `⏺ ${name}  ${brief}` : `⏺ ${name}`;
}

/**
 * Model name in the footer: `weak(deepseek-flash)` when it matches a tier, otherwise `provider/model`.
 * Showing only provider/model drops the most asked question: which tier am I on.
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

/** `HELP`'s first line is used as the hint so the two texts cannot drift */
export const HELP_HEADER = HELP.split('\n')[0];

/**
 * File completion needs an `fd` binary (by design in pi's `CombinedAutocompleteProvider`:
 * suggestions only with an fdPath, otherwise it returns nothing). Probed once; without it only commands complete.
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

/**
 * One collapsed line for a tool result, Claude Code style: a `|_` marker plus the first useful line.
 * Full output stays in the event stream (or its blob); the UI never prints it all.
 */
export function toolResultLine(name: string, text: string, isError: boolean, expanded = false): string {
  if (expanded) {
    // Expanded: every line, marked so a long dump is still recognisably one result
    return text.split('\n').map((l) => `   ${l}`).join('\n');
  }
  const first = text.split('\n').map((l) => l.trim()).find(Boolean) ?? '(无文本输出)';
  const body = first.length > 120 ? `${first.slice(0, 120)}…` : first;
  const lines = text.split('\n').filter((l) => l.trim()).length;
  const more = lines > 1 ? `  (+${lines - 1} 行)` : '';
  return `${isError ? 'x' : '|_'} ${body}${more}`;
}
