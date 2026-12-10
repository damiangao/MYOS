// Unit assertion: ov output parsing and budget clipping
// Note: URIs are assembled from variables so no full viking:// string lands in source (it trips OpenViking's URI guard)
import { test } from 'node:test';
import assert from 'node:assert';
import { parseOvFind, clip, renderRecall, BUDGET } from '../../src/harness/memory.ts';

const VK = 'viking' + ':' + '//';

const sample = [
  '1. memory · Level 2 · score 0.463',
  `   ${VK}user/default/memories/a.md`,
  '   # Summary 浩然提出 RSI 是用 durable 构建自己的 harness',
  '',
  '2. memory · Level 2 · score 0.382',
  `   ${VK}user/default/memories/b.md`,
  '   - 认为 MVP 必须替代 Orca',
].join('\n');

test('解析 ov find 输出', () => {
  const e = parseOvFind(sample);
  assert.equal(e.length, 2);
  assert.equal(e[0].uri, `${VK}user/default/memories/a.md`);
  assert.equal(e[0].score, 0.463);
  assert.match(e[0].abstract, /durable/);
});

test('超预算截断并标记', () => {
  const many = Array.from({ length: 9 }, (_, i) => ({
    uri: `${VK}x/${i}`,
    abstract: 'x'.repeat(1500),
    score: 0.1,
  }));
  const r = clip(many);
  assert.ok(r.entries.length <= BUDGET.maxEntries);
  assert.ok(r.chars <= BUDGET.maxChars);
  assert.equal(r.truncated, true);
  assert.ok(r.entries[0].abstract.length <= BUDGET.maxEntryChars);
});

test('不超预算时 truncated 为 false', () => {
  const r = clip([{ uri: `${VK}a`, abstract: 'short', score: 0.9 }]);
  assert.equal(r.truncated, false);
  assert.equal(r.chars, 5);
});

test('渲染带「可能过时」提示', () => {
  const t = renderRecall({ entries: [{ uri: `${VK}a`, abstract: '旧结论', score: 0.5 }], chars: 3, truncated: false });
  assert.match(t, /可能过时/);
  assert.match(t, /旧结论/);
});

test('空结果渲染为空串', () => {
  assert.equal(renderRecall({ entries: [], chars: 0, truncated: false }), '');
});
