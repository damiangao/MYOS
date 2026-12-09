// 单元断言：从 pi.live 里识别新增的压缩任务（去重、只报新增）
import { test } from 'node:test';
import assert from 'node:assert';
import { newCompactions } from '../../src/harness/stream.ts';

test('识别新增压缩任务', () => {
  const seen = new Set<string>();
  const live = { compactions: [{ taskId: 1, trigger: 'threshold', blocking: true, attempt: 1 }] };
  const p1 = newCompactions(live, seen);
  assert.equal(p1.length, 1);
  assert.deepEqual(p1[0], { kind: 'compacted', trigger: 'threshold', blocking: true, attempt: 1 });
  // 同一任务不重复报
  assert.equal(newCompactions(live, seen).length, 0);
  // 新任务照报
  live.compactions.push({ taskId: 2, trigger: 'overflow', blocking: false, attempt: 2 } as any);
  const p2 = newCompactions(live, seen);
  assert.equal(p2.length, 1);
  assert.equal((p2[0] as any).trigger, 'overflow');
});

test('没有 compactions 字段时不出错', () => {
  assert.deepEqual(newCompactions({}, new Set()), []);
  assert.deepEqual(newCompactions(undefined, new Set()), []);
});
