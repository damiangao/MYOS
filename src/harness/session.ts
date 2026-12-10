/**
 * 长驻会话：一次打开 Harness，多次提问。
 *
 * 为什么需要：`runInHarness` 每次调用都开一次 sqlite、重建 registry。
 * 一次性命令无所谓，但 TUI 里每说一句话都重开一次就明显卡。
 * 顺带还掉了「一次 recipe 开 N 次 Harness」那笔债。
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Harness, AssistantEntry, DEFAULT_COMPACTION_POLICY } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { calculateCost, clampThinkingLevel, type Models, type ModelThinkingLevel } from '@earendil-works/pi-ai';
import type { Agent, AgentChange } from '@earendil-works/pi-durable';
import { EventStore, type Event } from '../store/events.ts';
import { buildRegistry, type HarnessPolicy } from './registry.ts';
import { watchProgress, type Progress } from './stream.ts';
import { toolCallsFrom } from './transcript.ts';
import { loadContext, renderContext } from './workspace.ts';
import { readState, renderState } from './state.ts';
import { renderRecall, type MemoryProvider } from './memory.ts';
import { bumpSession, currentSession, findSession, legacyDbPath, newSessionId, recordSession, storeDbPath } from './home.ts';
import { resolveTrust, type TrustDecision } from './trust.ts';
import { configFromEnv, exportTraces } from '../telemetry/otlp.ts';

export interface OpenSessionOptions {
  home: string;
  cwd: string;
  model: { provider: string; modelId: string };
  models: Models;
  thinkingLevel?: ModelThinkingLevel;
  instructions?: string;
  policy?: HarnessPolicy;
  compaction?: { reserveTokens?: number; keepRecentTokens?: number; backgroundTokens?: number; enabled?: boolean };
  /** 会话 id（默认 currentSession，没有就新建一个）。
   *  一次性运行传自己的 id，不污染 TUI 的聊天会话。 */
  id?: string;
  /** 项目信任覆盖（--approve / --no-approve）；省略时按 trust.json 或默认拒绝 */
  approve?: boolean;
  noApprove?: boolean;
}

export interface AskOptions {
  onProgress?: (p: Progress) => void;
  signal?: AbortSignal;
  /** 单轮超时；到点中止并记 status='timeout'（默认 180s，等于「别无限等」） */
  timeoutMs?: number;
  /** 本轮通过 `@path` 带进来的文件（记进事件，轨迹要能看出当时读了什么） */
  files?: string[];
  /** 本轮带的图片（走 image content，不进文本） */
  images?: { path: string; mimeType: string; data: string }[];
  /** 只有第一次提问该带记忆（spec/memory.md §1） */
  memory?: MemoryProvider;
}

export interface AskResult {
  run_id: string;
  status: 'ok' | 'failed' | 'timeout' | 'aborted';
  answer: string;
  events: Event[];
  usage: unknown;
}

/** 会话累计用量 + 上下文占用，给底部状态行用 */
export interface SessionStats {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  /** 上一次请求实际占用的上下文（input + cacheRead + output） */
  contextTokens: number;
  contextWindow: number;
  autoCompact: boolean;
}

export interface HistoryItem {
  role: 'user' | 'assistant';
  text: string;
}

export interface HarnessSession {
  /** 这个会话的 id */
  readonly id: string;
  ask(input: string, o?: AskOptions): Promise<AskResult>;
  settings(): Promise<Pick<Agent, 'model' | 'thinkingLevel'>>;
  /** 已提交的对话（旧 → 新），用于 resume 后把上下文显示回界面 */
  history(limit?: number): Promise<HistoryItem[]>;
  /** 累计用量与上下文占用（底部状态行） */
  stats(): Promise<SessionStats>;
  /** 手动压缩（durable 的 compact；摘要异步落地） */
  compact(instructions?: string): Promise<void>;
  /** 最后一条回答的正文（/copy 用） */
  lastAnswer(): Promise<string | undefined>;
  /** 从当前会话的某条用户消息分叉出新会话，返回新会话的对外 id */
  forkAt(entryId?: string): Promise<string>;
  configure(change: Pick<AgentChange, 'model' | 'thinkingLevel'>): Promise<void>;
  close(): Promise<void>;
}

class EmptyAnswer extends Error {}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.filter((b: any) => b?.type === 'text').map((b: any) => b.text ?? '').join('');
  }
  return '';
}

export async function openSession(o: OpenSessionOptions): Promise<HarnessSession> {
  const store = new EventStore(o.home);
  // 会话身份：对外是哈希 id，对内是 durable 的会话号（存在 sessions.json 索引里）。
  // 没有索引但有 session-<id>.sqlite 的，是升级前的老会话，直接开那个文件。
  let id = o.id ?? currentSession(o.home) ?? bumpSession(o.home);
  const legacy = legacyDbPath(o.home, id);
  const ctxFile = loadContext(o.cwd);
  const projectRules = renderContext(ctxFile);
  const state = readState(o.cwd);
  const trust: TrustDecision = resolveTrust(o.cwd, { approve: o.approve, noApprove: o.noApprove, home: o.home.split('/harness')[0] });
  const policy: HarnessPolicy = {
    ...o.policy,
    cwd: o.cwd,
    trustProjectSkills: !trust.hasProtected || trust.granted,
    // STATE.md 是会话级静态内容：进系统提示（保缓存），不进用户消息里
    // （早前放进用户消息，导致 resume 回放时整段 STATE 淹没真正的提问）
    rules: [projectRules, state ? renderState(state).replace(/\n+$/, '') : '', o.policy?.rules ?? '']
      .filter(Boolean).join('\n\n'),
  };
  const { registry, extensions, extensionNames, external, externalErrors } = await buildRegistry(policy);

  mkdirSync(join(o.home, 'harness'), { recursive: true });
  const harness = await Harness.open(
    await openNodeSqliteStorage(legacy ?? storeDbPath(o.home)),
    {
      models: o.models,
      registry,
      env: (target) => new NodeExecutionEnv({ cwd: target.cwd ?? o.cwd }),
      settings: { compaction: { ...DEFAULT_COMPACTION_POLICY, ...(o.compaction ?? {}) } },
    },
    BACKGROUND_CONTEXT,
  );
  harness.resume();

  const agentInit = { model: o.model, thinkingLevel: o.thinkingLevel, extensions, instructions: o.instructions };
  let conv: any;
  if (legacy) {
    // 老文件：里面只有一个 root 会话
    conv = await harness.root(BACKGROUND_CONTEXT, { agent: agentInit });
  } else {
    const rec = findSession(o.home, id);
    if (rec) {
      conv = await harness.conversation(rec.convId as any, BACKGROUND_CONTEXT);
      if (!conv) {
        // 索引在但存储里没有（store 被删过）：当作新会话重建，别让用户卡死
        conv = await harness.createConversation({ ownership: 'independent', agent: agentInit } as any, BACKGROUND_CONTEXT);
        recordSession(o.home, { id, convId: Number(conv.id) });
      }
    } else {
      conv = await harness.createConversation({ ownership: 'independent', agent: agentInit } as any, BACKGROUND_CONTEXT);
      recordSession(o.home, { id, convId: Number(conv.id) });
    }
  }
  // 已有会话保留原设置。校正旧版本曾写入的不受支持的档位。
  const saved = await conv.agent(BACKGROUND_CONTEXT);
  const model = saved.model && o.models.getModel(saved.model.provider, saved.model.modelId);
  if (model) {
    const thinkingLevel = clampThinkingLevel(model, saved.thinkingLevel);
    if (thinkingLevel !== saved.thinkingLevel) await conv.configure({ thinkingLevel }, BACKGROUND_CONTEXT);
  }

  let pendingExport: Promise<unknown> | null = null;
  /** 最近一次响应的 usage：用来算上下文占用 */
  let lastUsage: any;
  let cumulativeCost = 0;
  let otelWarned = false;

  return {
    id,
    settings: () => conv.agent(BACKGROUND_CONTEXT),
    async history(limit = 12) {
      const page: any = await conv.entries({ order: 'descending' } as any, limit, undefined, BACKGROUND_CONTEXT);
      const items: any[] = page?.items ?? page?.entries ?? [];
      const out: HistoryItem[] = [];
      for (const it of [...items].reverse()) {
        const shown = (it?.data as any)?.text;
        if (typeof shown === 'string' && shown.trim()) {
          out.push({ role: 'user', text: shown.trim() });
          continue;   // 有显示文本就不再从 model 里取，避免把注入内容当提问
        }
        for (const m of (it?.model ?? [])) {
          const role = m?.role === 'user' ? 'user' : m?.role === 'assistant' ? 'assistant' : undefined;
          if (!role) continue;
          const text = textOf(m.content).trim();
          // 工具轮、空回复不占界面：只显示人和模型的正文
          if (!text) continue;
          out.push({ role, text });
        }
      }
      return out;
    },
    configure: (change) => conv.configure(change, BACKGROUND_CONTEXT),
    async ask(input: string, opts: AskOptions = {}): Promise<AskResult> {
      const run_id = `r-${randomUUID().slice(0, 8)}`;
      const correlation_id = `c-${randomUUID().slice(0, 8)}`;
      const events: Event[] = [];
      const emit = (e: { type: Event['type']; node_id?: string; payload: Record<string, unknown> }) =>
        events.push(store.append({ ...e, run_id, correlation_id }));

      const recall = opts.memory ? await opts.memory.recall(input) : null;
      const prefix = recall ? renderRecall(recall) : '';
      const { model = o.model, thinkingLevel } = await conv.agent(BACKGROUND_CONTEXT);

      emit({
        type: 'run.started',
        payload: {
          via: 'session', session: id, driver: 'myos-harness', cwd: o.cwd,
          model: `${model.provider}/${model.modelId}`, thinking_level: thinkingLevel, extensions: extensionNames,
          context_file: ctxFile?.path,
      trust: { granted: trust.granted, source: trust.source, has_protected: trust.hasProtected },
      external_extensions: external, external_extension_errors: externalErrors,
          state_file: state ? { path: state.path, lines: state.lines, over_limit: state.overLimit } : null,
          memory: recall
            ? { on: true, provider: opts.memory?.name, entries: recall.entries.length, chars: recall.chars, truncated: recall.truncated, uris: recall.entries.map((e) => e.uri) }
            : { on: false },
        },
      });
      emit({
        type: 'judgment.recorded',
        payload: {
          kind: 'task_input',
          text: input.slice(0, 2000),
          ...(opts.files?.length ? { files: opts.files } : {}),
          ...(opts.images?.length ? { images: opts.images.map((i) => ({ path: i.path, mimeType: i.mimeType })) } : {}),
        },
      });
      emit({ type: 'node.started', node_id: 'turn-1', payload: { step: 1 } });

      let aborted = false;
      let timedOut = false;
      const onAbort = () => { aborted = true; void conv.abort(BACKGROUND_CONTEXT).catch(() => {}); };
      // 没有超时的 agent 会「永远思考中」：用户分不清是慢、是卡、还是已经死了
      const timeoutMs = opts.timeoutMs ?? 180_000;
      const timer = setTimeout(() => {
        timedOut = true;
        void conv.abort(BACKGROUND_CONTEXT).catch(() => {});
      }, timeoutMs);
      if (opts.signal) {
        if (opts.signal.aborted) onAbort();
        else opts.signal.addEventListener('abort', onAbort, { once: true });
      }

      const onProgress = (p: Progress) => {
        if (p.kind === 'compacted') emit({ type: 'context.compacted', payload: { trigger: p.trigger, blocking: p.blocking, attempt: p.attempt } });
        if (p.kind === 'tool') emit({ type: 'tool.called', payload: { name: p.name } });
        opts.onProgress?.(p);
      };
      // 始终挂 watch：工具调用是可观测性的一部分，与是否有进度回调无关
      const stopWatch = await watchProgress(conv, BACKGROUND_CONTEXT, onProgress);

      // 本轮之前的最新条目：扫描时到这里就停，否则会把上一轮的工具算到这一轮
      let sinceId: string | undefined;
      try {
        const before: any = await conv.entries({ order: 'descending' } as any, 1, undefined, BACKGROUND_CONTEXT);
        sinceId = (before?.items ?? before?.entries ?? [])[0]?.id;
      } catch { /* 取不到就退回原行为 */ }

      let status: AskResult['status'] = 'ok';
      let answer = '';
      try {
        // entry.data 是「转写里显示的东西」：只放用户原话，模型消息仍带召回前缀
        // 有图片时 content 必须是内容块数组（pi-ai 的 UserMessage.content 支持 string | 块数组）
        const content = opts.images?.length
          ? [
              ...(prefix + input ? [{ type: 'text' as const, text: prefix + input }] : []),
              ...opts.images.map((im) => ({ type: 'image' as const, data: im.data, mimeType: im.mimeType })),
            ]
          : prefix + input;
        const sub = await conv.submit({
          type: 'input',
          content,
          entry: { kind: 'myos.user', data: { text: input } },
        } as any, BACKGROUND_CONTEXT);
        const settled = (await sub.wait(BACKGROUND_CONTEXT)) as any;
        if (timedOut) {
          status = 'timeout';
          emit({ type: 'node.failed', node_id: 'turn-1', payload: { reason: 'timeout', timeout_ms: timeoutMs } });
        } else if (aborted) {
          status = 'aborted';
          emit({ type: 'node.failed', node_id: 'turn-1', payload: { reason: 'aborted_by_user' } });
        } else if (settled?.status !== 'done') {
          status = 'failed';
          emit({ type: 'node.failed', node_id: 'turn-1', payload: { reason: settled?.reason ?? settled?.status ?? 'unknown' } });
        } else {
          const entry: any = await conv.commit((tx: any) => tx.entry(AssistantEntry, settled.answer), BACKGROUND_CONTEXT);
          const msgs: any[] = entry?.model ?? [];
          const last = msgs[msgs.length - 1] ?? {};
          // 这一轮用了哪些工具：从 assistant 消息的 toolCall 块里取
          const toolsUsed = (Array.isArray(last.content) ? last.content : [])
            .filter((b: any) => b?.type === 'toolCall')
            .map((b: any) => String(b.name ?? ''));
          answer = textOf(last.content);
          if (!answer.trim()) {
            status = 'failed';
            emit({ type: 'node.failed', node_id: 'turn-1', payload: { reason: 'empty_answer', stop_reason: last.stopReason } });
          } else {
            // 成本：目录里的单价 × 本次 usage（pi-ai 的 calculateCost）
            const active = last.provider && last.model
              ? o.models.getModel(last.provider, last.model)
              : undefined;
            const cost = active && last.usage ? calculateCost(active, last.usage) : undefined;
            if (last.usage) lastUsage = last.usage;
            if (cost) cumulativeCost += cost.total;
            emit({
              type: 'node.succeeded',
              node_id: 'turn-1',
              payload: {
                cost: cost ? { total: cost.total, from_provider: cost.totalFromProvider ?? false } : null,
                output: answer.slice(0, 2000),
                model: `${last.provider ?? ''}/${last.model ?? ''}`,
                stop_reason: last.stopReason,
                usage: last.usage ?? null,
                tools: toolsUsed,
              },
            });
          }
          void EmptyAnswer;
        }
      } catch (e) {
        if (!(e instanceof EmptyAnswer)) {
          status = 'failed';
          emit({ type: 'node.failed', node_id: 'turn-1', payload: { error: (e as Error).message } });
        }
      }

      clearTimeout(timer);
      if (stopWatch) await stopWatch();

      // 工具调用：watch 只能看到"进行中的工具轮"，快的工具（grep/find/ls）常在两次提交之间结束。
      // 所以补一次转写扫描——从本轮新增的条目里取 toolCall，保证"这轮用了什么"一定有条目。
      try {
        const page: any = await conv.entries({ order: 'descending' } as any, 30, undefined, BACKGROUND_CONTEXT);
        const items: any[] = page?.items ?? page?.entries ?? [];
        const calls = toolCallsFrom(items, sinceId);
        const emitted = new Set(events.filter((e) => e.type === 'tool.called').map((e) => (e.payload as any).name));
        for (const c of calls) {
          if (emitted.has(c.name)) continue;
          emit({ type: 'tool.called', payload: { name: c.name, args: c.args, source: 'transcript' } });
          // 快工具（grep/find/ls）常在两次进度回调之间就结束，watch 抓不到；
          // 这里补一次，保证界面上也能看见它调过什么，而不是只有事件里有
          opts.onProgress?.({ kind: 'tool', name: c.name, args: c.args });
        }
      } catch { /* 读不到转写不影响主流程 */ }

      const usage = await harness.usage(BACKGROUND_CONTEXT);
      emit({ type: 'run.finished', payload: { status, driver: 'myos-harness', usage } });

      // 旁路导出：配了 OTEL 端点才发；失败只记一条 stderr 提示，绝不影响主流程
      const otlp = configFromEnv();
      if (otlp) {
        // 不 await：端点慢时会白等一个超时（默认 3s/轮）。close 时再等它收尾。
        pendingExport = exportTraces(events, otlp).catch((e) => ({ ok: false, error: String(e) })) as Promise<any>;
        void pendingExport.then((r: any) => {
          // 之前只在 MYOS_OTEL_VERBOSE=1 时才说，结果「没连上」可以一直没人知道。
          // 现在每个会话最多提示一次，且带上后端给的原因。
          if (r && r.ok === false && !otelWarned) {
            otelWarned = true;
            process.stderr.write(`[otel] 导出失败：${r.error}（后端可能没收到，用 MYOS_OTEL_VERBOSE=1 看更多）\n`);
          }
        });
      }

      return { run_id, status, answer, events, usage };
    },

    async forkAt(entryId?: string) {
      const page: any = await conv.entries({ order: 'ascending' } as any, 200, undefined, BACKGROUND_CONTEXT);
      const items: any[] = page?.items ?? page?.entries ?? [];
      const userEntries = items.filter((it: any) => (it.model ?? []).some((m: any) => m?.role === 'user'));
      // 不给条目就用最后一处用户消息（= 从这里分出新的分支）
      const at = entryId ?? userEntries[userEntries.length - 1]?.id;
      if (!at) throw new Error('这个会话还没有可分叉的消息');
      const forked = await conv.fork(at, { ownership: 'independent' } as any, BACKGROUND_CONTEXT);
      const newId = newSessionId();
      recordSession(o.home, { id: newId, convId: Number(forked.id), parent: id });
      return newId;
    },

    async compact(instructions?: string) {
      await conv.compact(instructions, BACKGROUND_CONTEXT);
    },

    async lastAnswer() {
      const page: any = await conv.entries({ order: 'descending' } as any, 20, undefined, BACKGROUND_CONTEXT);
      const items: any[] = page?.items ?? page?.entries ?? [];
      for (const it of items) {
        for (const m of (it?.model ?? [])) {
          if (m?.role !== 'assistant') continue;
          const text = textOf(m.content).trim();
          if (text) return text;
        }
      }
      return undefined;
    },

    async stats(): Promise<SessionStats> {
      const { model } = await conv.agent(BACKGROUND_CONTEXT);
      const active = model ? o.models.getModel(model.provider, model.modelId) : undefined;
      const sum = await harness.usage(BACKGROUND_CONTEXT) as any;
      let input = 0, output = 0, cacheRead = 0, cacheWrite = 0, cost = 0;
      for (const u of Object.values(sum?.models ?? {}) as any[]) {
        input += u?.input ?? 0; output += u?.output ?? 0;
        cacheRead += u?.cacheRead ?? 0; cacheWrite += u?.cacheWrite ?? 0;
      }
      // harness 记的 cost 依赖模型自带价目；
      for (const u of Object.values(sum?.models ?? {}) as any[]) cost += u?.cost?.total ?? 0;
      const last = lastUsage ?? {};
      return {
        input, output, cacheRead, cacheWrite, cost: cumulativeCost || cost,
        contextTokens: (last.input ?? 0) + (last.cacheRead ?? 0) + (last.output ?? 0),
        contextWindow: active?.contextWindow ?? 0,
        autoCompact: true,
      };
    },

    async close() {
      if (pendingExport) await pendingExport.catch(() => {});
      await harness.close(BACKGROUND_CONTEXT);
    },
  };
}
