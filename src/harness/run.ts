/**
 * MYOS harness（L2）的一次运行。
 * 底座是 pi-durable：它负责 loop 与 checkpoint；我们负责策略与事件桥（spec/harness.md §2/§4）。
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Harness, AssistantEntry, DEFAULT_COMPACTION_POLICY } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import type { Models } from '@earendil-works/pi-ai';
import { EventStore, type Event } from '../store/events.ts';
import { buildRegistry, type HarnessPolicy } from './registry.ts';
import { loadContext, renderContext } from './workspace.ts';
import { discoverSkills } from './skills.ts';
import { readState, renderState } from './state.ts';
import { currentSession, sessionDbPath } from './home.ts';
import { watchProgress, type Progress } from './stream.ts';
import { renderRecall, type MemoryProvider } from './memory.ts';

export interface HarnessRunOptions {
  home: string;
  cwd: string;
  input: string;
  /** `provider/modelId`，由 profile 的 tier 映射决定 */
  model: { provider: string; modelId: string };
  models: Models;
  policy?: HarnessPolicy;
  instructions?: string;
  thinkingLevel?: 'off' | 'minimal' | 'low' | 'medium' | 'high';
  timeoutMs?: number;
  /** 进度回调：有它才挂 watch（无回调时不产生额外开销） */
  onProgress?: (p: Progress) => void;
  /** 记忆召回。**评测一律不传**（spec/memory.md §2），否则两臂输入不同、分数不可比 */
  memory?: MemoryProvider;
  /** 中断信号：触发后调 conversation.abort()，run.finished 记 aborted（而不是硬杀） */
  signal?: AbortSignal;
  /** 压缩策略覆盖；默认用 durable 的 DEFAULT_COMPACTION_POLICY */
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
  const store = new EventStore(o.home);
  const run_id = `r-${randomUUID().slice(0, 8)}`;
  const correlation_id = `c-${randomUUID().slice(0, 8)}`;
  const events: Event[] = [];
  const emit = (e: { type: Event['type']; node_id?: string; payload: Record<string, unknown> }) =>
    events.push(store.append({ ...e, run_id, correlation_id }));

  mkdirSync(join(o.home, 'harness'), { recursive: true });
  // 项目约定（AGENTS.md / CLAUDE.md）始终注入，属于 harness 策略的一部分
  const ctxFile = loadContext(o.cwd);
  const projectRules = renderContext(ctxFile);
  const policy: HarnessPolicy = {
    ...o.policy,
    cwd: o.cwd,
    rules: [projectRules, o.policy?.rules ?? ''].filter(Boolean).join('\n\n'),
  };
  const { registry, extensions, extensionNames } = buildRegistry(policy);

  const harness = await Harness.open(
    // 一个会话 = 一个 sqlite 文件；`myos chat --new` 递增序号即可开新会话
    await openNodeSqliteStorage(sessionDbPath(o.home, currentSession(o.home))),
    {
      models: o.models,
      registry,
      // 上下文压缩：不配置就会用默认值，但我们要能看见它发生了（事件里记 compaction）
      settings: {
        compaction: {
          ...DEFAULT_COMPACTION_POLICY,
          ...(o.compaction ?? {}),
        },
      },
      // 不传 env，read/write/bash 就有定义但执行不了——工具等于不存在。
      env: (target) => new NodeExecutionEnv({ cwd: target.cwd ?? o.cwd }),
    },
    BACKGROUND_CONTEXT,
  );
  harness.resume();

  // 记忆召回只做一次：开场决定这次对话的上下文，不进系统提示（会毁 prompt cache）
  const recall = o.memory ? await o.memory.recall(o.input) : null;
  // STATE.md 每轮都可能变，进会话前缀而不进系统提示（否则毁 prompt cache）
  const state = readState(o.cwd);
  const prefix = (state ? renderState(state) : '') + (recall ? renderRecall(recall) : '');

  emit({
    type: 'run.started',
    payload: {
      via: 'harness', driver: 'myos-harness', cwd: o.cwd,
      model: `${o.model.provider}/${o.model.modelId}`, extensions: extensionNames,
      context_file: ctxFile?.path, context_bytes: ctxFile?.bytes,
      state_file: state ? { path: state.path, lines: state.lines, over_limit: state.overLimit } : null,
      skills: policy.cwd ? discoverSkills(policy.cwd).length : 0,
      memory: recall ? {
        on: true, provider: o.memory?.name, entries: recall.entries.length,
        chars: recall.chars, truncated: recall.truncated, error: recall.error,
        uris: recall.entries.map((e) => e.uri),
      } : { on: false },
    },
  });

  // 记下这次的任务输入：`myos ls` 靠它显示"这个项目上次在做什么"
  emit({ type: 'judgment.recorded', payload: { kind: 'task_input', text: o.input.slice(0, 2000) } });

  let status: HarnessRunResult['status'] = 'ok';
  let aborted = false;
  let answer = '';
  let usage: unknown = null;

  try {
    const conv = await harness.root(BACKGROUND_CONTEXT, {
      agent: {
        model: o.model,
        extensions,
        instructions: o.instructions,
        thinkingLevel: o.thinkingLevel,
      },
    } as any);

    emit({ type: 'node.started', node_id: 'turn-1', payload: { step: 1 } });

    // 中断：不是硬杀进程，而是让 durable 自己收尾——这样事件、usage、会话状态都还在
    const onAbort = () => { aborted = true; void conv.abort(BACKGROUND_CONTEXT).catch(() => {}); };
    if (o.signal) {
      if (o.signal.aborted) onAbort();
      else o.signal.addEventListener('abort', onAbort, { once: true });
    }

    const onProgress = (p: Progress) => {
      if (p.kind === 'compacted') {
        emit({ type: 'context.compacted', payload: { trigger: p.trigger, blocking: p.blocking, attempt: p.attempt } });
      }
      o.onProgress?.(p);
    };
    const stopWatch = o.onProgress ? await watchProgress(conv, BACKGROUND_CONTEXT, onProgress) : null;
    const submission = await conv.submit({ type: 'input', content: prefix + o.input }, BACKGROUND_CONTEXT);
    const settled = (await withTimeout(submission.wait(BACKGROUND_CONTEXT), o.timeoutMs ?? 10 * 60 * 1000)) as any;

    if (aborted) {
      status = 'aborted';
      emit({ type: 'node.failed', node_id: 'turn-1', payload: { reason: 'aborted_by_user' } });
    } else if (settled?.status !== 'done') {
      status = settled?.status === 'timeout' ? 'timeout' : 'failed';
      emit({ type: 'node.failed', node_id: 'turn-1', payload: { reason: settled?.reason ?? settled?.status ?? 'unknown' } });
    } else {
      const entry: any = await conv.commit((tx: any) => tx.entry(AssistantEntry, settled.answer), BACKGROUND_CONTEXT);
      // pi.assistant entry 的形状：{ kind, model: [assistantMessage, ...] }
      const msgs: any[] = entry?.model ?? [];
      const last = msgs[msgs.length - 1] ?? {};
      answer = textOf(last.content);
      // 空回答不能当成功：可能只有 reasoning、或被截断。
      // 这类样本进评测会把「没输出」算成「部分满足」，污染分数。
      if (!answer.trim()) {
        status = 'failed';
        emit({
          type: 'node.failed',
          node_id: 'turn-1',
          payload: { reason: 'empty_answer', stop_reason: last.stopReason, output_tokens: last.usage?.output ?? 0 },
        });
        throw new EmptyAnswer();
      }
      emit({
        type: 'node.succeeded',
        node_id: 'turn-1',
        payload: {
          output: answer.slice(0, 2000),
          model: `${last.provider ?? ''}/${last.model ?? ''}`,
          stop_reason: last.stopReason,
          usage: last.usage ?? null,
          turns: msgs.length,
        },
      });
    }
    if (stopWatch) await stopWatch();
    usage = await harness.usage(BACKGROUND_CONTEXT);
  } catch (e) {
    if (!(e instanceof EmptyAnswer)) {
      status = 'failed';
      emit({ type: 'node.failed', node_id: 'turn-1', payload: { error: (e as Error).message } });
    }
  } finally {
    emit({ type: 'run.finished', payload: { status, driver: 'myos-harness', usage } });
    await harness.close(BACKGROUND_CONTEXT);
  }

  return { run_id, correlation_id, events, status, answer, usage };
}

class EmptyAnswer extends Error {}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.filter((b: any) => b?.type === 'text').map((b: any) => b.text).join('');
  }
  return '';
}

async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | { status: 'timeout' }> {
  let t: NodeJS.Timeout;
  const timeout = new Promise<{ status: 'timeout' }>((res) => { t = setTimeout(() => res({ status: 'timeout' }), ms); });
  const r = await Promise.race([p, timeout]);
  clearTimeout(t!);
  return r as T;
}
