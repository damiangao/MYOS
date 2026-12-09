#!/usr/bin/env node
/**
 * 端到端验证：同一批 case 跑两条臂，judge 打分，配对比较。
 * 用途：验证链路跑通 + 测量真实 token。不是出统计结论（n=10 << 785）。
 *
 * 两条性能铁律（2026-12-08 踩过）：
 * 1. 一律并发，不串行。judge 单次 28s，串行 20 次就是 9 分钟。
 * 2. 验证跑 1 轮打分。3 轮只在测 α 时用（H07 已单独做过），否则调用数白翻三倍。
 */
import { readFileSync } from 'node:fs';
import YAML from 'yaml';
import { loadProfile } from '../src/harness/profile.ts';
import { buildModels } from '../src/harness/models.ts';
import { runInHarness } from '../src/harness/run.ts';
import { parseRubric } from '../src/eval/rubric.ts';
import { judge } from '../src/eval/judge.ts';
import { scoreRun } from '../src/eval/score.ts';
import { compare, formatCompare, requiredN } from '../src/eval/compare.ts';
import { mapLimit } from '../src/util/pool.ts';
import type { CaseScore } from '../src/eval/compare.ts';

const evalset = YAML.parse(readFileSync('evalsets/req-design@1.yaml', 'utf8'));
const rubric = parseRubric(readFileSync('evalsets/rubrics/delivery-check.rubric.yaml', 'utf8'));
const profile = loadProfile('profiles/default.yaml');
const models = buildModels(profile);
const HOME = process.env.MYOS_HOME ?? '/tmp/myos-validate';
const AGENT_CONC = Number(process.env.AGENT_CONC ?? 4);
const JUDGE_CONC = Number(process.env.JUDGE_CONC ?? 6);
const instruction = '你是交付工程师。针对需求输出可直接执行的设计说明，条目式，含：分页/筛选、空态、命名、旧版兼容、部署顺序与回退、验证步骤。简短。';

const t0 = performance.now();
let agentTok = 0;
const LIMIT = Number(process.env.LIMIT ?? 0);
const cases = (evalset.cases as { id: string; input: string }[]).slice(0, LIMIT || undefined);

const jobs = cases.flatMap((c) => (['weak', 'strong'] as const).map((arm) => ({ c, arm })));
const results = await mapLimit(jobs, AGENT_CONC, async ({ c, arm }) => {
  const ref = profile.tiers[arm]!;
  const r = await runInHarness({
    // 每个 run 独立 home：并发下多个 Harness 不能共用同一个 sqlite（会抢锁、静默失败）
    home: `${HOME}/${arm}/${c.id}`, cwd: process.cwd(), input: String(c.input),
    model: { provider: ref.provider, modelId: ref.model }, models, instructions: instruction,
  });
  const u: any = (r.usage as any)?.models ?? {};
  const tok = Object.values(u).reduce((s: number, x: any) => s + (x?.totalTokens ?? 0), 0);
  return { ...c, arm, text: r.answer, tok, status: r.status };
});
for (const x of results) agentTok += x.tok;
const tAgent = (performance.now() - t0) / 1000;

const t1 = performance.now();
let judgeTok = 0;
const scored = await mapLimit(results, JUDGE_CONC, async (x) => {
  const j = await judge(models, profile.judge, rubric, [{ id: 'artifact.design', kind: 'design', content: x.text }]);
  judgeTok += j.tokens ?? 0;
  const s = scoreRun(rubric, j.verdicts);
  return { ...x, score: s.score, unknownRate: s.unknownRate, dropped: j.dropped, ok: j.ok, verdictCount: Object.keys(j.verdicts).length };
});
const tJudge = (performance.now() - t1) / 1000;

const base: CaseScore[] = [];
const head: CaseScore[] = [];
let dropped = 0;
for (const c of cases) {
  const w = scored.find((x) => x.id === c.id && x.arm === 'weak')!;
  const s = scored.find((x) => x.id === c.id && x.arm === 'strong')!;
  const fmt = (x: any) => x.status !== 'ok' ? `运行失败(${x.status})` : x.score === null
    ? `无效(u${(x.unknownRate * 100).toFixed(0)}%,v${x.verdictCount},d${x.dropped})`
    : `${x.score.toFixed(2)}(u${(x.unknownRate * 100).toFixed(0)}%)`;
  // 无效样本不参与比较：把 null 当 0 会把「测不到」污染成「很差」
  if (w.status !== 'ok' || s.status !== 'ok' || w.score === null || s.score === null) { dropped += 1; console.log(`${c.id}  跳过  flash=${fmt(w)}  sol=${fmt(s)}`); continue; }
  base.push({ caseId: c.id, score: w.score!, passed: w.score! >= 0.8 });
  head.push({ caseId: c.id, score: s.score!, passed: s.score! >= 0.8 });
  console.log(`${c.id}  flash=${fmt(w)}  sol=${fmt(s)}`);
}
console.log(`\n有效配对 ${base.length}/${cases.length}，因样本无效跳过 ${dropped}`);
const r = compare(base, head);
console.log('\n' + formatCompare(r, { base: 'flash(weak)', head: 'sol(strong)' }));
console.log(`\n耗时 agent ${tAgent.toFixed(0)}s / judge ${tJudge.toFixed(0)}s   并发 ${AGENT_CONC}/${JUDGE_CONC}`);
console.log(`tokens agent=${agentTok.toLocaleString()} judge=${judgeTok.toLocaleString()}`);
console.log(`达 5pp 需 n=${requiredN(5)}，本次 n=${r.n}`);
