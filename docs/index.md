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
| Step 03 | `step-03-minimal-tui` | 多轮对话 TUI 与 `Ctrl+C` 协作式取消 | 待完成 |
| Step 04 | `step-04-safety-hooks` | `beforeToolCall` 确认钩子与 `read` / `edit` 工具 | 待完成 |
| Step 05 | `step-05-agent-and-streaming` | `Agent` 会话外壳、事件归约与流式输出 | 待完成 |
