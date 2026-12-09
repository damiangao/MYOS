/** 一次性运行：开 → 问 → 关。TUI 用 openSession 直接复用长驻会话。 */
import { randomUUID } from 'node:crypto';
import { openSession, type AskOptions } from './session.ts';
import type { Progress } from './stream.ts';
import type { MemoryProvider } from './memory.ts';
import type { Event } from '../store/events.ts';
import type { Models, ModelThinkingLevel } from '@earendil-works/pi-ai';
import type { HarnessPolicy } from './registry.ts';

export interface HarnessRunOptions {
  home: string;
  cwd: string;
  input: string;
  model: { provider: string; modelId: string };
  models: Models;
  policy?: HarnessPolicy;
  instructions?: string;
  thinkingLevel?: ModelThinkingLevel;
  timeoutMs?: number;
  onProgress?: (p: Progress) => void;
  memory?: MemoryProvider;
  signal?: AbortSignal;
  compaction?: { reserveTokens?: number; keepRecentTokens?: number; backgroundTokens?: number; enabled?: boolean };
  /** 项目信任覆盖（等同 --approve） */
  approve?: boolean;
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
    // 每次一次性运行一个独立的库：
    // - 共用 TUI 当前会话 → recipe 输出混进聊天历史（review #7）
    // - 共用一个 'runs' 库 → 所有 `myos chat` / recipe 节点串成一条无限增长的对话，
    //   上一次运行的内容会泄漏进下一次（实测第二次 chat 记得第一次的数字）
    // 与 `pi -p` 一致：一次性运行就是一个新会话。转写保留在盘上，供以后做轨迹。
    index: `run-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`,
    instructions: o.instructions, policy: o.policy, compaction: o.compaction, approve: o.approve,
    thinkingLevel: o.thinkingLevel,
  });
  try {
    const r = await s.ask(o.input, { onProgress: o.onProgress, memory: o.memory, signal: o.signal });
    const correlation_id = String((r.events.find((e) => (e as any).correlation_id) as any)?.correlation_id ?? '');
    return { run_id: r.run_id, correlation_id, events: r.events, status: r.status, answer: r.answer, usage: r.usage };
  } finally {
    await s.close();
  }
}
