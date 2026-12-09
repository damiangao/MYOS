/**
 * 斜杠命令（会话内，不是 CLI 子命令）。
 *
 * 约定来源：Claude Code 用 `/init` 在会话里生成 CLAUDE.md；pi 没有这个命令。
 * MYOS 跟前者一致——**不额外发明 CLI 子命令**。
 *
 * `/init` 不是「套模板生成文件」，而是把一段任务交给 agent：让它读仓库、写 AGENTS.md。
 * 这样它写的内容来自实际代码，而不是我的猜测。
 */
export const INIT_PROMPT = `请为当前仓库写一份 AGENTS.md（若已存在则在其基础上补充，不要覆盖已有内容）。

先读仓库：目录结构、README、包管理文件、测试与构建脚本、CI 配置。
然后写这几节，内容必须来自你实际读到的文件，不要猜：
1. 这是什么（一句话）
2. 怎么跑（安装/启动/测试的真实命令）
3. 约定（agent 每次都要遵守的规则，例如改动必须过测试、某目录不要动）
4. 禁止（例如不要执行 git push、不要改生产配置）

只写事实，读不到的就写「未知」并说明你查了哪些位置。`;

export interface SlashContext {
  ask: (text: string) => Promise<void>;
  exit: () => Promise<void>;
  state: () => void;
  help: () => void;
  note: (text: string) => void;
  /** 开新会话（/new） */
  newSession: () => Promise<string>;
  /** 切到第 n 个会话（/resume n） */
  resume: (n: number) => Promise<string>;
  /** 换模型或思考等级（/model strong、/thinking low） */
  configure: (change: { model?: string; thinking?: string }) => Promise<string>;
  /** 记住这个目录的信任决定（/trust） */
  trust: () => Promise<string>;
  /** 重新加载扩展与 skills（/reload） */
  reload: () => Promise<string>;
}

export const HELP = `命令：
  /new             开一个新会话
  /resume <n>      切到第 n 个会话（0 开始）
  /model [名字]    换模型（weak / strong / opus / provider/model；不带参数列全部）
  /thinking <lvl>  改思考等级（off / low / medium / high）
  /reload          重新加载扩展与 skills（写完新工具后用）
  /trust           记住这个目录的项目信任（下次不再跳过项目级 skills）
  /note <一句话>   记下判断（「这不对」）——绑定到最近一次运行，原文不改
  /init            让 agent 读仓库并写 AGENTS.md（不覆盖已有内容）
  /state           看 STATE.md 的机器段（最近运行）
  /exit            退出
其它输入直接发给模型。`;

/** 返回 true 表示已处理，不要再发给模型 */
export async function handleSlash(input: string, c: SlashContext): Promise<boolean> {
  const t = input.trim();
  if (!t.startsWith('/')) return false;
  const [cmd, ...rest] = t.slice(1).split(/\s+/);
  switch (cmd) {
    case 'note': c.note(rest.join(' ').trim()); return true;
    case 'trust': await c.trust(); return true;
    case 'reload': await c.reload(); return true;
    case 'new': await c.newSession(); return true;
    case 'resume': {
      const n = Number(rest[0]);
      if (!Number.isInteger(n) || n < 0) { c.help(); return true; }
      await c.resume(n); return true;
    }
    case 'model': await c.configure({ model: rest[0] }); return true;
    case 'thinking': await c.configure({ thinking: rest[0] }); return true;
    case 'init': await c.ask(INIT_PROMPT); return true;
    case 'state': c.state(); return true;
    case 'exit':
    case 'q': await c.exit(); return true;
    default: c.help(); return true;
  }
}
