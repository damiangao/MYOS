import { readFileSync } from 'node:fs';
import { loadProfile } from './src/harness/profile.ts';
import { buildModels } from './src/harness/models.ts';
import { parseRubric } from './src/eval/rubric.ts';
import { buildJudgePrompt } from './src/eval/judge.ts';
const p = loadProfile('profiles/default.yaml'); const models = buildModels(p);
const rubric = parseRubric(readFileSync('evalsets/rubrics/delivery-check.rubric.yaml','utf8'));
const m = models.getModel(p.judge.provider, p.judge.model)!;
const { system, user } = buildJudgePrompt(rubric, [{id:'artifact.design',kind:'design',content:'按账号分页，默认倒序。'}]);
for (const opts of [{}, { reasoningEffort: 'low' }, { thinkingLevel: 'off' }, { maxTokens: 400 }]) {
  const t = performance.now();
  try {
    const r: any = await models.complete(m, { systemPrompt: system, messages: [{ role:'user', content: user, timestamp: Date.now() }] } as any, opts as any);
    console.log(JSON.stringify(opts).padEnd(26), ((performance.now()-t)/1000).toFixed(1)+'s', 'tok='+r?.usage?.totalTokens);
  } catch (e) { console.log(JSON.stringify(opts).padEnd(26), 'ERR', (e as Error).message.slice(0,80)); }
}
