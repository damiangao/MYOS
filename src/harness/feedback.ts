/**
 * 判断采集（spec/judgment.md）。
 *
 * 「燃料是判断，不是日志」——事件流记录发生了什么，但**为什么不好**只有人能说。
 * 没有这个入口，试用 → 反馈 → 无法改进，链条在这里断掉。
 *
 * 三条约束：
 * 1. 原文永不改（`text` 原样存），结构化只是附加字段。
 * 2. 必须绑定到具体 run 与产出（否则以后无法回溯「哪一版因何被否」）。
 * 3. 写入后立刻可查（`myos feedback`），否则等于没记。
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { EventStore } from '../store/events.ts';

export interface NoteOptions {
  home: string;
  text: string;
  /** 绑定到哪次运行；省略时取该 home 最近一次 run */
  runId?: string;
  /** 针对产出的哪一段（可选，供以后做 case 时定位） */
  excerpt?: string;
  kind?: 'verdict' | 'note';
}

/**
 * 最近一次 run：**按文件修改时间**，不是按名字。
 *
 * run_id 是随机串（`r-` + 8 位 hex），`readdirSync` 的字典序与时间无关：
 * 实测存在更新的 `r-10…` 时，旧实现返回 `r-f0…`，判断就绑到了错的运行上。
 */
export function latestRunId(home: string): string | undefined {
  const dir = join(home, 'events');
  if (!existsSync(dir)) return undefined;
  let best: { id: string; mtime: number } | undefined;
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.jsonl')) continue;
    try {
      const m = statSync(join(dir, f)).mtimeMs;
      if (!best || m > best.mtime) best = { id: f.replace(/\.jsonl$/, ''), mtime: m };
    } catch { /* 文件刚被删掉 */ }
  }
  return best?.id;
}

/** 追加一条判断，返回事件与落点 */
export function addNote(o: NoteOptions): { runId: string; seq: number; inbox: string } {
  const runId = o.runId ?? latestRunId(o.home) ?? 'unbound';
  const store = new EventStore(o.home);
  const ev = store.append({
    type: 'judgment.recorded',
    run_id: runId,
    payload: {
      kind: o.kind ?? 'verdict',
      text: o.text,                 // 原文，永不归一
      target: { run_id: runId, excerpt: o.excerpt ?? null },
      confirmed: false,
      at: new Date().toISOString(),
    },
  });

  // 另一个入口：一条人读的 inbox，方便复盘时逐条勾
  const inboxDir = join(o.home, 'feedback');
  mkdirSync(inboxDir, { recursive: true });
  const inbox = join(inboxDir, 'inbox.jsonl');
  appendFileSync(inbox, JSON.stringify({
    ts: new Date().toISOString(), run_id: runId, text: o.text, excerpt: o.excerpt ?? null,
    status: 'open', seq: ev.seq,
  }) + '\n');
  return { runId, seq: ev.seq, inbox };
}

export interface FeedbackRow { ts: string; run_id: string; text: string; excerpt?: string | null; status: string }

export function readFeedback(home: string, limit = 20): FeedbackRow[] {
  const p = join(home, 'feedback', 'inbox.jsonl');
  if (!existsSync(p)) return [];
  const rows = readFileSync(p, 'utf8').split('\n').filter(Boolean)
    .map((l) => { try { return JSON.parse(l) as FeedbackRow; } catch { return null; } })
    .filter(Boolean) as FeedbackRow[];
  return rows.slice(-limit);
}
