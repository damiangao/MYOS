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

export interface ToolResult {
  name: string;
  text: string;
  isError: boolean;
}

/**
 * Tool results from the transcript, newest-first input handled like toolCallsFrom.
 * A result entry's `model` is `[ToolResultMessage]`; diagnostics are appended to its text.
 */
export function toolResultsFrom(entries: readonly TranscriptEntry[], sinceId?: string): ToolResult[] {
  const perEntry: ToolResult[][] = [];
  for (const it of entries) {
    if (sinceId && it?.id === sinceId) break;
    const one: ToolResult[] = [];
    for (const m of entriesModelOf(it)) {
      if ((m as any)?.role !== 'toolResult') continue;
      const text = textOfBlocks((m as any).content);
      if (!text) continue;
      one.push({ name: String((m as any).toolName ?? 'tool'), text, isError: Boolean((m as any).isError) });
    }
    perEntry.push(one);
  }
  return perEntry.flat();
}

function textOfBlocks(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((b: any) => b?.type === 'text').map((b: any) => b.text ?? '').join('');
}

export type ToolEvent =
  | { kind: 'call'; callId?: string; name: string; args: string }
  | { kind: 'result'; callId?: string; name: string; text: string; isError: boolean; blocks: string[] };

/**
 * Tool calls and results in transcript order, paired by call id.
 *
 * Why one pass: emitting calls and results separately lost the interleaving (two `read` results
 * were recorded before their calls) and dropped results whose text was empty (images).
 * Input must be oldest-first (as `entriesSince` returns); the walk stops at this turn's boundary.
 */
export function toolEventsFrom(entries: readonly TranscriptEntry[], sinceId?: string): ToolEvent[] {
  const perEntry: ToolEvent[][] = [];
  for (const it of entries) {
    if (sinceId && it?.id === sinceId) break;
    const one: ToolEvent[] = [];
    for (const m of entriesModelOf(it)) {
      const msg: any = m;
      if (msg?.role === 'toolResult') {
        const blocks = (Array.isArray(msg.content) ? msg.content : [])
          .map((b: any) => String(b?.type ?? 'unknown'));
        one.push({
          kind: 'result',
          callId: msg.toolCallId ? String(msg.toolCallId) : undefined,
          name: String(msg.toolName ?? 'tool'),
          text: textOfBlocks(msg.content),
          isError: Boolean(msg.isError),
          blocks,
        });
        continue;
      }
      for (const b of Array.isArray(msg?.content) ? msg.content : []) {
        if (b?.type === 'toolCall' && b?.name) {
          one.push({
            kind: 'call',
            callId: b.id ? String(b.id) : undefined,
            name: String(b.name),
            args: JSON.stringify(b.arguments ?? {}).slice(0, 500),
          });
        }
      }
    }
    perEntry.push(one);
  }
  return perEntry.flat();
}

/** Bytes, not characters: a 1000-character Chinese result is 3000 bytes and must not be inlined */
export function toolResultBytes(text: string): number {
  return Buffer.byteLength(text);
}
