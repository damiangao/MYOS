/**
 * 底部状态行 —— 照 pi 的 footer 做，不自己发明。
 *
 * pi 的布局（`modes/interactive/components/footer.js`）是两行：
 *   1. `~/路径 (分支)`
 *   2. `↑12k ↓2k R5k W0 CH41.0% $0.0288 12%/272K (auto)`   右对齐 `(provider) model • high`
 *
 * 这里：字段顺序、缩写（↑↓R W CH）、`(auto)` 标记、超宽截断与右对齐，全部照抄；
 * 宽度计算用 pi-tui 的 `visibleWidth` / `truncateToWidth`（自带 ANSI 处理），不自己算。
 */
import { truncateToWidth, visibleWidth } from '@earendil-works/pi-tui';
import type { Component } from '@earendil-works/pi-tui';

export interface FooterUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  contextTokens: number;
  contextWindow: number;
  autoCompact: boolean;
}

export interface FooterModel {
  /** `(deepseek) deepseek-flash • max` */
  right: string;
}

/** pi 的 `formatTokens`：1000 → 1.0k，1000000 → 1M */
export function formatTokens(count: number): string {
  if (count < 1000) return String(count);
  if (count < 10000) return `${(count / 1000).toFixed(1)}k`;
  if (count < 1000000) return `${Math.round(count / 1000)}k`;
  if (count < 10000000) return `${(count / 1000000).toFixed(1)}M`;
  return `${Math.round(count / 1000000)}M`;
}

/** 累计用量那一段（不含宽度处理）：`↑12k ↓400 R8k CH40.0% $0.0288 12%/272K (auto)` */
export function usageParts(u: FooterUsage): string[] {
  const parts: string[] = [];
  if (u.input) parts.push(`↑${formatTokens(u.input)}`);
  if (u.output) parts.push(`↓${formatTokens(u.output)}`);
  if (u.cacheRead) parts.push(`R${formatTokens(u.cacheRead)}`);
  if (u.cacheWrite) parts.push(`W${formatTokens(u.cacheWrite)}`);
  const cacheTotal = u.cacheRead + u.cacheWrite;
  if (cacheTotal > 0) parts.push(`CH${((u.cacheRead / cacheTotal) * 100).toFixed(1)}%`);
  if (u.cost) parts.push(`$${u.cost.toFixed(4)}`);
  const auto = u.autoCompact ? ' (auto)' : '';
  // pi 这里用 formatTokens 的小写 k；保持一致，别自己拼 K
  const window = u.contextWindow ? formatTokens(u.contextWindow) : '?';
  const pct = u.contextWindow ? `${Math.round((u.contextTokens / u.contextWindow) * 100)}%` : '?';
  parts.push(`${pct}/${window}${auto}`);
  return parts;
}

/**
 * 两行布局：上行 `pwd (branch)`，下行 `左侧统计 + 右对齐模型`。
 * 宽度不够时先截左侧，再截右侧（pi 的顺序）。
 */
export function renderFooter(opts: {
  pwd: string;
  usage: FooterUsage;
  model: string;
  width: number;
  dim: (s: string) => string;
}): string[] {
  const { width, dim } = opts;
  const pwdLine = truncateToWidth(dim(opts.pwd), width, dim('...'));
  const left = usageParts(opts.usage).join(' ');
  const right = opts.model;
  const minGap = 2;

  let line: string;
  if (visibleWidth(left) + minGap + visibleWidth(right) <= width) {
    const pad = ' '.repeat(width - visibleWidth(left) - visibleWidth(right));
    line = dim(left) + pad + dim(right);
  } else {
    const room = width - visibleWidth(left) - minGap;
    line = room > 0
      ? dim(left) + ' '.repeat(Math.max(0, width - visibleWidth(left) - visibleWidth(truncateToWidth(right, room, '')))) + dim(truncateToWidth(right, room, ''))
      : dim(truncateToWidth(left, width, '...'));
  }
  return [pwdLine, line];
}

/**
 *  Footer 组件：pi 的 footer 也是 `Component`（`render(width)`），不是一段静态文本——
 *  宽度由布局在渲染时给定，所以右对齐与截断才准。
 */
export class Footer implements Component {
  private pwd = '';
  private model = '';
  private usage: FooterUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, contextWindow: 0, autoCompact: true };
  private readonly dim: (s: string) => string;

  constructor(dim: (s: string) => string) {
    this.dim = dim;
  }

  set(data: { pwd: string; model: string; usage: FooterUsage }): void {
    this.pwd = data.pwd;
    this.model = data.model;
    this.usage = data.usage;
  }

  /**
   * `invalidate()` 是 `Component` 的必需方法：终端一发窗口尺寸响应，TuiMainScreen 就会对所有
   * 根组件调用它。少实现一个，终端一 resize 就 TypeError: root.invalidate is not a function。
   */
  invalidate(): void {
    /* 没有缓存，无需失效 */
  }

  render(width: number): string[] {
    if (!this.pwd && !this.model) return [];
    return renderFooter({ pwd: this.pwd, usage: this.usage, model: this.model, width, dim: this.dim });
  }
}
