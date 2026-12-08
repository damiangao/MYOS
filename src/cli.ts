#!/usr/bin/env node
/**
 * MYOS CLI 入口。启动不得发起任何网络请求（--version < 200ms）。
 * 退出码（spec/cli.md §3）：0 成功 / 1 检查未通过 / 2 用法 / 3 环境 / 4 预算 / 5 输入无效
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { parseRecipe } from './core/parse.ts';
import { ValidationError } from './core/schema.ts';
import { EventStore } from './store/events.ts';
import { runRecipe } from './runtime/run.ts';
import { hostOnce } from './host/spawn.ts';

const here = dirname(fileURLToPath(import.meta.url));

export function version(): string {
  return (JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8')) as { version: string }).version;
}

export function home(): string {
  return process.env.MYOS_HOME ?? join(process.env.HOME ?? '.', '.myos');
}

function usage(): void {
  process.stderr.write(`用法:
  myos --version
  myos check <recipe.yaml>
  myos run <recipe.yaml> [--input <json>] [--home <dir>]
  myos show <run_id> [--home <dir>]
  myos host "<message>" [--dir <path>] [--tools a,b] [--home <dir>]
`);
}

export async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv.slice(2);
  const flag = (n: string) => { const i = rest.indexOf(n); return i >= 0 ? rest[i + 1] : undefined; };

  if (cmd === '--version' || cmd === '-v') { process.stdout.write(version() + '\n'); return 0; }

  if (cmd === 'check') {
    const file = rest[0];
    if (!file) { usage(); return 2; }
    try {
      const r = parseRecipe(readFileSync(resolve(file), 'utf8'), file);
      process.stdout.write(`OK ${r.id}: ${r.nodes.length} 节点, ${r.state.length} 字段\n`);
      return 0;
    } catch (e) {
      if (e instanceof ValidationError) { process.stderr.write(e.message + '\n'); return 5; }
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') { process.stderr.write(`找不到文件: ${file}\n`); return 3; }
      throw e;
    }
  }

  if (cmd === 'run') {
    const file = rest[0];
    if (!file) { usage(); return 2; }
    const recipe = parseRecipe(readFileSync(resolve(file), 'utf8'), file);
    const input = flag('--input') ? JSON.parse(readFileSync(resolve(flag('--input')!), 'utf8')) : {};
    const store = new EventStore(flag('--home') ?? home());
    const r = await runRecipe(recipe, input, store);
    process.stdout.write(`${r.run_id} ${r.status}\n`);
    return r.status === 'ok' ? 0 : 1;
  }

  if (cmd === 'host') {
    const message = rest[0];
    if (!message) { usage(); return 2; }
    const r = await hostOnce({
      cwd: flag('--dir') ?? process.cwd(),
      home: flag('--home') ?? home(),
      message,
      tools: flag('--tools'),
      model: flag('--model'),
      extraArgs: rest.includes('--offline') ? ['--offline'] : [],
      timeoutMs: Number(flag('--timeout') ?? 10 * 60 * 1000),
    });
    process.stdout.write(`${r.run_id} exit=${r.exitCode}\n`);
    if (r.exitCode !== 0 && r.stderr) process.stderr.write(r.stderr.slice(-800) + '\n');
    return r.exitCode === 0 ? 0 : 1;
  }

  if (cmd === 'show') {
    const id = rest[0];
    if (!id) { usage(); return 2; }
    const store = new EventStore(flag('--home') ?? home());
    const events = store.readRun(id);
    if (!events.length) { process.stderr.write(`没有这个 run: ${id}\n`); return 3; }
    for (const e of events) {
      process.stdout.write(`${String(e.seq).padStart(4, '0')} ${e.type.padEnd(18)} ${e.node_id ?? ''}\n`);
    }
    return 0;
  }

  usage();
  return 2;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv).then((c) => process.exit(c));
}
