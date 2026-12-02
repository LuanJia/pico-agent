# Step 06：上下文治理（`transformContext` + `convertToLlm`）

对应源码快照：`steps/06-context-pipeline/`（完成验收后归档） · 里程碑 Tag：`step-06-context-pipeline`

## 1. 本步目标与预期效果

接入 `read` 和 `bash` 后，连续几轮读文件和跑测试很快就会把上下文窗口撑满；同时 UI 通知、状态提示等应用层消息也需要留在 `Agent.state.messages` 里，但不能直接发给模型。

本步完成后将具备：

1. **双层消息表示**：区分会话层 `AgentMessage` 与模型边界层 `Message`。
2. **两阶段上下文管道**：每次请求模型前依次执行 `transformContext()`（裁剪/压缩）→ `convertToLlm()`（过滤/转换）。
3. **配对安全的窗口裁剪**：超出 Token 预算时按完整回合从旧到新裁剪，**绝不拆散 `assistant(calls)` 与对应的 `toolResult`**，同时保持 `Agent.state.messages` 中的原始历史完整不变。

## 2. 配置项变更（`config.ts` / `pico.config.json`）

在 `PicoConfig` 中新增 `context` 配置段：

| 配置路径 | 默认值 | 说明 | 对应环境变量 |
| --- | --- | --- | --- |
| `context.maxEstimatedTokens` | `24_000` | 发给模型的历史消息估算 Token 上限 | `PICO_MAX_ESTIMATED_TOKENS` |
| `context.keepRecentTurns` | `4` | 裁剪时至少保留的最近完整对话轮数 | `PICO_KEEP_RECENT_TURNS` |

## 3. 核心设计与文件改动

### 3.1 `types.ts`：扩展 `AgentMessage` 与管道钩子

1. 定义应用层可扩展消息与联合类型：
   ```ts
   export interface NotificationMessage {
   	role: "notification";
   	text: string;
   }

   export type AgentMessage = Message | NotificationMessage;
   ```
2. 在 `RunOptions` 和 `AgentOptions` 中新增两个可选钩子（约定均不可向外抛异常）：
   ```ts
   transformContext?: (messages: readonly AgentMessage[], signal?: AbortSignal) => Promise<AgentMessage[]> | AgentMessage[];
   convertToLlm?: (messages: readonly AgentMessage[]) => Promise<Message[]> | Message[];
   ```

### 3.2 新增 `context.ts`：Token 估算、配对裁剪与 `defaultConvertToLlm`

1. **`estimateTokens(messages)`**：
   - 使用零依赖启发式估算（例如 `Math.ceil(chars / 3)`，同时统计 `text`、`calls` 参数 JSON 与 `tool` 输出字符数），无需引入分词器依赖即可稳定触发裁剪边界。
2. **`createContextTrimmer({ maxEstimatedTokens, keepRecentTurns })`**：
   - **原子分组原则**：把消息序列按「用户提问或独立消息」以及「一个 `assistant(calls)` + 其后紧邻的所有对应 `tool` 结果」划分为原子块（turn/group）。
   - 若总估算 Token 超过 `maxEstimatedTokens`，从最旧的原子块开始整块丢弃，直到低于预算或只剩下最近 `keepRecentTurns` 个原子块。
   - **关键不变量**：永远不把 `assistant(calls)` 留着却删掉后面的 `tool` 消息，也不允许留下没有前置 `assistant(calls)` 的孤立 `tool` 消息（否则模型 API 会报 400）。
   - 可在被裁剪位置的开头插入一条提示性的 `notification` 或系统摘要占位（如 `"[earlier context trimmed]"`），让模型知道前文已被截断。
3. **`defaultConvertToLlm(messages)`**：
   - 过滤掉 `role === "notification"` 等仅用于 UI 的消息，只保留 `user`、`assistant`、`tool`（以及若需让模型感知的系统摘要，可在此转为 `user` 文本）。

### 3.3 `loop.ts`：在请求模型前固定执行管道

在 `streamAssistantResponse()` 调用 `model.stream(...)` 之前插入管道（参考 `packages/agent/src/agent-loop.ts#L390`）：

```ts
let contextMessages: readonly AgentMessage[] = messages;
if (transformContext) {
	contextMessages = await transformContext(contextMessages, signal);
}
const llmMessages = await convertToLlm(contextMessages);
```

注意：**管道只作用于发给 `model.stream()` 的临时数组**，严禁原地 `splice` 修改 `Agent.state.messages` 或 `newMessages`。

### 3.4 `agent.ts` 与 `tui.ts`：默认装配与 `/context` 查看

- `Agent` 构造函数默认装配 `convertToLlm: options.convertToLlm ?? defaultConvertToLlm` 与基于 `config.context` 的 `transformContext`。
- 在 `tui.ts` 中新增 `/context` 命令，打印当前 `agent.state.messages.length` 与估算 Token 数（及裁剪后实际发送给模型的消息数），方便直观观察裁剪效果。

## 4. 验收清单

- [ ] `bun run typecheck` 通过（0 错误）。
- [ ] **离线配对裁剪测试**：构造 6 轮包含 `assistant(calls) -> tool` 的假历史，设置极小 `maxEstimatedTokens`（如 `200`）和 `keepRecentTurns: 2`：
  - 验证传给假模型的消息数明显减少，且没有孤立的 `tool` 或未配对的 `calls`；
  - 验证 `agent.state.messages` 原数组长度与内容未被修改。
- [ ] **自定义消息隔离测试**：向 `agent.state.messages` 插入 `{ role: "notification", text: "UI only" }`，验证假模型收到的 `messages` 中不包含该条消息。

## 5. 里程碑归档提示

验收通过后，同步源码到 `steps/06-context-pipeline/`，更新 `docs/index.md` 状态并打 Tag：

```sh
git tag -a step-06-context-pipeline -m "Step 06: transformContext and convertToLlm pipeline"
```
