# Step 03：实现极简多轮 TUI（REPL 与协作式取消）

对应源码快照：[steps/03-minimal-tui/](../steps/03-minimal-tui/) · 里程碑 Tag：`step-03-minimal-tui`

## 1. 本步目标与预期效果

单次运行 `main.ts` 只能完成一轮对话。本步在保持 `loop.ts`、`openai.ts` 与 `tools.ts` 不变的前提下，新增交互式终端入口 `tui.ts`，实现：

- 多轮连续对话（自动累积 `history`）。
- 斜杠命令 `/clear`（清空历史）与 `/exit`（退出）。
- 运行中按 `Ctrl+C` 只中断当前这轮请求/工具，不直接杀掉 TUI；空闲时按 `Ctrl+C` 退出程序。

运行：

```sh
bun run tui.ts
```

预期交互：

```text
Pi MVP TUI started. Commands: /clear, /exit

> 查看当前目录的 types.ts 有多少行
[tool:start] bash { command: "wc -l types.ts" }
[tool:end] bash -> 60 types.ts
types.ts 共有 60 行。

> 那 loop.ts 呢？
[tool:start] bash { command: "wc -l loop.ts" }
[tool:end] bash -> 107 loop.ts
loop.ts 共有 107 行。
```

## 2. 核心设计与实现：tui.ts

在仓库根目录新建 `tui.ts`（零外部依赖，使用 Node 内置 `node:readline/promises`）：

```ts
import { stdin as input, stdout as output } from "node:process";
import * as readline from "node:readline/promises";
import { runAgentLoop } from "./loop.ts";
import { openAIModel } from "./openai.ts";
import { tools } from "./tools.ts";
import type { Message } from "./types.ts";

const { OPENAI_API_KEY: apiKey, OPENAI_MODEL: modelName, OPENAI_BASE_URL: baseUrl = "https://api.openai.com/v1" } =
	process.env;
if (!apiKey || !modelName) throw new Error("Set OPENAI_API_KEY and OPENAI_MODEL");

const model = openAIModel({ baseUrl, apiKey, model: modelName });
const systemPrompt = "You are a concise coding assistant. Use tools when needed.";
const history: Message[] = [];

const rl = readline.createInterface({ input, output });
let activeAbort: AbortController | undefined;

// 运行中按 Ctrl+C 只中止当前轮次；空闲时按 Ctrl+C 退出程序
rl.on("SIGINT", () => {
	if (activeAbort) {
		console.log("\n[aborting current run...]");
		activeAbort.abort();
	} else {
		console.log("\nBye.");
		rl.close();
		process.exit(0);
	}
});

console.log("Pi MVP TUI started. Commands: /clear, /exit");

while (true) {
	let userText: string;
	try {
		userText = (await rl.question("\n> ")).trim();
	} catch {
		break; // Ctrl+D / EOF
	}

	if (!userText) continue;
	if (userText === "/exit") break;
	if (userText === "/clear") {
		history.length = 0;
		console.log("[history cleared]");
		continue;
	}

	activeAbort = new AbortController();
	try {
		const newMessages = await runAgentLoop({
			systemPrompt,
			history,
			input: userText,
			model,
			tools,
			maxTurns: 8,
			signal: activeAbort.signal,
			emit(event) {
				if (event.type === "tool_execute_start") {
					console.log(`\n[tool:start] ${event.name}`, event.args);
				} else if (event.type === "tool_execute_end") {
					const tag = event.isError ? "tool:error" : "tool:end";
					console.log(`[${tag}] ${event.name} -> ${event.text}`);
				} else if (event.type === "message_end" && event.message.role === "assistant" && event.message.text) {
					console.log(`\n${event.message.text}`);
				} else if (event.type === "message_end" && event.message.role === "assistant" && event.message.errorMessage) {
					console.log(`\n[error] ${event.message.stopReason}: ${event.message.errorMessage}`);
				}
			},
		});

		const last = newMessages.at(-1);
		if (last?.role === "assistant" && last.calls.length > 0) {
			console.log("[run stopped before tool results completed; last incomplete turn discarded]");
		} else {
			history.push(...newMessages);
		}
	} finally {
		activeAbort = undefined;
	}
}

rl.close();
```

## 3. 关键设计取舍

1. **不完整轮次防护**：如果运行中途按 `Ctrl+C` 取消或达到 `maxTurns`，导致 `newMessages` 末尾是带 `calls` 但缺少 `toolResult` 的 `assistant` 消息，不能直接推入 `history`，否则下一轮请求模型 API 会因 `tool_calls` 未配对报错。
2. **状态仍在循环外，事件驱动渲染**：`tui.ts` 通过 `emit` 消费 `tool_execute_start` / `tool_execute_end` / `message_end`，不修改 `loop.ts` 的任何一行代码。
3. **后续演进方向**：后续只需把 `history` 与 `activeAbort` 收进 `Agent` 类（`subscribe()`），并接入流式事件 `message_update`，即可升级为流式交互界面。

## 4. 验收清单

- [x] **多轮上下文记忆**：第一轮用 `bash` 查看目录，第二轮直接追问“刚才看到的文件里最大的是哪个？”，确认无需重复上下文。
- [x] **斜杠命令**：输入 `/clear` 后再追问上一轮内容，确认历史已清空；输入 `/exit` 正常退出。
- [x] **运行中取消**：让模型执行 `bash` 的 `sleep 10`，执行期间按 `Ctrl+C`，确认仅中断当前轮次并回到 `> ` 提示符，可继续下一轮对话。
