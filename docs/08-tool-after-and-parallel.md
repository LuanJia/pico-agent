# Step 08：工具后置钩子 `afterToolCall` 与并发执行

对应源码快照：`steps/08-tool-after-and-parallel/`（完成验收后归档） · 里程碑 Tag：`step-08-tool-after-and-parallel`

## 1. 本步目标与预期效果

当模型在同一个回复里请求调用多个工具（例如同时 `read` 3 个文件）时，串行执行会白白增加等待时间；同时，无论哪个工具返回，我们都希望在进入历史之前有统一的后置处理入口（如超长截断、敏感信息脱敏、记录执行耗时）。

本步完成后将具备：

1. **工具四段式流水线**：`prepareToolCall`（顺序预检）→ `executePreparedToolCall`（支持并发与耗时统计）→ `finalizeExecutedToolCall`（`afterToolCall` 钩子）→ 按模型调用顺序写回 `ToolResultMessage`。
2. **`afterToolCall` 统一治理**：在所有工具结果回传模型前自动截断超长输出并脱敏匹配到的密钥/Token。
3. **工具级并发策略**：`read` 默认允许并发，有副作用的工具（`bash`、`edit`、`write`）强制顺序执行。

## 2. 配置项变更（`config.ts` / `pico.config.json`）

在 `PicoConfig.tools` 中新增：

| 配置路径 | 默认值 | 说明 | 对应环境变量 |
| --- | --- | --- | --- |
| `tools.executionMode` | `"parallel"` | 默认工具执行策略（`"sequential" \| "parallel"`） | `PICO_TOOL_EXECUTION` |
| `tools.afterToolMaxChars` | `12_000` | `afterToolCall` 兜底截断单条工具结果的字符上限 | `PICO_AFTER_TOOL_MAX_CHARS` |
| `tools.redactPatterns` | `["sk-[A-Za-z0-9_-]{16,}", "Bearer\\s+[A-Za-z0-9._-]+"]` | 正则字符串列表，命中后替换为 `[REDACTED]` | `PICO_REDACT_PATTERNS`（JSON 数组） |

## 3. 核心设计与文件改动

### 3.1 `types.ts`：执行模式与 `AfterToolCall` 契约

```ts
export type ToolExecutionMode = "sequential" | "parallel";

export interface AfterToolCallContext {
	call: ToolCall;
	assistant: AssistantMessage;
	text: string;
	isError: boolean;
}

export interface AfterToolCallResult {
	text?: string;
	isError?: boolean;
}

export type AfterToolCall = (
	context: AfterToolCallContext,
	signal?: AbortSignal,
) => Promise<AfterToolCallResult | undefined> | AfterToolCallResult | undefined;
```

- 在 `Tool` 接口上增加可选字段：`executionMode?: ToolExecutionMode`（例如 `read` 设为 `"parallel"`，`bash` / `edit` / `write` 设为 `"sequential"`）。
- 在 `AgentEvent` 的 `tool_execute_end` 中增加可选 `durationMs?: number`。
- 在 `RunOptions` 中增加 `toolExecution?: ToolExecutionMode` 与 `afterToolCall?: AfterToolCall`。

### 3.2 `loop.ts`：拆出四段式流水线与顺序/并行调度

参考 `packages/agent/src/agent-loop.ts#L518-L780`：

1. **模式判定（`executeToolCalls`）**：
   - 若 `config.toolExecution === "sequential"`，或本批调用中**任意一个工具**声明了 `executionMode === "sequential"`，整批走 `executeToolCallsSequential`。
   - 否则走 `executeToolCallsParallel`。
2. **并行模式的关键不变量（`executeToolCallsParallel`）**：
   - **预检必须顺序执行**：遍历 `calls`，依次发出 `tool_execute_start` 并执行 `prepareToolCall()`（查找工具 + `beforeToolCall` 确认）。这样即使多个工具都要弹出 `y/n` 确认，也不会在终端互相抢占输入。
   - **执行可以并发**：通过预检的工具包装为并发 Promise（用 `performance.now()` 记录 `durationMs`），执行完后调用 `finalizeExecutedToolCall()`（执行 `afterToolCall`）并**按完成顺序**立即发出 `tool_execute_end`（UI 响应更快）。
   - **写回必须保持源顺序**：`await Promise.all(...)` 等待整批完成后，严格按照 `assistant.calls` 的原始顺序组装 `ToolResultMessage[]`，依次加入 `messages` 并发出 `message_end`。

### 3.3 `tools.ts`：默认 `afterToolCall` 治理钩子

实现 `createDefaultAfterToolCall(config)`：
1. 预先编译 `config.tools.redactPatterns` 正则列表（注意合法性校验，避免无效正则崩溃）。
2. 对每个工具输出的 `text` 依次执行脱敏替换 `[REDACTED]`；若长度仍超过 `config.tools.afterToolMaxChars`，保留前后片段并附加截断提示。

## 4. 验收清单

- [ ] `bun run typecheck` 通过（0 错误）。
- [ ] **并行完成序 vs 写回序测试**：构造两个并发工具 `slow`（50ms）与 `fast`（10ms），模型同一轮先调用 `slow` 再调用 `fast`：
  - 验证 `tool_execute_end` 事件先收到 `fast` 再收到 `slow`；
  - 验证写回历史 `messages` 中的顺序仍然是先 `slow` 的 `toolResult` 再 `fast` 的 `toolResult`。
- [ ] **混合模式降级测试**：同一批同时调用 `read`（`parallel`）和 `bash`（`sequential`），验证整批自动降级为顺序执行且 `beforeToolCall` 确认不冲突。
- [ ] **`afterToolCall` 脱敏与截断测试**：工具输出包含 `sk-1234567890abcdef1234` 时，验证写回模型的文本中已被替换为 `[REDACTED]`。

## 5. 里程碑归档提示

验收通过后，同步源码到 `steps/08-tool-after-and-parallel/`，更新 `docs/index.md` 状态并打 Tag：

```sh
git tag -a step-08-tool-after-and-parallel -m "Step 08: afterToolCall hook and parallel tool execution"
```
