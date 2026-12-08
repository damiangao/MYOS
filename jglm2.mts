import { readFileSync } from 'node:fs';
import { parseRubric } from './src/eval/rubric.ts';
import { judge } from './src/eval/judge.ts';
import { flipRate, krippendorffAlpha, alphaVerdict } from './src/eval/reliability.ts';
import { loadProfile } from './src/harness/profile.ts';
import { buildModels } from './src/harness/models.ts';

const rubric = parseRubric(readFileSync('evalsets/rubrics/delivery-check.rubric.yaml', 'utf8'));
const p = loadProfile('profiles/default.yaml');
const glmRef = {
  provider: 'nexus-glm', model: 'glm-5.3', protocol: 'anthropic' as const,
  baseUrl: 'https://nexusacc.itssx.com/api/claude_code/cc_glm', apiKeyEnv: 'MYOS_NEXUS_KEY',
};
const models = buildModels({ ...p, judge: glmRef as any });
const cases = [
  { id: 'c1', text: '用量页：按账号分页，默认创建时间倒序。空数据返回空数组与「暂无记录」。部署：先建表再发后端，回退删表。' },
  { id: 'c2', text: '用量页加一个列表。' },
  { id: 'c3', text: '用量统计看板：按天聚合，支持按账号筛选与导出 CSV。空账号时显示「暂无数据」。迁移脚本 migrations/0042.sql，先跑迁移再发布，回滚用 down migration。' },
];
const all: Record<string, string>[] = [];
for (const c of cases) {
  const row: string[] = [];
  for (let i = 0; i < 3; i++) {
    const r = await judge(models, glmRef as any, rubric, [{ id: 'artifact.design', kind: 'design', content: c.text }]);
    if (!r.ok) { console.log('ERR', r.error); break; }
    const v = Object.fromEntries(Object.entries(r.verdicts).map(([k, x]: any) => [k, x.value]));
    all.push(Object.fromEntries(Object.entries(v).map(([k, x]) => [`${c.id}.${k}`, x])) as any);
    row.push(rubric.items.map(it => `${it.id}:${v[it.id] ?? 'unknown'}`).join(' ') + (r.dropped ? ` dropped${r.dropped}` : ''));
  }
  console.log(c.id, '→', row.join(' | '));
}
const a = krippendorffAlpha(all);
const f = flipRate(all, [...new Set(all.flatMap(t => Object.keys(t)))]);
console.log(`glm-5.3  α=${a.toFixed(3)} 翻转=${(f.flipRate*100).toFixed(0)}% 判定=${alphaVerdict(a, f.flipRate)}`);
