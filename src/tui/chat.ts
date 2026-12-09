/**
 * 交互式 TUI（`myos` 不带参数进这里）。
 *
 * 为什么必须有：`myos chat "<一句话>"` 每次都重起进程、重新召回记忆，日常用会烦；
 * 而没有 TUI，覆盖率永远上不去——替代 Orca 的第一步是「愿意在里面待着」。
 *
 * 用 pi-tui（pi 自己的界面库），不自研渲染。
 */
import { Container, Editor, Markdown, ProcessTerminal, Text, TuiMainScreen, matchesKey, Loader } from '@earendil-works/pi-tui';
import { handleSlash, HELP } from './commands.ts';
import { addNote } from '../harness/feedback.ts';
import { editorTheme, markdownTheme, dim, cyan, yellow, red } from './theme.ts';

export interface ChatTuiOptions {
  /** 启动提示（未初始化、信任未授予等），进界面后显示，避免建屏时被清掉 */
  hints?: string[];
  title: string;
  /** 判断写到哪个项目 home */
  home: string;
  ctx?: {
    newSession: () => Promise<string>;
    resume: (n: number) => Promise<string>;
    configure: (c: { model?: string; thinking?: string }) => Promise<string>;
    trust: () => Promise<string>;
    reload: () => Promise<string>;
  };
  /** 处理一句话，返回最终答案；onProgress 用于增量输出 */
  ask: (text: string, onProgress: (delta: string) => void, signal: AbortSignal) => Promise<{ ok: boolean; text: string; note?: string }>;
  onExit?: () => void | Promise<void>;
}

export function startChatTui(opt: ChatTuiOptions): void {
  const tui = new TuiMainScreen(new ProcessTerminal());
  const out = new Container();
  const editor = new Editor(tui, editorTheme as any, { paddingX: 1 });

  tui.addChild(new Text(cyan(opt.title)));
  tui.addChild(new Text(dim('Enter 发送 · Ctrl-C 中断当前回答 · 空行两次退出'), 1, 0));
  for (const h of opt.hints ?? []) tui.addChild(new Text(yellow(h), 1, 0));
  tui.addChild(out);
  tui.addChild(editor);
  tui.setFocus(editor);

  let busy = false;
  let ctl: AbortController | undefined;
  let idleTimer: NodeJS.Timeout | undefined;

  /** 一次问答：打印用户输入 → 流式输出 → 收尾。斜杠命令也复用它。 */
  const runAsk = async (text: string) => {
    if (busy) return;
    busy = true;
    ctl = new AbortController();
    editor.setText?.('');

    out.addChild(new Text(dim('你 ▸ ') + text.slice(0, 200)));
    const live = new Markdown('', 1, 0, markdownTheme as any);
    out.addChild(live);
    // 构造签名：new Loader(ui, spinnerColorFn, messageColorFn, message?)
    const loader = new Loader(tui, dim, dim, '思考中…');
    out.addChild(loader as any);

    let acc = '';
    try {
      const r = await opt.ask(text, (delta) => {
        acc += delta;
        live.setText?.(acc);
        tui.requestRender?.();
      }, ctl.signal);
      loader.stop?.();
      // 兜底：没拿到流式增量时（有些模型/代理不吐 delta）直接把最终答案放进去，
      // 否则界面上一片空白，看着像卡死了
      if (!acc.trim() && r.text) { live.setText(r.text); tui.requestRender?.(); }
      else if (r.text && !r.text.startsWith(acc)) { live.setText(r.text); tui.requestRender?.(); }
      if (r.note) out.addChild(new Text(dim(r.note)));
    } catch (e) {
      loader.stop?.();
      out.addChild(new Text(red('失败：') + String((e as Error).message).slice(0, 300)));
    }
    busy = false;
    tui.setFocus(editor);
  };

  editor.onSubmit = async (raw: string) => {
    const text = String(raw ?? '').trim();
    if (!text || busy) return;
    if (text.startsWith('/')) {
      const handled = await handleSlash(text, {
        ask: async (prompt) => { await runAsk(prompt); },
        exit: async () => { await opt.onExit?.(); tui.stop(); process.exit(0); },
        state: () => out.addChild(new Text(dim('（STATE.md 机器段：用 `myos state` 查看）'))),
        help: () => out.addChild(new Text(HELP)),
        newSession: async () => { out.addChild(new Text(dim((await opt.ctx?.newSession()) ?? '不支持'))); },
        resume: async (n) => { out.addChild(new Text(dim((await opt.ctx?.resume(n)) ?? '不支持'))); },
        reload: async () => { out.addChild(new Text(dim((await opt.ctx?.reload()) ?? '不支持'))); },
        trust: async () => { out.addChild(new Text(dim((await opt.ctx?.trust()) ?? '不支持'))); },
        configure: async (c) => { out.addChild(new Text(dim((await opt.ctx?.configure(c)) ?? '不支持'))); },
        note: (text) => {
          if (!text) { out.addChild(new Text(dim('用法：/note 这里少了分页'))); return; }
          const r = addNote({ home: opt.home, text });
          out.addChild(new Text(dim(`已记下（run=${r.runId}）`)));
        },
      });
      if (handled) return;
    }
    await runAsk(text);
  };

  tui.addInputListener((data: string) => {
    if (!matchesKey(data, 'ctrl+c')) return;
    if (busy && ctl) {
      ctl.abort();
      out.addChild(new Text(yellow('[中断] 正在收尾…')));
      tui.requestRender?.();
      return { consume: true } as any;
    }
    // 空闲时 Ctrl-C = 退出（先收尾会话，避免 sqlite 半写）
    void opt.onExit?.().then(() => { tui.stop(); process.exit(0); });
    return { consume: true } as any;
  });

  tui.start();
  out.addChild(new Text(dim('（会话已就绪）')));
}
