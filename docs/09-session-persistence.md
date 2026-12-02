# Step 09：会话持久化（JSONL）与断点恢复（`continue()`）

对应源码快照：`steps/09-session-persistence/`（完成验收后归档） · 里程碑 Tag：`step-09-session-persistence`

## 1. 本步目标与预期效果

消息流转与工具流水线已经稳定，现在可以把对话记录落盘为可追加的 JSONL 文件，让退出 TUI 后再回来时能接着上次上下文继续工作，并在异常中断后安全恢复。

本步完成后将具备：

1. **增量 JSONL 存储（`session.ts`）**：每条已提交消息以一行 JSON 追加写入磁盘，支持列出历史会话与按 ID 恢复。
2. **`Agent.continue()` 续跑能力**：允许从已保存的 `user` 或 `tool` 消息末尾直接续跑模型请求。
3. **非幂等工具防重放**：若进程在工具执行中途崩溃，恢复时不自动重跑已发出但无结果的 `bash` / `edit` / `write` 调用。

## 2. 配置项变更（`config.ts` / `pico.config.json`）

在 `PicoConfig` 中新增 `session` 配置段：

| 配置路径 | 默认值 | 说明 | 对应环境变量 |
| --- | --- | --- | --- |
| `session.dir` | `".pico/sessions"` | JSONL 会话文件存放目录 | `PICO_SESSION_DIR` |
| `session.autoSave` | `true` | 是否在每条消息结束时自动追加写入会话文件 | `PICO_SESSION_AUTOSAVE` |

> 安全提醒：将 `.pico/` 加入 `.gitignore`，避免把本地带有项目路径或敏感输出的历史记录误提交到 Git。

## 3. 核心设计与文件改动

### 3.1 新增 `session.ts`：JSONL 会话存储

每行一条独立 JSON 记录（参考 `pi` 的 `id` / `parentId` 树形结构，当前阶段线性追加即可）：

```ts
export interface SessionEntry {
	id: string;
	parentId: string | null;
	timestamp: number;
	message: AgentMessage;
}
```

提供三个核心能力：
1. **`createSessionWriter(dir, sessionId)`**：
   - 自动创建 `dir` 目录，提供 `append(message)`（`appendFile` 写入单行 JSON + `\n`）和 `flush()`。
2. **`loadSession(filePath)`**：
   - 逐行解析 JSONL（对最后一行若因进程崩溃写入半截 JSON，做容错忽略而非整文件失败），还原 `AgentMessage[]`。
3. **`listSessions(dir)`**：
   - 列出已有会话 ID、更新时间与首条用户消息摘要。

### 3.2 `agent.ts`：新增 `continue()` 与历史合法性校验

参考 `packages/agent/src/agent.ts#L393` 实现 `agent.continue()`：

1. 若 `this.activeRun` 存在，拒绝并发执行。
2. 检查 `state.messages` 最后一条消息的角色：
   - 若最后一条是 `user` 或 `tool`：直接调用 `runAgentLoopContinue()`（不新增用户消息，直接从当前上下文请求下一轮模型）。
   - 若最后一条是 `assistant`：
     - 若 `steeringQueue` 或 `followUpQueue` 有排队消息，取出并作为新输入运行；
     - 若最后一条 `assistant` 带有未执行的 `calls`（说明上次在工具执行中途崩溃），**不要自动重跑带副作用的工具**——而是由恢复逻辑为每个缺失结果的 `call` 补一条 `isError: true` 的提示性 `ToolResultMessage`（如 `"Previous run terminated before tool finished; not auto-replayed."`），让模型决定是否需要重新发起，然后再 `continue()`。
     - 否则抛出 `"Cannot continue from message role: assistant"`。

### 3.3 `loop.ts`：补充 `runAgentLoopContinue()`

把 `runAgentLoop()` 中的输入追加与 `runLoop()` 主循环拆开：
- `runAgentLoop()` 追加初始 `prompts` 后进入 `runLoop()`；
- `runAgentLoopContinue()` 校验末尾不是 `assistant` 后，直接带着现有 `history` 进入 `runLoop()`。

### 3.4 `tui.ts`：订阅落盘与恢复命令

- 利用 Step 05 建好的机制：在 `agent.subscribe()` 中监听 `message_end`，异步调用 `sessionWriter.append(event.message)`。因为 `Agent` 会 `await` 所有监听器完成后才结束 `prompt()` / `waitForIdle()`，落盘天然与 run 生命周期同步。
- 新增启动参数 `--resume <sessionId>`（或 `--continue` 恢复最近一次会话），以及 TUI 内置命令 `/sessions` 查看历史会话列表。

## 4. 验收清单

- [ ] `bun run typecheck` 通过（0 错误）。
- [ ] **跨进程记忆测试**：在 `tui.ts` 完成 2 轮对话后 `/exit` 退出，带上 `--resume <id>` 重新启动并追问上一轮内容，确认模型能准确接续上下文。
- [ ] **崩溃恢复防重放测试**：手造一份末尾停在 `assistant(calls: [bash])` 的残缺 JSONL 文件，加载恢复时确认不会自动执行 `bash`，而是补全错误结果并安全交还控制权给模型或用户。
- [ ] **JSONL 坏尾行容错测试**：在会话文件末尾追加半截损坏 JSON，验证 `loadSession()` 能正常加载前面已完整写入的消息。

## 5. 里程碑归档提示

验收通过后，同步源码到 `steps/09-session-persistence/`，更新 `docs/index.md` 状态并打 Tag：

```sh
git tag -a step-09-session-persistence -m "Step 09: JSONL session persistence and continue"
```
