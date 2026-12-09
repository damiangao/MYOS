/**
 * L2 策略层的装配点（spec/harness.md §1）。
 * 我们能改 harness 的地方都从这里进：系统提示分节、工具集、权限 hook。
 */
import { createRegistry, defineExtension, section, hook, ToolTask, type Registry } from '@earendil-works/pi-durable';
import { createBashTool, createEditTool, createReadTool, createWriteTool } from '@earendil-works/pi-durable/tools';

export interface HarnessPolicy {
  /** recipe 带来的额外系统提示（分节渲染，只发送变化的部分以保住 prompt cache） */
  rules?: string;
  /** 允许的工具名；undefined = 全部四个 */
  tools?: string[];
  /** 禁止的 shell 命令模式（正则源码）。命中即拦截，记 blocked。 */
  denyShell?: string[];
}

const ALL_TOOLS = () => [createReadTool(), createWriteTool(), createEditTool(), createBashTool()];

export function buildRegistry(policy: HarnessPolicy = {}): { registry: Registry; extensions: any[]; extensionNames: string[] } {
  const registry = createRegistry();
  const allow = policy.tools?.length ? new Set(policy.tools) : null;
  const tools = ALL_TOOLS().filter((t) => !allow || allow.has(t.name));

  // 权限：默认只有一条硬规则——shell 里不许出现对外副作用的命令（effects.md §5）
  const deny = (policy.denyShell ?? ['\\bgit\\s+push\\b', '\\bgit\\s+reset\\s+--hard\\b', '\\b(rm\\s+-rf\\s+/)\\b', '\\bdeploy\\b'])
    .map((p) => new RegExp(p));

  const code = defineExtension({ name: 'myos-tools', tools });
  const guard = defineExtension({
    name: 'myos-guard',
    sections: [section('myos-rules', () => policy.rules ?? '', { tag: false })],
    hooks: [
      hook(ToolTask, {
        beforeTool: (call: any) => {
          if (call?.name !== 'bash') return undefined;
          const cmd = String(call?.arguments?.command ?? '');
          const hit = deny.find((r) => r.test(cmd));
          return hit ? { block: `命令被权限规则拦截（${hit.source}）` } : undefined;
        },
      }),
    ],
  });
  registry.install(code);
  registry.install(guard);

  return { registry, extensions: [code, guard], extensionNames: [code.name, guard.name] };
}
