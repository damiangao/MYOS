/** Long-lived REPL without a TUI (pipes, remote, debugging). Shares the same HarnessSession as the TUI. */
import { createInterface } from 'node:readline';
import { handleSlash, HELP } from './commands.ts';

import { addNote } from '../harness/feedback.ts';

export interface PlainOptions {
  title: string;
  /** Project home that judgements are written to */
  home: string;
  /** Session controls (/new /resume /model /thinking) */
  ctx?: {
    newSession: () => Promise<string>;
    resume: (id?: string) => Promise<string>;
    model: (name?: string) => Promise<string>;
    thinking: (level?: string) => Promise<string>;
    trust: () => Promise<string>;
    reload: () => Promise<string>;
  };
  ask: (
    text: string,
    onDelta: (d: string) => void,
    signal: AbortSignal,
    onTool?: (name: string, args?: string) => void,
    onToolResult?: (name: string, text: string, isError: boolean) => void,
  ) => Promise<{ ok: boolean; text: string; note?: string }>;
  onExit?: () => Promise<void> | void;
}

export async function startPlain(o: PlainOptions): Promise<void> {
  process.stdout.write(o.title + '\n');
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: false });
  let ctl: AbortController | undefined;

  process.on('SIGINT', () => { if (ctl) ctl.abort(); });

  for await (const line of rl) {
    const text = line.trim();
    if (!text) continue;
    ctl = new AbortController();
    let acc = '';
    try {
      const handled = await handleSlash(text, {
        ask: async (prompt) => { const r = await o.ask(prompt, (d) => { acc += d; process.stdout.write(d); }, ctl!.signal, undefined, (n, t, e) => process.stdout.write(`\n  ${t.split('\n')[0].slice(0, 120)}${e ? ' (error)' : ''}\n`)); if (r.note) process.stdout.write(`\n${r.note}`); process.stdout.write('\n'); },
        exit: async () => { await o.onExit?.(); process.exit(0); },
        state: () => process.stdout.write('（用 `myos state` 查看，或 /init 让 agent 维护）\n'),
        help: () => process.stdout.write(HELP + '\n'),
        newSession: async () => { process.stdout.write(((await o.ctx?.newSession()) ?? '不支持') + '\n'); },
        resume: async (n) => { process.stdout.write(((await o.ctx?.resume(n)) ?? '不支持') + '\n'); },
        reload: async () => { process.stdout.write(((await o.ctx?.reload()) ?? '不支持') + '\n'); },
        trust: async () => { process.stdout.write(((await o.ctx?.trust()) ?? '不支持') + '\n'); },
        model: async (name) => { process.stdout.write(((await o.ctx?.model(name)) ?? '不支持') + '\n'); },
        thinking: async (level) => { process.stdout.write(((await o.ctx?.thinking(level)) ?? '不支持') + '\n'); },
        fork: async () => { process.stdout.write(((await o.ctx?.fork()) ?? '不支持') + '\n'); },
        clone: async () => { process.stdout.write(((await o.ctx?.clone()) ?? '不支持') + '\n'); },
        tree: async () => { process.stdout.write(((await o.ctx?.tree()) ?? '不支持') + '\n'); },
        treeList: () => o.ctx?.treeList?.() ?? Promise.resolve([]),
        btw: async (q) => {
          process.stdout.write('旁问（不写入历史）：\n' + ((await o.ctx?.btw(q)) ?? '不支持') + '\n\n');
        },
        name: async (n) => { process.stdout.write(((await o.ctx?.name(n)) ?? '不支持') + '\n'); },
        session: async () => { process.stdout.write(((await o.ctx?.session()) ?? '不支持') + '\n'); },
        settings: async () => { process.stdout.write(((await o.ctx?.settings()) ?? '不支持') + '\n'); },
        hotkeys: async () => { process.stdout.write(((await o.ctx?.hotkeys()) ?? '不支持') + '\n'); },
        template: (name, args) => o.ctx?.template?.(name, args) ?? Promise.resolve(undefined),
        skillAsCommand: (name, args) => o.ctx?.skillAsCommand?.(name, args) ?? Promise.resolve(undefined),
        compact: async (i) => { process.stdout.write(((await o.ctx?.compact(i)) ?? '不支持') + '\n'); },
        copy: async () => { process.stdout.write(((await o.ctx?.copy()) ?? '不支持') + '\n'); },
        export: async (d) => { process.stdout.write(((await o.ctx?.export(d)) ?? '不支持') + '\n'); },
        note: (text) => {
          if (!text) { process.stdout.write('用法：/note 这里少了分页\n'); return; }
          const r = addNote({ home: o.home, text });
          process.stdout.write(`已记下（run=${r.runId}）\n`);
        },
      });
      if (handled) continue;
      const r = await o.ask(text, (d) => { acc += d; process.stdout.write(d); }, ctl.signal);
      if (acc && r.text.startsWith(acc)) process.stdout.write(r.text.slice(acc.length));
      else if (!acc) process.stdout.write(r.text);
      process.stdout.write(`\n${r.note ?? ''}\n\n`);
    } catch (e) {
      process.stdout.write(`失败：${(e as Error).message.slice(0, 200)}\n\n`);
    }
    ctl = undefined;
  }
  await o.onExit?.();
}
