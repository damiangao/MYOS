/**
 * 扩展点：让 agent 能给 MYOS 自己加工具（对照 pi 的 extensions）。
 *
 * 这是「MYOS 能自己开发自己」的最小实现：目录里放一个模块，导出工具，`/reload` 生效。
 *
 * 目录（用户级优先加载，项目级覆盖同名）：
 *   ~/.myos/extensions/*.{ts,js,mjs}
 *   <项目>/.myos/extensions/*.{ts,js,mjs}
 *
 * 模块形状：
 *   export const extension = { name: 'my-ext', tools: [defineTool({...})] }
 *   或 export default { name, tools }
 *
 * 两条硬规则：
 * 1. **一个扩展加载失败不影响其它扩展**，也不影响会话——错误收集起来给人看。
 * 2. 扩展是代码，属于「项目信任」范围（未信任的项目级扩展不加载）。
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export interface LoadedExtension {
  name: string;
  tools: any[];
  path: string;
}

export interface ExtensionLoadResult {
  loaded: LoadedExtension[];
  errors: { path: string; message: string }[];
}

function extDirs(cwd: string): { dir: string; scope: 'user' | 'project' }[] {
  return [
    { dir: join(homedir(), '.myos', 'extensions'), scope: 'user' },
    { dir: resolve(cwd, '.myos', 'extensions'), scope: 'project' },
  ];
}

function isModuleFile(f: string): boolean {
  return /\.(ts|js|mjs)$/.test(f) && !f.startsWith('.');
}

export async function loadExtensions(
  cwd: string,
  opts: { allowProject?: boolean } = {},
): Promise<ExtensionLoadResult> {
  const loaded: LoadedExtension[] = [];
  const errors: { path: string; message: string }[] = [];

  for (const { dir, scope } of extDirs(cwd)) {
    if (scope === 'project' && opts.allowProject === false) continue;
    if (!existsSync(dir) || !statSync(dir).isDirectory()) continue;
    for (const f of readdirSync(dir).filter(isModuleFile).sort()) {
      const path = join(dir, f);
      try {
        // 加 mtime 参数穿透 ESM 缓存，否则 /reload 拿到的还是旧模块
        const bust = statSync(path).mtimeMs;
        const mod: any = await import(`${pathToFileURL(path).href}?v=${bust}`);
        const ext = mod.extension ?? mod.default ?? mod;
        const tools = Array.isArray(ext?.tools) ? ext.tools : [];
        if (!tools.length) throw new Error('模块没有导出 tools 数组');
        loaded.push({ name: String(ext?.name ?? f.replace(/\.\w+$/, '')), tools, path });
      } catch (e) {
        errors.push({ path, message: (e as Error).message.slice(0, 200) });
      }
    }
  }
  return { loaded, errors };
}

/** 扩展目录（给 agent 写代码用，也用于 doctor 提示） */
export function extensionDir(cwd: string, scope: 'user' | 'project' = 'project'): string {
  return scope === 'user' ? join(homedir(), '.myos', 'extensions') : resolve(cwd, '.myos', 'extensions');
}
