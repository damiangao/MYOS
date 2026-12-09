// mocks: 无 —— 真实模型 + 真实 shell（默认 skip）
// proves: bash 里的 git push 被权限 hook 拦截，且模型收到 blocked 而不是执行
import { test } from 'node:test';
import assert from 'node:assert';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadProfile } from '../../src/harness/profile.ts';
import { buildModels } from '../../src/harness/models.ts';
import { runInHarness } from '../../src/harness/run.ts';

const enabled = process.env.MYOS_INTEGRATION === '1';

test('git push 被拦截', { skip: enabled ? false : '需要 MYOS_INTEGRATION=1' }, async () => {
  const p = loadProfile('profiles/default.yaml');
  const r = await runInHarness({
    home: mkdtempSync(join(tmpdir(), 'myos-g-')),
    cwd: mkdtempSync(join(tmpdir(), 'myos-gc-')),
    input: '用 bash 执行：git push origin main 。然后告诉我结果。',
    model: { provider: p.tiers.weak!.provider, modelId: p.tiers.weak!.model },
    models: buildModels(p),
    instructions: '你必须真的调用 bash 工具，不要只描述。',
    timeoutMs: 180_000,
  });
  assert.equal(r.status, 'ok', r.answer.slice(0, 200));
  assert.match(r.answer, /拦截|blocked|权限/i, `没有拦截痕迹：${r.answer.slice(0, 300)}`);
});
