// Unit assertion: new compaction tasks are detected in pi.live (deduped, only new ones)
import { test } from 'node:test';
import assert from 'node:assert';
import { newCompactions } from '../../src/harness/stream.ts';

test('识别新增压缩任务', () => {
  const seen = new Set<string>();
  const live = { compactions: [{ taskId: 1, trigger: 'threshold', blocking: true, attempt: 1 }] };
  const p1 = newCompactions(live, seen);
  assert.equal(p1.length, 1);
  assert.deepEqual(p1[0], { kind: 'compacted', trigger: 'threshold', blocking: true, attempt: 1 });
  // the same task is not reported twice
  assert.equal(newCompactions(live, seen).length, 0);
  // a new task is still reported
  live.compactions.push({ taskId: 2, trigger: 'overflow', blocking: false, attempt: 2 } as any);
  const p2 = newCompactions(live, seen);
  assert.equal(p2.length, 1);
  assert.equal((p2[0] as any).trigger, 'overflow');
});

test('没有 compactions 字段时不出错', () => {
  assert.deepEqual(newCompactions({}, new Set()), []);
  assert.deepEqual(newCompactions(undefined, new Set()), []);
});
