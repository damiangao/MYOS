/**
 * AgentDriver：MYOS 与「某个 agent 实现」之间的唯一边界。
 *
 * 换 agent（pi → claude → 自研 loop → pi SDK）= 新增一个 driver 文件，
 * host / store / runtime / eval 一行不改。
 *
 * 设计要点：driver 返回的是**已映射成 MYOS 事件**的结果，不是原始记录。
 * 否则每个 driver 的原始格式都会泄漏到 host 里，边界就形同虚设。
 */
import type { EventType } from '../store/events.ts';

export interface MappedEvent {
  type: EventType;
  node_id?: string;
  payload: Record<string, unknown>;
}

export interface TokenUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
  totalTokens: number;
  /** 供应商/驱动自己报的钱；MYOS 只作对账，不采用 */
  costReported?: number;
}

export interface DriverRunOptions {
  cwd: string;
  message: string;
  sessionId: string;
  sessionDir: string;
  tools?: string;
  model?: string;
  extraArgs?: string[];
  timeoutMs?: number;
}

export interface DriverResult {
  exitCode: number | null;
  stderr: string;
  events: MappedEvent[];
  usage: TokenUsage[];
}

export interface AgentDriver {
  readonly name: string;
  run(opts: DriverRunOptions): Promise<DriverResult>;
}
