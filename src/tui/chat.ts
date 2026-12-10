/**
 * 交互式 TUI（`myos` 不带参数进这里）。
 *
 * 为什么必须有：`myos chat "<一句话>"` 每次都重起进程、重新召回记忆，日常用会烦；
 * 而没有 TUI，覆盖率永远上不去——替代 Orca 的第一步是「愿意在里面待着」。
 *
 * 用 pi-tui（pi 自己的界面库），不自研渲染。
 */
import { CombinedAutocompleteProvider, Container, Editor, Loader, Markdown, ProcessTerminal, ScrollView, SelectList, Text, TuiAltScreen, TuiMainScreen, VStack, matchesKey } from '@earendil-works/pi-tui';
import { handleSlash, HELP } from './commands.ts';
import { SLASH_COMMANDS, findFd, toolLine } from './interaction.ts';
import { Footer } from './footer.ts';
import { addNote } from '../harness/feedback.ts';
import { editorTheme, markdownTheme, piThemes, dim, cyan, yellow, red } from './theme.ts';

export interface ChatTuiOptions {
  /** 状态行显示用：当前目录（可省略） */
  cwd?: string;
  /** 当前会话 id（显示在状态行，与退出时打印的 --resume 对应） */
  sessionId?: string;
  /** 已提交的对话，进界面时先回放（resume 后要能看见之前聊了什么） */
  loadHistory?: () => Promise<{ role: 'user' | 'assistant'; text: string }[]>;
  /** 会话列表（供 /resume 选择；不带参数时用） */
  listSessions?: () => Promise<{ id: string; label: string }[]>;
  /** 可选模型（供 /model 选择；不带参数时用） */
  listModels?: () => Promise<{ id: string; name: string; description?: string }[]>;
  /** 切了会话（/new、/resume、/reload）后调用，用来清屏 + 回放新历史 + 刷新状态行 */
  onSessionSwitched?: (fn: () => void) => void;
  /** 初始状态行里的模型与档位 */
  modelLabel?: string;
  thinkingLabel?: string;
  /** 每轮结束后重新取一次，footer 据此刷新（用量、成本、上下文占用） */
  status?: () => Promise<{ model?: string; thinking?: string; session?: string; usage?: import('./footer.ts').FooterUsage }>;
  /** 当前 git 分支（footer 第一行照 pi 显示） */
  branch?: string;
  /** 启动提示（未初始化、信任未授予等），进界面后显示，避免建屏时被清掉 */
  hints?: string[];
  /**
   * 项目信任询问。有受保护资源、且还没保存过决定时才传。
   * 为什么要问：`.claude/skills`、`.myos/extensions` 会指挥模型或执行代码，
   * 进一个不可信仓库就自动加载它们，等于让别人的仓库改你的 agent。
   */
  trust?: {
    paths: string[];
    /** 用户选完：返回一行结果给人看；'remember' 时调用方负责写 trust.json */
    choose: (choice: 'once' | 'always' | 'deny') => Promise<string>;
  };
  title: string;
  /** 判断写到哪个项目 home */
  home: string;
  ctx?: {
    newSession: () => Promise<string>;
    resume: (id?: string) => Promise<string>;
    model: (name?: string) => Promise<string>;
    thinking: (level?: string) => Promise<string>;
    trust: () => Promise<string>;
    reload: () => Promise<string>;
  };
  /** 处理一句话，返回最终答案；onProgress 用于增量输出 */
  ask: (
    text: string,
    onProgress: (delta: string) => void,
    signal: AbortSignal,
    onTool: (name: string, args?: string) => void,
  ) => Promise<{ ok: boolean; text: string; note?: string }>;
  onExit?: () => void | Promise<void>;
}

export async function startChatTui(opt: ChatTuiOptions): Promise<void> {
  // 主题优先用 pi 的（路 B）：颜色与代码块样式和他们一致，不自己调
  const themes = await piThemes();
  const mdTheme = themes?.markdown ?? markdownTheme;
  const listTheme = themes?.selectList ?? { selectedPrefix: cyan, selectedText: (s: string) => s, description: dim, scrollInfo: dim, noMatch: dim };
  // 全屏（alt screen）才有滚动：转录区进 ScrollView，PageUp/PageDown 翻。
  // 没有真实终端（管道、测试）时退回主屏模式，否则连启动都不该失败。
  const terminal = new ProcessTerminal();
  let tui: TuiAltScreen | TuiMainScreen;
  const fullscreen = () => {
    try { return new TuiAltScreen(terminal); } catch { return undefined; }
  };
  const alt = opt.inline ? undefined : fullscreen();
  tui = alt ?? new TuiMainScreen(terminal);
  const out = new Container();
  const editor = new Editor(tui, editorTheme as any, { paddingX: 1 });

  // 布局照 pi 的 chat-viewport：转录区是 ScrollView（可翻），底部 dock 固定放 editor + footer
  const footer = new Footer(dim);
  out.addChild(new Text(cyan(opt.title)));
  out.addChild(new Text(dim('Enter 发送 · Ctrl-C 中断 · /exit 退出'), 1, 0));
  for (const h of opt.hints ?? []) out.addChild(new Text(yellow(h), 1, 0));

  if (alt) {
    // 照 pi 的 chat-viewport：转录区可滚，底部 dock 固定（editor + footer）
    const transcript = new ScrollView(out, { follow: 'end', primary: true, overscroll: 'chain', scrollbar: 'auto' });
    const dock = new VStack([
      { component: editor, shrink: 1, minSize: 3 },
      { component: footer, shrink: 1, minSize: 0 },
    ]);
    // alt screen 不用 addChild：它要的是 layoutRoot（pi 的 fullscreenLayoutRoot 也是这么挂的）
    alt.setLayoutRoot(new VStack([
      { component: transcript, basis: 0, grow: 1, shrink: 1, minSize: 1 },
      { component: dock, basis: 'auto', grow: 0, shrink: 1, minSize: 1 },
    ]));
  } else {
    // 主屏模式没有滚动布局引擎：ScrollView 在这里高度恒 0，只能普通堆叠
    tui.addChild(out);
    tui.addChild(editor);
    tui.addChild(footer);
  }
  tui.setFocus(editor);

  // 补全用 pi-tui 的 CombinedAutocompleteProvider：斜杠命令 + @文件路径一起补，
  // 自写的 SlashAutocomplete 只能补命令（见 docs/plan/pi-scan.md）
  // 文件补全依赖 `fd`（pi 的设计：没有 fd 就只补命令），探测一次
  editor.setAutocompleteProvider(new CombinedAutocompleteProvider(SLASH_COMMANDS, opt.absCwd ?? process.cwd(), findFd()));

  let busy = false;
  let ctl: AbortController | undefined;

  const exit = async () => {
    await opt.onExit?.();
    tui.stop();
    process.exit(0);
  };

  /** `/resume` 不带参数时给一个可选列表（pi / Claude Code 都是选的，不是背哈希） */
  const pickSession = async (query?: string) => {
    if (query) return (await opt.ctx?.resume(query)) ?? '不支持';
    const sessions = (await opt.listSessions?.()) ?? [];
    if (!sessions.length) return '还没有会话';
    // 与 pi 一致：总给选择器（哪怕只有一个），这样行为可预期，也让"能搜"一直可见

    return new Promise<string>((resolve) => {
      const list = new SelectList(
        sessions.map((s) => ({ value: s.id, label: s.id, description: s.label })),
        Math.min(sessions.length, 10),
        listTheme,
      );
      const hint = new Text(dim('切到哪个会话？（输入可筛选 · ↑↓ 选 · Enter 确认 · Esc 取消）'), 1, 0);
      out.addChild(hint);
      out.addChild(list);
      tui.setFocus(list);
      tui.requestRender();

      // 打字即筛选：pi 的会话选择器也能搜，只能方向键挪是没法用的
      let query = '';
      const onType = (data: string): any => {
        if (matchesKey(data, 'ctrl+c')) return undefined;
        if (data === '\r' || data === '\n') return undefined; // 交给 SelectList
        if (data === '\x1b') return undefined;                 // Esc 交给 onCancel
        if (data === '\x7f') { query = query.slice(0, -1); }
        else if (/^[\x20-\x7e\u4e00-\u9fff]+$/.test(data)) { query += data; }
        else return undefined;
        list.setFilter(query);
        hint.setText(dim(`筛选：${query || '（全部）'}　↑↓ 选 · Enter 确认 · Esc 取消`));
        tui.requestRender();
        return { consume: true };
      };
      const offType = tui.addInputListener(onType);

      const done = async (id?: string) => {
        offType();          // 不摘掉的话，取消之后输入的字符会继续被这个筛选器吃掉
        out.removeChild(list);
        out.removeChild(hint);
        tui.setFocus(editor);
        tui.requestRender();
        if (!id) { resolve('已取消'); return; }
        resolve((await opt.ctx?.resume(id)) ?? '不支持');
      };
      list.onSelect = (item) => { void done(item.value); };
      list.onCancel = () => { void done(); };
    });
  };

  /** `/model` 选择器：列表 + 打字筛选（pi 的 /model 也是选的） */
  const pickModel = async (name?: string) => {
    if (name) return (await opt.ctx?.model(name)) ?? '不支持';
    const models = (await opt.listModels?.()) ?? [];
    if (!models.length) return '没有可选模型';
    return new Promise<string>((resolve) => {
      const list = new SelectList(
        models.map((m) => ({ value: m.id, label: m.name, description: m.description })),
        Math.min(models.length, 10),
        listTheme,
      );
      const hint = new Text(dim('换哪个模型？（输入可筛选 · ↑↓ 选 · Enter 确认 · Esc 取消）'), 1, 0);
      out.addChild(hint);
      out.addChild(list);
      tui.setFocus(list);
      tui.requestRender();

      let query = '';
      const onType = (data: string): any => {
        if (data === '\r' || data === '\n' || data === '\x1b') return undefined;
        if (data === '\x7f') query = query.slice(0, -1);
        else if (/^[\x20-\x7e\u4e00-\u9fff]+$/.test(data)) query += data;
        else return undefined;
        list.setFilter(query);
        hint.setText(dim(`筛选：${query || '（全部）'}　↑↓ 选 · Enter 确认 · Esc 取消`));
        tui.requestRender();
        return { consume: true };
      };
      const offType = tui.addInputListener(onType);
      const done = async (id?: string) => {
        offType();
        out.removeChild(list);
        out.removeChild(hint);
        tui.setFocus(editor);
        tui.requestRender();
        if (!id) { resolve('已取消'); return; }
        resolve((await opt.ctx?.model(id)) ?? '不支持');
      };
      list.onSelect = (item) => { void done(item.value); };
      list.onCancel = () => { void done(); };
    });
  };

  const refreshStatus = async () => {
    const info = await opt.status?.();
    footer.set({
      pwd: `${opt.cwd ?? ''}${opt.branch ? ` (${opt.branch})` : ''}${(info?.session ?? opt.sessionId) ? ` · ${info?.session ?? opt.sessionId}` : ''}`,
      model: info?.model ?? opt.modelLabel ?? '',
      usage: info?.usage ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, contextWindow: 0, autoCompact: true },
    });
    tui.requestRender();
  };

  const runAsk = async (text: string) => {
    out.addChild(new Text(dim('你 ▸ ') + text.slice(0, 200)));
    const live = new Markdown('', 1, 0, mdTheme);
    out.addChild(live);
    const loader = new Loader(tui, dim, dim, '思考中…');
    out.addChild(loader);
    // 显示已等待秒数：没有它，界面「思考中」和「已经死了」看起来一样
    const startedAt = Date.now();
    const tick = setInterval(() => {
      loader.setMessage(`思考中… ${Math.round((Date.now() - startedAt) / 1000)}s（Ctrl-C 可中断）`);
    }, 1000);
    ctl = new AbortController();

    let acc = '';
    try {
      const r = await opt.ask(text, (delta) => {
        acc += delta;
        live.setText(acc);
        tui.requestRender();
      }, ctl.signal, (name, args) => {
        // 工具调用要看得见：pi 在对话流里直接显示，否则用户不知道它在干什么
        out.addChild(new Text(dim(toolLine(name, args)), 1, 0));
        tui.requestRender();
      });
      // Watch 更新可能落后于最终回复。
      if (r.text && r.text !== acc) live.setText(r.text);
      if (r.note) out.addChild(new Text(dim(r.note)));
    } finally {
      clearInterval(tick);
      ctl = undefined;
      loader.stop();
      out.removeChild(loader);
      await refreshStatus();
    }
  };

  editor.onSubmit = async (raw: string) => {
    const text = String(raw ?? '').trim();
    if (!text) return;
    // Editor 在调用 onSubmit 之前就把自己清空了：忙时必须把内容放回去，
    // 否则用户敲的东西直接消失（实测 /reload 期间提交 /thinking off 就丢过一次）
    if (busy) {
      editor.setText?.(text);
      out.addChild(new Text(dim('（还在忙上一条：内容已放回输入框，稍后回车再发）')));
      tui.requestRender();
      return;
    }
    busy = true;
    editor.addToHistory(text);
    try {
      const show = (message?: string) => {
        out.addChild(new Text(dim(message ?? '不支持')));
        void refreshStatus();
      };
      const handled = await handleSlash(text, {
        ask: runAsk,
        exit,
        state: () => show('（用 `myos state` 查看）'),
        help: () => out.addChild(new Text(HELP)),
        newSession: async () => show(await opt.ctx?.newSession()),
        resume: async (n) => show(await pickSession(n)),
        reload: async () => show(await opt.ctx?.reload()),
        trust: async () => show(await opt.ctx?.trust()),
        model: async (name) => show(await pickModel(name)),
        thinking: async (level) => show(await opt.ctx?.thinking(level)),
        fork: async () => show(await opt.ctx?.fork()),
        clone: async () => show(await opt.ctx?.clone()),
        tree: async () => show(await opt.ctx?.tree()),
        name: async (n) => show(await opt.ctx?.name(n)),
        session: async () => show(await opt.ctx?.session()),
        settings: async () => show(await opt.ctx?.settings()),
        hotkeys: async () => show(await opt.ctx?.hotkeys()),
        template: (name, args) => opt.ctx?.template?.(name, args) ?? Promise.resolve(undefined),
        skillAsCommand: (name, args) => opt.ctx?.skillAsCommand?.(name, args) ?? Promise.resolve(undefined),
        compact: async (i) => show(await opt.ctx?.compact(i)),
        copy: async () => show(await opt.ctx?.copy()),
        export: async (d) => show(await opt.ctx?.export(d)),
        note: (text) => {
          if (!text) { show('用法：/note 这里少了分页'); return; }
          const r = addNote({ home: opt.home, text });
          show(`已记下（run=${r.runId}）`);
        },
      });
      if (!handled) await runAsk(text);
    } catch (e) {
      out.addChild(new Text(red('失败：') + String((e as Error).message).slice(0, 300)));
    } finally {
      busy = false;
      tui.requestRender();
    }
  };

  tui.addInputListener((data: string) => {
    // Ctrl+V：贴图（pi 的 app.clipboard.pasteImage）。剪贴板没有图就当普通按键放过去
    if (matchesKey(data, 'ctrl+v')) {
      void (async () => {
        const { getNativeClipboard } = await import('@earendil-works/pi-tui');
        const img = await getNativeClipboard()?.getImage?.().catch(() => undefined);
        if (!img || !img.length) return;
        opt.onImage?.(new Uint8Array(img));
        out.addChild(new Text(dim(`[图片] 已贴入 ${Math.round(img.length / 1024)} KB，随下一条消息发出`), 1, 0));
        tui.requestRender();
      })();
      return { consume: true };
    }
    if (!matchesKey(data, 'ctrl+c')) return;
    if (ctl) {
      ctl.abort();
      out.addChild(new Text(yellow('[中断] 正在收尾…')));
      tui.requestRender();
    } else if (!busy) {
      void editor.onSubmit?.('/exit');
    }
    return { consume: true };
  });

  tui.start();

  const replayHistory = async () => {
    const items = (await opt.loadHistory?.()) ?? [];
    if (!items.length) return;
    out.addChild(new Text(dim(`── 之前的对话（最近 ${items.length} 条） ──`), 1, 0));
    for (const m of items) {
      const body = m.text.length > 600 ? `${m.text.slice(0, 600)}…` : m.text;
      out.addChild(new Text(m.role === 'user' ? dim('你 ▸ ') + body : body, 1, 0));
    }
    out.addChild(new Text(dim('────────────────────────────'), 1, 0));
    tui.requestRender();
  };

  // resume 回来先回放之前的对话：否则界面一片空白，人以为上下文丢了
  void replayHistory();
  // 切了会话（/new、/resume）之后重新回放
  opt.onSessionSwitched?.(() => { void replayHistory(); void refreshStatus(); });

  out.addChild(new Text(dim('（会话已就绪）')));
  // resume 回来的会话档位可能和 profile 默认值不同，启动即刷新一次
  void refreshStatus();

  if (opt.trust) void askTrust(opt.trust);

  /** 启动即问一次；默认选中「不加载」，与 Claude Code / pi 一致 */
  async function askTrust(trust: NonNullable<ChatTuiOptions['trust']>) {
    const list = new SelectList(
      [
        { value: 'deny', label: '这次不加载', description: '只读这个目录的文本文件；skills 与扩展都不生效' },
        { value: 'once', label: '加载一次', description: '本次会话生效；下次进这个目录还会再问' },
        { value: 'always', label: '加载并记住', description: `写进 ~/.myos/trust.json；以后不再问这个目录` },
      ],
      3,
      {
        ...listTheme,
      },
    );
    out.addChild(new Text(yellow('这个目录里有会影响 agent 的东西：'), 1, 0));
    for (const p of trust.paths.slice(0, 6)) out.addChild(new Text(dim('  ' + p), 1, 0));
    if (trust.paths.length > 6) out.addChild(new Text(dim(`  …还有 ${trust.paths.length - 6} 处`), 1, 0));
    out.addChild(new Text(dim('它们会指挥模型或执行代码。要不要加载？'), 1, 0));
    out.addChild(list);
    tui.setFocus(list);
    tui.requestRender();

    const finish = async (choice: 'once' | 'always' | 'deny') => {
      out.removeChild(list);
      out.addChild(new Text(dim(await trust.choose(choice))));
      tui.setFocus(editor);
      tui.requestRender();
    };
    list.onSelect = (item) => { void finish(item.value as 'once' | 'always' | 'deny'); };
    // Esc = 不加载（保守默认）
    list.onCancel = () => { void finish('deny'); };
  }
}
