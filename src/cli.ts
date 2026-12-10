#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
/**
 * MYOS CLI 入口。启动不得发起任何网络请求（--version < 200ms）。
 * 退出码（spec/cli.md §3）：0 成功 / 1 检查未通过 / 2 用法 / 3 环境 / 4 预算 / 5 输入无效
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { parseRecipe } from './core/parse.ts';
import { ValidationError } from './core/schema.ts';
import { EventStore } from './store/events.ts';
import { runRecipe } from './runtime/run.ts';
import { runDriver } from './agent/session.ts';

const here = dirname(fileURLToPath(import.meta.url));

export function version(): string {
  return (JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8')) as { version: string }).version;
}

/** profile 相对包根解析，不依赖用户在哪个目录执行 */
export function defaultProfilePath(): string {
  return join(here, '..', 'profiles', 'default.yaml');
}

function resolveTierName(profile: { tiers: Record<string, { provider: string; model: string } | null> }, tier: string) {
  return profile.tiers[tier] ?? undefined;
}

export function home(): string {
  return process.env.MYOS_HOME ?? join(process.env.HOME ?? '.', '.myos');
}

/** 当前目录的 git 分支（footer 第一行）；拿不到就空着，别报错 */
export function branchName(cwd: string): string | undefined {
  try {
    const out = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd, encoding: 'utf8', timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return out && out !== 'HEAD' ? out : undefined;
  } catch {
    return undefined;
  }
}

function usage(): void {
  process.stderr.write(`用法:
  myos --version
  myos check <recipe.yaml>
  myos run <recipe.yaml> [--input <json>] [--home <dir>]
  myos show <run_id> [--home <dir>]
  myos ls                        列出各项目的最近一次会话
  myos note \"<一句话>\"              记一条判断（绑定到最近一次运行）
  myos feedback                  看已记下的判断
  myos state [--write]           查看 / 更新 STATE.md 的机器段
  myos coverage [--days N]       覆盖率（MYOS 活跃时长 / 总活跃时长）
  myos otel check                发一个探针 trace 并打印 traceId（验证观测是否真的通）
  myos chat "<message>" [--driver pi-cli] [--dir <path>] [--tools a,b] [--home <dir>]
`);
}

export async function main(argv: string[]): Promise<number> {
  let [cmd, ...rest] = argv.slice(2);
  const flag = (n: string) => { const i = rest.indexOf(n); return i >= 0 ? rest[i + 1] : undefined; };

  if (cmd === '--version' || cmd === '-v') { process.stdout.write(version() + '\n'); return 0; }

  // `myos --plain` / `myos --tier strong`：没有子命令但带了 flag → 进交互模式
  if (cmd && cmd.startsWith('-')) { rest = [cmd, ...rest]; cmd = ''; }

  if (cmd === 'check') {
    const file = rest[0];
    if (!file) { usage(); return 2; }
    try {
      const r = parseRecipe(readFileSync(resolve(file), 'utf8'), file);
      process.stdout.write(`OK ${r.id}: ${r.nodes.length} 节点, ${r.state.length} 字段\n`);
      return 0;
    } catch (e) {
      if (e instanceof ValidationError) { process.stderr.write(e.message + '\n'); return 5; }
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') { process.stderr.write(`找不到文件: ${file}\n`); return 3; }
      throw e;
    }
  }

  if (cmd === 'run') {
    const file = rest[0];
    if (!file) { usage(); return 2; }
    const recipe = parseRecipe(readFileSync(resolve(file), 'utf8'), file);
    const input = flag('--input') ? JSON.parse(readFileSync(resolve(flag('--input')!), 'utf8')) : {};

    // 注册 agent 节点实现（`agent.session@1`）并给出运行时上下文。
    // 不注册的话，recipe 里任何 agent 节点都会报 missing_impl——这正是 review #7。
    const [{ loadProfile }, { buildModels, explainUnavailable }, homeMod] = await Promise.all([
      import('./harness/profile.ts'), import('./harness/models.ts'), import('./harness/home.ts'),
    ]);
    await import('./runtime/agent-impl.ts');
    const profile = loadProfile(defaultProfilePath());
    const models = buildModels(profile);
    const cwd = flag('--dir') ?? process.cwd();
    // 默认写当前项目的 home，与 `myos ls` / `myos show` 一致（不然「列得出、打不开」）
    const runHome = flag('--home') ?? homeMod.projectHome(cwd);
    const store = new EventStore(runHome);
    const runtime = { models, profile, home: runHome, cwd };
    const usedAgent = recipe.nodes.some((n) => n.uses.startsWith('agent.'));
    if (usedAgent) {
      const missing = recipe.nodes
        .filter((n) => n.uses.startsWith('agent.'))
        .map((n) => resolveTierName(profile, n.tier ?? recipe.harness.tier ?? 'weak'))
        .filter((ref) => ref && !models.getModel(ref.provider, ref.model));
      if (missing.length) {
        const why = explainUnavailable(models, missing[0]!.provider) ?? '未注册';
        process.stderr.write(`recipe 需要模型 ${missing[0]!.provider}/${missing[0]!.model}，但不可用：${why}\n`);
        return 3;
      }
    }
    const r = await runRecipe(recipe, input, store, { runtime });
    process.stdout.write(`${r.run_id} ${r.status}\n`);
    return r.status === 'ok' ? 0 : 1;
  }

  if (cmd === 'chat') {
    const message = rest[0];
    if (!message) { usage(); return 2; }
    const driverName = flag('--driver');

    // 默认：MYOS 自己的 harness（主线）；--driver 则驱动外部 agent（对照组）
    let streamed = '';
    if (!driverName) {
      // 懒加载：harness 会把 pi-durable / pi-ai 整包拖进来，静态 import 会让 --version 从 20ms 涨到 260ms
      const [{ runInHarness }, { loadProfile }, { buildModels, explainUnavailable }, { OpenVikingMemory }, home] = await Promise.all([
        import('./harness/run.ts'), import('./harness/profile.ts'),
        import('./harness/models.ts'), import('./harness/memory.ts'), import('./harness/home.ts'),
      ]);
      const cwd = flag('--dir') ?? process.cwd();
      const projHome = flag('--home') ?? home.projectHome(cwd);
      if (rest.includes('--new')) home.bumpSession(projHome);
      const profile = loadProfile(flag('--profile') ?? defaultProfilePath());
      const tier = (flag('--tier') ?? 'weak') as 'weak' | 'strong' | 'local';
      const ref = profile.tiers[tier];
      if (!ref) { process.stderr.write(`tier ${tier} 未配置模型\n`); return 3; }
      const modelsChat = buildModels(profile);
      if (!modelsChat.getModel(ref.provider, ref.model)) {
        const why = explainUnavailable(modelsChat, ref.provider) ?? '未注册';
        process.stderr.write(`tier ${tier} 不可用（${ref.provider}）：${why}\n`);
        return 3;
      }
      const abortCtl = new AbortController();
      const onSigint = () => {
        process.stderr.write('\n[中断] 正在收尾……\n');
        abortCtl.abort();
      };
      process.on('SIGINT', onSigint);

      const r = await runInHarness({
        signal: abortCtl.signal,
        home: projHome,
        cwd,
        input: message,
        model: { provider: ref.provider, modelId: ref.model },
        thinkingLevel: ref.thinking,
        models: modelsChat,
        // chat 默认开记忆；--no-memory 关掉（做对照实验时必须关）
        memory: rest.includes('--no-memory') ? undefined : new OpenVikingMemory(),
        onProgress: (p) => {
          if (p.kind === 'text') { streamed += p.text; process.stdout.write(p.text); }
          else if (p.kind === 'tool') process.stdout.write(`\n[tool] ${p.name}\n`);
        },
      });
      // watch 的增量是节流的，末尾可能落后于已提交的答案：只补差量，不重复打印
      if (!streamed) process.stdout.write(r.answer);
      else if (r.answer.startsWith(streamed)) process.stdout.write(r.answer.slice(streamed.length));
      else if (r.answer !== streamed) process.stdout.write('\n' + r.answer);
      process.stdout.write(`\n${r.run_id} ${r.status}\n`);
      return r.status === 'ok' ? 0 : 1;
    }

    const r = await runDriver({
      cwd: flag('--dir') ?? process.cwd(),
      home: flag('--home') ?? home(),
      message,
      tools: flag('--tools'),
      model: flag('--model'),
      extraArgs: rest.includes('--offline') ? ['--offline'] : [],
      timeoutMs: Number(flag('--timeout') ?? 10 * 60 * 1000),
    });
    process.stdout.write(`${r.run_id} exit=${r.exitCode}\n`);
    if (r.exitCode !== 0 && r.stderr) process.stderr.write(r.stderr.slice(-800) + '\n');
    return r.exitCode === 0 ? 0 : 1;
  }

  if (cmd === 'otel') {
    if (rest[0] !== 'check') { process.stderr.write('用法：myos otel check\n'); return 2; }
    const tel = await import('./telemetry/otlp.ts');
    const cfg = tel.configFromEnv();
    if (!cfg) {
      process.stderr.write('没有 OTEL 配置。需要：\n' +
        '  OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=https://<host>/v1/traces\n' +
        '  OTEL_EXPORTER_OTLP_TRACES_HEADERS="x-tls-otel-tracetopic=…,x-tls-otel-apikey=…,x-tls-otel-region=…"\n');
      return 3;
    }
    const problem = tel.configProblem(cfg);
    if (problem) { process.stderr.write(`配置有问题：${problem}\n`); return 3; }
    // 发一个最小 trace：能在面板里搜到 traceId 才算真的通
    const runId = `r-otel${Date.now().toString(36).slice(-4)}`;
    const now = new Date().toISOString();
    const events: any[] = [
      { seq: 1, ts: now, type: 'run.started', run_id: runId, correlation_id: 'c-probe', payload: { via: 'otel-check', model: 'probe/probe' } },
      { seq: 2, ts: now, type: 'run.finished', run_id: runId, correlation_id: 'c-probe', payload: { status: 'ok' } },
    ];
    const r = await tel.exportTraces(events, cfg);
    const traceId = tel.traceIdOf(runId);
    if (!r.ok) { process.stderr.write(`失败：${r.error}\n`); return 1; }
    process.stdout.write(`已发送。\n  traceId: ${traceId}\n  run: ${runId}\n  服务名: ${cfg.serviceName}\n` +
      `去面板按 traceId 搜索；搜不到说明后端没真正存下，不能算通。\n`);
    return 0;
  }

  if (cmd === 'coverage') {
    const [{ baseDir }, cov, src] = await Promise.all([
      import('./harness/home.ts'), import('./eval/coverage.ts'), import('./eval/sources.ts'),
    ]);
    const days = Number(flag('--days') ?? 7);
    const since = Date.now() - days * 86_400_000;
    const myos = src.myosIntervals(baseDir()).filter((i) => i.end >= since);
    const ext = [
      ...src.sessionDirsIntervals(src.piSessionDirs(), since),
      ...src.sessionDirsIntervals(src.claudeSessionDirs(), since),
    ];
    process.stdout.write(cov.formatCoverage(cov.computeCoverage(myos, ext)) + '\n');
    return 0;
  }

  if (cmd === 'note') {
    const text = rest.filter((x) => !x.startsWith('--')).join(' ').trim();
    if (!text) { process.stderr.write('用法：myos note "这里少了分页"\n'); return 2; }
    const [{ projectHome }, { addNote }] = await Promise.all([
      import('./harness/home.ts'), import('./harness/feedback.ts'),
    ]);
    const cwd = flag('--dir') ?? process.cwd();
    const r = addNote({ home: flag('--home') ?? projectHome(cwd), text, runId: flag('--run'), excerpt: flag('--excerpt') });
    process.stdout.write(`已记下 → ${r.runId}\n`);
    return 0;
  }

  if (cmd === 'feedback') {
    const [{ projectHome }, { readFeedback }] = await Promise.all([
      import('./harness/home.ts'), import('./harness/feedback.ts'),
    ]);
    const cwd = flag('--dir') ?? process.cwd();
    const rows = readFeedback(flag('--home') ?? projectHome(cwd), Number(flag('--limit') ?? 20));
    if (!rows.length) { process.stdout.write('还没有记过判断\n'); return 0; }
    for (const r of rows) process.stdout.write(`${r.ts.slice(0, 16)}  ${r.run_id}  [${r.status}]  ${r.text}\n`);
    return 0;
  }

  if (cmd === 'state') {
    const [{ projectHome }, st, gen] = await Promise.all([
      import('./harness/home.ts'), import('./harness/state.ts'), import('./harness/stategen.ts'),
    ]);
    const cwd = flag('--dir') ?? process.cwd();
    const home = flag('--home') ?? projectHome(cwd);
    const body = gen.renderAutoBlock(home, Number(flag('--limit') ?? 5));
    if (rest.includes('--write')) {
      st.writeAutoBlock(join(cwd, 'STATE.md'), body);
      process.stdout.write(`已更新 ${join(cwd, 'STATE.md')} 的机器段\n`);
    } else {
      process.stdout.write(body + '\n');
    }
    const s = st.readState(cwd);
    if (s?.overLimit) {
      process.stderr.write(`STATE.md 有 ${s.lines} 行，超过上限 ${st.MAX_LINES} 行——请压缩或删掉久远历史\n`);
      return 1;
    }
    return 0;
  }

  if (cmd === 'ls') {
    const { listProjects } = await import('./harness/home.ts');
    const rows = listProjects();
    if (!rows.length) { process.stdout.write('还没有任何项目会话\n'); return 0; }
    for (const r of rows) {
      process.stdout.write(`${r.slug}\n  runs=${r.runs}  last=${r.lastRun?.ts ?? '-'}  ${r.lastRun?.status ?? '-'}  ${r.lastRun?.input ?? ''}\n`);
    }
    return 0;
  }

  if (cmd === 'show') {
    const id = rest[0];
    if (!id) { usage(); return 2; }
    const homeMod = await import('./harness/home.ts');
    const cwd = flag('--dir') ?? process.cwd();
    // 默认查当前项目：`myos ls` 列出来的 run 都在项目目录下，
    // 查全局 ~/.myos 会「列出了却打不开」（review #9）。找不到再遍历所有项目。
    const h = homeMod.locateRun(id, { home: flag('--home') ?? homeMod.projectHome(cwd), cwd });
    if (!h) { process.stderr.write(`没有这个 run: ${id}\n`); return 3; }
    const events = new EventStore(h).readRun(id);
    if (flag('--home') === undefined) process.stderr.write(`${h}\n`);
    for (const e of events) {
      process.stdout.write(`${String(e.seq).padStart(4, '0')} ${e.type.padEnd(18)} ${e.node_id ?? ''}\n`);
    }
    return 0;
  }

  if (!cmd) {
    const [{ startChatTui }, { openSession }, profileMod, { buildModels, explainUnavailable }, { OpenVikingMemory }, homeMod, { getSupportedThinkingLevels, clampThinkingLevel }, { modelLabel }] = await Promise.all([
      import('./tui/chat.ts'), import('./harness/session.ts'), import('./harness/profile.ts'),
      import('./harness/models.ts'), import('./harness/memory.ts'), import('./harness/home.ts'),
      import('@earendil-works/pi-ai'), import('./tui/interaction.ts'),
    ]);
    const profile = profileMod.loadProfile(flag('--profile') ?? defaultProfilePath());
    const tier = (flag('--tier') ?? 'weak') as 'weak' | 'strong' | 'local';
    const ref = profile.tiers[tier];
    if (!ref) { process.stderr.write(`tier ${tier} 未配置模型\n`); return 3; }
    const cwd = flag('--dir') ?? process.cwd();
    const projHome = flag('--home') ?? homeMod.projectHome(cwd);
    if (rest.includes('--new')) homeMod.bumpSession(projHome);
    // --resume <n> 与退出时打印的命令对应；不传就沿用 current
    const resumeAt = flag('--resume');
    if (resumeAt !== undefined) {
      const hit = homeMod.resolveSession(projHome, resumeAt);
      if (hit.ambiguous) {
        process.stderr.write(`有多个会话匹配 ${resumeAt}：${hit.ambiguous.join(', ')}\n`);
        return 2;
      }
      if (!hit.id) {
        process.stderr.write(`没有会话 ${resumeAt}（现有：${homeMod.listSessions(projHome).join(', ') || '无'}）\n`);
        return 3;
      }
      homeMod.setCurrentSession(projHome, hit.id);
    }

    const models = buildModels(profile);
    if (!models.getModel(ref.provider, ref.model)) {
      const why = explainUnavailable(models, ref.provider) ?? '未注册';
      process.stderr.write(`tier ${tier} 不可用（${ref.provider}）：${why}\n`);
      return 3;
    }
    const sessionOptions = {
      home: projHome, cwd, models,
      approve: rest.includes('--approve'), noApprove: rest.includes('--no-approve'),
      model: { provider: ref.provider, modelId: ref.model },
      thinkingLevel: ref.thinking,
    };
    // 用户在启动询问里选了加载时，重开会话要带上 approve（原 flag 仍然只是 flag）
    let approved = rest.includes('--approve');
    const approvedOptions = { ...sessionOptions, get approve() { return approved; } };
    let session = await openSession(sessionOptions);
    const memory = rest.includes('--no-memory') ? undefined : new OpenVikingMemory();
    // prompt 模板与技能：文件即真相，启动时读一次（/reload 会重新走这里）
    const { loadTemplates, parseArgs, expandTemplate } = await import('./harness/templates.ts');
    const { discoverSkills } = await import('./harness/skills.ts');
    // 项目级模板要等 trust 算完才知道能不能读（见下方 trust 计算）
    let templates: Awaited<ReturnType<typeof loadTemplates>> = [];
    let first = true;

    // 界面拿到「会话变了」的信号后回放新历史、刷新状态行
    let onSessionSwitched: (() => void) | undefined;
    const reopen = async (id: string) => {
      const { model, thinkingLevel } = await session.settings();
      await session.close();
      session = await openSession({ ...approvedOptions, id, model: model ?? sessionOptions.model, thinkingLevel });
      homeMod.setCurrentSession(projHome, id);
      first = true;   // 新会话重新召回一次记忆
      onSessionSwitched?.();
    };

    const showThinking = async (requested?: string) => {
      const { model, thinkingLevel } = await session.settings();
      const active = model && models.getModel(model.provider, model.modelId);
      if (!active) return '当前模型不可用';
      const levels = getSupportedThinkingLevels(active);
      const available = `可用档位：${levels.join(' / ')}`;
      if (!requested) return `当前思考档位：${thinkingLevel}\n${available}`;
      const level = levels.find((candidate) => candidate === requested.toLowerCase());
      if (!level) return `不支持的思考档位：${requested}\n${available}`;
      await session.configure({ thinkingLevel: level });
      return `思考档位已设为 ${level}`;
    };

    let refreshSessionFooter = async () => {};
    const sessionCtx = {
      newSession: async () => {
        const id = homeMod.bumpSession(projHome);
        await reopen(id);
        return `已开新会话 ${id}`;
      },
      resume: async (query?: string) => {
        const hit = homeMod.resolveSession(projHome, String(query));
        if (hit.ambiguous) return `有多个会话匹配 ${query}：${hit.ambiguous.join(', ')}`;
        if (!hit.id) {
          const all = homeMod.listSessions(projHome);
          return `没有会话 ${query}（现有：${all.join(', ') || '无'}）`;
        }
        await reopen(hit.id);
        return `已切到会话 ${hit.id}`;
      },
      reload: async () => {
        await reopen(session.id);
        return `已重新加载（扩展与 skills 已刷新，会话 ${session.id} 保留）`;
      },
      trust: async () => {
        await trustMod.saveTrust(trust.saveDir ?? cwd, true, homeMod.baseDir());
        return `已记住：${trust.saveDir ?? cwd} 已受信任（下次启动生效）`;
      },
      thinking: showThinking,
      settings: async () => {
        const { model, thinkingLevel } = await session.settings();
        return [
          '当前设置（只读；改文件后 /reload）',
          `  模型           ${model ? `${model.provider}/${model.modelId}` : '?'}`,
          `  思考档位       ${thinkingLevel}`,
          `  上下文上限     ${profile.tiers[tier]?.contextWindow ?? '模型默认'}`,
          `  压缩           ${process.env.MYOS_TURN_TIMEOUT_MS ? '阈值见 profile' : 'durable 默认（自动）'}`,
          `  单轮超时       ${process.env.MYOS_TURN_TIMEOUT_MS ?? 180000} ms`,
          `  项目信任       ${trust.granted ? '已授权' : trust.hasProtected ? '未授权（受限）' : '无受保护资源'}`,
          `  模板           ${templates.length} 个${templates.length ? `：${templates.map((x) => x.name).join(', ')}` : ''}`,
          '  改哪里：profiles/default.yaml · ~/.myos/prompts/*.md · 环境变量 MYOS_*',
        ].join('\n');
      },
      hotkeys: async () => {
        const { getKeybindings } = await import('@earendil-works/pi-tui');
        const kb = getKeybindings();
        const rows: [string, string][] = [
          ['Enter 发送', 'Ctrl-J 换行'],
          ['↑/↓ 历史', 'Tab 补全'],
          ['Ctrl-C 中断（空闲时退出）', 'Esc 取消选择器'],
          ['PageUp/PageDown 翻转录（全屏）', '/ 命令补全 · @ 文件补全'],
        ];
        const conflicts = kb?.getConflicts?.() ?? [];
        return ['快捷键', ...rows.map(([a, b]) => `  ${a.padEnd(34)} ${b}`),
          conflicts.length ? `  冲突：${conflicts.map((c: any) => c.keybinding).join(', ')}` : ''].filter(Boolean).join('\n');
      },
      template: async (name: string, rest2: string) => {
        const tpl = templates.find((x) => x.name === name);
        if (!tpl) return undefined as any;
        return expandTemplate(tpl.body, parseArgs(rest2));
      },
      skillAsCommand: async (name: string, rest2: string) => {
        const s = discoverSkills(cwd).find((x) => x.name === name);
        if (!s) return undefined as any;
        const { readFileSync } = await import('node:fs');
        const body = readFileSync(s.path, 'utf8').replace(/^---[\s\S]*?---\n/, '');
        return `使用技能「${s.name}」：\n\n${body}\n\n${rest2}`.trim();
      },
      fork: async () => {
        const parentId = session.id;      // reopen 之后就变成新会话了，先记下来
        const newId = await session.forkAt();
        await reopen(newId);
        return `已从此处分叉：${newId}（父 ${parentId}）`;
      },
      clone: async () => {
        const parentId = session.id;
        const newId = await session.forkAt();
        await reopen(newId);
        return `已复制为新会话 ${newId}（来自 ${parentId}）`;
      },
      tree: async () => {
        const rows = homeMod.sessionSummaries(projHome);
        const byParent = new Map<string | undefined, typeof rows>();
        for (const r of rows) {
          const parent = homeMod.findSession(projHome, r.id)?.parent;
          byParent.set(parent, [...(byParent.get(parent) ?? []), r]);
        }
        const lines: string[] = [];
        const walk = (parent: string | undefined, depth: number) => {
          for (const r of byParent.get(parent) ?? []) {
            const mark = r.id === session.id ? '← 当前' : '';
            lines.push(`${'  '.repeat(depth)}${r.parent ? '└ ' : ''}${r.id}  ${r.firstText ?? '(空)'} ${mark}`);
            walk(r.id, depth + 1);
          }
        };
        walk(undefined, 0);
        return lines.length ? lines.join('\n') : '还没有会话';
      },
      name: async (want?: string) => {
        if (!want) {
          const cur = homeMod.getSessionName(projHome, session.id);
          return cur ? `会话名：${cur}` : '这个会话还没有名字（/name <名字> 设置）';
        }
        homeMod.setSessionName(projHome, session.id, want);
        await refreshSessionFooter();
        return `已命名为 ${want}`;
      },
      session: async () => {
        const { model, thinkingLevel } = await session.settings();
        const s = await session.stats();
        const pct = s.contextWindow ? `${Math.round((s.contextTokens / s.contextWindow) * 100)}%` : '?';
        return [
          `会话 ${session.id}${homeMod.getSessionName(projHome, session.id) ? `（${homeMod.getSessionName(projHome, session.id)}）` : ''}`,
          `模型 ${model ? `${model.provider}/${model.modelId}` : '?'} · 档位 ${thinkingLevel}`,
          `上下文 ${pct}（${s.contextTokens}/${s.contextWindow}）`,
          `累计 ↑${s.input} ↓${s.output} R${s.cacheRead} W${s.cacheWrite} · $${s.cost.toFixed(4)}`,
        ].join('\n');
      },
      compact: async (instructions?: string) => {
        await session.compact(instructions);
        return '已开始压缩（摘要生成后在下一轮生效）';
      },
      copy: async () => {
        const text = await session.lastAnswer();
        if (!text) return '还没有可复制的回答';
        const clip = (await import('@earendil-works/pi-tui')).getNativeClipboard?.();
        if (!clip) return '这个终端拿不到剪贴板';
        await clip.writeText?.(text);
        return `已复制最后一条回答（${text.length} 字）`;
      },
      export: async (path?: string) => {
        const { mkdirSync, writeFileSync } = await import('node:fs');
        const dir = path ?? `${projHome}/exports`;
        mkdirSync(dir, { recursive: true });
        const target = `${dir}/${session.id}.md`;
        const items = await session.history(200);
        const body = items.map((m) => (m.role === 'user' ? `## 你\n\n${m.text}` : `${m.text}`)).join('\n\n');
        const s = await session.stats();
        writeFileSync(target, `# 会话 ${session.id}\n\n上下文 ${s.contextTokens} tok · 累计 $${s.cost.toFixed(4)}\n\n${body}\n`);
        return `已导出 ${target}`;
      },
      model: async (name?: string) => {
        if (!name) {
          const rows = profileMod.listModelNames(profile).map((x) => `  ${x.name.padEnd(16)} ${x.ref.provider}/${x.ref.model}  (${x.kind})`);
          return '可用模型：\n' + rows.join('\n') + '\n用法：/model <名字|provider/model>';
        }
        const hit = profileMod.resolveModelName(profile, name);
        if (!hit) {
          const names = profileMod.listModelNames(profile).map((x) => x.name).join(' / ');
          return `没有这个名字：${name}\n可用：${names} 或 provider/model`;
        }
        const { ref: next } = hit;
        const model = models.getModel(next.provider, next.model);
        if (!model) {
          const why = explainUnavailable(models, next.provider) ?? '未注册';
          return `模型不可用（${next.provider}/${next.model}）：${why}`;
        }
        const { thinkingLevel } = await session.settings();
        const level = clampThinkingLevel(model, thinkingLevel);
        await session.configure({ model: { provider: model.provider, modelId: model.id }, thinkingLevel: level });
        return `模型已切到 ${name} · 思考档位 ${level}`;
      },
    };

    let pastedImages: { path: string; mimeType: string; data: string }[] = [];
    const askFn = async (
      text: string,
      onProgress: (d: string) => void,
      signal: AbortSignal,
      onTool?: (name: string, args?: string) => void,
    ) => {
      // `@path` 提及：把文件内容带进第一条消息（照 pi 的语义），并记进事件
      const { expandMentions } = await import('./harness/mentions.ts');
      // 与 read 工具同一份 Photon processor：按当前模型的限制缩放
      const mention = await expandMentions(text, cwd, undefined, async (bytes, mimeType) => {
        const { imageLimits } = await import('@earendil-works/pi-durable/tools');
        const { createNodePhotonImages } = await import('@earendil-works/pi-durable/images/node');
        const { model } = await session.settings();
        const active = model ? models.getModel(model.provider, model.modelId) : undefined;
        const store = globalThis as any;
        store.__myosImages ??= createNodePhotonImages({ worker: true });
        const processor = await store.__myosImages;
        const out = await processor.prepare(bytes, mimeType, imageLimits(active));
        return out ? { data: out.data, mimeType: out.mimeType } : undefined;
      });
      if (mention.skipped.length) {
        process.stderr.write(`[提及] 跳过：${mention.skipped.map((s) => `${s.path}（${s.reason}）`).join('、')}\n`);
      }
      if (mention.images.length) {
        onProgress(`\n[图片] 已带上 ${mention.images.length} 张：${mention.images.map((i) => i.path).join('、')}\n`);
      }
      const images = [...mention.images, ...pastedImages];
      pastedImages = [];   // 只跟一条消息走
      const r = await session.ask(mention.text, {
        files: mention.files,
        images,
        signal,
        onProgress: (p) => {
          if (p.kind === 'text') onProgress(p.text);
          else if (p.kind === 'tool') onTool?.(p.name, (p as any).args);
        },
        // 记忆只在开场召回一次；且**未初始化的项目不召回**（spec/memory.md §2.1）
        memory: first && initialized ? memory : undefined,
      });
      first = false;
      return { ok: r.status === 'ok', text: r.answer, note: `${r.run_id} ${r.status}` };
    };
    const initialized = (await import('node:fs')).existsSync((await import('node:path')).join(cwd, 'AGENTS.md'));
    const trustMod = await import('./harness/trust.ts');
    const trust = trustMod.resolveTrust(cwd, { approve: rest.includes('--approve'), noApprove: rest.includes('--no-approve'), home: homeMod.baseDir() });
    // 有界面时交给 TUI 里的选择框问；无界面时才打这行字
    if (trust.hasProtected && !trust.granted && rest.includes('--plain')) {
      process.stderr.write(`这个目录有 ${trust.protectedPaths.length} 处可执行资源，未信任，已跳过（--approve 或 /trust 可授权）\n`);
    }
    let hinted = false;
    const resumeHint = () => {
      if (hinted) return;
      hinted = true;
      process.stdout.write(`\n要继续这次会话：\n  cd ${cwd} && myos --resume ${session.id}\n`);
    };
    templates = loadTemplates(cwd, { home: homeMod.baseDir(), allowProject: trust.granted });
    const title = `MYOS · ${cwd.split('/').pop()} · ${tier}(${ref.model})`;
    const hints = initialized ? [] : ['输入 /init 生成项目说明（AGENTS.md）。'];
    // 启动时问一次，而不是让人记一条命令（Claude Code / pi 都这么做）。
    // 无界面时（--plain、管道）不问，直接不加载——和 pi 的 -p 一致。
    const trustPrompt = trust.hasProtected && trust.source === 'default' && !rest.includes('--plain')
      ? {
          // 显示成相对路径：绝对路径太长会被终端折行，看不出是哪一处
          paths: trust.protectedPaths.map((p) => (p.startsWith(cwd + '/') ? p.slice(cwd.length + 1) : p)),
          choose: async (choice: 'once' | 'always' | 'deny') => {
            if (choice === 'deny') return '这次不加载项目级的 skills 与扩展';
            approved = true;
            if (choice === 'always') {
              trustMod.saveTrust(trust.saveDir ?? cwd, true, homeMod.baseDir());
              await reopen(session.id);
              return `已受信任并记住：${trust.saveDir ?? cwd}（项目级 skills 与扩展已生效）`;
            }
            await reopen(session.id);
            return '本次已加载（下次进来还会再问）';
          },
        }
      : undefined;

    if (rest.includes('--plain')) {
      const { startPlain } = await import('./tui/plain.ts');
      await startPlain({
        title, home: projHome, ask: askFn, ctx: sessionCtx,
        // /exit 走 process.exit：提示必须在退出之前打，否则永远看不到
        onExit: async () => { resumeHint(); await session.close(); },
      });
      resumeHint();   // 输入流结束（管道）时也提示一次
      return 0;
    }

    try {
      await startChatTui({
        title, hints, trust: trustPrompt, home: projHome, ctx: sessionCtx,
        inline: rest.includes('--inline'),
        cwd: cwd.split('/').pop(),
        absCwd: cwd,
        sessionId: session.id,
        loadHistory: () => session.history(12),
        onSessionSwitched: (fn: () => void) => { onSessionSwitched = fn; },
        onImage: (bytes: Uint8Array) => {
          // 剪贴板给的是原始字节，按 PNG 魔数判断类型（mac 剪贴板常见就是 PNG）
          const isPng = bytes[0] === 0x89 && bytes[1] === 0x50;
          pastedImages.push({
            path: '<clipboard>',
            mimeType: isPng ? 'image/png' : 'image/jpeg',
            data: Buffer.from(bytes).toString('base64'),
          });
        },
        listModels: async () =>
          profileMod.listModelNames(profile)
            .filter((x) => x.kind !== 'role')   // judge 不是聊天模型
            .map((x) => ({
              id: x.name,
              name: x.name,
              description: `${x.ref.provider}/${x.ref.model}${x.kind === 'tier' ? ' · 档位' : ''}`,
            })),
        listSessions: async () => {
          const now = Date.now();
          // 摘要从事件流算（首句话 + 最后活动），不新增状态
          return homeMod.sessionSummaries(projHome).map((s) => {
            const mins = Math.round((now - s.lastUsedAt) / 60000);
            const when = mins < 1 ? '刚刚' : mins < 60 ? `${mins} 分钟前` : mins < 1440 ? `${Math.round(mins / 60)} 小时前` : `${Math.round(mins / 1440)} 天前`;
            const what = s.firstText ? s.firstText.replace(/\s+/g, ' ') : `${s.runs} 次运行`;
            return { id: s.id, label: `${when} · ${what}${s.id === session.id ? ' · 当前' : ''}` };
          });
        },
        modelLabel: `${tier}(${ref.model})`,
        thinkingLabel: ref.thinking,
        branch: branchName(cwd),
        status: async () => {
          const { model, thinkingLevel } = await session.settings();
          const active = model && models.getModel(model.provider, model.modelId);
          const stats = await session.stats();
          const label = modelLabel(profile, model) ?? 'no-model';
          // 右侧照 pi：provider 在需要时前置，reasoning 模型带档位
          const right = active?.reasoning ? `${label} • ${thinkingLevel === 'off' ? 'thinking off' : thinkingLevel}` : label;
          return { model: right, thinking: thinkingLevel, session: session.id, usage: { ...stats } };
        },
        ask: askFn,
        onExit: async () => { resumeHint(); await session.close(); },
      });
    } catch (e) {
      // 没有 TTY（管道、CI）时 TUI 起不来，别装作成功
      process.stderr.write(`TUI 启动失败：${(e as Error).message}\n没有终端时用：myos --plain\n`);
      return 3;
    }
    // TUI 自己负责退出（内部调 process.exit）。
    // 这里必须挂住：否则 main 返回 0 → process.exit(0) 会把刚起来的界面立刻杀掉。
    return await new Promise<number>(() => {});
  }

  usage();
  return 2;
}

// 通过 npm link 调用时，argv[1] 是软链路径、import.meta.url 是真路径，直接比会不相等 → 什么都不执行
function isEntrypoint(): boolean {
  const arg = process.argv[1];
  if (!arg) return false;
  const self = fileURLToPath(import.meta.url);
  try {
    return realpathSync(arg) === realpathSync(self);
  } catch {
    return arg === self;
  }
}

if (isEntrypoint()) {
  main(process.argv).then((c) => process.exit(c));
}
