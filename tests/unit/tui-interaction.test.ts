// TUI habits aligned with pi: command completion, tool lines, footer
import { test } from 'node:test';
import assert from 'node:assert';
import { SlashAutocomplete, statusLine, toolLine, SLASH_COMMANDS } from '../../src/tui/interaction.ts';

test('打 / 时补全斜杠命令，打空格后不再弹', async () => {
  const p = new SlashAutocomplete();
  const all = await p.getSuggestions(['/'], 0, 1);
  assert.equal(all?.items.length, SLASH_COMMANDS.length);

  const m = await p.getSuggestions(['/mo'], 0, 3);
  assert.deepEqual(m?.items.map((i) => i.value), ['model']);

  assert.equal(await p.getSuggestions(['/model st'], 0, 9), null, '写参数时不该再弹命令');
  assert.equal(await p.getSuggestions(['帮我看看'], 0, 4), null, '不是斜杠开头就不补全');
});

test('补全后补上一个空格，可以直接接参数', async () => {
  const p = new SlashAutocomplete();
  const r = p.applyCompletion(['/mo'], 0, 3, { value: 'model', label: '/model' });
  assert.deepEqual(r.lines, ['/model ']);
  assert.equal(r.cursorCol, 7);
});

test('工具行带名字与关键参数，过长会截断', () => {
  assert.equal(toolLine('grep', '{"pattern":"createRegistry"}'), '⏺ grep  "pattern":"createRegistry"');
  assert.equal(toolLine('ls'), '⏺ ls');
  assert.ok(toolLine('read', 'x'.repeat(400)).length <= 130, '参数过长要截断');
});

test('状态行包含目录、模型与档位', () => {
  assert.equal(statusLine({ dir: 'relay-forge', model: 'weak(deepseek-flash)', thinking: 'max' }), 'relay-forge · weak(deepseek-flash) · thinking max');
  assert.equal(statusLine({ dir: 'x' }), 'x');
});

// Model name in the footer: include the tier when it matches, otherwise provider/model
test('modelLabel 优先显示档位', async () => {
  const { modelLabel } = await import('../../src/tui/interaction.ts');
  const profile = { tiers: { weak: { provider: 'deepseek', model: 'deepseek-flash' }, strong: { provider: 'nexus-codex', model: 'gpt-6.2-sol' }, local: null } };
  assert.equal(modelLabel(profile, { provider: 'deepseek', modelId: 'deepseek-flash' }), 'weak(deepseek-flash)');
  assert.equal(modelLabel(profile, { provider: 'nexus-codex', modelId: 'gpt-6.2-sol' }), 'strong(gpt-6.2-sol)');
  assert.equal(modelLabel(profile, { provider: 'nexus-opus', modelId: 'claude-opus-5-5' }), 'nexus-opus/claude-opus-5-5');
  assert.equal(modelLabel(profile, undefined), undefined);
});
