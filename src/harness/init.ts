/** `myos init`：给一个空目录搭最小骨架（幂等，不覆盖已有文件） */
import { existsSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const AGENTS = (name: string) => `# ${name}

## 这是什么

（一句话说清这个项目干什么）

## 怎么跑

\`\`\`bash
# 安装 / 启动 / 测试的真实命令
\`\`\`

## 约定

- （值得让 agent 每次都记住的规则，例如：改动必须过测试、不要动某个目录）

## 禁止

- （例如：不要执行 git push、不要改生产配置）
`;

const STATE = (name: string) => `# STATE

> 上限 300 行（spec/state.md）。超了必须压缩或删掉久远历史。

## 目标（人写）

（这一阶段要做成什么）

## 进行中（人写）

- [ ] 

## 已知坑（人写）

- 

## 最近运行（机器生成，勿手改）

<!-- myos:auto:start -->
（还没有运行记录）
<!-- myos:auto:end -->
`;

export interface InitResult { created: string[]; existed: string[] }

export function initProject(cwd: string): InitResult {
  const name = basename(cwd) || 'project';
  const files: [string, string][] = [
    [join(cwd, 'AGENTS.md'), AGENTS(name)],
    [join(cwd, 'STATE.md'), STATE(name)],
  ];
  const created: string[] = [];
  const existed: string[] = [];
  for (const [p, body] of files) {
    if (existsSync(p)) { existed.push(p); continue; }
    writeFileSync(p, body);
    created.push(p);
  }
  const gi = join(cwd, '.gitignore');
  if (!existsSync(gi)) {
    writeFileSync(gi, '.myos/\nnode_modules/\n.env\n.env.*\n');
    created.push(gi);
  } else existed.push(gi);
  return { created, existed };
}

/** 这个目录像不像一个已初始化的项目 */
export function isInitialized(cwd: string): boolean {
  return existsSync(join(cwd, 'AGENTS.md')) || existsSync(join(cwd, 'STATE.md'));
}
