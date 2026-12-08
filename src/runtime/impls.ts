/** 节点实现注册表。L03 只需要 fake impl —— 证明调度正确，不证明模型能力。 */
export interface ImplContext {
  state: Record<string, unknown>;
  with: Record<string, unknown>;
  /** 节点声明的档位（strong|weak|local）；未声明时用 recipe.harness.tier */
  tier?: string;
  /** 运行时上下文：模型集合、profile、home、cwd（agent 类 impl 需要） */
  ctx?: unknown;
}
export interface Impl {
  name: string;
  version: number;
  run(ctx: ImplContext): Promise<Record<string, unknown>>;
}

const registry = new Map<string, Impl>();

export function register(impl: Impl): void {
  registry.set(`${impl.name}@${impl.version}`, impl);
}
export function get(uses: string): Impl | undefined {
  return registry.get(uses);
}

// --- L03 的 fake impls ---
register({ name: 'test.echo', version: 1, async run({ with: w }) { return { out: String(w.value ?? '') }; } });
register({ name: 'test.upper', version: 1, async run({ with: w }) { return { out: String(w.value ?? '').toUpperCase() }; } });
register({ name: 'test.fail', version: 1, async run() { throw new Error('故意失败'); } });
