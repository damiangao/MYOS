/**
 * 记忆召回（spec/memory.md）。
 *
 * 三条硬规则：
 * 1. 只进「首条 user 消息前缀」，不进系统提示——动态内容会毁掉 prompt cache。
 * 2. 有预算上限，超了截断且必须记录（不许静默截断）。
 * 3. 评测一律禁用（否则两条臂输入不同，分数不可比）。
 */
import { execFile } from 'node:child_process';

export interface MemoryEntry { uri: string; abstract: string; score: number }
export interface MemoryRecall {
  entries: MemoryEntry[];
  chars: number;
  truncated: boolean;
  error?: string;
}

export interface MemoryProvider {
  readonly name: string;
  recall(query: string, limit: number, timeoutMs?: number): Promise<MemoryRecall>;
}

export const BUDGET = {
  maxEntries: 5,
  maxChars: 4000,
  maxEntryChars: 1200,
  /** 相关性门槛：低于它就不算召回。空项目里没有相关记忆时，宁可什么都不给。 */
  minScore: 0.35,
};

const EMPTY = (error?: string): MemoryRecall => ({ entries: [], chars: 0, truncated: false, error });

/** `ov find` 的人读输出解析：脆弱，等上游给 --json 就换 */
export function parseOvFind(out: string): MemoryEntry[] {
  const entries: MemoryEntry[] = [];
  const blocks = out.split(/\n(?=\d+\.\s)/);
  for (const b of blocks) {
    const head = /score\s+([\d.]+)/.exec(b);
    const uri = /(viking:\/\/\S+)/.exec(b);
    if (!uri) continue;
    const lines = b.split('\n');
    const uriIdx = lines.findIndex((l) => l.includes(uri[1]));
    const abstract = lines.slice(uriIdx + 1).join(' ').replace(/\s+/g, ' ').trim();
    entries.push({ uri: uri[1], abstract, score: head ? Number(head[1]) : 0 });
  }
  return entries;
}

export function clip(entries: MemoryEntry[]): MemoryRecall {
  const kept: MemoryEntry[] = [];
  let chars = 0;
  let truncated = false;
  for (const e of entries.slice(0, BUDGET.maxEntries)) {
    const body = e.abstract.length > BUDGET.maxEntryChars ? e.abstract.slice(0, BUDGET.maxEntryChars) : e.abstract;
    if (e.abstract.length > BUDGET.maxEntryChars) truncated = true;
    if (chars + body.length > BUDGET.maxChars) { truncated = true; break; }
    kept.push({ ...e, abstract: body });
    chars += body.length;
  }
  if (entries.length > kept.length) truncated = true;
  return { entries: kept, chars, truncated };
}

export class OpenVikingMemory implements MemoryProvider {
  readonly name = 'openviking';
  // 注意：Node 的类型剥离不支持构造函数参数属性（`private readonly x`），必须显式声明字段
  private readonly bin: string;
  constructor(bin = 'ov') { this.bin = bin; }

  async recall(query: string, limit = BUDGET.maxEntries, timeoutMs = 20_000): Promise<MemoryRecall> {
    return new Promise((resolve) => {
      execFile(this.bin, ['find', '-n', String(limit), '--context-type', 'memory', '-t', String(BUDGET.minScore), query], { timeout: timeoutMs, maxBuffer: 1 << 20 },
        (err, stdout) => {
          if (err) return resolve(EMPTY(err.message.slice(0, 200)));
          // 再过一道门槛：命令行阈值之外，客户端也过滤一次（防止后端忽略 -t）
          const entries = parseOvFind(stdout).filter((e) => e.score >= BUDGET.minScore);
          if (!entries.length) return resolve(EMPTY('no relevant results'));
          resolve(clip(entries));
        });
    });
  }
}

/** 评测用：什么都不召回，但保留接口形状 */
export const NoMemory: MemoryProvider = { name: 'none', async recall() { return EMPTY(); } };

export function renderRecall(r: MemoryRecall): string {
  if (!r.entries.length) return '';
  const body = r.entries.map((e, i) => `${i + 1}. [${e.score.toFixed(2)}] ${e.abstract}`).join('\n');
  return `以下是与本次任务相关的既往记录（仅供参照，可能过时）：\n${body}\n\n---\n\n`;
}
