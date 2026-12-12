/**
 * Long-lived session: open the Harness once, ask many times.
 *
 * Why: `runInHarness` opens sqlite and rebuilds the registry on every call.
 * Acceptable for one-shot commands, but reopening per message makes the TUI visibly lag.
 * It also pays off the "one Harness per recipe node" debt.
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
import { toolEventsFrom } from './transcript.ts';
import { MAX_DELEGATES_PER_RUN, runDelegate, delegateEventPayload, conversationUsage, type DelegateOutcome, type DelegateRequest, type DelegateRuntime } from './delegate.ts';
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
  /**
   * Session id (defaults to currentSession, creating one when absent).
   * One-shot runs pass their own id so the TUI chat session stays clean.
   */
  id?: string;
  /** Project trust override (--approve / --no-approve); otherwise trust.json or deny by default */
  approve?: boolean;
  noApprove?: boolean;
}

export interface AskOptions {
  onProgress?: (p: Progress) => void;
  signal?: AbortSignal;
  /** Per-turn timeout; aborts and records status='timeout' (default 180s: never wait forever) */
  timeoutMs?: number;
  /** Files brought in via `@path` this turn (recorded so the trajectory shows what was read) */
  files?: string[];
  /** Images attached this turn (sent as image content, never text) */
  images?: { path: string; mimeType: string; data: string }[];
  /** Only the first prompt carries memory (spec/memory.md §1) */
  memory?: MemoryProvider;
}

export interface AskResult {
  run_id: string;
  status: 'ok' | 'failed' | 'timeout' | 'aborted';
  answer: string;
  events: Event[];
  usage: unknown;
}

/** Session-wide usage plus context fill, for the footer */
export interface SessionStats {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  /** Context actually used by the last request (input + cacheRead + output) */
  contextTokens: number;
  contextWindow: number;
  autoCompact: boolean;
}

export interface HistoryItem {
  role: 'user' | 'assistant';
  text: string;
}

export interface HarnessSession {
  /** This session's id */
  readonly id: string;
  ask(input: string, o?: AskOptions): Promise<AskResult>;
  settings(): Promise<Pick<Agent, 'model' | 'thinkingLevel'>>;
  /** Committed conversation (oldest first) replayed into the UI after a resume */
  history(limit?: number): Promise<HistoryItem[]>;
  /** Cumulative usage and context fill (footer) */
  stats(): Promise<SessionStats>;
  /** Manual compaction; resolves after the summary lands, returning what it did */
  compact(instructions?: string): Promise<{ status: CompactStatus; summaryChars: number; error?: string }>;
  /**
   * Run child conversations (the `delegate` tool's engine). Children are ordinary conversations,
   * so isolation and usage come from durable; this only records the parent-child event.
   */
  delegate(requests: DelegateRequest[], rt: DelegateRuntime, context?: any): Promise<DelegateOutcome[]>;
  /** Text of the last answer (for /copy) */
  lastAnswer(): Promise<string | undefined>;
  /** Fork a new session from one user message and return the new public id */
  forkAt(entryId?: string): Promise<string>;
  /**
   * Side question (Claude Code's `/btw`): answer a question from the current context
   * **without writing history or consuming later context**. One direct model call.
   */
  sideQuestion(question: string, opts?: { signal?: AbortSignal }): Promise<string>;
  configure(change: Pick<AgentChange, 'model' | 'thinkingLevel'>): Promise<void>;
  close(): Promise<void>;
}

class EmptyAnswer extends Error {}

/** `/compact` outcome: it wrote a summary, had nothing to summarize, or failed */
export type CompactStatus = 'compacted' | 'noop' | 'failed';

/**
 * Entries written since `sinceId`, oldest first, paging until the boundary.
 * A fixed 30-row page silently dropped results on tool-heavy turns (36 results, 22 recorded).
 */
async function entriesSince(conv: any, sinceId?: string, maxPages = 50): Promise<any[]> {
  const all: any[] = [];
  let cursor: any;
  for (let page = 0; page < maxPages; page++) {
    const got: any = await conv.entries({ order: 'descending' } as any, 100, cursor, BACKGROUND_CONTEXT);
    const items: any[] = got?.items ?? got?.entries ?? [];
    all.push(...items);
    if (!items.length || (sinceId && items.some((it) => it.id === sinceId))) break;
    cursor = got?.next;
    if (!cursor) break;
  }
  return all.reverse();
}

/** One entry by id: compaction writes a single row, so a short backwards scan finds it */
async function findEntry(conv: any, id: any, maxPages = 10): Promise<any> {
  let cursor: any;
  for (let page = 0; page < maxPages; page++) {
    const got: any = await conv.entries({ order: 'descending' } as any, 100, cursor, BACKGROUND_CONTEXT);
    const items: any[] = got?.items ?? got?.entries ?? [];
    const hit = items.find((it) => String(it.id) === String(id));
    if (hit) return hit;
    cursor = got?.next;
    if (!cursor || !items.length) return undefined;
  }
  return undefined;
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.filter((b: any) => b?.type === 'text').map((b: any) => b.text ?? '').join('');
  }
  return '';
}

export async function openSession(o: OpenSessionOptions): Promise<HarnessSession> {
  const store = new EventStore(o.home);
  // Session identity: a public hash id mapped to durable's conversation number in sessions.json.
  // An id with no index entry but a session-<id>.sqlite is pre-upgrade; open that file directly.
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
    // STATE.md is static per session: it belongs in the system prompt (cache-friendly), not the user message
    // (it used to ride in the user message, so a replay drowned the real prompt in STATE text)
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
    // Legacy file: it holds exactly one root conversation
    conv = await harness.root(BACKGROUND_CONTEXT, { agent: agentInit });
  } else {
    const rec = findSession(o.home, id);
    if (rec) {
      conv = await harness.conversation(rec.convId as any, BACKGROUND_CONTEXT);
      if (!conv) {
        // Indexed but missing from storage (store was deleted): rebuild as a new session rather than dead-end
        conv = await harness.createConversation({ ownership: 'independent', agent: agentInit } as any, BACKGROUND_CONTEXT);
        recordSession(o.home, { id, convId: Number(conv.id) });
      }
    } else {
      conv = await harness.createConversation({ ownership: 'independent', agent: agentInit } as any, BACKGROUND_CONTEXT);
      recordSession(o.home, { id, convId: Number(conv.id) });
    }
  }
  // Existing sessions keep their settings; clamp a level an older version wrote that the model rejects.
  const saved = await conv.agent(BACKGROUND_CONTEXT);
  const model = saved.model && o.models.getModel(saved.model.provider, saved.model.modelId);
  if (model) {
    const thinkingLevel = clampThinkingLevel(model, saved.thinkingLevel);
    if (thinkingLevel !== saved.thinkingLevel) await conv.configure({ thinkingLevel }, BACKGROUND_CONTEXT);
  }

  let pendingExport: Promise<unknown> | null = null;
  /** Usage of the latest response, used to compute context fill */
  let lastUsage: any;
  let otelWarned = false;
  /** Run id of the turn in flight: the parent id delegation events point at */
  let currentRunId: string | undefined;
  /** Cancellation of the turn in flight, propagated to delegated children */
  let currentAbort: AbortSignal | undefined;
  /** Children already started per parent run, for the fan-out cap */
  const delegateUsed = new Map<string, number>();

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
          continue;   // with display text present, skip the model copy so injections never read as prompts
        }
        for (const m of (it?.model ?? [])) {
          const role = m?.role === 'user' ? 'user' : m?.role === 'assistant' ? 'assistant' : undefined;
          if (!role) continue;
          const text = textOf(m.content).trim();
          // Tool rounds and empty replies stay out of the UI: only human and model text is shown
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

      // Cancellation is wired before recall so Ctrl-C during recall cannot submit a new turn.
      let aborted = false;
      let timedOut = false;
      const turnAbort = new AbortController();
      currentAbort = turnAbort.signal;
      const onAbort = () => { aborted = true; turnAbort.abort(); void conv.abort(BACKGROUND_CONTEXT).catch(() => {}); };
      const timeoutMs = opts.timeoutMs ?? 180_000;
      const timer = setTimeout(() => {
        timedOut = true;
        turnAbort.abort();
        void conv.abort(BACKGROUND_CONTEXT).catch(() => {});
      }, timeoutMs);
      if (opts.signal) {
        if (opts.signal.aborted) onAbort();
        else opts.signal.addEventListener('abort', onAbort, { once: true });
      }

      currentRunId = run_id;
      const usageBefore = await conversationUsage(harness, conv.id);
      const recall = opts.memory ? await opts.memory.recall(input) : null;
      const prefix = recall ? renderRecall(recall) : '';
      const { model = o.model, thinkingLevel } = await conv.agent(BACKGROUND_CONTEXT);
      // Cancelled or timed out before submission: do not send the prompt or leave an answer.
      if (aborted || timedOut) {
        const status: AskResult['status'] = timedOut ? 'timeout' : 'aborted';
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
        emit({ type: 'node.failed', node_id: 'turn-1', payload: { reason: timedOut ? 'timeout' : 'aborted_by_user', ...(timedOut ? { timeout_ms: timeoutMs } : {}) } });
        clearTimeout(timer);
        opts.signal?.removeEventListener('abort', onAbort);
        const total = await conversationUsage(harness, conv.id);
        const usage = total && {
          input: total.input - (usageBefore?.input ?? 0),
          output: total.output - (usageBefore?.output ?? 0),
          cacheRead: total.cacheRead - (usageBefore?.cacheRead ?? 0),
          cacheWrite: total.cacheWrite - (usageBefore?.cacheWrite ?? 0),
          totalTokens: total.totalTokens - (usageBefore?.totalTokens ?? 0),
          cost: { total: total.cost.total - (usageBefore?.cost.total ?? 0) },
        };
        emit({ type: 'run.finished', payload: { status, driver: 'myos-harness', usage: usage ?? null } });
        currentRunId = undefined;
        currentAbort = undefined;
        delegateUsed.delete(run_id);
        return { run_id, status, answer: '', events, usage };
      }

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

      const onProgress = (p: Progress) => {
        if (p.kind === 'compacted') emit({ type: 'context.compacted', payload: { trigger: p.trigger, blocking: p.blocking, attempt: p.attempt } });
        if (p.kind === 'tool') emit({ type: 'tool.called', payload: { name: p.name } });
        opts.onProgress?.(p);
      };
      // The watch is always attached: tool calls are observability, with or without a progress callback
      const stopWatch = await watchProgress(conv, BACKGROUND_CONTEXT, onProgress);

      // Newest entry before this turn: scanning stops there, so the previous turn's tools stay out
      let sinceId: string | undefined;
      try {
        const before: any = await conv.entries({ order: 'descending' } as any, 1, undefined, BACKGROUND_CONTEXT);
        sinceId = (before?.items ?? before?.entries ?? [])[0]?.id;
      } catch { /* 取不到就退回原行为 */ }

      let status: AskResult['status'] = 'ok';
      let answer = '';
      try {
        // entry.data is what the transcript shows: the user's own words, while the model message keeps the recall prefix
        // With images, content must be a block array (pi-ai's UserMessage.content accepts string or blocks)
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
          // Tools used this turn, taken from toolCall blocks in the assistant message
          const toolsUsed = (Array.isArray(last.content) ? last.content : [])
            .filter((b: any) => b?.type === 'toolCall')
            .map((b: any) => String(b.name ?? ''));
          answer = textOf(last.content);
          if (!answer.trim()) {
            status = 'failed';
            emit({ type: 'node.failed', node_id: 'turn-1', payload: { reason: 'empty_answer', stop_reason: last.stopReason } });
          } else {
            // Cost: catalog prices times this response's usage (pi-ai's calculateCost)
            const active = last.provider && last.model
              ? o.models.getModel(last.provider, last.model)
              : undefined;
            const cost = active && last.usage ? calculateCost(active, last.usage) : undefined;
            if (last.usage) lastUsage = last.usage;
            emit({
              type: 'node.succeeded',
              node_id: 'turn-1',
              payload: {
                cost: cost ? { total: cost.total, from_provider: cost.totalFromProvider ?? false } : null,
                // Full text: inline when short, blob beyond it (a silent 2000-char cut made replay lossy)
                ...(Buffer.byteLength(answer) <= 4000
                  ? { output: answer }
                  : { output: answer.slice(0, 2000), output_blob: store.blob(answer).hash, output_bytes: Buffer.byteLength(answer) }),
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
      opts.signal?.removeEventListener('abort', onAbort);
      if (stopWatch) await stopWatch();

      // Tool calls: the watch only sees "tool rounds in flight"; fast tools (grep/find/ls) finish between commits.
      // A transcript scan fills the gap, reading toolCalls from entries added this turn so the record always exists.
      try {
        const items = await entriesSince(conv, sinceId);
        // One ordered pass: calls and results stay paired by call id, which the watch alone cannot do.
        // Results are inline up to 2000 bytes and a blob beyond it, so the stream stays replayable.
        for (const ev of toolEventsFrom(items, sinceId)) {
          if (ev.kind === 'call') {
            emit({ type: 'tool.called', payload: { name: ev.name, args: ev.args, call_id: ev.callId ?? null, source: 'transcript' } });
            opts.onProgress?.({ kind: 'tool', name: ev.name, args: ev.args, callId: ev.callId });
            continue;
          }
          const bytes = Buffer.byteLength(ev.text);
          const inline = bytes <= 2000;
          const blob = inline ? undefined : store.blob(ev.text);
          emit({
            type: 'tool.result',
            payload: {
              name: ev.name,
              call_id: ev.callId ?? null,
              is_error: ev.isError,
              bytes,
              blocks: ev.blocks,
              ...(inline ? { text: ev.text } : { blob: blob!.hash, truncated: true }),
            },
          });
          opts.onProgress?.({ kind: 'toolResult', name: ev.name, text: ev.text, isError: ev.isError, callId: ev.callId });
        }
      } catch { /* 读不到转写不影响主流程 */ }

      const total = await conversationUsage(harness, conv.id);
      const usage = total && {
        input: total.input - (usageBefore?.input ?? 0),
        output: total.output - (usageBefore?.output ?? 0),
        cacheRead: total.cacheRead - (usageBefore?.cacheRead ?? 0),
        cacheWrite: total.cacheWrite - (usageBefore?.cacheWrite ?? 0),
        totalTokens: total.totalTokens - (usageBefore?.totalTokens ?? 0),
        cost: { total: total.cost.total - (usageBefore?.cost.total ?? 0) },
      };
      emit({ type: 'run.finished', payload: { status, driver: 'myos-harness', usage: usage ?? null } });
      currentRunId = undefined;
      currentAbort = undefined;
      delegateUsed.delete(run_id);

      // Side-channel export: sent only with an OTEL endpoint configured; failures print one stderr line and never affect the run
      const otlp = configFromEnv();
      if (otlp) {
        // Not awaited: a slow endpoint would add one timeout per turn (3s default). close() waits for it.
        pendingExport = exportTraces(events, otlp).catch((e) => ({ ok: false, error: String(e) })) as Promise<any>;
        void pendingExport.then((r: any) => {
          // It used to speak only under MYOS_OTEL_VERBOSE=1, so "never connected" stayed invisible.
          // Now each session warns at most once, including the backend's reason.
          if (r && r.ok === false && !otelWarned) {
            otelWarned = true;
            process.stderr.write(`[otel] 导出失败：${r.error}（后端可能没收到，用 MYOS_OTEL_VERBOSE=1 看更多）\n`);
          }
        });
      }

      return { run_id, status, answer, events, usage };
    },

    async sideQuestion(question: string, opts: { signal?: AbortSignal } = {}) {
      const { model } = await conv.agent(BACKGROUND_CONTEXT);
      if (!model) throw new Error('没有可用模型');
      const active = o.models.getModel(model.provider, model.modelId);
      if (!active) throw new Error(`模型不可用：${model.provider}/${model.modelId}`);
      const view: any = await conv.context(BACKGROUND_CONTEXT);
      const messages = [...(view?.messages ?? []), { role: 'user' as const, content: question }];
      // Direct model call, no durable submit: the answer returns to the caller and is never stored
      const msg = await o.models.completeSimple(active, { messages } as any, opts.signal ? { signal: opts.signal } as any : undefined);
      return textOf(msg?.content).trim();
    },

    async forkAt(entryId?: string) {
      const page: any = await conv.entries({ order: 'ascending' } as any, 200, undefined, BACKGROUND_CONTEXT);
      const items: any[] = page?.items ?? page?.entries ?? [];
      const userEntries = items.filter((it: any) => (it.model ?? []).some((m: any) => m?.role === 'user'));
      // Without an entry id the last user message is used, branching from there
      const at = entryId ?? userEntries[userEntries.length - 1]?.id;
      if (!at) throw new Error('这个会话还没有可分叉的消息');
      const forked = await conv.fork(at, { ownership: 'independent' } as any, BACKGROUND_CONTEXT);
      const newId = newSessionId();
      recordSession(o.home, { id: newId, convId: Number(forked.id), parent: id });
      return newId;
    },

    async delegate(requests: DelegateRequest[], rt: DelegateRuntime, context?: any) {
      const parentRunId = currentRunId;
      // Budget is per parent run, across every delegate call in it: two calls of five used to spend ten
      const used = delegateUsed.get(parentRunId) ?? 0;
      if (used + requests.length > MAX_DELEGATES_PER_RUN) {
        return requests.map((r) => ({
          task: r.task, tier: 'weak' as const, role: r.role, status: 'failed' as const, text: '',
          model: '?', error: `本次运行已委派 ${used} 个，再要 ${requests.length} 个超过上限 ${MAX_DELEGATES_PER_RUN}`,
        }));
      }
      delegateUsed.set(parentRunId, used + requests.length);
      // Started before the children run: a long delegation must be visible while it happens
      const runId = `r-${randomUUID().slice(0, 8)}`;
      store.append({
        type: 'run.started', run_id: runId,
        payload: { via: 'delegate', session: id, parent_run_id: parentRunId, count: requests.length },
      });
      const results = await Promise.all(requests.map((r) => runDelegate(r, rt, { harness, context, signal: currentAbort })));
      store.append({
        type: 'run.finished', run_id: runId,
        payload: { via: 'delegate', status: results.every((r) => r.status === 'ok') ? 'ok' : 'failed', parent_run_id: parentRunId, ...delegateEventPayload(results) },
      });
      return results;
    },

    async compact(instructions?: string) {
      const taskId = await conv.compact(instructions, BACKGROUND_CONTEXT);
      // Wait for the task: the outcome (not the newest entry in the table) says what happened.
      const settled: any = await harness.waitForTask(taskId, BACKGROUND_CONTEXT).catch(() => undefined);
      const outcome = settled?.state?.outcome;
      const finish = (status: CompactStatus, summaryChars = 0, error?: string) => {
        if (status !== 'noop') {
          store.append({
            type: 'context.compacted',
            run_id: `r-${randomUUID().slice(0, 8)}`,
            payload: { trigger: 'manual', instructions: instructions ?? null, status, summary_chars: summaryChars, ...(error ? { error } : {}) },
          });
        }
        return { status, summaryChars, ...(error ? { error } : {}) };
      };
      if (outcome?.status !== 'completed') {
        return finish('failed', 0, String(outcome?.error?.message ?? outcome?.status ?? 'unknown'));
      }
      // CompactionResult names what it wrote: an entry id, or a submission that still has to land.
      const result = outcome.result ?? {};
      let entryId: any = result.entryId;
      if (!entryId && result.submissionId) {
        const sub = await harness.submission(result.submissionId, BACKGROUND_CONTEXT);
        const placed: any = await sub?.wait(BACKGROUND_CONTEXT).catch(() => undefined);
        entryId = placed?.entry;
      }
      if (!entryId) return finish('noop'); // nothing to summarize: a no-op, not a success
      const comp = await findEntry(conv, entryId);
      if (!comp) return finish('failed', 0, '压缩条目没有出现在转写里');
      // The summary is durable's wrapper around our text: measure our text, not the wrapper.
      const wrapped = (comp.model ?? []).map((m: any) => textOf(m?.content)).join('');
      const summary = wrapped.replace(/^[\s\S]*?<summary>\n?/, '').replace(/\n?<\/summary>[\s\S]*$/, '');
      return finish('compacted', summary.length);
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
      const sum = (await conversationUsage(harness, conv.id)) as any;
      let input = 0, output = 0, cacheRead = 0, cacheWrite = 0, cost = 0;
      for (const u of [sum].filter(Boolean) as any[]) {
        input += u?.input ?? 0; output += u?.output ?? 0;
        cacheRead += u?.cacheRead ?? 0; cacheWrite += u?.cacheWrite ?? 0;
      }
      // The cost harness records depends on prices carried by the model;
      cost = sum?.cost?.total ?? 0;
      const last = lastUsage ?? {};
      return {
        input, output, cacheRead, cacheWrite, cost,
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
