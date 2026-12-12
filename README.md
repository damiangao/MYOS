# MYOS

**让一个人做过的事，变成会自己变好的做法。**

MYOS 是一个本地 agent 控制面：它不是又一个聊天客户端，而是把「你做过一次的事」记成可测量的轨迹，
再用来判断下一次改动到底改好了没有。目标是个人 RSI —— 经验固化下来，改动靠证据而不是靠感觉。

> **状态：早期，自己在用。** 日常 agent 能力（TUI、工具、多轮、中断、会话恢复、skills、记忆）
> 已经能跑，正在用真实工作验证够不够用；「从轨迹固化出 recipe」还没开始。
> 英文版：[README.en.md](README.en.md)

## 为什么不是又一个 agent CLI

现成的 agent 都擅长「这一次帮你做完」。MYOS 关心的是**第二次**：

- 同一件事做了三遍，能不能沉淀成一个可复用的做法
- 改了做法之后，是变好了还是只是变了
- 变好的幅度，能不能和噪声分开

所以 MYOS 里每个动作都落成事件，每次改动都要有断言，测量结果决定保留还是回滚。
没有测量支撑的「优化」不算优化。

## 快速开始

```bash
git clone https://github.com/damiangao/MYOS.git
cd MYOS
npm install
npm link            # 之后从任何项目目录都能直接跑 myos

cd ~/your-project   # cwd 就是 workspace，和 pi 一样
myos                # 进 TUI
```

只需要 Node ≥ 24。默认 `weak` 用 `meta/muse-ember-1.1:free`（OpenRouter 免费档），`strong` 用 `gpt-6.3-astra`；不配 key 时会在启动时告诉你缺什么。

```bash
myos --plain        # 无 TUI 的长驻 REPL（管道、远程、调试）
myos chat "一句话"   # 一次性运行，不继承上一次会话
myos ls             # 项目与会话概览
myos state          # STATE.md 的机器段
myos feedback       # 查看记下的判断
```

## 会话内命令

| 命令 | 作用 |
|---|---|
| `/init` | 让 agent 读仓库、写 `AGENTS.md`（内容来自实际读到的文件） |
| `/model [名字]` | 换模型；不带参数列出全部（档位 / 命名模型 / `provider/model`） |
| `/thinking [档位]` | 查看或设置思考档位，按当前模型支持的档位校验 |
| `/new` `/resume <n>` | 新会话 / 切会话 |
| `/reload` | 重载扩展与 skills |
| `/trust` | 记住当前目录的项目信任 |
| `/note <一句话>` | 记下判断（「这不对」），绑定到最近一次运行 |
| `/exit` | 退出 |

## 配置模型

`profiles/default.yaml` 把「档位」映射到具体模型，recipe 里只写档位，不写模型名：

```yaml
tiers:
  weak:
    provider: openrouter
    model: meta/muse-ember-1.1:free
    thinking: max        # 新会话的默认思考档位
  strong:
    provider: nexus-codex
    model: gpt-6.3-astra
    baseUrl: https://…/codex_pro
    contextWindow: 272000  # 超过它按高档计价（astra 与 sol 同分档）
    thinking: low
```

密钥从不进仓库：读 `apiKeyEnv` 指定的环境变量，其次读 `~/.pi/agent/auth.json`。

## 文档

- [设计](docs/DESIGN.md) —— 命题、边界、概念模型、架构、路线图
- [开发方式](docs/WORKING-AGREEMENT.md) —— loop 的定义、断言归谁、阶段闸门
- [recipe 格式](docs/spec/recipe-format.md) · [事件模型](docs/spec/event-model.md) · [harness](docs/spec/harness.md)
- [与 pi 的差距审查](docs/reviews/pi-parity.md) —— 借谁的力量、自己拥有什么
- [试用验收清单](docs/reviews/trial-checklist.md) —— 什么现象算「基本能力够了」

## 和 pi 的关系

底层直接用 `pi-ai`（模型调用）和 `pi-durable`（会话状态与任务），不自研；
自己拥有的是策略层——系统提示、工具集、权限、压缩、档位、测量。
**只有自己拥有的东西，才能被测量驱动地改。** `pi` CLI 保留为对照组，同一批任务跑两条臂比分数和成本。

## License

MIT
