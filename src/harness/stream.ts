/**
 * 进度可见：把 durable 的 conversation watch 转成 CLI 能用的进度事件。
 *
 * 为什么需要：一次 chat 可能跑 30 秒以上，没有进度时终端看起来是卡死的。
 * 数据来源：`pi.live.generation.message`（节流的在途回复）+ `pi.live.tools`（工具轮次）。
 */
import type { Context } from '@earendil-works/chord/context';

export type Progress =
  | { kind: 'text'; text: string }
  | { kind: 'tool'; name: string }
  | { kind: 'generation'; attempt: number }
  | { kind: 'retry'; error: string }
  | { kind: 'compacted'; trigger: string; blocking: boolean; attempt: number };

function textOf(message: any): string {
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((b: any) => b?.type === 'text').map((b: any) => b.text ?? '').join('');
}

/**
 * 挂到 conversation 上，把新产生的文本/工具进展推给 onProgress。
 * 返回 stop()。
 */
/** 从 pi.live 里挑出新增的压缩任务（纯函数，便于单测） */
export function newCompactions(live: any, seen: Set<string>): Progress[] {
  const out: Progress[] = [];
  for (const c of (live?.compactions ?? [])) {
    const key = String(c.taskId);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ kind: 'compacted', trigger: String(c.trigger), blocking: Boolean(c.blocking), attempt: Number(c.attempt ?? 1) });
  }
  return out;
}

export async function watchProgress(
  conversation: any,
  context: Context,
  onProgress: (p: Progress) => void,
): Promise<() => Promise<void>> {
  const watch = await conversation.watch(context);
  let printed = '';
  let lastToolCount = 0;
  const seenCompactions = new Set<string>();

  watch.start(async (call: any) => {
    if (call?.kind !== 'value') return;
    const live = call.value?.docs?.['pi.live'];
    if (!live) return;

    // 在途回复：只输出新增部分
    const partial = textOf(live.generation?.message);
    if (partial && partial.length > printed.length) {
      onProgress({ kind: 'text', text: partial.slice(printed.length) });
      printed = partial;
    }
    if (live.generation && lastToolCount === 0) {
      // 新一轮生成开始，重置已打印位置
      if (printed && !partial.startsWith(printed)) { printed = ''; }
    }

    // 压缩：pi.live.compactions 里出现新任务就报一次
    for (const p of newCompactions(live, seenCompactions)) onProgress(p);

    // 工具轮次：只报新增的调用
    const tools = Array.isArray(live.tools) ? live.tools : [];
    if (tools.length > lastToolCount) {
      for (const t of tools.slice(lastToolCount)) {
        onProgress({ kind: 'tool', name: String(t?.name ?? t?.call?.name ?? 'tool') });
      }
      lastToolCount = tools.length;
    }
  });

  return async () => { try { await watch.stop(); } catch { /* 已停 */ } };
}
