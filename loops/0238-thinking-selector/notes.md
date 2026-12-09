# H38 /thinking 选档位（用户报的 bug）

## 现象（用户实测）
1. `/thinking` 不带参数 → 打印的是**模型列表**，看不出当前档位
2. `/thinking nonsense` → 回「思考等级已设为 nonsense」，假成功
3. 改了档位，**没有任何证据说明它进了请求**

## 根因（三条）
1. `configure()` 把 model 与 thinking 混在一个分支里：不带参数时落进了「列模型」的兜底。
2. 没有校验：`change.thinking` 有值就 `patch.thinkingLevel`，不管模型支不支持。
3. 档位来源是 cli 里的局部变量，不是会话里真正提交的 `pi.agent`，所以显示的和发出去的不是一回事。

## 修法
- `HarnessSession.settings()` = `conv.agent(ctx)`；`configure()` 直接透传给 `conv.configure()`。
  档位以会话状态为准，不再有第二份真相。
- `/thinking`：读 `getSupportedThinkingLevels(model)`；无参数→显示当前档位+可用档位；无效→拒绝并列出可用；有效→设置并回显。
- `/model` 切换时用 `clampThinkingLevel` 把档位夹到新模型支持的范围内（deepseek 没有 medium）。
- 打开会话时校正旧版本写入的非法档位；`run.started` 记录 `thinking_level`。
- `/new /resume /reload` 沿用当前 model+thinking（原来只带 model，档位丢）。

## 证据
- 单元测试（`tests/unit/cli-thinking.test.ts`）：`/thinking` 显示、拒绝 medium 与乱值、大小写、`/new` 后重置为 off、`/resume` 恢复 high、`/reload` 保留 high。
- 真实请求：faux provider 记录**实际发出去的 reasoning**：
  `["high","max",null,"low"]` —— 设置什么就发什么，off 为不发。

## 复盘：为什么花了这么久（用户直接问了）
不是 bug 难，是我自己把 20 分钟的活做成了两小时：
1. 先读依赖源码超过 6 轮，而不是先写 5 行复现（复现其实第 2 步就有了）。
2. 改了 6 个文件的方法签名（cli / chat / plain / commands / session / run），
   中间又加了「重试可见」再整段撤掉——纯churn。
3. 用 dummy key 跑真模型集成测试，失败原因是无关的 provider 配置，又绕了几轮。
4. 顺手跑了 6 次真模型对比（20~40s/次），和这个 bug 毫无关系。
**教训**：动手前先写死「做完 = 什么现象」，一条测试锁住；不写就必然漂。

## 默认档位（用户要求）
deepseek-flash 没必要从 off 起步——profile 里每个模型可以声明 `thinking`，
weak 档现在默认 `max`。新会话按它建；已有会话保留自己的设置（不覆盖）。

证据：`myos chat` 的 `run.started` 里 `thinking_level: "max"`，回答正常。
