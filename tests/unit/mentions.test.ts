// @path 提及：带内容、有上限、二进制跳过，且记录带了哪些文件
import { test } from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expandMentions } from '../../src/harness/mentions.ts';

test('把 @文件 的内容带进消息，并记录文件', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'men-'));
  writeFileSync(join(cwd, 'a.ts'), 'export const a = 1;\n');
  const r = expandMentions('看下 @a.ts 是什么意思', cwd);
  assert.deepEqual(r.files, ['a.ts']);
  assert.match(r.text, /<file path="a\.ts">/);
  assert.match(r.text, /export const a = 1;/);
  assert.match(r.text, /看下 @a\.ts 是什么意思/, '原文保留');
});

test('不存在的文件跳过并说明原因', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'men2-'));
  const r = expandMentions('看下 @nope.ts', cwd);
  assert.deepEqual(r.files, []);
  assert.equal(r.skipped[0]?.reason, '不存在或不是文件');
  assert.equal(r.text, '看下 @nope.ts');
});

test('二进制按扩展名跳过', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'men3-'));
  writeFileSync(join(cwd, 'x.png'), 'not really png');
  const r = expandMentions('@x.png', cwd);
  assert.equal(r.skipped[0]?.reason, '二进制');
});

test('超过总字节上限时标 truncated', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'men4-'));
  writeFileSync(join(cwd, 'big.ts'), 'x'.repeat(30_000));
  const r = expandMentions('@big.ts', cwd, { maxFiles: 8, maxTotalChars: 10_000, maxFileChars: 24_000 });
  assert.equal(r.truncated, true);
  assert.deepEqual(r.files, []);
});
