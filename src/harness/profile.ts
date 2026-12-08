/** profile：tier → 具体模型的映射（spec/recipe-format.md §4、spec/harness.md §3） */
import { readFileSync } from 'node:fs';
import YAML from 'yaml';

export type Tier = 'strong' | 'weak' | 'local';
export interface ModelRef {
  provider: string;
  model: string;
  /** 直连中转时使用；缺省表示用 pi-ai 内置 provider 的默认地址 */
  baseUrl?: string;
  /** 'anthropic' 走 /v1/messages；缺省或 'openai' 走 /v1/chat/completions */
  protocol?: 'openai' | 'anthropic';
  /** 密钥所在的环境变量名。密钥本身永不进仓库 */
  apiKeyEnv?: string;
}

export interface Profile {
  profile: number;
  id: string;
  device?: string;
  tiers: Record<Tier, ModelRef | null>;
  judge: ModelRef;
  /** 可选：贵但更可靠的校准用 judge，不参与日常打分 */
  judge_calibrate?: ModelRef;
}

/** 模型族：只用于「judge 与 agent 不得同族」这条检查，是启发式，不是权威分类 */
export function familyOf(m: ModelRef): string {
  const n = m.model.toLowerCase();
  if (n.startsWith('claude')) return 'anthropic';
  if (n.startsWith('glm')) return 'zhipu';
  if (n.startsWith('minimax')) return 'minimax';
  if (n.startsWith('deepseek')) return 'deepseek';
  if (n.startsWith('gpt') || n.startsWith('o1') || n.startsWith('o3')) return 'openai';
  if (n.includes('qwen')) return 'qwen';
  return `${m.provider}:${n}`;
}

export interface ProfileProblem { code: string; message: string }

export function validateProfile(p: Profile): ProfileProblem[] {
  const out: ProfileProblem[] = [];
  if (p.profile !== 1) out.push({ code: 'format', message: 'profile 必须是 1' });
  if (!p.tiers?.weak) out.push({ code: 'tier', message: 'weak 档必须配置' });
  if (!p.tiers?.strong) out.push({ code: 'tier', message: 'strong 档必须配置' });
  if (!p.judge) out.push({ code: 'judge', message: 'judge 必须配置' });

  const judgeFamily = p.judge ? familyOf(p.judge) : null;
  for (const tier of ['weak', 'strong'] as const) {
    const m = p.tiers?.[tier];
    if (!m || !judgeFamily) continue;
    if (familyOf(m) === judgeFamily) {
      out.push({
        code: 'judge-family',
        message: `${tier} 与 judge 同族（${judgeFamily}）：judge 会偏爱自己的输出，比较结果不可信`,
      });
    }
  }
  if (p.tiers?.weak && p.tiers?.strong && familyOf(p.tiers.weak) === familyOf(p.tiers.strong)) {
    out.push({ code: 'tier-gap', message: 'weak 与 strong 同族，档位差可能不足以测出信号' });
  }
  return out;
}

export function loadProfile(path: string): Profile {
  const p = YAML.parse(readFileSync(path, 'utf8')) as Profile;
  const problems = validateProfile(p);
  if (problems.length) throw new Error(problems.map((x) => `[${x.code}] ${x.message}`).join('\n'));
  return p;
}

export function resolveTier(p: Profile, tier: Tier): ModelRef {
  const m = p.tiers[tier];
  if (!m) throw new Error(`tier "${tier}" 未配置模型（profile ${p.id}）`);
  return m;
}
