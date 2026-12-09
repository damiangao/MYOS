/** pi CLI driver（--mode json）。所有 pi 专有的东西都在这个文件里。 */
import { spawn } from 'node:child_process';
import { mapPiStream, splitJsonl } from '../../adapters/pi.ts';
import type { AgentDriver, DriverResult, DriverRunOptions } from '../driver.ts';

export const piCliDriver: AgentDriver = {
  name: 'pi-cli',
  async run(o: DriverRunOptions): Promise<DriverResult> {
    const args = [
      '--mode', 'json',
      '--session-dir', o.sessionDir,
      '--session-id', o.sessionId,
      ...(o.tools ? ['--tools', o.tools] : []),
      ...(o.model ? ['--model', o.model] : []),
      ...(o.extraArgs ?? []),
      '--', o.message,
    ];
    const child = spawn('pi', args, { cwd: o.cwd, stdio: ['ignore', 'pipe', 'pipe'] });

    let stderr = '';
    const records: any[] = [];
    const timer = o.timeoutMs ? setTimeout(() => child.kill('SIGTERM'), o.timeoutMs) : undefined;

    // pi 文档：严格按 LF 切分，readline 会把 U+2028/U+2029 误认成行边界
    let buf = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      buf += chunk;
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, '');
        buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        try { records.push(JSON.parse(line)); } catch { /* 半行或非 JSON */ }
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (c: string) => { stderr += c; });

    const exitCode = await new Promise<number | null>((res) => child.on('close', (c) => res(c)));
    if (timer) clearTimeout(timer);
    if (buf.trim()) { try { records.push(JSON.parse(buf)); } catch { /* ignore */ } }

    const mapped = mapPiStream(records);
    return { exitCode, stderr, events: mapped.events, usage: mapped.usage };
  },
};
