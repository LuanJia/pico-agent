# Step 01：最小 Agent 循环与 `add` 工具

对应源码快照：[steps/01-mvp-add/](../steps/01-mvp-add/) · 里程碑 Tag：`step-01-mvp-add`

## 1. 本步目标与预期效果

用零第三方依赖跑通一次完整的工具调用闭环：`user → assistant(tool_calls) → tool → assistant(answer)`。

运行：

```sh
bun run main.ts "Use add to compute 17 + 25."
```

预期输出：

```text
[tool:start] add { a: 17, b: 25 }
[tool:end] add -> 42
Final:  {
  role: "assistant",
  text: "17 + 25 = 42.",
  calls: [],
  stopReason: "stop",
}
```

## 2. 核心文件结构

本阶段只包含 5 个核心文件：

| 文件 | 职责 |
| --- | --- |
| [`types.ts`](../steps/01-mvp-add/types.ts) | 定义 `Message`、`Tool`、`Model` 与 `AgentEvent` 契约。 |
| [`loop.ts`](../steps/01-mvp-add/loop.ts) | `runAgentLoop()` 推进多轮模型请求与工具执行，发出生命周期事件。 |
| [`openai.ts`](../steps/01-mvp-add/openai.ts) | `openAIModel()` 封装 OpenAI 兼容 Chat Completions 接口，隔离厂商字段。 |
| [`tools.ts`](../steps/01-mvp-add/tools.ts) | 注册 `add` 工具并校验 `unknown` 参数（有限数字 `a` 和 `b`）。 |
| [`main.ts`](../steps/01-mvp-add/main.ts) | 读取环境变量，组装模型、工具与 `emit` 控制台输出。 |

## 3. 关键设计取舍

1. **异常内联化，不轻易炸毁循环**：
   - `openai.ts` 捕获网络或 HTTP 错误并返回 `stopReason: "error"` 的 `AssistantMessage`；模型返回畸形工具参数 JSON 时也不直接抛异常中断。
   - `loop.ts` 在 `executeTool()` 中捕获工具异常与未知工具，转为 `isError: true` 的 `ToolResultMessage` 发回模型，让模型有机会自我修正。
2. **截断工具调用保护**：当 `assistant.stopReason === "length"` 时，`loop.ts` 跳过执行工具并统一返回截断错误，防止执行不完整的参数。
3. **事件发射器预留边界**：`loop.ts` 通过 `emit` 输出 `tool_execute_start` / `tool_execute_end` / `message_end` 等事件，后续接入多轮 TUI 或流式输出时无需重写循环主体。

## 4. 验收清单

- [ ] `bun run main.ts` 能看到 `[tool:start] add`、`[tool:end] add -> 42` 及最终回答。
- [ ] `bun run main.ts "你好"`（无需工具的问题）直接返回文本，不触发工具调用。
- [ ] 修改 `maxTurns: 1` 时，模型发出 `tool_calls` 后不会执行工具，直接安全退出。
