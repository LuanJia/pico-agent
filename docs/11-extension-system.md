# Step 11：统一插件系统（`ExtensionAPI`）

对应源码快照：`steps/11-extension-system/`（完成验收后归档） · 里程碑 Tag：`step-11-extension-system`

## 1. 本步目标与预期效果

经过 Step 04–10，`pico-agent` 已经具备了工具注册、生命周期事件、`beforeToolCall` / `afterToolCall` 钩子与斜杠命令，但这些扩展点目前仍分散在 `tui.ts` 和 `main.ts` 的手工装配代码里。

本步将其收口为统一的 **`ExtensionAPI`**（参考 `packages/coding-agent/src/core/extensions/`），让外部插件无需修改任何核心文件即可同时注册工具、监听生命周期、拦截工具调用并扩展 TUI 斜杠命令。并用两个典型插件验证：

1. **Provider Token 消耗统计插件（`token-usage.ts`）**：订阅 `turn_end` 统计每轮与会话累计 Token，并注册 `/usage` 命令查看明细。
2. **自定义领域工具插件（`word-tool.ts`）**：通过 `api.registerTool(...)` 动态注册新工具（例如读取 `.docx` 文档）。

## 2. 配置项变更（`config.ts` / `pico.config.json`）

在 `PicoConfig.extensions` 中扩展插件配置：

| 配置路径 | 默认值 | 说明 | 对应环境变量 |
| --- | --- | --- | --- |
| `extensions.dirs` | `[".pico/extensions"]` | 扫描加载 `*.ts` / `*.js` 插件的目录列表 | `PICO_EXTENSION_DIRS`（逗号分隔） |
| `extensions.disabled` | `[]` | 禁用的插件文件名（不含扩展名）列表 | `PICO_DISABLED_EXTENSIONS`（逗号分隔） |

## 3. 核心设计与文件改动

### 3.1 `types.ts` 与模型适配器：补充 `TokenUsage`

1. 在 `types.ts` 中新增可选 `TokenUsage` 并挂到 `AssistantMessage`：
   ```ts
   export interface TokenUsage {
   	inputTokens: number;
   	outputTokens: number;
   	totalTokens: number;
   }

   export interface AssistantMessage {
   	role: "assistant";
   	text: string;
   	calls: ToolCall[];
   	stopReason: "stop" | "tool_calls" | "length" | "error" | "aborted";
   	errorMessage?: string;
   	usage?: TokenUsage;
   }
   ```
2. 在 `providers/openai.ts` 流式请求中增加 `stream_options: { include_usage: true }`，从最后一个带 `usage` 的 chunk 提取 `prompt_tokens` / `completion_tokens` / `total_tokens` 写入 `AssistantMessage.usage`。
3. 在 `providers/anthropic.ts` 中从 `message_start`（`input_tokens`）和 `message_delta`（`output_tokens`）汇总写入 `AssistantMessage.usage`。

### 3.2 新增 `extensions.ts`：`ExtensionAPI` 与 `ExtensionRunner`

1. **定义插件对外契约**：
   ```ts
   export interface CommandContext {
   	agent: Agent;
   	clear: () => void;
   }

   export interface ExtensionAPI {
   	registerTool(tool: Tool): void;
   	registerCommand(
   		name: string,
   		handler: (arg: string, ctx: CommandContext) => Promise<void> | void,
   	): void;
   	on(event: "agent_event", handler: (event: AgentEvent) => Promise<void> | void): void;
   	on(event: "before_tool_call", handler: BeforeToolCall): void;
   	on(event: "after_tool_call", handler: AfterToolCall): void;
   }

   export type ExtensionFactory = (api: ExtensionAPI) => Promise<void> | void;
   ```

2. **实现 `loadExtensions(config)`**：
   - 遍历 `config.extensions.dirs` 下存在的目录，按文件名排序加载 `*.ts` / `*.js`（跳过在 `config.extensions.disabled` 中的插件）。
   - 动态 `import()` 插件模块并执行其默认导出的 `ExtensionFactory(api)`。
   - **故障隔离**：单个插件加载报错或运行期钩子抛异常时，记录清晰警告并跳过该插件，**绝不崩溃主程序或打断 Agent 循环**。
   - **冲突保护**：工具名重名或斜杠命令与内置命令（`/clear`、`/exit`、`/mode` 等）冲突时打印警告并保留先注册者（或内置命令）。

3. **多插件钩子组合规则**：
   - **`beforeToolCall`**：按插件注册顺序依次执行；任意一个返回 `{ block: true }` 时立即短路拦截，不再执行后续插件和工具本身。
   - **`afterToolCall`**：按注册顺序串联成管道，后一个插件接收前一个插件处理后的 `text` / `isError`（系统默认的截断与脱敏钩子放在管道最后兜底）。
   - **`agent_event`**：按注册顺序分发并 `await`。

### 3.3 两个参考插件示例

#### 示例 A：Token 消耗统计插件（`.pico/extensions/token-usage.ts`）

```ts
import type { ExtensionAPI } from "../../extensions.ts";

export default function tokenUsageExtension(api: ExtensionAPI) {
	let totalInput = 0;
	let totalOutput = 0;
	let turns = 0;

	api.on("agent_event", (event) => {
		if (event.type !== "turn_end" || event.message.role !== "assistant" || !event.message.usage) return;
		const { inputTokens, outputTokens, totalTokens } = event.message.usage;
		totalInput += inputTokens;
		totalOutput += outputTokens;
		turns++;
		console.log(`[usage] turn=${turns} +${totalTokens} tokens (in=${inputTokens}, out=${outputTokens})`);
	});

	api.registerCommand("usage", () => {
		console.log(`[usage] session total: turns=${turns}, in=${totalInput}, out=${totalOutput}, total=${totalInput + totalOutput}`);
	});
}
```

#### 示例 B：Word 文档工具插件（`.pico/extensions/word-tool.ts`）

```ts
import type { ExtensionAPI } from "../../extensions.ts";

export default function wordToolExtension(api: ExtensionAPI) {
	api.registerTool({
		spec: {
			name: "read_docx",
			description: "Extract plain text from a .docx file in the working directory.",
			parameters: {
				type: "object",
				properties: { path: { type: "string", description: "Relative path to .docx file" } },
				required: ["path"],
				additionalProperties: false,
			},
		},
		async execute(args) {
			// 在插件内部调用具体解析库（例如 mammoth / adm-zip），核心仓库无需强绑定该依赖
			const { path } = args as { path: string };
			return `[read_docx] implement parser for ${path}`;
		},
	});
}
```

### 3.4 `tui.ts` 与 `main.ts`：统一挂载扩展

- 启动时调用 `const ext = await loadExtensions(config)`。
- 将 `ext.tools` 合并进 `tools` Map，将组合后的 `beforeToolCall`、`afterToolCall` 传给 `Agent`，并把 `ext.onAgentEvent` 注册到 `agent.subscribe()`。
- `tui.ts` 处理 `/` 开头的命令时，先匹配内置命令，再查找 `ext.commands.get(cmd)` 执行对应插件命令。

## 4. 验收清单

- [ ] `bun run typecheck` 通过（0 错误）。
- [ ] **Token 插件测试**：用返回 `usage` 的 `faux` 假模型跑 2 轮对话，验证每轮打印 `[usage]` 统计，且输入 `/usage` 输出正确的累计 `in` / `out` / `total`。
- [ ] **工具插件测试**：在 `.pico/extensions/` 放入自定义工具插件，不修改 `tools.ts` / `loop.ts`，验证模型能发现并成功调用该工具。
- [ ] **多钩子组合与故障隔离测试**：
  - 两个 `before_tool_call` 插件中第一个返回 `{ block: true }` 时，第二个插件与工具均不执行；
  - 放入一个会抛出异常的坏插件时，启动打印警告但不影响 TUI 正常运行。

## 5. 里程碑归档提示

验收通过后，同步源码到 `steps/11-extension-system/`，更新 `docs/index.md` 状态并打 Tag：

```sh
git tag -a step-11-extension-system -m "Step 11: ExtensionAPI and plugin system"
```
