// 单元断言：翻转率与 Krippendorff α 的计算正确
import { test } from 'node:test';
import assert from 'node:assert';
import { flipRate, krippendorffAlpha, alphaVerdict } from '../../src/eval/reliability.ts';

test('完全一致：翻转率 0，α = 1', () => {
  const trials = [{ a: 'met', b: 'not_met' }, { a: 'met', b: 'not_met' }, { a: 'met', b: 'not_met' }];
  const f = flipRate(trials, ['a', 'b']);
  assert.equal(f.flipRate, 0);
  assert.equal(krippendorffAlpha(trials), 1);
});

test('完全不一致：翻转率 1，α ≤ 0', () => {
  const trials = [{ a: 'met' }, { a: 'not_met' }, { a: 'partial' }];
  const f = flipRate(trials, ['a']);
  assert.equal(f.flipRate, 1);
  assert.ok(krippendorffAlpha(trials) <= 0);
});

test('部分一致：0 < α < 1', () => {
  // 8 个单元、3 个评分者，其中 1 个单元有 1 处分歧
  const base = ['met', 'met', 'met', 'met', 'not_met', 'not_met', 'not_met', 'not_met'];
  const flipped = [...base];
  flipped[0] = 'partial';
  const mk = (arr: string[]) => Object.fromEntries(arr.map((v, i) => [`u${i}`, v]));
  const trials = [base, flipped, base].map(mk);

  const f = flipRate(trials, Object.keys(trials[0]));
  assert.equal(f.flippedItems, 1);
  assert.equal(f.totalItems, 8);
  assert.equal(f.flipRate, 0.125);
  const a = krippendorffAlpha(trials);
  assert.ok(a > 0 && a < 1, `α=${a}`);
});

test('分布极度偏斜时 α 会掉到 0（已知性质，不是 bug）', () => {
  // 6 单元 3 评分者，只有 1 处分歧、且 17/18 都是同一个值：
  // 观测分歧率恰好等于随机分歧率 → α = 0
  const trials = [
    { a: 'met', b: 'met', c: 'met', d: 'met', e: 'not_met', f: 'met' },
    { a: 'met', b: 'met', c: 'met', d: 'met', e: 'met', f: 'met' },
    { a: 'met', b: 'met', c: 'met', d: 'met', e: 'met', f: 'met' },
  ];
  assert.equal(krippendorffAlpha(trials), 0);
});

test('缺席评分不参与计算', () => {
  const trials = [{ a: 'met' }, { a: 'met' }, {}];
  assert.equal(krippendorffAlpha(trials), 1);
});

test('判定分级：α 与翻转率共同决定', () => {
  assert.equal(alphaVerdict(0.9, 0), 'good');
  assert.equal(alphaVerdict(0.6, 0.1), 'weak');
  assert.equal(alphaVerdict(0.2, 0.5), 'unusable');
});
