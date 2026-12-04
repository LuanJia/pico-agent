# Step 05：`Agent` 会话外壳、事件归约与流式输出

对应源码快照：`steps/05-agent-and-streaming/`（完成验收后归档） · 里程碑 Tag：`step-05-agent-and-streaming`

## 1. 本步目标与预期效果

到 Step 04 为止，`tui.ts` 自己维护 `history` 和 `activeAbort`，且 `openai.ts` 使用 `stream: false`，长回复需要干等几十秒。

本步完成后将具备：

1. **流式模型适配**：`openai.ts` 支持 SSE（`stream: true`），实时产出文本增量和工具调用增量，并在结束时汇总为完整的 `AssistantMessage`。
2. **`Agent` 会话外壳（`agent.ts`）**：收拢 `state`（`messages`、`tools`、`isStreaming`、`streamingMessage`、`pendingToolCalls`、`errorMessage`）、并发锁 `activeRun`、`abort()`、`waitForIdle()` 与 `subscribe()`。
3. **事件归约与增量渲染**：`loop.ts` 发出 `message_start` / `message_update` / `message_end`，`Agent.processEvents()` 维护状态并通知订阅者；`tui.ts` 实时逐字打印回复。

## 2. 配置项变更（`config.ts` / `pico.config.json`）

在 `PicoConfig.model` 中新增流式开关：

| 配置路径 | 默认值 | 说明 | 对应环境变量 |
| --- | --- | --- | --- |
| `model.stream` | `true` | 是否启用 SSE 流式响应；设为 `false` 时回退单次 JSON 响应 | `PICO_MODEL_STREAM` |

## 3. 核心设计与文件改动

### 3.1 `types.ts`：流式事件、状态契约与 `AgentEvent` 扩展

1. 定义模型流式事件 `ModelStreamEvent`：
   ```ts
   export type ModelStreamEvent =
   	| { type: "start"; partial: AssistantMessage }
   	| { type: "text_delta"; delta: string; partial: AssistantMessage }
   	| { type: "toolcall_delta"; partial: AssistantMessage }
   	| { type: "done"; message: AssistantMessage }
   	| { type: "error"; message: AssistantMessage };
   ```
2. `Model` 接口增加流式方法（或将 `respond` 升级为返回 `AsyncIterable<ModelStreamEvent>`）：
   ```ts
   export interface Model {
   	stream(context: ModelContext, signal?: AbortSignal): AsyncIterable<ModelStreamEvent>;
   }
   ```
   契约要求与原先一致：**`stream()` 不应因 HTTP 失败、网络中断或取消而抛出异常**，而是 yield `{ type: "error", message }`（其中 `stopReason` 为 `"error"` 或 `"aborted"`）。
3. `AgentEvent` 新增：
   - `{ type: "message_start"; message: Message }`
   - `{ type: "message_update"; message: Message; delta?: string }`
   （保留原有的 `message_end`、`tool_execute_start`、`tool_execute_end`、`turn_start`、`turn_end`、`agent_start`、`agent_end`。）
4. 定义 `AgentState`：
   ```ts
   export interface AgentState {
   	systemPrompt: string;
   	messages: Message[];
   	tools: Map<string, Tool>;
   	isStreaming: boolean;
   	streamingMessage?: AssistantMessage;
   	pendingToolCalls: Set<string>;
   	errorMessage?: string;
   }
   ```

### 3.2 `openai.ts`：SSE 解析与增量拼装

实现 `openAIModel` 的 `stream()`（当 `config.model.stream === false` 时，内部仍可走非流式请求并直接 yield `start` + `done`）：

- 请求体设置 `stream: true`。
- 按行读取 `res.body`（`TextDecoder` + 按 `\n` 切分缓冲区，处理 `data: ...` 和 `data: [DONE]`）。
- 按 `choice.delta.content` 累加文本，按 `choice.delta.tool_calls` 的 `index` 累加每个调用的 `id`、`function.name` 和 `function.arguments` 字符串片段。
- 每次收到文本增量时 yield `{ type: "text_delta", delta, partial: snapshot() }`。
- 流结束时统一 `JSON.parse` 各工具调用的 `arguments`（若畸形则保留 `{ __rawInvalidJson }` 容错，不抛异常），根据 `finish_reason` 计算 `stopReason`（`"stop"` / `"tool_calls"` / `"length"`），最后 yield `{ type: "done", message: finalMessage }`。

### 3.3 `loop.ts`：抽离 `streamAssistantResponse()`

- 将原本直接 `await model.respond(...)` 替换为 `streamAssistantResponse()`：
  - 消费 `model.stream(...)`，收到 `start` 时 `emit({ type: "message_start", message })`；
  - 收到 `text_delta` / `toolcall_delta` 时 `emit({ type: "message_update", message, delta })`；
  - 收到 `done` / `error` 时 `emit({ type: "message_end", message })` 并返回完整 `AssistantMessage`。
- **关键不变量**：工具执行严格等待 `streamAssistantResponse()` 返回完整 `AssistantMessage` 后再开始，绝不在 `toolcall_delta` 阶段提前执行工具。
- 保持 `runAgentLoop` 无状态：不自己保存长期会话，只接收 `history` 快照并返回 `newMessages`。

### 3.4 新增 `agent.ts`：有状态会话外壳

参考 `packages/agent/src/agent.ts` 实现精简版 `Agent` 类：

- 持有私有 `_state: AgentState`、`listeners = new Set<(event: AgentEvent) => Promise<void> | void>()` 和 `activeRun?: { abortController: AbortController; promise: Promise<void>; resolve: () => void }`。
- `prompt(input: string)`：
  1. 若 `this.activeRun` 存在，抛出错误拒绝并行 run。
  2. 创建 `AbortController` 与结算 `promise`，设置 `isStreaming = true`。
  3. 调用 `runAgentLoop(...)`，将 `emit` 绑定为 `(event) => this.processEvents(event)`。
  4. 在 `finally` 中重置 `isStreaming = false`、`streamingMessage = undefined`、`pendingToolCalls.clear()`，并 resolve `activeRun.promise`。
- `processEvents(event)`：
  - `message_start` / `message_update`：只更新 `state.streamingMessage`（**不写入 `state.messages`**）。
  - `message_end`：清空 `streamingMessage`；仅当非悬空错误/中断消息（或按 `Agent` 策略统一记录后由上层处理）提交到 `state.messages`。注意避免出现以未配对 `assistant(calls)` 或孤立 `tool` 结尾破坏下一轮请求——建议在 `agent.ts` 中当 run 因 `aborted` / `error` 提前结束时回滚本轮未完成的尾部片段。
  - `tool_execute_start` / `tool_execute_end`：更新 `state.pendingToolCalls`。
  - 然后顺序 `await` 所有 `listeners`。
- 提供 `subscribe(listener)`（返回取消订阅函数）、`abort()`、`waitForIdle()`、`reset()`。

### 3.5 `tui.ts`：接入 `Agent` 与流式增量输出

- 移除 `tui.ts` 中手动维护的 `history`、`activeAbort` 和尾部剥离逻辑，改为创建 `const agent = new Agent(...)`。
- 通过 `agent.subscribe((event) => ...)` 渲染：
  - `message_start`（assistant）：标记开始输出；
  - `message_update`：`if (event.delta) process.stdout.write(event.delta)`；
  - `message_end`（assistant）：换行，若存在 `errorMessage` 打印错误提示；
  - `tool_execute_start`：打印简洁的工具调用说明（如 `[tool] read types.ts` 或 `[tool] bash ...`）；
  - `tool_execute_end`：**默认折叠长输出**——只打印状态、行数/字符数以及最多 120 字符的单行预览（换行替换为空格），避免 `read`/`bash` 刷屏；同时把最近一次完整输出保存在 `let lastToolOutput = ""`，并新增 `/expand` 命令按需打印完整结果（Step 07 将其绑定到 `Ctrl+O` 快捷键）。
- 用户输入后 `await agent.prompt(userText)`；`Ctrl+C` 调用 `agent.abort()`；`/clear` 调用 `agent.reset()` 并清空 `lastToolOutput`。

## 4. 验收清单

- [ ] `bun run typecheck` 通过（0 错误）。
- [ ] **离线假模型测试**：模拟产出 3 个 `text_delta` + 1 个 `toolcall_delta` + `done` 的假 `Model`，验证 `state.streamingMessage` 增量更新、`state.messages` 仅在 `message_end` 提交，且工具只执行 1 次。
- [ ] **SSE 流式真机测试**：在 `tui.ts` 中提问，确认终端逐字输出回复；在输出中途按 `Ctrl+C` 能立刻中止流式请求并恢复 `> ` 提示符。
- [ ] **并发锁测试**：在 `agent.prompt()` 尚未结束时再次调用 `agent.prompt()`，确认抛出拒绝并行运行的错误。
- [ ] **工具输出折叠测试**：执行长输出 `read` 或 `bash` 时，终端默认只显示不超过 120 字符的摘要行；输入 `/expand` 后可打印最近一次工具的完整输出。

## 5. 里程碑归档提示

验收通过后，同步源码到 `steps/05-agent-and-streaming/`，更新 `docs/index.md` 状态并打 Tag：

```sh
git tag -a step-05-agent-and-streaming -m "Step 05: Agent shell and SSE streaming"
```
