# Step 07：双层循环与运行中交互（`steer` / `followUp`）

对应源码快照：`steps/07-steer-and-followup/`（完成验收后归档） · 里程碑 Tag：`step-07-steer-and-followup`

## 1. 本步目标与预期效果

在 Agent 连续调用工具排查问题或改代码时，用户常常遇到四种需求：

1. **中途纠偏（`steer`）**：发现它方向错了，想立刻插入一句话让它下一轮调整方向，而不想 `Ctrl+C` 全部重来。
2. **追加任务（`followUp`）**：希望等它把手头这一串任务做完、原本准备停下来时，自动接着做下一件事。
3. **多行 Prompt 输入（`Shift+Enter`）**：写复杂指令或粘贴多行代码/日志时，按 `Enter` 提交，按 `Shift+Enter`（兼容 `Alt+Enter` / `Ctrl+J`）换行而不提前提交。
4. **工具输出折叠与快捷键展开（`Ctrl+O`）**：默认只展示工具调用说明与折叠摘要，按 `Ctrl+O` 切换展开/折叠并查看完整输出。

本步完成后将具备：`Agent.steer()` / `Agent.followUp()` 队列、与 `pi-agent` 一致的内外双层 `while` 循环调度，以及 raw-mode 非阻塞多行 TUI 输入层。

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

### 3.4 `tui.ts`（及 `input.ts`）：升级为 raw-mode 非阻塞多行输入器

由于阻塞式的 `rl.question()` 既无法在 Agent 输出期间接收 `steer` 输入，也无法区分 `Enter` 和 `Shift+Enter`，本步将 TUI 输入层升级为基于 `stdin` raw mode 的非阻塞键盘事件循环（建议拆出独立模块 `input.ts`）：

1. **终端协议初始化与恢复（仅当 `input.isTTY` 为真）**：
   - 启动时启用 `input.setRawMode(true)`，并输出开启序列：
     - Kitty 键盘协议：`\x1b[>1u`（让支持该协议的终端如 Kitty、Ghostty、WezTerm、iTerm2、Windows Terminal 区分 `Shift+Enter`）
     - Bracketed paste（粘贴保护）：`\x1b[?2004h`
   - 退出时（`finally` / `exit` / 异常退出）必须输出关闭序列 `\x1b[<u\x1b[?2004l` 并恢复 `setRawMode(false)`，避免终端残留乱码。
   - 非 TTY 环境（`!input.isTTY`）跳过 raw mode，保持非交互保护。
2. **按键与粘贴解析**：
   - **提交（`Enter`）**：收到 `\r` 时提交当前输入缓冲区；
     - 若处于 `beforeToolCall` 确认中（`confirming` 互斥状态），仅交由确认回调消费，绝不路由给 `steer`；
     - 若 Agent 空闲，调用 `agent.prompt(text)`；
     - 若 Agent 正在运行，默认调用 `agent.steer(text)`（若前缀为 `/later ` 则调用 `agent.followUp(...)`）。
   - **换行（`Shift+Enter` / `Alt+Enter` / `Ctrl+J`）**：收到 `\x1b[13;2u`（Kitty 协议）、`\x1b[27;2;13~`（xterm `modifyOtherKeys`）、`\x1b\r`（`Alt+Enter`）或 `\n`（`Ctrl+J`，兼容不支持增强协议的终端）时，向缓冲区插入 `\n` 并另起续行提示符 `.. `，不触发提交。
   - **粘贴保护（Bracketed paste）**：识别 `\x1b[200~` 到 `\x1b[201~` 之间的内容，将其中所有 `\r\n` / `\r` 规范化为 `\n` 直接写入缓冲区，避免粘贴多行文本时逐行误提交。
   - **退格与 `Ctrl+C`**：支持 `Backspace`（`\x7f` / `\b`）按字符删改缓冲区；收到 `\x03`（`Ctrl+C`）时，若 Agent 正在运行则 `agent.abort()`，若缓冲区非空则清空当前输入，若空闲且为空则恢复终端并退出。
   - **工具输出折叠切换（`Ctrl+O`）**：在 `tui.ts` 中维护 `expandToolOutput = false` 与最近一次工具输出记录 `lastToolRecord`（包含工具名、参数说明与完整输出）。
     - `expandToolOutput === false`（默认）时，`tool_execute_start` 只打印操作说明，`tool_execute_end` 只打印单行折叠摘要（如 `[done] read (76 lines, 1.5KB) — Ctrl+O to expand`）；
     - 收到 `\x0f`（`Ctrl+O`）时切换 `expandToolOutput`：切换为展开状态时立即把最近一次被折叠的工具完整输出打印到屏幕；切换回折叠状态时打印 `[tool output collapsed]`，后续工具调用恢复单行摘要。（注：若想原地收起已经滚屏输出的历史内容，需引入全屏/ANSI 差分重绘，可作为后续可选增强。）

## 4. 验收清单

- [ ] `bun run typecheck` 通过（0 错误）。
- [ ] **离线 `steer` 测试**：假模型第 1 轮调用工具，在工具 `execute()` 内部调用 `agent.steer("改用方案 B")`；验证第 2 轮发给假模型的历史中包含 `"改用方案 B"`，且没有启动第二个并行的 run。
- [ ] **离线 `followUp` 测试**：在工具执行期间调用 `agent.followUp("顺便检查 README")`；验证模型先完成当前任务回复（无工具调用、本应结束）后，外层循环再消费 follow-up 并发起新一轮请求。
- [ ] **`one-at-a-time` 模式测试**：连续入队两条 `steer` 消息，验证每次只注入一条。
- [ ] **`Shift+Enter` 与粘贴测试**：在 TUI 中按 `Shift+Enter`（或 `Ctrl+J`）输入 3 行 prompt 再按 `Enter` 提交，确认完整作为单次输入发送；粘贴多行文本不会提前触发提交；退出或 `Ctrl+C` 后终端状态恢复正常（输入回显与回车正常）。
- [ ] **`Ctrl+O` 折叠/展开测试**：执行 `read` 或长输出 `bash` 时默认只显示操作说明与折叠摘要；按 `Ctrl+O` 后能展开打印最近一次工具的完整输出，再次按 `Ctrl+O` 恢复折叠模式。

## 5. 里程碑归档提示

验收通过后，同步源码到 `steps/07-steer-and-followup/`，更新 `docs/index.md` 状态并打 Tag：

```sh
git tag -a step-07-steer-and-followup -m "Step 07: dual-loop steering and followUp queues"
```
