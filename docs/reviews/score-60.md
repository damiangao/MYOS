# 60 分怎么算：基础功能对标 pi

> 触发（2026-12-10，用户）：**「你这全部做完可能只有 40 分，你基础功能要对标 pi 才能够 60 分。」**
>
> 所以 60 分不是"把我列的 6 项修完"，而是**基础功能与 pi 逐项对齐**。
> 这份文件定义那个清单和判据，等你点头再开工（验收标准要你批）。

---

## 1. 打分结构（合计 100）

| 段 | 分值 | 含义 |
|---|---|---|
| **A 基础功能对标** | **60** | pi 有、我们没有的东西；这是及格线 |
| B 打磨 | 20 | 已有能力的质量（滚动、过滤、补全、主题、状态行细节） |
| C 差异化 | 20 | MYOS 独有的：事件流、rubric/judge/配对比较、recipe/固化 |

**A 段全部达成 = 60 分。** 我现在 20 分，差的是整个 A 段，不是那 6 项打磨。

## 2. A 段清单（60 分，按"没有就没法日常用"排序）

### A1 会话与上下文（20 分）

| 项 | pi 的行为 | MYOS 现状 |
|---|---|---|
| `/resume` 选择器（可搜、可跨目录） | `SessionSelectorComponent` + `fuzzyFilter`，Tab 含其它目录 | 有选择列表，无过滤、无跨目录 |
| `/name` 会话命名 | 设置显示名 | ❌ |
| `/session` 会话信息与统计 | 当前会话的模型/token/成本 | ❌ |
| `/compact [指令]` 手动压缩 | 可带自定义指令 | ❌ |
| `/fork` 从某条消息分叉 | 新会话，从该消息起 | ❌ |
| `/tree` 会话内导航 | 分支树 | ❌ |
| `/clone` 复制当前分支 | 新会话副本 | ❌ |
| `/copy` 复制上一条回答 | | ❌ |
| `/export` 导出（HTML/JSONL） | | ❌ |
| **resume 后看到完整历史**（含工具调用） | 回放整段 | 部分（只有正文，无工具） |

### A2 输入（10 分）

| 项 | pi 的行为 | MYOS 现状 |
|---|---|---|
| `@file` 引用文件 | 命令行参数 + 输入框内 @ 补全 | ❌ |
| 图片粘贴（ctrl+v） | 多模态输入 | ❌ |
| 多行输入 | shift+enter / ctrl+j | ✅（Editor 自带，但提示里没写） |
| 粘贴大段文本 | 括号粘贴、paste marker | 未验证 |
| 命令 + 文件双补全 | `CombinedAutocompleteProvider` | 只有斜杠命令 |

### A3 模型与设置（8 分）

| 项 | pi 的行为 | MYOS 现状 |
|---|---|---|
| `/model` 选择器 | 列表选择、Ctrl+P 循环 | 只能打名字 |
| `/settings` | 图形化设置（默认模型、档位、压缩参数…） | ❌ |
| `/thinking` | 按模型校验 | ✅ |
| `/login` `/logout` | 凭据管理 | ❌（只能改 profile/env） |

### A4 可见性（12 分）— 决定"信不信它"

| 项 | pi 的行为 | MYOS 现状 |
|---|---|---|
| footer：↑↓ 用量、缓存命中率 | 两行布局、右对齐、超宽截断 | 无 |
| footer：`$` 成本 | `calculateCost` | **恒为 0** |
| footer：上下文占用 `56.9%/1.0M (auto)` | `estimateContext` + 窗口 | ❌ |
| 工具调用渲染（名称 + 参数 + 结果折叠） | 专用组件，含 diff | 只有一行 `⏺ grep …` |
| 长输出滚动 | `ScrollView` | **翻不回去** |
| 重试/压缩过程可见 | 状态提示 | ❌ |
| 上下文压缩自动触发 | 阈值 + `modelOverrides` | 从未触发过 |

### A5 项目与扩展（10 分）

| 项 | pi 的行为 | MYOS 现状 |
|---|---|---|
| 项目信任 | 启动询问，默认不信任 | ✅（刚补） |
| skills 作为 `/skill:name` 命令 | | ❌（只能由模型调 `skill` 工具） |
| prompt 模板（`/review` 等，`~/.pi/agent/prompts/*.md`） | | ❌ |
| MCP 管理 `/mcp` | 含 OAuth、工具暴露控制 | ❌ |
| `/reload` | 重载 keybindings/extensions/skills/templates/themes | 只有扩展与 skills |
| `/hotkeys` | 列出当前键位 | ❌ |
| keybindings 自定义（`keybindings.json`） | | ❌ |
| 主题 | 内置多套 | 极简一套 |

> 注：subagent 与 MCP 在 pi 里是扩展/内置能力，但对你是**日常主力**，所以 subagent 归 A 段
> （见 `docs/plan/m2-subagent.md`），MCP 排在 A5 末位。

## 3. B 段打磨（20 分）

S2–S7 那些：ScrollView 之外的行距/对齐、`fuzzyFilter`、`CombinedAutocompleteProvider`、
状态行配色分级、`ConversationTranscript` 的分页与 gap、外部编辑器、`/changelog`。

## 4. C 段差异化（20 分，已有）

事件流与 `run.*` 语义、rubric / judge / 配对比较（α 0.89）、recipe 执行、覆盖率。
**这段现在就该有分**——它是 MYOS 存在的理由；但因为 A 段没及格，用不上。

## 5. 判据写法（每项一条，用户可见）

举三个例子，其余同格式：

- `/resume`：打 `/resume` 出现列表；输入 `ab` 只剩 id 含 `ab` 的会话；Tab 能看到其它目录的会话
- footer 成本：跑一次真实问答后，`myos show <run>` 与 TUI footer 都显示非零金额，波动与账单同量级
- `@file`：输入 `看下 @src/cli.ts` 时出现文件补全；发送后模型读到的是该文件内容

## 6. 批次（每批做完让你打分，不一次推完）

| 批 | 内容 | 完成后预估 |
|---|---|---|
| 1 | A4 可见性（footer 用量/成本/上下文 + ScrollView + 工具渲染 + 重试可见） | 20 → ~35 |
| 2 | A1 会话（选择器过滤、name/session/compact/copy/export、fork/clone/tree） | ~45 |
| 3 | A2+A3 输入与模型（@file、图片、选择器、settings、login） | ~55 |
| 4 | A5 扩展（skill 命令、prompt 模板、hotkeys、keybindings、主题）+ 首批 subagent | ~60 |

## 7. 需要你点头的两件事

1. **A 段这 18 项是不是"基础"？** 有没有该加/该删的（比如 `/tree` `/clone` 你平时用吗）
2. **批次顺序**：先可见性（1）还是先会话（2）？
