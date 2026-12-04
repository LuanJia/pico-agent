# pico-agent Runbook 总览

`pico-agent` 提取自 `pi-agent` 的核心分层思想，通过多个独立、可运行的步骤，从零搭建一个最小但边界清晰的 AI Agent。

## 核心分层

- **数据契约（`types.ts`）**：定义消息、工具、模型接口与生命周期事件 `AgentEvent`。
- **执行循环（`loop.ts`）**：只推进对话与工具闭环，通过 `emit` 向外部发送事件，不耦合 UI 与具体供应商。
- **模型适配（`openai.ts`）**：隔离供应商 API 字段，并将 HTTP / 解析异常收敛为结构化错误回复。
- **工具注册（`tools.ts`）**：声明 JSON Schema 并在本地对 `unknown` 入参做独立校验。

## 演进路线

| 步骤 | 里程碑 Tag | 内容 | 状态 |
| --- | --- | --- | --- |
| [Step 01](01-mvp-add-tool.md) | `step-01-mvp-add` | 最小 `user → model → tool → model` 闭环与 `add` 工具 | 已完成 |
| [Step 02](02-bash-tool.md) | `step-02-bash-tool` | 接入 `bash` 工具（超时、输出截断、`AbortSignal`） | 已完成 |
| [Step 03](03-minimal-tui.md) | `step-03-minimal-tui` | 多轮对话 TUI 与 `Ctrl+C` 协作式取消 | 已完成 |
| [Step 04](04-safety-hooks.md) | `step-04-safety-hooks` | 配置管理、`beforeToolCall` 确认钩子与 `read` / `edit` / `write` 工具 | 已完成 |
| [Step 05](05-agent-and-streaming.md) | `step-05-agent-and-streaming` | `Agent` 会话外壳、事件归约与流式输出 | 待完成 |
| [Step 06](06-context-pipeline.md) | `step-06-context-pipeline` | 上下文治理（`transformContext` + `convertToLlm`、按配对裁剪历史） | 待完成 |
| [Step 07](07-steer-and-followup.md) | `step-07-steer-and-followup` | 双层循环与运行中交互（`steer` / `followUp` + `Shift+Enter` 多行输入） | 待完成 |
| [Step 08](08-tool-after-and-parallel.md) | `step-08-tool-after-and-parallel` | 工具后置钩子 `afterToolCall`（截断/脱敏）与并发执行 | 待完成 |
| [Step 09](09-session-persistence.md) | `step-09-session-persistence` | 会话持久化（JSONL）与断点恢复（`continue()`） | 待完成 |
| [Step 10](10-multi-provider-and-ext.md) | `step-10-multi-provider-and-ext` | `StreamFn` 多模型适配与项目指令/扩展机制 | 待完成 |
| [Step 11](11-extension-system.md) | `step-11-extension-system` | 统一插件系统（`ExtensionAPI`：事件、钩子、工具与命令） | 待完成 |
