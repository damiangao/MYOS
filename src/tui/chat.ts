/**
 * Interactive TUI (`myos` with no arguments lands here).
 *
 * Why it must exist: `myos chat` restarts the process and recalls memory on every message, which wears thin;
 * and without a TUI adoption stays at zero — the first step to replacing Orca is wanting to stay inside it.
 *
 * Built on pi-tui (pi's own UI library); no custom renderer.
 */
import { CombinedAutocompleteProvider, Container, Editor, Loader, Markdown, ProcessTerminal, ScrollView, SelectList, Text, TuiAltScreen, TuiMainScreen, VStack, matchesKey } from '@earendil-works/pi-tui';
import { handleSlash, HELP } from './commands.ts';
import { SLASH_COMMANDS, findFd, toolLine, toolResultLine } from './interaction.ts';
import { Footer } from './footer.ts';
import { addNote } from '../harness/feedback.ts';
import { editorTheme, markdownTheme, piThemes, dim, cyan, yellow, red } from './theme.ts';

export interface ChatTuiOptions {
  /** Footer display: current directory (optional) */
  cwd?: string;
  /** Current session id shown in the footer, matching the --resume printed on exit */
  sessionId?: string;
  /** Committed conversation, replayed on entry so a resumed session shows what came before */
  loadHistory?: () => Promise<{ role: 'user' | 'assistant'; text: string }[]>;
  /** Session list for the /resume picker (used when no argument is given) */
  listSessions?: () => Promise<{ id: string; label: string }[]>;
  /** Selectable models for the /model picker (used when no argument is given) */
  listModels?: () => Promise<{ id: string; name: string; description?: string }[]>;
  /** Called after a session switch (/new, /resume, /reload) to replay history and refresh the footer */
  onSessionSwitched?: (fn: () => void) => void;
  /** Model and thinking level the footer starts with */
  modelLabel?: string;
  thinkingLabel?: string;
  /** Refetched after each turn so the footer can show usage, cost and context fill */
  status?: () => Promise<{ model?: string; thinking?: string; session?: string; usage?: import('./footer.ts').FooterUsage }>;
  /** Current git branch (footer line 1, as pi shows it) */
  branch?: string;
  /** Startup hints (uninitialized project, trust not granted) rendered inside the UI, so building the screen does not wipe them */
  hints?: string[];
  /**
   * Project trust prompt. Passed only when protected resources exist and no decision is saved.
   * Why ask: `.claude/skills` and `.myos/extensions` steer the model or execute code,
   * so loading them automatically in an untrusted repo lets someone else's repo change your agent.
   */
  trust?: {
    paths: string[];
    /** After the user chooses: returns one line to show. On 'memory' the caller writes trust.json */
    choose: (choice: 'once' | 'always' | 'deny') => Promise<string>;
  };
  title: string;
  /** Project home that judgements are written to */
  home: string;
  ctx?: {
    newSession: () => Promise<string>;
    resume: (id?: string) => Promise<string>;
    model: (name?: string) => Promise<string>;
    thinking: (level?: string) => Promise<string>;
    trust: () => Promise<string>;
    reload: () => Promise<string>;
  };
  /** Handle one message and return the final answer; onProgress streams deltas */
  ask: (
    text: string,
    onProgress: (delta: string) => void,
    signal: AbortSignal,
    onTool: (name: string, args?: string) => void,
    onToolResult?: (name: string, text: string, isError: boolean) => void,
  ) => Promise<{ ok: boolean; text: string; note?: string }>;
  onExit?: () => void | Promise<void>;
}

export async function startChatTui(opt: ChatTuiOptions): Promise<void> {
  // Prefer pi's themes (path B): identical colors and code styling, nothing hand-tuned
  const themes = await piThemes();
  const mdTheme = themes?.markdown ?? markdownTheme;
  const listTheme = themes?.selectList ?? { selectedPrefix: cyan, selectedText: (s: string) => s, description: dim, scrollInfo: dim, noMatch: dim };
  // Only fullscreen (alt screen) scrolls: the transcript goes into a ScrollView driven by PageUp/PageDown.
  // Without a real terminal (pipes, tests) fall back to the main screen; startup must not fail.
  const terminal = new ProcessTerminal();
  let tui: TuiAltScreen | TuiMainScreen;
  const fullscreen = () => {
    try { return new TuiAltScreen(terminal); } catch { return undefined; }
  };
  const alt = opt.inline ? undefined : fullscreen();
  tui = alt ?? new TuiMainScreen(terminal);
  const out = new Container();
  const editor = new Editor(tui, editorTheme as any, { paddingX: 1 });

  // Layout mirrors pi's chat-viewport: a scrollable transcript above a fixed dock holding editor + footer
  const footer = new Footer(dim);
  out.addChild(new Text(cyan(opt.title)));
  out.addChild(new Text(dim('Enter 发送 · Ctrl-C 中断 · /exit 退出'), 1, 0));
  for (const h of opt.hints ?? []) out.addChild(new Text(yellow(h), 1, 0));

  if (alt) {
    // As in pi's chat-viewport: scrollable transcript, fixed dock (editor + footer)
    const transcript = new ScrollView(out, { follow: 'end', primary: true, overscroll: 'chain', scrollbar: 'auto' });
    const dock = new VStack([
      { component: editor, shrink: 1, minSize: 3 },
      { component: footer, shrink: 1, minSize: 0 },
    ]);
    // The alt screen does not use addChild: it wants a layoutRoot (pi mounts fullscreenLayoutRoot the same way)
    alt.setLayoutRoot(new VStack([
      { component: transcript, basis: 0, grow: 1, shrink: 1, minSize: 1 },
      { component: dock, basis: 'auto', grow: 0, shrink: 1, minSize: 1 },
    ]));
  } else {
    // The main screen has no scroll layout engine: a ScrollView gets height 0 there, so stack plainly
    tui.addChild(out);
    tui.addChild(editor);
    tui.addChild(footer);
  }
  tui.setFocus(editor);

  // Completion uses pi-tui's CombinedAutocompleteProvider: slash commands and @file paths together;
  // the hand-written SlashAutocomplete only completed commands (see docs/plan/pi-scan.md)
  // File completion needs `fd` (pi's design: without it only commands complete); probed once
  editor.setAutocompleteProvider(new CombinedAutocompleteProvider(SLASH_COMMANDS, opt.absCwd ?? process.cwd(), findFd()));

  let busy = false;
  let ctl: AbortController | undefined;

  const exit = async () => {
    await opt.onExit?.();
    tui.stop();
    process.exit(0);
  };

  /** `/resume` with no argument opens a picker (pi and Claude Code let you choose, not memorize hashes) */
  const pickSession = async (query?: string) => {
    if (query) return (await opt.ctx?.resume(query)) ?? '不支持';
    const sessions = (await opt.listSessions?.()) ?? [];
    if (!sessions.length) return '还没有会话';
    // Same as pi: always show the picker, even for one entry; predictable and keeps search discoverable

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

      // Type to filter: pi's session picker searches too; arrow-key-only is unusable
      let query = '';
      const onType = (data: string): any => {
        if (matchesKey(data, 'ctrl+c')) return undefined;
        if (data === '\r' || data === '\n') return undefined; // if (data === '\r' || data === '\n') return undefined; // let SelectList handle it
        if (data === '\x1b') return undefined;                 // if (data === '\x1b') return undefined;                 // Esc goes to onCancel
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
        offType();          // offType();          // without this, typing after a cancel keeps feeding the filter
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

  /** `/model` picker: list plus type-to-filter (pi's /model is a picker too) */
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

  // Tool results: one block per call, toggled by Ctrl+O (pi's app.tools.expand)
  const toolBlocks: { comp: Text; text: string; name: string; isError: boolean }[] = [];
  let toolsExpanded = false;
  const renderToolBlocks = () => {
    for (const b of toolBlocks) b.comp.setText('  ' + toolResultLine(b.name, b.text, b.isError, toolsExpanded));
    tui.requestRender();
  };

  /** `/tree`: an actual picker over the session tree, not a flat text dump */
  const pickTree = async () => {
    const rows = (await opt.ctx?.treeList?.()) ?? [];
    if (!rows.length) return '还没有会话';
    return new Promise<string>((resolve) => {
      const list = new SelectList(
        rows.map((r) => ({ value: r.id, label: r.label, description: r.description })),
        Math.min(rows.length, 12),
        listTheme,
      );
      const hint = new Text(dim('会话树（会话级：Enter 切到该会话 · ↑↓ 选 · Esc 取消；分支折叠与逐条消息定位还没做）'), 1, 0);
      out.addChild(hint);
      out.addChild(list);
      tui.setFocus(list);
      tui.requestRender();
      const done = async (id?: string) => {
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
    // Show elapsed seconds: without it, "thinking" and "hung" look identical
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
        // Tool calls must be visible: pi renders them inline, otherwise the user cannot tell what is happening
        out.addChild(new Text(dim(toolLine(name, args)), 1, 0));
        tui.requestRender();
      }, (name, text, isError) => {
        // One block per result, folded to a line until Ctrl+O expands it
        const comp = new Text('  ' + toolResultLine(name, text, isError, toolsExpanded), 1, 0);
        toolBlocks.push({ comp, text, name, isError });
        out.addChild(comp);
        tui.requestRender();
      });
      // Watch updates may lag behind the final answer.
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
    // The Editor clears itself before calling onSubmit: while busy the text must go back,
    // otherwise the user's typing vanishes (measured once: /thinking off submitted during /reload)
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
        tree: async () => show(await pickTree()),
        btw: async (q) => {
          // Side questions use an overlay: answers never enter the transcript and vanish on close (as in Claude Code /btw)
          const body = await opt.ctx?.btw(q) ?? '不支持';
          const box = new Text(
            `${yellow('旁问')}${dim('（不写入历史，按任意键关闭）')}\n\n${body}\n`,
            1, 1,
          );
          const handle = (tui as any).showOverlay?.(box, { anchor: 'center', width: '80%' } as any);
          const off = tui.addInputListener(() => { off(); handle?.hide?.(); tui.setFocus(editor); tui.requestRender(); return { consume: true }; });
        },
        name: async (n) => show(await opt.ctx?.name(n)),
        session: async () => show(await opt.ctx?.session()),
        settings: async () => show(await opt.ctx?.settings()),
        hotkeys: async () => show(await opt.ctx?.hotkeys()),
        treeList: () => opt.ctx?.treeList?.() ?? Promise.resolve([]),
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
    // Ctrl+V pastes an image (pi's app.clipboard.pasteImage); with no image the key passes through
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
    if (matchesKey(data, 'ctrl+o')) {
      toolsExpanded = !toolsExpanded;
      renderToolBlocks();
      out.addChild(new Text(dim(toolsExpanded ? '（工具输出已展开，Ctrl+O 收起）' : '（工具输出已收起）'), 1, 0));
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

  // Replay the previous conversation on resume; a blank screen reads as lost context
  void replayHistory();
  // Replay again after a session switch (/new, /resume)
  opt.onSessionSwitched?.(() => { void replayHistory(); void refreshStatus(); });

  out.addChild(new Text(dim('（会话已就绪）')));
  // A resumed session may carry a different thinking level than the profile default: refresh at startup
  void refreshStatus();

  if (opt.trust) void askTrust(opt.trust);

  /** Asked once at startup, defaulting to "do not load", matching Claude Code and pi */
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
    // Esc means do not load (the conservative default)
    list.onCancel = () => { void finish('deny'); };
  }
}
