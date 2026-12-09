/** 一次性运行：开 → 问 → 关。TUI 用 openSession 直接复用长驻会话。 */
import { openSession, type AskOptions } from './session.ts';
import type { Progress } from './stream.ts';
import type { MemoryProvider } from './memory.ts';
import type { Event } from '../store/events.ts';
import type { Models } from '@earendil-works/pi-ai';
import type { HarnessPolicy } from './registry.ts';

export interface HarnessRunOptions {
  home: string;
  cwd: string;
  input: string;
  model: { provider: string; modelId: string };
  models: Models;
  policy?: HarnessPolicy;
  instructions?: string;
  thinkingLevel?: 'off' | 'minimal' | 'low' | 'medium' | 'high';
  timeoutMs?: number;
  onProgress?: (p: Progress) => void;
  memory?: MemoryProvider;
  signal?: AbortSignal;
  compaction?: { reserveTokens?: number; keepRecentTokens?: number; backgroundTokens?: number; enabled?: boolean };
}

export interface HarnessRunResult {
  run_id: string;
  correlation_id: string;
  events: Event[];
  status: 'ok' | 'failed' | 'timeout' | 'aborted';
  answer: string;
  usage: unknown;
}

export async function runInHarness(o: HarnessRunOptions): Promise<HarnessRunResult> {
  const s = await openSession({
    home: o.home, cwd: o.cwd, model: o.model, models: o.models,
    // 一次性运行写自己的库：否则 recipe 节点会追加进 TUI 当前会话的对话里
    index: 'runs',
    instructions: o.instructions, policy: o.policy, compaction: o.compaction,
  });
  try {
    const r = await s.ask(o.input, { onProgress: o.onProgress, memory: o.memory, signal: o.signal });
    const correlation_id = String((r.events.find((e) => (e as any).correlation_id) as any)?.correlation_id ?? '');
    return { run_id: r.run_id, correlation_id, events: r.events, status: r.status, answer: r.answer, usage: r.usage };
  } finally {
    await s.close();
  }
}
