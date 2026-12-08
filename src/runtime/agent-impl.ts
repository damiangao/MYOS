/**
 * `agent.session@1`：一个 recipe 节点 = 一次 harness 会话。
 * 这是 recipe 与 L2 harness 的接缝：节点只声明 tier，具体模型由 profile 决定。
 */
import { register } from './impls.ts';
import { runInHarness } from '../harness/run.ts';
import { resolveTier, type Profile, type Tier } from '../harness/profile.ts';
import type { Models } from '@earendil-works/pi-ai';

export interface AgentRuntime {
  models: Models;
  profile: Profile;
  home: string;
  cwd: string;
}

function isRuntime(x: unknown): x is AgentRuntime {
  return !!x && typeof x === 'object' && 'models' in x && 'profile' in x;
}

register({
  name: 'agent.session',
  version: 1,
  async run({ with: w, tier, ctx }) {
    if (!isRuntime(ctx)) throw new Error('agent.session 需要运行时上下文（models/profile/home/cwd）');
    const tierName = (w.tier as Tier | undefined) ?? (tier as Tier | undefined) ?? 'weak';
    const ref = resolveTier(ctx.profile, tierName);
    const prompt = String(w.prompt ?? w.input ?? '');
    const r = await runInHarness({
      home: ctx.home,
      cwd: (w.cwd as string) ?? ctx.cwd,
      input: prompt,
      model: { provider: ref.provider, modelId: ref.model },
      models: ctx.models,
      instructions: typeof w.instructions === 'string' ? w.instructions : undefined,
      policy: { rules: typeof w.rules === 'string' ? w.rules : undefined },
    });
    return { out: r.answer, usage: r.usage, harness_run: r.run_id };
  },
});
