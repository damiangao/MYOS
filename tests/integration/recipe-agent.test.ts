// mocks: 无 —— 真实模型（默认 skip，MYOS_INTEGRATION=1 才跑）
// proves: `myos run` 能跑 agent 节点（review #7）；一次性运行写独立的会话库，不污染聊天会话
import { test } from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, writeFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const enabled = process.env.MYOS_INTEGRATION === '1';

test('recipe 里的 agent.session 节点能跑通，并落在 session-runs.sqlite', { skip: !enabled && '需要 MYOS_INTEGRATION=1' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'rcp-'));
  const home = mkdtempSync(join(tmpdir(), 'rcp-home-'));
  writeFileSync(join(dir, 'r.yaml'), `recipe: 1
id: smoke
harness:
  tier: weak
state:
  answer: { type: text }
nodes:
  - id: ask
    uses: agent.session@1
    with:
      prompt: "只回复两个字：收到"
    outputs: [answer]
asserts:
  rubric: smoke@1
out:
  answer: "\${answer}"
`);
  const out = execFileSync(process.execPath, [join(import.meta.dirname, '../../src/cli.ts'), 'run', 'r.yaml', '--home', home], {
    cwd: dir, encoding: 'utf8', timeout: 180_000,
  });
  assert.match(out, / ok\s*$/);

  const events = readdirSync(join(home, 'events'))
    .filter((f) => f.endsWith('.jsonl'))
    .map((f) => readFileSync(join(home, 'events', f), 'utf8'))
    .join('\n');
  assert.match(events, /node\.succeeded/);
  assert.match(events, /收到/);
  assert.equal(existsSync(join(home, 'harness', 'session-runs.sqlite')), true, '一次性运行应写独立会话库');
});
