/**
 * Progress visibility: turn durable's conversation watch into progress events a CLI can use.
 *
 * Why: one chat turn can take 30s or more; without progress the terminal looks frozen.
 * Source: `pi.live.generation.message` (throttled in-flight reply) and `pi.live.tools` (tool rounds).
 */
import type { Context } from '@earendil-works/chord/context';

export type Progress =
  | { kind: 'text'; text: string }
  | { kind: 'tool'; name: string; args?: string; callId?: string }
  | { kind: 'toolResult'; name: string; text: string; isError: boolean; callId?: string }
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
 * Attach to a conversation and push new text/tool progress to onProgress.
 * Returns stop().
 */
/** New tool calls from pi.live (pure, unit-testable) */
export function newTools(live: any, seen: Set<string>): { name: string; id: string }[] {
  const out: { name: string; id: string }[] = [];
  for (const t of (live?.tools ?? [])) {
    const id = String(t?.callId ?? t?.id ?? t?.call?.id ?? '');
    const name = String(t?.name ?? t?.call?.name ?? 'tool');
    const key = id || `${name}:${out.length}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name, id: key });
  }
  return out;
}

/** New compaction tasks from pi.live (pure, unit-testable) */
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
  const seenCompactions = new Set<string>();
  const seenTools = new Set<string>();

  watch.start(async (call: any) => {
    if (call?.kind !== 'value') return;
    const live = call.value?.docs?.['pi.live'];
    if (!live) return;

    // In-flight reply: emit only the newly appended suffix
    const partial = textOf(live.generation?.message);
    if (partial && partial.length > printed.length) {
      onProgress({ kind: 'text', text: partial.slice(printed.length) });
      printed = partial;
    }
    if (live.generation && lastToolCount === 0) {
      // A new generation started: reset the printed offset
      if (printed && !partial.startsWith(printed)) { printed = ''; }
    }

    // Compaction: report each new task in pi.live.compactions once
    for (const p of newCompactions(live, seenCompactions)) onProgress(p);

    // Tool rounds: report only new calls
    for (const t of newTools(live, seenTools)) onProgress({ kind: 'tool', name: t.name });
  });

  return async () => { try { await watch.stop(); } catch { /* 已停 */ } };
}
