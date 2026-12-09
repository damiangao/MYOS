/** 无 TUI 的长驻 REPL（管道/远程/调试用）。与 TUI 共用同一个 HarnessSession。 */
import { createInterface } from 'node:readline';

export interface PlainOptions {
  title: string;
  ask: (text: string, onDelta: (d: string) => void, signal: AbortSignal) => Promise<{ ok: boolean; text: string; note?: string }>;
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
    if (text === '/exit' || text === '/q') break;
    ctl = new AbortController();
    let acc = '';
    try {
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
