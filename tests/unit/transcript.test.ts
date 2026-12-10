// Unit assertion: transcript to tool calls (review #8 + #12). Pure, no model and no disk.
import { test } from 'node:test';
import assert from 'node:assert';
import { toolCallsFrom, toolNamesOf } from '../../src/harness/transcript.ts';

const call = (name: string, args: object = {}) => ({ type: 'toolCall', name, arguments: args });
const entry = (id: string, names: string[]) => ({
  id,
  model: [{ role: 'assistant', content: names.map((n) => call(n)) }],
});

test('只取本轮新增：sinceId 之前的条目全部忽略', () => {
  const entries = [entry('e3', ['grep']), entry('e2', ['read']), entry('e1', ['bash'])];
  assert.deepEqual(toolNamesOf(toolCallsFrom(entries, 'e2')), ['grep']);
});

test('没有边界时会取到全部（旧行为，保留兼容）', () => {
  const entries = [entry('e2', ['grep']), entry('e1', ['read'])];
  // newest-first input -> oldest-first output
  assert.deepEqual(toolNamesOf(toolCallsFrom(entries)), ['read', 'grep']);
});

test('本轮没用工具就返回空', () => {
  const entries = [entry('e3', []), entry('e2', ['read'])];
  assert.deepEqual(toolCallsFrom(entries, 'e3'), []);
});

test('一条消息里多个工具调用按顺序', () => {
  const e = { id: 'e1', model: [{ content: [call('grep', { pattern: 'a' }), call('ls')] }] };
  const calls = toolCallsFrom([e]);
  assert.deepEqual(calls.map((c) => c.name), ['grep', 'ls']);
  assert.match(calls[0]!.args, /pattern/);
});

test('兼容 value.model 形状与畸形输入', () => {
  assert.deepEqual(toolCallsFrom([{ id: 'e1', value: { model: [{ content: [call('find')] }] } }]).map((c) => c.name), ['find']);
  assert.deepEqual(toolCallsFrom([{ id: 'x' }, {} as any, { id: 'y', model: 'not-an-array' as any }]), []);
});

// Tool results must be captured too, or the stream cannot replay what the model saw.
test('toolResultsFrom takes results this turn and reports errors', async () => {
  const { toolResultsFrom } = await import('../../src/harness/transcript.ts');
  const entry = (id: string, name: string, text: string, isError = false) => ({
    id,
    model: [{ role: 'toolResult', toolName: name, isError, content: [{ type: 'text', text }] }],
  });
  const entries = [entry('e3', 'grep', 'src/a.ts:1: hit'), entry('e2', 'read', 'old output'), entry('e1', 'grep', 'older')];
  const r = toolResultsFrom(entries, 'e2');
  assert.equal(r.length, 1);
  assert.equal(r[0]!.name, 'grep');
  assert.match(r[0]!.text, /hit/);
  assert.equal(r[0]!.isError, false);
});

// Calls and results must stay paired and ordered; results with no text (images) still count.
test('toolEventsFrom keeps order and pairing for empty-text results', async () => {
  const { toolEventsFrom } = await import('../../src/harness/transcript.ts');
  const entries = [
    { id: 'e1', model: [{ role: 'assistant', content: [{ type: 'toolCall', id: 'c1', name: 'read', arguments: { path: 'a' } }] }] },
    { id: 'e2', model: [{ role: 'toolResult', toolCallId: 'c1', toolName: 'read', isError: false, content: [{ type: 'image', data: 'x', mimeType: 'image/png' }] }] },
    { id: 'e3', model: [{ role: 'assistant', content: [{ type: 'toolCall', id: 'c2', name: 'grep', arguments: { pattern: 'x' } }] }] },
    { id: 'e4', model: [{ role: 'toolResult', toolCallId: 'c2', toolName: 'grep', isError: true, content: [{ type: 'text', text: 'no match' }] }] },
  ];
  const ev = toolEventsFrom(entries);
  assert.deepEqual(ev.map((e) => e.kind), ['call', 'result', 'call', 'result']);
  assert.equal(ev[0]!.kind === 'call' && ev[0]!.callId, 'c1');
  assert.equal(ev[1]!.kind === 'result' && ev[1]!.callId, 'c1');
  assert.equal(ev[1]!.kind === 'result' && ev[1]!.text, '');
  assert.deepEqual(ev[1]!.kind === 'result' && ev[1]!.blocks, ['image']);
  assert.equal(ev[3]!.kind === 'result' && ev[3]!.isError, true);
});

// Byte size, not character count, decides inline vs blob (1000 Chinese characters = 3000 bytes).
test('tool result byte threshold counts UTF-8 bytes', async () => {
  const { toolResultBytes } = await import('../../src/harness/transcript.ts');
  assert.equal(toolResultBytes('测'.repeat(1000)), 3000);
});
