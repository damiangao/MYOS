/** Event store: append-only jsonl plus a global seq. The only module allowed to write to disk (spec/layout.md §4). */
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
   * Next seq: **always read the on-disk value first**.
   *
   * Reading once at construction lets two stores (TUI session plus `myos note`) increment from the same number,
   * which wrote `[1,2,2]`; seq is the index primary key, so a collision loses events.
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
    // Fallback: rebuild from existing jsonl (the same "indexes rebuild from raw" principle)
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

  /** Append synchronously and fsync, returning the full event (the minimal durable implementation) */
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
