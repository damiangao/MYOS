/**
 * host：起 agent 进程、喂一句、把 JSONL 事件流映射成 MYOS 事件（spec/adapter-pi.md）。
 * 不实现 agent loop——模型、上下文、工具都由 pi 决定。
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { mapPiStream, splitJsonl } from '../adapters/pi.ts';
import { EventStore, type Event } from '../store/events.ts';

export interface HostOptions {
  cwd: string;
  home: string;
  message: string;
  tools?: string;
  model?: string;
  sessionId?: string;
  /** 传给 pi 的额外参数（测试用：--offline / --no-tools） */
  extraArgs?: string[];
  timeoutMs?: number;
}

export interface HostResult {
  run_id: string;
  correlation_id: string;
  events: Event[];
  exitCode: number | null;
  stderr: string;
}

export async function hostOnce(opt: HostOptions): Promise<HostResult> {
  const store = new EventStore(opt.home);
  const run_id = `r-${randomUUID().slice(0, 8)}`;
  const correlation_id = `c-${randomUUID().slice(0, 8)}`;
  const sessionDir = join(opt.home, 'pi');
  mkdirSync(sessionDir, { recursive: true });

  const args = [
    '--mode', 'json',
    '--session-dir', sessionDir,
    '--session-id', opt.sessionId ?? `${basename(opt.cwd)}-${run_id}`,
    ...(opt.tools ? ['--tools', opt.tools] : []),
    ...(opt.model ? ['--model', opt.model] : []),
    ...(opt.extraArgs ?? []),
    '--', opt.message,
  ];

  const child = spawn('pi', args, { cwd: opt.cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  const records: any[] = [];
  let stderr = '';
  const events: Event[] = [];

  const emit = (e: { type: Event['type']; node_id?: string; payload: Record<string, unknown> }) =>
    events.push(store.append({ ...e, run_id, correlation_id }));

  emit({ type: 'run.started', payload: { via: 'host', cwd: opt.cwd, pi_session_dir: sessionDir } });

  const timer = opt.timeoutMs
    ? setTimeout(() => child.kill('SIGTERM'), opt.timeoutMs)
    : undefined;

  // pi 文档：严格按 LF 切分，readline 不适用（U+2028/U+2029 会被误认）
  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    buf += chunk;
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, '');
      buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      try { records.push(JSON.parse(line)); } catch { /* 不完整或非 JSON，忽略 */ }
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (c: string) => { stderr += c; });

  const exitCode = await new Promise<number | null>((res) => child.on('close', (c) => res(c)));
  if (timer) clearTimeout(timer);
  if (buf.trim()) { try { records.push(JSON.parse(buf)); } catch { /* ignore */ } }

  const mapped = mapPiStream(records);
  for (const m of mapped.events) {
    if (m.type === 'run.started') continue;          // 上面已发，避免重复
    if (m.type === 'run.finished') continue;         // 由退出码决定最终 status
    emit(m);
  }
  const finished = mapped.events.find((e) => e.type === 'run.finished');
  emit({
    type: 'run.finished',
    payload: {
      status: exitCode === 0 ? (finished?.payload.status ?? 'ok') : 'failed',
      exit_code: exitCode,
      turns: finished?.payload.turns ?? 0,
      usage: mapped.usage,
    },
  });

  return { run_id, correlation_id, events, exitCode, stderr };
}

function basename(p: string): string {
  const parts = p.replace(/\/+$/, '').split('/');
  return parts[parts.length - 1] || 'root';
}
