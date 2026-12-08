/**
 * judge：用模型按 rubric 打分（spec/rubrics.md §5）。
 * 铁律：每条判定必须带 evidence_refs，且只能引用给定的证据 id；引不到的一律丢弃并计数。
 */
import type { Models } from '@earendil-works/pi-ai';
import type { ModelRef } from '../harness/profile.ts';
import type { Rubric, Verdict } from './rubric.ts';
import type { Verdicts } from './score.ts';

export interface Artifact { id: string; kind: string; content: string }

export interface JudgeResult {
  verdicts: Verdicts;
  dropped: number;              // 无效判定数（无证据 / 未知条目 / 非法值）
  raw: string;
  ok: boolean;
  error?: string;
  /** 本次打分的 token 用量，供预算记账（金额按 profile 价目表算） */
  tokens?: number;
}

const VALUES: Verdict[] = ['met', 'partial', 'not_met', 'unknown'];

export function buildJudgePrompt(rubric: Rubric, artifacts: Artifact[]): { system: string; user: string } {
  const items = rubric.items.map((it) => ({
    id: it.id,
    question: it.question,
    anchors: it.anchors,
    evidence_allowed: it.evidence,
    requires_real: it.requiresReal ?? false,
  }));
  return {
    system: [
      '你是一个严格的评审员。只依据给出的证据判定，不得推测。',
      '如果证据不足以判断，value 必须是 "unknown"——不要为了给出结论而编造。',
      '每条判定必须给 evidence_refs，值必须来自给出的证据 id（如 artifact.design）。',
      '只输出 JSON，不要解释。格式：{"verdicts":[{"item_id":"...","value":"met|partial|not_met|unknown","evidence_refs":["..."]}]}',
    ].join('\n'),
    user: JSON.stringify({ rubric: { id: rubric.id, version: rubric.version }, items, artifacts }, null, 2),
  };
}

export function parseJudgeOutput(raw: string, rubric: Rubric, allowedEvidence: Set<string>): JudgeResult {
  const verdicts: Verdicts = {};
  let dropped = 0;
  const text = raw.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { verdicts: {}, dropped, raw, ok: false, error: '输出不是 JSON' };
  }
  const list = Array.isArray(parsed?.verdicts) ? parsed.verdicts : [];
  const ids = new Set(rubric.items.map((i) => i.id));

  for (const v of list) {
    const itemId = v?.item_id;
    const value = v?.value as Verdict;
    const refs: string[] = Array.isArray(v?.evidence_refs) ? v.evidence_refs : [];
    if (!ids.has(itemId) || !VALUES.includes(value)) { dropped += 1; continue; }
    if (value !== 'unknown' && refs.length === 0) { dropped += 1; continue; }        // 无证据
    if (refs.some((r) => !allowedEvidence.has(r))) { dropped += 1; continue; }        // 编造来源
    verdicts[itemId] = { value, evidence_refs: refs };
  }
  return { verdicts, dropped, raw, ok: true };
}

export async function judge(
  models: Models,
  ref: ModelRef,
  rubric: Rubric,
  artifacts: Artifact[],
): Promise<JudgeResult> {
  const model = models.getModel(ref.provider, ref.model);
  if (!model) return { verdicts: {}, dropped: 0, raw: '', ok: false, error: `judge 模型不存在：${ref.provider}/${ref.model}` };
  const { system, user } = buildJudgePrompt(rubric, artifacts);
  const allowed = new Set(artifacts.map((a) => a.id));
  try {
    const r: any = await models.complete(model, {
      systemPrompt: system,
      messages: [{ role: 'user', content: user, timestamp: Date.now() }],
    } as any, {});
    const raw = Array.isArray(r.content)
      ? r.content.filter((b: any) => b.type === 'text').map((b: any) => b.text).join('')
      : String(r.content ?? '');
    const out = parseJudgeOutput(raw, rubric, allowed);
    return { ...out, raw, tokens: r?.usage?.totalTokens ?? 0 };
  } catch (e) {
    return { verdicts: {}, dropped: 0, raw: '', ok: false, error: (e as Error).message };
  }
}
