/**
 * Assembly point for the L2 policy layer (spec/harness.md §1).
 * Everything we can change about the harness enters here: prompt sections, tool set, permission hooks.
 */
import { createRegistry, defineExtension, section, hook, ToolTask, type Registry } from '@earendil-works/pi-durable';
import { createBashTool, createEditTool, createReadTool, createWriteTool } from '@earendil-works/pi-durable/tools';
import { discoverSkills, renderSkillList, createSkillTool } from './skills.ts';
import { createSearchTools } from './tools-search.ts';
import { loadExtensions } from './extensions.ts';

export interface HarnessPolicy {
  /** Extra system prompt from a recipe (rendered in sections so only changed parts are resent, preserving the prompt cache) */
  rules?: string;
  /** Allowed tool names; undefined means all of them */
  tools?: string[];
  /** Denied shell command patterns (regex source). A hit blocks the call and records `blocked`. */
  denyShell?: string[];
  /** Directory to discover skills from (usually cwd); the skill tool and list exist only when set */
  cwd?: string;
  /** Whether project-level skills are trusted (untrusted projects use user-level skills only) */
  trustProjectSkills?: boolean;
  /** Pass false to disable image scaling in the read tool (tests or diagnostics) */
  images?: boolean;
  /**
   * Delegate hook: set once the harness exists, so the tool can start child conversations.
   * Left unset in one-shot runs without a harness and in tests that do not need it.
   */
  delegate?: () => any;
}

/**
 * Default deny rules (regex source). With no sandbox this is the only line of defense, so each segment is matched:
 * matching the whole string misses `git -C . push` (arguments in between) and flags `cat deploy.md` (substring).
 */
export const DEFAULT_DENY_SHELL = [
  // Match `push` only in git's subcommand position: `git -C . push`, `git -c k=v push`;
  // not `git commit -m "push button"`, where push is part of the message
  '\\bgit(\\s+-(C|c)\\s+\\S+)*\\s+push\\b',
  '\\bgit\\s+reset\\s+--hard\\b',
  '\\bgit\\s+clean\\s+-[a-z]*f',
  // Recursive rm of an absolute path, home, or wildcard: flags may be split (`-r -f`), targets quoted ("$HOME")
  '\\brm\\s+(?=(?:.*\\s)?-[a-zA-Z]*[rR])(?:-\\S+\\s+)*["\']?(/|~|\\$\\{?HOME\\b|\\*)',
  '\\b(npm|yarn|pnpm)\\s+(run\\s+)?deploy\\b',
  '\\bterraform\\s+apply\\b',
  '\\bkubectl\\s+(apply|delete)\\b',
];

const segmentsOf = (cmd: string) => cmd.split(/\n|&&|\|\||;|\|/).map((s) => s.trim()).filter(Boolean);

/** Returns the matching rule or undefined, judged segment by segment on shell separators */
export function checkDeny(cmd: string, deny: RegExp[]): RegExp | undefined {
  for (const seg of segmentsOf(cmd)) for (const r of deny) if (r.test(seg)) return r;
  return undefined;
}

/**
 * Image handling for the read tool: use pi-durable's Photon implementation (`./images/node`),
 * not our own decoder. Without it, images over the provider limit are sent as-is and rejected.
 * Images are prepared on a worker thread (default) so a large photo does not block the event loop.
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
  // Match pi's search trio (2026-12-09): without them the model shells out to grep -r
  ...(cwd ? createSearchTools(cwd) : []),
];

export async function buildRegistry(policy: HarnessPolicy = {}): Promise<{
  registry: Registry; extensions: any[]; extensionNames: string[];
  external: { name: string; tools: string[]; path: string }[];
  externalErrors: { path: string; message: string }[];
}> {
  const registry = createRegistry();
  const allow = policy.tools?.length ? new Set(policy.tools) : null;
  // Prepare image support once during assembly (the first call starts Photon's worker)
  const images = policy.images === false ? undefined : await imageProcessor();
  const tools = ALL_TOOLS(policy.cwd, images).filter((t) => !allow || allow.has(t.name));
  // Subagents: the tool exists only when a harness can actually run children
  if (policy.delegate) {
    const { createDelegateTool } = await import('./delegate.ts');
    const tool = createDelegateTool({ runtime: policy.delegate });
    if (!allow || allow.has(tool.name)) tools.push(tool as any);
  }

  // Permissions: one hard rule by default — no shell command with external side effects (effects.md §5)
  const deny = (policy.denyShell ?? DEFAULT_DENY_SHELL).map((p) => new RegExp(p));

  // Skills: the list goes into the system prompt (cheap); bodies load on demand via the skill tool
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

  // Extension point: let the agent add tools to MYOS itself (extensions.ts)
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
