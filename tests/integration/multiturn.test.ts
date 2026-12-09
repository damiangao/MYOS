// mocks: 无 —— 真实模型（默认 skip）
// proves: 同一个 home 连续两次 chat 共享上下文（root conversation 复用）
import { test } from 'node:test';
import assert from 'node:assert';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadProfile } from '../../src/harness/profile.ts';
import { buildModels } from '../../src/harness/models.ts';
import { runInHarness } from '../../src/harness/run.ts';

const enabled = process.env.MYOS_INTEGRATION === '1';

test('多轮：第二轮能记住第一轮', { skip: enabled ? false : '需要 MYOS_INTEGRATION=1' }, async () => {
  const p = loadProfile('profiles/default.yaml');
  const models = buildModels(p);
  const home = mkdtempSync(join(tmpdir(), 'myos-mt-'));
  const base = {
    home, cwd: home, models,
    model: { provider: p.tiers.weak!.provider, modelId: p.tiers.weak!.model },
  };
  const r1 = await runInHarness({ ...base, input: '记住一个数字：7391。只回复 OK。' });
  assert.equal(r1.status, 'ok', r1.answer.slice(0, 200));
  const r2 = await runInHarness({ ...base, input: '刚才那个数字是多少？只回复数字。' });
  assert.equal(r2.status, 'ok');
  assert.match(r2.answer, /7391/, `第二轮没记住：${r2.answer.slice(0, 120)}`);
});
