import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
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
      '/thinking HIGH', '/thinking', '/thinking off', '/thinking',
      '/reload', '/thinking', '',
    ].join('\n'),
    encoding: 'utf8',
    timeout: 10_000,
  });

  assert.match(out, /可用档位：minimal \/ low \/ medium \/ high \/ xhigh \/ max/);
  assert.match(out, /不支持的思考档位：invalid/);
  assert.match(out, /思考档位已设为 high/);
  // muse-ember hides off: setting off is rejected, level stays high (incl. after reload)
  assert.deepEqual([...out.matchAll(/当前思考档位：(\w+)/g)].map((m) => m[1]), ['max', 'medium', 'high', 'high', 'high']);
});

test('新会话用 profile 里的默认档位（weak=meta/muse-ember-1.1:free → max）', (t) => {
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
  assert.match(out, /可用档位：minimal \/ low \/ medium \/ high \/ xhigh \/ max/);
});

test('退出时打印可用的 resume 命令，用它能接着上次的会话', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'myos-resume-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = { ...process.env, MYOS_HOME: join(cwd, 'home'), DEEPSEEK_API_KEY: 'unused', MYOS_NEXUS_KEY: 'unused' };

  const first = execFileSync(process.execPath, [cli, '--plain', '--no-memory'], {
    cwd, env, encoding: 'utf8', timeout: 10_000,
    input: ['/thinking high', '/exit', ''].join('\n'),
  });
  const match = /myos --resume (\S+)/.exec(first);
  assert.ok(match, `退出时没打印 resume 命令：${first.slice(-300)}`);
  const id = match[1]!;
  assert.match(id, /^[0-9a-f]{8}$/, `会话 id 应该是一串短哈希，实际是 ${id}`);

  const second = execFileSync(process.execPath, [cli, '--plain', '--no-memory', '--resume', id], {
    cwd, env, encoding: 'utf8', timeout: 10_000,
    input: ['/thinking', ''].join('\n'),
  });
  assert.match(second, /当前思考档位：high/, '恢复会话后档位丢了');
});

test('会话 id 不接受不存在的值', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'myos-resume2-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const r = spawnSync(process.execPath, [cli, '--plain', '--no-memory', '--resume', 'deadbeef'], {
    cwd, env: { ...process.env, MYOS_HOME: join(cwd, 'home'), DEEPSEEK_API_KEY: 'unused' }, encoding: 'utf8', timeout: 10_000,
  });
  assert.equal(r.status, 3);
  assert.match((r.stderr ?? '') + (r.stdout ?? ''), /没有会话 deadbeef/);
});
