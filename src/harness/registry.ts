/**
 * L2 策略层的装配点（spec/harness.md §1）。
 * 我们能改 harness 的地方都从这里进：系统提示分节、工具集、权限 hook。
 */
import { createRegistry, defineExtension, section, type Registry } from '@earendil-works/pi-durable';
import { CodingTools } from '@earendil-works/pi-durable/tools';

export interface HarnessPolicy {
  /** recipe 带来的额外系统提示（分节渲染，只发送变化的部分以保住 prompt cache） */
  rules?: string;
  /** 允许的工具名；undefined = 全部 */
  tools?: string[];
}

export function buildRegistry(policy: HarnessPolicy = {}): { registry: Registry; extensions: any[]; extensionNames: string[] } {
  const registry = createRegistry();
  registry.install(CodingTools);

  const ext = defineExtension({
    name: 'myos',
    sections: [
      section('myos-rules', () => policy.rules ?? '', { tag: false }),
    ],
  });
  registry.install(ext);

  return { registry, extensions: [CodingTools, ext], extensionNames: [CodingTools.name, ext.name] };
}
