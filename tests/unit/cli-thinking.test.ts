import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));

test('/thinking 显示当前模型的档位，拒绝无效值，并保留会话设置', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'myos-thinking-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const out = execFileSync(process.execPath, [cli, '--plain', '--no-memory'], {
    cwd,
    env: { ...process.env, MYOS_HOME: join(cwd, 'home'), DEEPSEEK_API_KEY: 'unused', MYOS_NEXUS_KEY: 'unused' },
    input: [
      '/thinking', '/thinking medium', '/thinking invalid', '/thinking',
      '/thinking HIGH', '/thinking', '/new', '/thinking', '/thinking off', '/thinking',
      '/resume 0', '/thinking', '/reload', '/thinking', '',
    ].join('\n'),
    encoding: 'utf8',
    timeout: 10_000,
  });

  assert.match(out, /可用档位：off \/ low \/ high \/ max/);
  assert.match(out, /不支持的思考档位：medium/);
  assert.match(out, /不支持的思考档位：invalid/);
  assert.match(out, /思考档位已设为 high/);
  assert.deepEqual([...out.matchAll(/当前思考档位：(\w+)/g)].map((m) => m[1]), ['max', 'max', 'high', 'high', 'off', 'high', 'high']);
});

test('新会话用 profile 里的默认档位（weak=deepseek-flash → max）', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'myos-thinking-default-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const out = execFileSync(process.execPath, [cli, '--plain', '--no-memory'], {
    cwd,
    env: { ...process.env, MYOS_HOME: join(cwd, 'home'), DEEPSEEK_API_KEY: 'unused', MYOS_NEXUS_KEY: 'unused' },
    input: ['/thinking', ''].join('\n'),
    encoding: 'utf8',
    timeout: 10_000,
  });
  assert.match(out, /当前思考档位：max/);
  assert.match(out, /可用档位：off \/ low \/ high \/ max/);
});
