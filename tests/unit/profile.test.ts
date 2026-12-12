// Unit assertion: profile tier/judge constraints are checked mechanically, not remembered
import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import YAML from 'yaml';
import { loadProfile, validateProfile, resolveTier, type Profile } from '../../src/harness/profile.ts';

const base = (): Profile => YAML.parse(readFileSync(new URL('../../profiles/default.yaml', import.meta.url), 'utf8'));

test('默认 profile 通过校验', () => {
  const p = base();
  // weak and strong are both gpt models now: tier-gap is a warning, not a load error
  assert.deepEqual(validateProfile(p), [{ code: 'tier-gap', message: 'weak 与 strong 同族，档位差可能不足以测出信号', severity: 'warn' }]);
  assert.equal(resolveTier(p, 'strong').model, 'gpt-6.3-astra');
  assert.equal(p.judge.model, 'grok-4.7');
  assert.equal(p.judge_calibrate?.model, 'claude-opus-5-5');
  assert.equal(resolveTier(p, 'weak').provider, 'nexus-codex');
});

test('judge 与 strong 同族时拒绝', () => {
  const p = base();
  // strong is a gpt model; switching the judge to a gpt model makes them the same family
  p.judge = { provider: 'nexus-codex', model: 'gpt-6.2-sol' };
  const problems = validateProfile(p);
  assert.ok(problems.some((x) => x.code === 'judge-family'), JSON.stringify(problems));
});

test('weak 与 strong 同族时给出提示', () => {
  const p = base();
  // weak as a gpt model shares a family with strong (astra)
  p.tiers.weak = { provider: 'nexus-codex', model: 'gpt-6.2-sol' };
  const problems = validateProfile(p);
  assert.ok(problems.some((x) => x.code === 'tier-gap'), JSON.stringify(problems));
});

test('local 未配置时报错', () => {
  const p = base();
  assert.throws(() => resolveTier(p, 'local'), /未配置/);
});
