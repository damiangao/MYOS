/**
 * pi JSON 事件流 → MYOS 事件（spec/adapter-pi.md §3）。
 * 纯函数：吃一串 JSONL 记录，产出不带 seq 的 MYOS 事件。
 *
 * 两条硬规则：
 *  - 只有 `agent_settled` 是 run 结束；`agent_end` 之后 pi 还可能重试/压缩/跟进。
 *  - tokens 是事实，钱是计算。这里只取 tokens，金额交给 profile 定价。
 */
import type { EventType } from '../store/events.ts';

export interface PiUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
  totalTokens: number;
  costReported?: number;
}

export interface MappedEvent {
  type: EventType;
  node_id?: string;
  payload: Record<string, unknown>;
}

interface PiRec { type: string; [k: string]: any }

function usageOf(m: any): PiUsage | undefined {
  const u = m?.usage;
  if (!u) return undefined;
  return {
    input: u.input ?? 0,
    output: u.output ?? 0,
    cacheRead: u.cacheRead ?? 0,
    cacheWrite: u.cacheWrite ?? 0,
    reasoning: u.reasoning ?? 0,
    totalTokens: u.totalTokens ?? 0,
    costReported: u.cost?.total,
  };
}

export function mapPiStream(records: PiRec[]): { events: MappedEvent[]; usage: PiUsage[] } {
  const events: MappedEvent[] = [];
  const usages: PiUsage[] = [];
  let turn = 0;
  let settled = false;
  let seenUser = false;

  for (const r of records) {
    switch (r.type) {
      case 'session':
        events.push({ type: 'run.started', payload: { pi_session: r.id, cwd: r.cwd, pi_version: r.version } });
        break;

      case 'turn_start':
        turn += 1;
        break;

      case 'message_start': {
        const m = r.message ?? {};
        if (m.role === 'user') {
          // 第一条用户消息是任务输入；之后的都是中途插话（与 turn 编号无关）
          const kind = seenUser ? 'injection' : 'task_input';
          seenUser = true;
          events.push({
            type: 'judgment.recorded',
            payload: { kind, after_turn: Math.max(turn - 1, 0), text: String(m.content ?? '') },
          });
        } else if (m.role === 'assistant') {
          events.push({ type: 'node.started', node_id: `turn-${turn}`, payload: { turn } });
        }
        break;
      }

      case 'message_end': {
        const m = r.message ?? {};
        if (m.role === 'assistant') {
          const u = usageOf(m);
          if (u) usages.push(u);
          events.push({
            type: 'node.succeeded',
            node_id: `turn-${turn}`,
            payload: {
              output: m.content,
              stop_reason: m.stopReason,
              model: m.model,
              provider: m.provider,
              response_id: m.responseId,
              usage: u ?? null,
            },
          });
        } else if (m.role === 'tool') {
          events.push({
            type: 'node.succeeded',
            node_id: `turn-${turn}`,
            payload: { tool: m.toolName, tool_call_id: m.toolCallId, is_error: m.isError ?? false },
          });
        }
        break;
      }

      case 'agent_settled':
        settled = true;
        events.push({ type: 'run.finished', payload: { status: r.aborted ? 'aborted' : 'ok', turns: turn } });
        break;

      default:
        break; // message_update / agent_start / agent_end / turn_end 不入流
    }
  }

  // 防御：流被截断时没有 agent_settled
  if (!settled) {
    events.push({ type: 'run.finished', payload: { status: 'truncated', turns: turn, note: '未见 agent_settled' } });
  }
  return { events, usage: usages };
}

/** 严格按 LF 切分（pi 文档明确说 readline 不适用：会误认 U+2028/U+2029） */
export function splitJsonl(text: string): PiRec[] {
  return text
    .split('\n')
    .map((l) => l.replace(/\r$/, ''))
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as PiRec);
}
