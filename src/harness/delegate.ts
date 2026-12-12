/**
 * `delegate`: run a child conversation and bring its conclusion back (M2 subagent, tiers A+B).
 *
 * Why a tool and not an orchestration layer (docs/plan/m2-subagent.md): the child is an ordinary
 * durable conversation, so isolation, usage accounting and recovery come from what already exists.
 * Borrowed from pi-subagents: same-shaped tool, weak tier by default, a hard cap on spawns per run,
 * no memory recall in the child, and parallel children placed in one call.
 */
import { defineTool } from '@earendil-works/pi-durable';
import { arr, obj, opt, str } from '@earendil-works/pi-schema';
import { AssistantEntry, UsageDoc } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { calculateCost, type Models } from '@earendil-works/pi-ai';

export type DelegateTier = 'weak' | 'strong';

export interface DelegateRequest {
  task: string;
  tier?: DelegateTier;
  role?: string;
}

export interface DelegateOutcome {
  task: string;
  tier: DelegateTier;
  role?: string;
  status: 'ok' | 'failed';
  text: string;
  error?: string;
  model: string;
  conversation_id?: string;
  usage?: unknown;
  cost?: number;
}

export interface DelegateRuntime {
  /** Models used for the child (same registry as the parent) */
  models: Models;
  cwd: string;
  /** Resolve a tier to a concrete model ref plus the thinking level configured for that tier */
  resolveTier: (tier: DelegateTier) => { provider: string; modelId: string; thinking?: string } | undefined;
  rules?: string;
}

const ROLE_PROMPTS: Record<string, string> = {
  scout: '你是侦察兵：只做定位与事实收集，给出文件路径、行号和最短结论，不做方案设计。',
  researcher: '你是调研员：查清一个问题的现状与取舍，给出来源（文件/命令输出），结论要能被复核。',
  reviewer: '你是评审者：只找问题和反例，按严重程度排序，每条给出复现或依据。',
};

export const MAX_DELEGATES_PER_RUN = 8;

/** One child conversation: fresh context, its own usage, no memory recall */
export async function runDelegate(
  req: DelegateRequest,
  rt: DelegateRuntime,
  host: { harness: any; context?: any; signal?: AbortSignal },
): Promise<DelegateOutcome> {
  const harness = host.harness;
  /** Parent-side cancellation: the child must stop when the parent turn is interrupted */
  const context = host.context ?? BACKGROUND_CONTEXT;
  const signal = host.signal;
  if (signal?.aborted) {
    return { task: req.task, tier: req.tier === 'strong' ? 'strong' : 'weak', role: req.role, status: 'failed', text: '', model: '?', error: '父轮次已中断' };
  }
  const tier: DelegateTier = req.tier === 'strong' ? 'strong' : 'weak';
  const ref = rt.resolveTier(tier);
  if (!ref) {
    return { task: req.task, tier, role: req.role, status: 'failed', text: '', error: `${tier} 档没有配置模型`, model: '?' };
  }
  const label = `${ref.provider}/${ref.modelId}`;
  let conv: any;
  const accounting = async () => {
    const usage = conv ? await conversationUsage(harness, conv.id) : undefined;
    return { usage, cost: usageCost(usage) };
  };
  try {
    conv = await harness.createConversation({
      ownership: 'independent',
      agent: {
        model: { provider: ref.provider, modelId: ref.modelId },
        thinkingLevel: ref.thinking,
        instructions: [rt.rules ?? '', ROLE_PROMPTS[req.role ?? ''] ?? ''].filter(Boolean).join('\n\n'),
        extensions: [{ name: 'myos-tools' }, { name: 'myos-guard' }],
        tools: ['read', 'grep', 'find', 'ls', 'skill'].map((name) => ({ name })),
      },
    } as any, context);
    signal?.throwIfAborted();
    let abortChild: Promise<void> | undefined;
    const onParentAbort = () => { abortChild ??= conv.abort(BACKGROUND_CONTEXT).catch(() => {}); };
    signal?.addEventListener('abort', onParentAbort, { once: true });
    let settled: any;
    try {
      const sub = await conv.submit({ type: 'input', content: req.task }, context);
      if (signal?.aborted) {
        await conv.abort(BACKGROUND_CONTEXT);
        signal.throwIfAborted();
      }
      settled = await sub.wait(context);
    } finally {
      signal?.removeEventListener('abort', onParentAbort);
      await abortChild;
    }
    if (settled?.status !== 'done') {
      // `reason` is a short code (model_error); the message says what actually went wrong
      const detail = settled?.detail ?? settled?.error?.message ?? settled?.reason ?? settled?.status ?? 'unknown';
      return {
        task: req.task, tier, role: req.role, status: 'failed', text: '', model: label,
        conversation_id: String(conv.id), error: String(detail), ...await accounting(),
      };
    }
    const entry: any = await conv.commit((tx: any) => tx.entry(AssistantEntry, settled.answer), context);
    const msgs: any[] = entry?.model ?? [];
    const last = msgs[msgs.length - 1] ?? {};
    const text = (Array.isArray(last.content) ? last.content : [])
      .filter((b: any) => b?.type === 'text').map((b: any) => b.text ?? '').join('');
    // The child's own ledger: every request it made, not just the last one
    const usage = await conversationUsage(harness, conv.id);
    return {
      task: req.task, tier, role: req.role, status: 'ok', text, model: `${last.provider ?? ref.provider}/${last.model ?? ref.modelId}`,
      conversation_id: String(conv.id), usage: usage ?? last.usage ?? null,
      cost: usage ? usageCost(usage) : estimateCost(rt.models, last),
    };
  } catch (e) {
    // Cancelled or failed: the child must not keep running after its parent stopped caring
    if (conv) await conv.abort(BACKGROUND_CONTEXT).catch(() => {});
    return {
      task: req.task, tier, role: req.role, status: 'failed', text: '',
      model: label, conversation_id: conv ? String(conv.id) : undefined, error: String((e as Error)?.message ?? e).slice(0, 300),
      ...await accounting(),
    };
  }
}

/** Durable keeps one usage ledger per conversation: sum its buckets */
export async function conversationUsage(harness: any, conversationId: any): Promise<any | undefined> {
  try {
    const state: any = await harness.snapshot(UsageDoc, conversationId, BACKGROUND_CONTEXT);
    if (!state) return undefined;
    const total: any = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { total: 0 } };
    for (const bucket of [state.models ?? {}, state.tools ?? {}]) {
      for (const u of Object.values(bucket) as any[]) {
        total.input += u?.input ?? 0; total.output += u?.output ?? 0;
        total.cacheRead += u?.cacheRead ?? 0; total.cacheWrite += u?.cacheWrite ?? 0;
        total.cost.total += u?.cost?.total ?? 0;
      }
    }
    total.totalTokens = total.input + total.output + total.cacheRead + total.cacheWrite;
    return total;
  } catch { return undefined; }
}

function usageCost(usage: any): number | undefined {
  const total = usage?.cost?.total;
  return typeof total === 'number' ? total : undefined;
}

/** Catalog prices x this response's usage: the same numbers the footer shows */
function estimateCost(models: Models, last: any): number | undefined {
  try {
    const m = models.getModel(last?.provider, last?.model);
    return m && last?.usage ? calculateCost(m, last.usage).total : undefined;
  } catch { return undefined; }
}

/**
 * The tool. Children run concurrently when several tasks arrive in one call, which is the
 * "parallel" half of the feature; a single `task` is the common case.
 */
export interface DelegateHost {
  /** Runs the children and records the parent-child event (the session owns both) */
  run: (requests: DelegateRequest[], rt: DelegateRuntime, context: any) => Promise<DelegateOutcome[]>;
  rt: DelegateRuntime;
}

export function createDelegateTool(opts: { runtime: () => DelegateHost | undefined }) {
  return defineTool({
    name: 'delegate',
    description:
      '把一件独立的事交给子会话去做（默认 weak 档），拿回它的结论。适合扫描、调研、并行核查；'
      + '子会话看不到本会话的上下文，所以任务要写全。多个子任务用 tasks 并行，最多 8 个。',
    parameters: obj({
      task: opt(str({ description: '一个子任务（与 tasks 二选一）' })),
      tasks: opt(arr(str({ description: '任务' }), { description: '多个子任务，并行执行' })),
      tier: opt(str({ description: 'weak（默认）或 strong；升档要显式说' })),
      role: opt(str({ description: '可选角色：scout / researcher / reviewer' })),
    }),
    execute: async (a: { task?: string; tasks?: string[]; tier?: string; role?: string }, api: any, context?: any) => {
      const live = opts.runtime();
      if (!live) { api.output('委派不可用（会话还没准备好）'); return { isError: true }; }
      const list = [...(a.tasks ?? []), ...(a.task ? [a.task] : [])].map((t) => t.trim()).filter(Boolean);
      if (!list.length) { api.output('用法：task 或 tasks 至少给一个'); return { isError: true }; }
      if (list.length > MAX_DELEGATES_PER_RUN) {
        api.output(`一次最多 ${MAX_DELEGATES_PER_RUN} 个子任务（收到 ${list.length}）`);
        return { isError: true };
      }
      const tier = (a.tier === 'strong' ? 'strong' : 'weak') as DelegateTier;
      const started = Date.now();
      const results = await live.run(list.map((task) => ({ task, tier, role: a.role })), live.rt, context);
      const body = results.map((r, i) => {
        const head = `#${i + 1} ${r.status === 'ok' ? '完成' : '失败'} · ${r.tier} · ${r.model}`
          + `${r.role ? ` · ${r.role}` : ''}${r.cost !== undefined ? ` · $${r.cost.toFixed(4)}` : ''}`;
        return `${head}\n${r.status === 'ok' ? r.text.trim() || '(空回答)' : `失败原因：${r.error}`}`;
      }).join('\n\n');
      api.output(body);
      // Structured detail rides in the result so events and later measurement see the same numbers
      return { delegates: results, elapsed_ms: Date.now() - started } as any;
    },
  });
}

/** Round-trip summary for the event stream: no prompt bodies, just what a run cost and produced */
export function delegateEventPayload(results: DelegateOutcome[]): Record<string, unknown> {
  return {
    count: results.length,
    children: results.map((r) => ({
      task: r.task.slice(0, 120), tier: r.tier, role: r.role ?? null, status: r.status,
      model: r.model, conversation_id: r.conversation_id ?? null,
      cost: r.cost ?? null, error: r.error ?? null,
      usage: r.usage ?? null,
    })),
  };
}

