// 单元断言：rubric 结构与分数计算（unknown 不是 0 分）
import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { parseRubric } from '../../src/eval/rubric.ts';
import { scoreRun } from '../../src/eval/score.ts';

const load = () => parseRubric(readFileSync(new URL('../../evalsets/rubrics/delivery-check.rubric.yaml', import.meta.url), 'utf8'));

test('示例 rubric 解析通过', () => {
  const r = load();
  assert.equal(r.items.length, 3);
  assert.equal(r.items[0].weight, 2);
});

test('缺 not_met 锚点被拒绝（无法判定不满足）', () => {
  const bad = ['rubric: 1', 'id: x', 'version: 1', 'items:', '  - id: a', '    question: q', '    anchors: { met: 是 }', '    evidence: [artifact.diff]'].join('\n');
  assert.throws(() => parseRubric(bad), /anchors/);
});

test('缺 evidence 被拒绝（没有证据规则就拒不了编造）', () => {
  const bad = ['rubric: 1', 'id: x', 'version: 1', 'items:', '  - id: a', '    question: q', '    anchors: { met: 是, not_met: 否 }'].join('\n');
  assert.throws(() => parseRubric(bad), /evidence/);
});

test('unknown 不计入分母，但过多则判无效', () => {
  const r = load();
  const s1 = scoreRun(r, { pagination: { value: 'met' }, empty_state: { value: 'not_met' }, deploy_order: { value: 'unknown' } });
  assert.equal(s1.unknownRate, 0.4);      // 权重 2/(2+1+2)
  assert.equal(s1.score, null);            // 超过 30% → 无效

  const s2 = scoreRun(r, { pagination: { value: 'met' }, empty_state: { value: 'not_met' }, deploy_order: { value: 'met' } });
  assert.equal(s2.unknownRate, 0);
  assert.equal(s2.score, (2 + 0 + 2) / 5);
});

test('零方差被标出（条目没有区分度）', () => {
  const r = load();
  const s = scoreRun(r, { pagination: { value: 'met' }, empty_state: { value: 'met' }, deploy_order: { value: 'met' } });
  assert.equal(s.degenerate, true);
  assert.equal(s.score, 1);
});
