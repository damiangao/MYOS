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
  /** 会话设置（只读视图） */
  settings: () => Promise<string>;
  /** 当前快捷键 */
  hotkeys: () => Promise<string>;
  /** 自定义模板命令：返回展开后的提示词；不认识就返回 undefined */
  template?: (name: string, args: string) => Promise<string | undefined>;
  /** `/skill:<name>`：返回技能正文拼成的提示词；不认识就返回 undefined */
  skillAsCommand?: (name: string, args: string) => Promise<string | undefined>;
  ask: (text: string) => Promise<void>;
  exit: () => Promise<void>;
  state: () => void;
  help: () => void;
  note: (text: string) => void;
  newSession: () => Promise<void>;
  resume: (n: number) => Promise<void>;
  model: (name?: string) => Promise<void>;
  thinking: (level?: string) => Promise<void>;
  trust: () => Promise<void>;
  reload: () => Promise<void>;
}

export const HELP = `命令：
  /new             开一个新会话
  /resume <id>     切到某个会话（id 或唯一前缀）
  /model [名字]    换模型（weak / strong / opus / provider/model；不带参数列全部）
  /thinking [lvl]  查看当前档位或设置模型支持的思考等级
  /reload          重新加载扩展与 skills（写完新工具后用）
  /trust           记住这个目录的项目信任（下次不再跳过项目级 skills）
  /fork            从这处分叉出新会话
  /clone           复制当前会话
  /tree            看会话树（分叉关系）
  /name [名字]     给会话起名 / 查看当前名字
  /session         会话信息与统计（模型、上下文、累计用量）
  /settings        看当前设置（只读，改文件后 /reload）
  /hotkeys         看快捷键
  /compact [指令]  手动压缩上下文
  /copy            复制最后一条回答
  /export [目录]   把会话导出成 Markdown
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
    case 'resume':
      // 不带参数 = 打开可选列表（pi / Claude Code 都是这么用）
      await c.resume(rest[0]); return true;
    case 'model': await c.model(rest[0]); return true;
    case 'thinking': await c.thinking(rest[0]); return true;
    case 'fork': await c.fork(); return true;
    case 'clone': await c.clone(); return true;
    case 'tree': await c.tree(); return true;
    case 'name': await c.name(rest.join(' ').trim() || undefined); return true;
    case 'session': await c.session(); return true;
    case 'settings': await c.settings(); return true;
    case 'hotkeys': await c.hotkeys(); return true;
    case 'compact': await c.compact(rest.join(' ').trim() || undefined); return true;
    case 'copy': await c.copy(); return true;
    case 'export': await c.export(rest[0]); return true;
    case 'init': await c.ask(INIT_PROMPT); return true;
    case 'state': c.state(); return true;
    case 'exit':
    case 'q': await c.exit(); return true;
    default: {
      // `/skill:<name>` 优先于模板
      if (cmd.startsWith('skill:') && c.skillAsCommand) {
        const expanded = await c.skillAsCommand(cmd.slice('skill:'.length), rest.join(' '));
        if (expanded !== undefined) { await c.ask(expanded); return true; }
      }
      if (c.template) {
        const expanded = await c.template(cmd, rest.join(' '));
        if (expanded !== undefined) { await c.ask(expanded); return true; }
      }
      c.help();
      return true;
    }
  }
}
