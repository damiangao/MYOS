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
