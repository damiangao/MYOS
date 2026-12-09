/**
 * 转写 → 事件（纯函数，可单测）。
 *
 * 为什么要抽出来：watch 的进度回调只能看到「进行中的工具轮」，
 * grep/find/ls 这类快工具常在两次提交之间结束，所以还要扫一次转写兜底。
 * 这段逻辑原来长在 `session.ask()` 里（review #12），出错时也没法单独测。
 *
 * 一条硬约束（review #8）：**只取本轮新增的条目**。
 * 不设边界时，第二轮一个工具都没用，也会把第一轮的工具记到第二轮——
 * 而工具序列正是以后做归因与固化的输入。
 */
export interface TranscriptEntry {
  id?: string;
  model?: readonly unknown[];
  value?: { model?: readonly unknown[] };
}

export interface ToolCall { name: string; args: string }

export function entriesModelOf(it: TranscriptEntry): readonly unknown[] {
  const msgs = it?.value?.model ?? it?.model ?? [];
  return Array.isArray(msgs) ? msgs : [];
}

/** 从转写条目里取工具调用（按出现顺序），`sinceId` 之前的条目全部忽略 */
export function toolCallsFrom(entries: readonly TranscriptEntry[], sinceId?: string): ToolCall[] {
  const perEntry: ToolCall[][] = [];
  for (const it of entries) {
    if (sinceId && it?.id === sinceId) break;   // 到本轮边界
    const one: ToolCall[] = [];
    for (const m of entriesModelOf(it)) {
      const content = (m as any)?.content;
      for (const b of Array.isArray(content) ? content : []) {
        if (b?.type === 'toolCall' && b?.name) {
          one.push({ name: String(b.name), args: JSON.stringify(b.arguments ?? {}).slice(0, 500) });
        }
      }
    }
    perEntry.push(one);
  }
  // entries 是倒序（新→旧）：反转的是条目顺序，条目内部的调用顺序保持原样
  return perEntry.reverse().flat();
}

/** 本轮用了哪些工具名（去重，保持顺序） */
export function toolNamesOf(calls: readonly ToolCall[]): string[] {
  return [...new Set(calls.map((c) => c.name))];
}
