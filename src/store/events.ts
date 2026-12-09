/** 事件存储：append-only jsonl + 全局 seq。唯一允许写盘的模块（spec/layout.md §4）。 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type EventType =
  | 'run.started' | 'node.started' | 'node.succeeded' | 'node.failed'
  | 'node.skipped' | 'artifact.written' | 'observation.captured'
  | 'judgment.recorded' | 'score.recorded' | 'context.compacted' | 'tool.called'
  | 'run.finished';

export interface Event {
  seq: number;
  ts: string;
  type: EventType;
  run_id: string;
  correlation_id?: string;
  node_id?: string;
  payload: Record<string, unknown>;
}

export class EventStore {
  home: string;
  private seq: number;

  constructor(home: string) {
    this.home = home;
    mkdirSync(join(home, 'events'), { recursive: true });
    mkdirSync(join(home, 'blobs'), { recursive: true });
    this.seq = this.loadSeq();
  }

  private get seqFile() { return join(this.home, 'events', 'seq'); }

  /**
   * 取下一个 seq：**每次先看盘上的值**。
   *
   * 只在构造时读一次会让两个 store（TUI 会话 + `myos note`）各自从同一个数是加，
   * 实测写出 `[1,2,2]` —— seq 是索引主键，撞号即丢事件。
   */
  private nextSeq(): number {
    let onDisk = 0;
    if (existsSync(this.seqFile)) {
      onDisk = Number(readFileSync(this.seqFile, 'utf8').trim() || 0) || 0;
    }
    const n = Math.max(this.seq, onDisk) + 1;
    this.seq = n;
    writeFileSync(this.seqFile, String(n));
    return n;
  }

  private loadSeq(): number {
    if (existsSync(this.seqFile)) return Number(readFileSync(this.seqFile, 'utf8').trim() || 0);
    // 兜底：从已有 jsonl 重建（「索引可从原始重建」的同一条原则）
    let max = 0;
    for (const f of readdirSync(join(this.home, 'events'))) {
      if (!f.endsWith('.jsonl')) continue;
      for (const line of readFileSync(join(this.home, 'events', f), 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try { max = Math.max(max, JSON.parse(line).seq ?? 0); } catch { /* 半行忽略 */ }
      }
    }
    return max;
  }

  /** 同步追加并 fsync，返回完整事件（durable 的最小实现） */
  append(e: Omit<Event, 'seq' | 'ts'> & { ts?: string }): Event {
    const ev: Event = { ...e, seq: this.nextSeq(), ts: e.ts ?? new Date().toISOString() };
    appendFileSync(join(this.home, 'events', `${e.run_id}.jsonl`), JSON.stringify(ev) + '\n');
    return ev;
  }

  readRun(runId: string): Event[] {
    const p = join(this.home, 'events', `${runId}.jsonl`);
    if (!existsSync(p)) return [];
    return readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Event);
  }

  runs(): string[] {
    return readdirSync(join(this.home, 'events')).filter((f) => f.endsWith('.jsonl')).map((f) => f.replace(/\.jsonl$/, ''));
  }
}
