/**
 * L2 策略层的装配点（spec/harness.md §1）。
 * 我们能改 harness 的地方都从这里进：系统提示分节、工具集、权限 hook。
 */
import { createRegistry, defineExtension, section, hook, ToolTask, type Registry } from '@earendil-works/pi-durable';
import { createBashTool, createEditTool, createReadTool, createWriteTool } from '@earendil-works/pi-durable/tools';
import { discoverSkills, renderSkillList, createSkillTool } from './skills.ts';
import { createSearchTools } from './tools-search.ts';
import { loadExtensions } from './extensions.ts';

export interface HarnessPolicy {
  /** recipe 带来的额外系统提示（分节渲染，只发送变化的部分以保住 prompt cache） */
  rules?: string;
  /** 允许的工具名；undefined = 全部四个 */
  tools?: string[];
  /** 禁止的 shell 命令模式（正则源码）。命中即拦截，记 blocked。 */
  denyShell?: string[];
  /** 从中发现 skills 的目录（通常是 cwd）；给了才启用 skill 工具与清单 */
  cwd?: string;
  /** 项目级 skills 是否受信任（未授权时只用用户级） */
  trustProjectSkills?: boolean;
  /** 传 false 关闭 read 工具的图片缩放（测试或诊断用） */
  images?: boolean;
}

/**
 * 默认拦截规则（正则源码）。没有沙箱时这是唯一一道防线，所以逐段匹配：
 * 整串匹配时 `git -C . push` 会漏（中间有参数），`cat deploy.md` 会误伤（子串）。
 */
export const DEFAULT_DENY_SHELL = [
  // 只认 git 的 push 子命令位置：`git -C . push`、`git -c k=v push`；
  // 不认 `git commit -m "push button"`（那是提交信息里带 push）
  '\\bgit(\\s+-(C|c)\\s+\\S+)*\\s+push\\b',
  '\\bgit\\s+reset\\s+--hard\\b',
  '\\bgit\\s+clean\\s+-[a-z]*f',
  // rm 递归删除绝对路径 / 家目录 / 通配：参数可分开写（-r -f）、目标可带引号（"$HOME"）
  '\\brm\\s+(?=(?:.*\\s)?-[a-zA-Z]*[rR])(?:-\\S+\\s+)*["\']?(/|~|\\$\\{?HOME\\b|\\*)',
  '\\b(npm|yarn|pnpm)\\s+(run\\s+)?deploy\\b',
  '\\bterraform\\s+apply\\b',
  '\\bkubectl\\s+(apply|delete)\\b',
];

const segmentsOf = (cmd: string) => cmd.split(/\n|&&|\|\||;|\|/).map((s) => s.trim()).filter(Boolean);

/** 命中返回那条规则，否则 undefined。按 shell 分隔符逐段判定。 */
export function checkDeny(cmd: string, deny: RegExp[]): RegExp | undefined {
  for (const seg of segmentsOf(cmd)) for (const r of deny) if (r.test(seg)) return r;
  return undefined;
}

/**
 * read 工具的图片处理：直接用 pi-durable 提供的 Photon 实现（`./images/node`），
 * 不自己解码/缩放。没有它时，超过 provider 限制的图片会被原样发出去然后被拒。
 * 用 worker 线程准备图片（默认），避免大图把事件循环卡住一两秒。
 */
let imageProcessorPromise: Promise<any> | undefined;
async function imageProcessor(): Promise<any | undefined> {
  imageProcessorPromise ??= import('@earendil-works/pi-durable/images/node')
    .then((m: any) => m.createNodePhotonImages({ worker: true }))
    .catch(() => undefined);
  return imageProcessorPromise;
}

const ALL_TOOLS = (cwd?: string, images?: any) => [
  createReadTool(images ? { images } : undefined), createWriteTool(), createEditTool(), createBashTool(),
  // 对照 pi 的搜索三件套（2026-12-09）：没有它们模型只能用 bash 拼 grep -r
  ...(cwd ? createSearchTools(cwd) : []),
];

export async function buildRegistry(policy: HarnessPolicy = {}): Promise<{
  registry: Registry; extensions: any[]; extensionNames: string[];
  external: { name: string; tools: string[]; path: string }[];
  externalErrors: { path: string; message: string }[];
}> {
  const registry = createRegistry();
  const allow = policy.tools?.length ? new Set(policy.tools) : null;
  // 图片处理在 harness 装配时准备一次（首次会启动 Photon 的 worker）
  const images = policy.images === false ? undefined : await imageProcessor();
  const tools = ALL_TOOLS(policy.cwd, images).filter((t) => !allow || allow.has(t.name));

  // 权限：默认只有一条硬规则——shell 里不许出现对外副作用的命令（effects.md §5）
  const deny = (policy.denyShell ?? DEFAULT_DENY_SHELL).map((p) => new RegExp(p));

  // skills：清单进系统提示（便宜），正文靠 skill 工具按需取（渐进披露）
  const all = policy.cwd ? discoverSkills(policy.cwd) : [];
  const skills = policy.trustProjectSkills === false
    ? all.filter((s) => !policy.cwd || !s.path.startsWith(policy.cwd + '/'))
    : all;
  const skillList = renderSkillList(skills);
  if (skills.length) tools.push(createSkillTool(policy.cwd!, skills) as any);

  const code = defineExtension({ name: 'myos-tools', tools });
  const guard = defineExtension({
    name: 'myos-guard',
    sections: [
      section('myos-rules', () => policy.rules ?? '', { tag: false }),
      section('skills', () => skillList, { tag: false }),
    ],
    hooks: [
      hook(ToolTask, {
        beforeTool: (call: any) => {
          if (call?.name !== 'bash') return undefined;
          const cmd = String(call?.arguments?.command ?? '');
          const hit = checkDeny(cmd, deny);
          return hit ? { block: `命令被权限规则拦截（${hit.source}）` } : undefined;
        },
      }),
    ],
  });
  const extensions: any[] = [code, guard];
  const extensionNames: string[] = [code.name, guard.name];

  // 扩展点：让 agent 能给 MYOS 自己加工具（extensions.ts）
  const ext = policy.cwd
    ? await loadExtensions(policy.cwd, { allowProject: policy.trustProjectSkills !== false })
    : { loaded: [], errors: [] };
  const external: { name: string; tools: string[]; path: string }[] = [];
  for (const e of ext.loaded) {
    const ex = defineExtension({ name: `ext-${e.name}`, tools: e.tools });
    registry.install(ex);
    extensions.push(ex);
    extensionNames.push(ex.name);
    external.push({ name: e.name, tools: e.tools.map((t: any) => String(t?.name ?? '?')), path: e.path });
  }

  registry.install(code);
  registry.install(guard);

  return { registry, extensions, extensionNames, external, externalErrors: ext.errors };
}
