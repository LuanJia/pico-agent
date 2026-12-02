# Step 07：双层循环与运行中交互（`steer` / `followUp`）

对应源码快照：`steps/07-steer-and-followup/`（完成验收后归档） · 里程碑 Tag：`step-07-steer-and-followup`

## 1. 本步目标与预期效果

在 Agent 连续调用工具排查问题或改代码时，用户常常遇到两种场景：

1. **中途纠偏（`steer`）**：发现它方向错了，想立刻插入一句话让它下一轮调整方向，而不想 `Ctrl+C` 全部重来。
2. **追加任务（`followUp`）**：希望等它把手头这一串任务做完、原本准备停下来时，自动接着做下一件事。

本步完成后将具备：`Agent.steer()` / `Agent.followUp()` 队列，以及与 `pi-agent` 一致的内外双层 `while` 循环调度。

## 2. 配置项变更（`config.ts` / `pico.config.json`）

在 `PicoConfig` 中新增 `queues` 配置段：

| 配置路径 | 默认值 | 可选值 | 说明 | 对应环境变量 |
| --- | --- | --- | --- | --- |
| `queues.steeringMode` | `"one-at-a-time"` | `"one-at-a-time" \| "all"` | 每次 drain 取出一条还是全部 steering 消息 | `PICO_STEERING_MODE` |
| `queues.followUpMode` | `"one-at-a-time"` | `"one-at-a-time" \| "all"` | 每次 drain 取出一条还是全部 followUp 消息 | `PICO_FOLLOWUP_MODE` |

## 3. 核心设计与文件改动

### 3.1 `types.ts`：队列模式与循环拉取回调

```ts
export type QueueMode = "all" | "one-at-a-time";
```

在 `RunOptions` 中新增两个可选回调（均承诺不抛异常，无消息时返回 `[]`）：

```ts
getSteeringMessages?: () => Promise<AgentMessage[]> | AgentMessage[];
getFollowUpMessages?: () => Promise<AgentMessage[]> | AgentMessage[];
```

### 3.2 `agent.ts`：新增 `PendingMessageQueue` 与排队 API

参考 `packages/agent/src/agent.ts#L149` 实现 `PendingMessageQueue`（支持 `enqueue`、`peek`、`drain`、`clear`、`hasItems`），并在 `Agent` 上暴露：

- `steer(textOrMessage)`：入队 `steeringQueue`（运行中调用不会触发「已在运行」报错）。
- `followUp(textOrMessage)`：入队 `followUpQueue`。
- `clearSteeringQueue()`、`clearFollowUpQueue()`、`clearAllQueues()`、`hasQueuedMessages()`。
- 在构造 `RunOptions` 时把 `getSteeringMessages: () => this.steeringQueue.drain()` 和 `getFollowUpMessages: () => this.followUpQueue.drain()` 传给 `runAgentLoop()`。

### 3.3 `loop.ts`：将单层 `for` 升级为内外双层 `while` 循环

参考 `packages/agent/src/agent-loop.ts#L172` 的 `runLoop()`：

```text
pendingMessages = await getSteeringMessages()
while (true) {                               // 外层循环：处理 followUp
  hasMoreToolCalls = true
  while (hasMoreToolCalls || pendingMessages.length > 0) {  // 内层循环：工具与 steer
    if (turns >= maxTurns) break outer
    // 1. 把 pendingMessages 写入 messages/newMessages 并 emit message_start/end
    // 2. streamAssistantResponse()
    // 3. 若 error / aborted -> emit turn_end & agent_end 并直接 return
    // 4. 若有 calls 且非 length 截断 -> 执行工具并写入 toolResult
    // 5. hasMoreToolCalls = calls.length > 0 && turn + 1 < maxTurns
    // 6. emit turn_end
    // 7. pendingMessages = await getSteeringMessages()
  }
  followUpMessages = await getFollowUpMessages()
  if (followUpMessages.length > 0) {
    pendingMessages = followUpMessages
    continue
  }
  break
}
```

关键细节：
- `turns` 计数器依然全局累加，确保 `steer` 和 `followUp` 不会绕过 `config.loop.maxTurns` 上限。
- 当 `stopReason === "error"` 或 `"aborted"` 时属于硬退出，不再消费后续队列。

### 3.4 `tui.ts`：在运行中接收纠偏与追问

Node 的 `readline` 在 `agent.prompt()` 执行期间如果不处于 `rl.question()` 状态，可以直接通过以下两种渐进方式之一体验并测试队列（任选其一，推荐方式 A 作为基础，后续再做全屏输入区）：

- **方式 A（命令与运行前排队）**：增加 `/steer <内容>` 与 `/followup <内容>` 提示，或结合 `stdin` 监听行输入：当 `agent.state.isStreaming` 为 `true` 且当前不在工具 `y/n` 确认中时，把用户输入的一整行直接调用 `agent.steer(line)`（若以 `/later ` 开头则调用 `agent.followUp(...)`）。
- **方式 B（非阻塞行事件）**：始终由 `rl.on("line", ...)` 分发输入——空闲时触发 `agent.prompt(line)`，运行中（且不在等待 `beforeToolCall` 确认时）触发 `agent.steer(line)`。注意做好 `confirming` 状态互斥，避免 `y/n` 确认输入被误当成 `steer` 消息。

## 4. 验收清单

- [ ] `bun run typecheck` 通过（0 错误）。
- [ ] **离线 `steer` 测试**：假模型第 1 轮调用工具，在工具 `execute()` 内部调用 `agent.steer("改用方案 B")`；验证第 2 轮发给假模型的历史中包含 `"改用方案 B"`，且没有启动第二个并行的 run。
- [ ] **离线 `followUp` 测试**：在工具执行期间调用 `agent.followUp("顺便检查 README")`；验证模型先完成当前任务回复（无工具调用、本应结束）后，外层循环再消费 follow-up 并发起新一轮请求。
- [ ] **`one-at-a-time` 模式测试**：连续入队两条 `steer` 消息，验证每次只注入一条。

## 5. 里程碑归档提示

验收通过后，同步源码到 `steps/07-steer-and-followup/`，更新 `docs/index.md` 状态并打 Tag：

```sh
git tag -a step-07-steer-and-followup -m "Step 07: dual-loop steering and followUp queues"
```
