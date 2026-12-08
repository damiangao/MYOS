# host 适配契约 v0.1（先只做 pi）

> P0，且是**风险最高的一块**：它决定成本能不能记账、判断能不能绑定、探索态是不是原生。
> 本文件里带「待实测」的条目，必须在第一个 loop 里用断言确认，不许假设。

---

## 1. 职责边界

host 做三件事，不多不少：

1. **起进程**：在指定目录拉起 agent CLI。
2. **转发输入**：把用户的输入送进去（支持中途插话）。
3. **消费事件流**：把 agent 的结构化事件映射成 MYOS 事件（`event-model.md`）。

host **不实现** agent loop：不决定调哪个模型、不管理上下文、不做工具调度。

---

## 2. 为什么要读事件流而不是 pty 透传

「看输出（工具调用可见）」和「发指令（中途干预）」都要求知道**当前在哪个工具调用、哪个节点**。pty 只能拿到字节流，做不到结构化。

代价：**与 agent CLI 的事件格式强耦合**。所以适配层必须可整体替换——换 agent 只换 `src/adapters/<name>`，store 里的历史不受影响。

---

## 3. pi 事件映射（待实测确认）

pi 的会话是 JSONL，每行一个带 `type` 的事件，含 `id` / `parentId` / `timestamp`，其中消息事件带 `message`（含 role 与 content blocks，block 可以是 `toolCall`）。

| pi 事件 | MYOS 事件 | 备注 |
|---|---|---|
| session 首行 | `run.started` | 取 cwd、modelId、provider、thinkingLevel |
| 用户消息 | 不单独落 | 并入 `node.started` 的输入 |
| assistant 消息（含文本） | `node.succeeded` | output = 文本；usage 见 §4 |
| assistant 消息（含 toolCall） | `node.started` | resolved_with = 工具参数 |
| 工具结果 | `node.succeeded` / `node.failed` | 决定成败 |
| 压缩 / 分支 / 自定义事件 | 原样保留为 `artifact.written(kind=raw)` | 不丢，不解释 |

**`parentId` 的树直接给出执行结构**，不需要猜。这是选 pi 作为第一个适配对象的主要理由。

---

## 4. 必须实测的三件事（各一条断言）

**4.1 usage 有没有。**
若 pi 事件里不含 token 数与模型名，则 `node.succeeded.usage` 无法填，**整个成本维度失效**（DESIGN §7.3）。
→ 断言：跑一次真实会话后，`myos show` 能显示非零 token 与模型名。

**4.2 中途插话能不能被区分。**
用户在人机交互中补充的指令，与初始需求要能分开——否则"人干预"和"任务要求"混为一谈，评测不可比（DESIGN 待补的 D3）。
→ 断言：一次会话中插入一句话，事件流里能看出它发生在第几步之后。

**4.3 会话结束的判定。**
进程退出、空闲、还是显式命令？不同判定会导致"一次运行"的边界不同，直接影响 case 的切分。
→ 断言：给定一种结束方式，`run.finished` 恰好出现一次。

---

## 5. 本版已知不确定

1. pi 的 CLI 子命令与参数（`pi --help` 待实测确认）。
2. 是否支持从已有会话文件 resume（影响 durable 续跑的最小实现）。
3. 事件格式的稳定性：pi durable 标注 Experimental，CLI 的事件也可能变。缓解：只依赖 `type` / `message` 两个字段，其余进 raw artifact。
4. claude code 的适配：不在 v0.1。
