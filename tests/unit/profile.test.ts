// 单元断言：profile 的 tier/judge 约束是机械检查，不靠人记
import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import YAML from 'yaml';
import { loadProfile, validateProfile, resolveTier, type Profile } from '../../src/harness/profile.ts';

const base = (): Profile => YAML.parse(readFileSync(new URL('../../profiles/default.yaml', import.meta.url), 'utf8'));

test('默认 profile 通过校验', () => {
  const p = base();
  assert.deepEqual(validateProfile(p), []);
  assert.equal(resolveTier(p, 'strong').model, 'gpt-6.2-sol');
  assert.equal(p.judge.model, 'grok-4.7');
  assert.equal(p.judge_calibrate?.model, 'claude-opus-5-5');
  assert.equal(resolveTier(p, 'weak').provider, 'deepseek');
});

test('judge 与 strong 同族时拒绝', () => {
  const p = base();
  // strong 是 gpt 系；把 judge 换成 gpt 系即同族
  p.judge = { provider: 'nexus-codex', model: 'gpt-6.2-sol' };
  const problems = validateProfile(p);
  assert.ok(problems.some((x) => x.code === 'judge-family'), JSON.stringify(problems));
});

test('weak 与 strong 同族时给出提示', () => {
  const p = base();
  p.tiers.strong = { provider: 'deepseek', model: 'deepseek-v4-pro' };
  const problems = validateProfile(p);
  assert.ok(problems.some((x) => x.code === 'tier-gap'), JSON.stringify(problems));
});

test('local 未配置时报错', () => {
  const p = base();
  assert.throws(() => resolveTier(p, 'local'), /未配置/);
});
