/**
 * judge 可靠性测量（spec/rubrics.md §6）。
 * 分组必须对：单元 = 每个 case 的每个 rubric 条目；评分者 = 重跑轮次。
 * 把 case 轮次混排进同一层会把「不同 case 本就该不同」误算成翻转——
 * 这个错会让 α 和翻转率同时失真，且看起来还挺正常。
 */
import { judge, type Artifact } from './judge.ts';
import { flipRate, krippendorffAlpha, alphaVerdict, type FlipReport } from './reliability.ts';
import type { Rubric } from './rubric.ts';
import type { Models } from '@earendil-works/pi-ai';
import type { ModelRef } from '../harness/profile.ts';

export interface AlphaCase { id: string; artifacts: Artifact[] }

export interface AlphaReport {
  alpha: number;
  flip: FlipReport;
  verdict: 'good' | 'weak' | 'unusable';
  trials: number;
  cases: number;
  droppedTotal: number;
  tokensTotal: number;
}

export async function measureAlpha(
  models: Models,
  judgeRef: ModelRef,
  rubric: Rubric,
  cases: AlphaCase[],
  trials = 3,
): Promise<AlphaReport> {
  // raters[r] = 第 r 轮在所有单元（case.item）上的判定
  const raters: Record<string, string>[] = Array.from({ length: trials }, () => ({}));
  let droppedTotal = 0;
  let tokensTotal = 0;

  for (const c of cases) {
    for (let r = 0; r < trials; r++) {
      const out = await judge(models, judgeRef, rubric, c.artifacts);
      droppedTotal += out.dropped;
      tokensTotal += out.tokens ?? 0;
      for (const item of rubric.items) {
        const v = out.verdicts[item.id]?.value ?? 'unknown';
        raters[r][`${c.id}.${item.id}`] = v;
      }
    }
  }

  const unitIds = rubric.items.flatMap((it) => cases.map((c) => `${c.id}.${it.id}`));
  const alpha = krippendorffAlpha(raters);
  const flip = flipRate(raters, unitIds);
  return { alpha, flip, verdict: alphaVerdict(alpha, flip.flipRate), trials, cases: cases.length, droppedTotal, tokensTotal };
}
