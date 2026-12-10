# H39 P0 收口：compact 实测、工具结果进事件、/tree 交互

## /compact（用户判定 P0）
之前只回「已开始压缩」，没有下文。现在：
- `harness.waitForTask` 等任务结束，从最新的 `pi.compaction` 条目读摘要正文
- 只在真的产出摘要时才记 `context.compacted{trigger:'manual'}`；短会话是 no-op，不记
- 短会话明确回「当前上下文还不需要压缩」
实测：8 段 × 6k 字的长会话产出摘要并记事件；真机短会话如实说不需压缩。

## 工具结果进事件（用户：粒度问题是否走火山云可观测？）
判断：**不能替代**。OTLP 是旁路，配错就丢（我们刚栽过 `MissingAuthField`）；固化要能重放「当时模型看到什么」。
分工：大内容本地落 `blobs/<hash>.txt`（内容寻址），事件只存引用；同一份数据再导 OTLP 供面板查看。
实现：`EventStore.blob()`、`toolResultsFrom()`、`tool.result` 事件（≤2KB 内联，超出落 blob）。

## 折叠显示
`⏺ grep "pattern":...` 下面一行 `|_ src/a.ts:1: ... (+N 行)`。完整内容在事件/blob，界面只放摘要。

## /tree
从文本树改成选择器：缩进父子、附首句与"当前"标记、Enter 切过去、Esc 取消。

## 断言
155 → 156；`npm run check:comments` 与 5 项 spec 验收全绿。
