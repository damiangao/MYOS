/**
 * Transcript to events (pure, unit-testable).
 *
 * Why extracted: the watch progress callback only sees tool rounds still in flight;
 * fast tools (grep/find/ls) often finish between commits, so the transcript is scanned too.
 * This logic used to live inside `session.ask()` (review #12), where it could not be tested alone.
 *
 * Hard constraint (review #8): take only entries added during this turn.
 * Without that boundary, a turn that calls no tools still records the previous turn's tools —
 * and the tool sequence is the input for attribution and solidification later.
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

/** Tool calls in transcript order; entries older than `sinceId` are ignored */
export function toolCallsFrom(entries: readonly TranscriptEntry[], sinceId?: string): ToolCall[] {
  const perEntry: ToolCall[][] = [];
  for (const it of entries) {
    if (sinceId && it?.id === sinceId) break;   // stop at this turn's boundary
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
  // entries arrive newest-first: reverse the entry order and keep each entry's own call order
  return perEntry.reverse().flat();
}

/** Tool names used this turn (deduped, order preserved) */
export function toolNamesOf(calls: readonly ToolCall[]): string[] {
  return [...new Set(calls.map((c) => c.name))];
}
