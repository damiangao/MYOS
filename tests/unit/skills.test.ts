// 单元断言：skill 发现、frontmatter 解析、渐进披露（只列名字+描述）
import { test } from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discoverSkills, loadSkill, renderSkillList } from '../../src/harness/skills.ts';

function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), 'sk-'));
  mkdirSync(join(cwd, 'skills', 'alpha'), { recursive: true });
  writeFileSync(join(cwd, 'skills', 'alpha', 'SKILL.md'), [
    '---',
    'name: alpha',
    'description: >-',
    '  第一行描述',
    '  第二行继续',
    '---',
    '',
    '正文内容：做 A 再 B。',
  ].join('\n'));
  mkdirSync(join(cwd, '.claude', 'skills', 'beta'), { recursive: true });
  writeFileSync(join(cwd, '.claude', 'skills', 'beta', 'SKILL.md'), '---\nname: beta\ndescription: 简短描述\n---\nbeta 正文');
  return cwd;
}

test('发现项目级 skills（两个目录都读）', () => {
  const cwd = fixture();
  const found = discoverSkills(cwd).filter((s) => ['alpha', 'beta'].includes(s.name));
  assert.equal(found.length, 2);
});

test('多行 description 被拼成一句', () => {
  const cwd = fixture();
  const alpha = discoverSkills(cwd).find((s) => s.name === 'alpha')!;
  assert.match(alpha.description, /第一行描述 第二行继续/);
});

test('正文按需加载，不在清单里', () => {
  const cwd = fixture();
  const list = renderSkillList(discoverSkills(cwd).filter((s) => ['alpha', 'beta'].includes(s.name)));
  assert.match(list, /alpha: /);
  assert.ok(!list.includes('做 A 再 B'), '清单不应包含正文');
  assert.match(loadSkill(cwd, 'alpha')!.body, /做 A 再 B/);
});

test('不存在的技能返回 undefined', () => {
  assert.equal(loadSkill(fixture(), 'nope'), undefined);
});
