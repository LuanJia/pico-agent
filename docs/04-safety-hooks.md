# Step 04：配置管理、beforeToolCall 确认钩子与 read / edit / write 工具

对应源码快照：`steps/04-safety-hooks/`（完成验收后归档） · 里程碑 Tag：`step-04-safety-hooks`

## 1. 本步目标与预期效果

当前 `loop.ts`、`openai.ts`、`tools.ts` 中散落着多处硬编码常量（`MAX_TURNS`、`REQUEST_TIMEOUT_MS`、`MAX_OUTPUT_CHARS`、`DEFAULT_TIMEOUT_MS`），且模型修改代码只能依赖 `bash` 拼接 `cat`/`sed`——既容易转义出错，也没有执行前的人工确认护栏。

本步完成后将具备：

1. 统一配置层 `config.ts`（支持默认值 + `pico.config.json` + 环境变量覆盖）。
2. `beforeToolCall` 前置拦截钩子：高风险工具执行前在 TUI 中等待 `y/n` 确认；拒绝时跳过执行并返回 `isError: true` 给模型。
3. 专用文件工具 `read`、`edit`、`write`，让模型能够安全、精准地读写与局部修改源码。

预期 TUI 交互：

```text
> 请把 loop.ts 的默认注释补充完整
[tool:start] read { path: "loop.ts", offset: 1, limit: 40 }
[tool:end] read -> 1: import type { ... } ...
[confirm] edit { path: "loop.ts", oldText: "...", newText: "..." }
Allow edit? (y/N): y
[tool:start] edit ...
[tool:end] edit -> Updated loop.ts
```

## 2. 配置项变更（config.ts / pico.config.json）

新建 `config.ts` 集中管理配置，加载优先级为：**代码默认值 < **`pico.config.json`** < 环境变量**。

本步提取原有硬编码并新增工具配置：

| 配置路径 | 默认值 | 原硬编码位置 | 对应环境变量 |
| --- | --- | --- | --- |
| `loop.maxTurns` | `30` | `loop.ts` (`MAX_TURNS`) | `PICO_MAX_TURNS` |
| `model.requestTimeoutMs` | `60_000` | `openai.ts` (`REQUEST_TIMEOUT_MS`) | `PICO_REQUEST_TIMEOUT_MS` |
| `tools.bash.maxOutputChars` | `8_000` | `tools.ts` (`MAX_OUTPUT_CHARS`) | `PICO_BASH_MAX_OUTPUT_CHARS` |
| `tools.bash.defaultTimeoutMs` | `15_000` | `tools.ts` (`DEFAULT_TIMEOUT_MS`) | `PICO_BASH_DEFAULT_TIMEOUT_MS` |
| `tools.bash.maxTimeoutMs` | `60_000` | `tools.ts` (`60_000`) | `PICO_BASH_MAX_TIMEOUT_MS` |
| `tools.read.maxLines` | `200` | 新增 | `PICO_READ_MAX_LINES` |
| `tools.read.maxOutputChars` | `16_000` | 新增 | `PICO_READ_MAX_OUTPUT_CHARS` |
| `tools.approvalMode` | `"dangerous-only"` | 新增 | `PICO_APPROVAL_MODE`（`"dangerous-only" \| "ask" \| "auto"`） |
| `tools.confirmTools` | `["bash", "edit", "write"]` | 新增 | `PICO_CONFIRM_TOOLS`（逗号分隔，仅 `"ask"` 模式生效） |

可选配置文件 `pico.config.json` 示例（按需覆盖部分字段即可，未填写的回退默认值）：

```json
{
  "loop": { "maxTurns": 30 },
  "model": { "requestTimeoutMs": 60000 },
  "tools": {
    "approvalMode": "dangerous-only",
    "confirmTools": ["bash", "edit", "write"],
    "bash": { "maxOutputChars": 8000, "defaultTimeoutMs": 15000, "maxTimeoutMs": 60000 },
    "read": { "maxLines": 200, "maxOutputChars": 16000 }
  }
}
```

> 安全提醒：在 `config.ts` 中不要把 `OPENAI_API_KEY` 写入 `pico.config.json`，API Key 继续只从环境变量读取；将 `pico.config.local.json`（如有）加入 `.gitignore`。

## 3. 核心设计与文件改动

### 3.1 新增 config.ts

```ts
import { existsSync, readFileSync } from "node:fs";

export type ApprovalMode = "dangerous-only" | "ask" | "auto";

export interface PicoConfig {
	loop: { maxTurns: number };
	model: { requestTimeoutMs: number };
	tools: {
		approvalMode: ApprovalMode;
		confirmTools: string[];
		bash: { maxOutputChars: number; defaultTimeoutMs: number; maxTimeoutMs: number };
		read: { maxLines: number; maxOutputChars: number };
	};
}

function parseApprovalMode(raw: unknown, fallback: ApprovalMode): ApprovalMode {
	return raw === "dangerous-only" || raw === "ask" || raw === "auto" ? raw : fallback;
}

export function loadConfig(configPath = "pico.config.json"): PicoConfig {
	const file = existsSync(configPath) ? JSON.parse(readFileSync(configPath, "utf8")) : {};
	const numEnv = (key: string, fallback: number) => {
		const raw = process.env[key];
		if (!raw) return fallback;
		const parsed = Number(raw);
		return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
	};
	const confirmEnv = process.env.PICO_CONFIRM_TOOLS
		?.split(",")
		.map((s) => s.trim())
		.filter(Boolean);
	const defaultMode = parseApprovalMode(file.tools?.approvalMode, "dangerous-only");

	return {
		loop: { maxTurns: numEnv("PICO_MAX_TURNS", file.loop?.maxTurns ?? 30) },
		model: { requestTimeoutMs: numEnv("PICO_REQUEST_TIMEOUT_MS", file.model?.requestTimeoutMs ?? 60_000) },
		tools: {
			approvalMode: parseApprovalMode(process.env.PICO_APPROVAL_MODE, defaultMode),
			confirmTools: confirmEnv ?? file.tools?.confirmTools ?? ["bash", "edit", "write"],
			bash: {
				maxOutputChars: numEnv("PICO_BASH_MAX_OUTPUT_CHARS", file.tools?.bash?.maxOutputChars ?? 8_000),
				defaultTimeoutMs: numEnv("PICO_BASH_DEFAULT_TIMEOUT_MS", file.tools?.bash?.defaultTimeoutMs ?? 15_000),
				maxTimeoutMs: numEnv("PICO_BASH_MAX_TIMEOUT_MS", file.tools?.bash?.maxTimeoutMs ?? 60_000),
			},
			read: {
				maxLines: numEnv("PICO_READ_MAX_LINES", file.tools?.read?.maxLines ?? 200),
				maxOutputChars: numEnv("PICO_READ_MAX_OUTPUT_CHARS", file.tools?.read?.maxOutputChars ?? 16_000),
			},
		},
	};
}
```

### 3.2 types.ts 与 loop.ts：加入 beforeToolCall 钩子

在 `types.ts` 中新增前置钩子类型，并在 `RunOptions` 中接收 `beforeToolCall`：

```ts
export interface BeforeToolCallContext {
	call: ToolCall;
	assistant: AssistantMessage;
}

export interface BeforeToolCallResult {
	block?: boolean;
	reason?: string;
}

export type BeforeToolCall = (
	context: BeforeToolCallContext,
	signal?: AbortSignal,
) => Promise<BeforeToolCallResult | undefined> | BeforeToolCallResult | undefined;
```

在 `loop.ts` 中：

- 移除模块顶层的 `const MAX_TURNS = 30;`，改为从 `RunOptions.maxTurns` 传入（由 `main.ts` / `tui.ts` 从 `config.loop.maxTurns` 注入，循环内部保留 `30` 作为最终兜底）。
- 在 `executeTool()` 中：**先确认工具存在，再调用 **`beforeToolCall({ call, assistant }, signal)`。若返回 `{ block: true }`，不调用 `tool.execute()`，直接构造 `isError: true` 的 `ToolResultMessage`（`text: result.reason || "Tool execution blocked by user"`）并发出 `tool_execute_end`（建议先发 `tool_execute_start` 再发 `tool_execute_end`，保持事件配对完整）。

### 3.3 openai.ts：接收 requestTimeoutMs

将 `openAIModel` 的配置参数从 `{ baseUrl, apiKey, model }` 扩展为包含可选 `requestTimeoutMs?: number`（默认 `60_000`），移除硬编码 `REQUEST_TIMEOUT_MS`。

### 3.4 tools.ts：工厂化 createTools(config) 并新增 read / edit / write

把原先静态导出的 `tools` 改为 `export function createTools(config: PicoConfig): Map<string, Tool>`，让 `bash` 与 `read` 读取 `config.tools` 限制。新增三个专用工具：

1. `read`：参数 `{ path: string, offset?: number, limit?: number }`。
  - 按行号（`1`-based）读取文本文件，输出格式为 `${lineNo}: ${line}`，最多返回 `config.tools.read.maxLines` 行且不超过 `config.tools.read.maxOutputChars` 字符；若文件被截断，末尾提示下一段起始 `offset`。
2. `edit`：参数 `{ path: string, oldText: string, newText: string }`。
  - 读取文件全文并统计 `oldText` 出现次数：出现 `0` 次时报错提示未找到匹配；出现 `> 1` 次时报错要求提供更长上下文以保证唯一替换；仅在恰好匹配 `1` 次时写入替换结果；替换须按字面量处理 `newText`（使用 `content.replace(oldText, () => newText)`，否则 `$&` / `$$` / 反引号-dollar 会被当作替换模式解析而损坏内容）。
3. `write`：参数 `{ path: string, content: string }`。
  - 必要时自动 `mkdir(..., { recursive: true })` 创建父目录，写入完整内容。
4. **路径边界**：三个文件工具统一校验路径位于当前工作目录（`process.cwd()`）之内，防止意外读写工作区外的系统文件。仅做词法校验（`path.resolve` + `path.relative`）不足以拦截符号链接逃逸，因此需两级校验：
  - 词法层：`resolve` 归一化后 `relative` 结果不得为 `..`、绝对路径或以 `..${sep}` 开头。
  - 真实层：对已存在路径用 `realpathSync` 校验；对尚不存在的目标（如 `write`），逐级上溯到最近的已存在祖先目录，校验其 `realpathSync` 后与剩余片段拼接的结果仍在工作区内。
5. `read` 的空文件与越界语义：空文件允许 `offset` 缺省或 `1`，返回 `(empty file or no content within limits)`；`offset > max(lines.length, 1)` 一律报 `beyond end of file`，不因文件为空而放行。

### 3.4.1 bash 工具的进程收尾（防挂死）

`runBash` 不能用 `child.on("close")` 作为唯一收尾信号：`close` 要等**所有** fd 关闭，而 `cmd &` 形式的后台孙进程会继承 stdout/stderr 管道并长期持有它，导致 Promise 永久挂起（`echo started; sleep 20 &` 会挂死，`echo ok` 则正常）。同时 `child.kill()` 只能杀 bash 本身，孙进程仍存活并继续持有管道。

因此实现需满足：

- spawn 时加 `detached: true`，让 bash 成为独立进程组的组长；
- 超时 / abort 时用 `process.kill(-child.pid, "SIGKILL")` **整组回收**，失败再回退到 `child.kill()`；
- 以 `exit` 事件为兜底：`exit` 后等待约 200ms 排空窗口让最后一批输出送达，仍未收到 `close` 就主动 `destroy()` 管道并用 `exit` 的 code 收尾；
- `close` 正常到达时优先采用它（能保证输出完整）。

### 3.5 tui.ts 与 main.ts：接入配置、权限模式与交互式确认

- `main.ts` 与 `tui.ts` 启动时调用 `const config = loadConfig()`，并将 `config.loop.maxTurns`、`config.model.requestTimeoutMs`、`createTools(config)` 注入循环。
- 在 `tui.ts` 中为 `beforeToolCall` 实现以下两种机制，避免每轮工具调用都卡住人工确认：
  - **`dangerous-only` 默认权限模式（支持 `/mode <mode>` 运行时切换）**：
    - `approvalMode === "auto"`：直接放行，适合在独立分支下全自动迭代。
    - `approvalMode === "dangerous-only"`（默认）：**除 `bash` 与未知工具外一律放行**——已注册的非 `bash` 工具（`read` / `edit` / `write` / `add` 及后续新增工具）直接执行；`bash` 按高危正则判断，命中时才弹窗确认；未注册的工具名（模型幻觉）保守返回 `ask`：
```ts
const DANGEROUS_BASH_PATTERNS = [
/\brm\s+(-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r|--recursive)/i,
/\bsudo\b/i,
/\b(chmod|chown)\b.*777/i,
/\bgit\s+push\b.*(--force|-f)\b/i,
/\b(curl|wget)\b.*\|\s*(sh|bash)\b/i,
];
```
- `approvalMode === "ask"`：对 `config.tools.confirmTools` 中的工具逐次确认。
  - 在 TUI 中新增 `/mode <dangerous-only|ask|auto>` 命令，可随时切换当前会话的 `approvalMode`。
  - **`y / a / N` 会话级记住**：
    - 在 `tui.ts` 中维护 `const sessionAllowedTools = new Set<string>()`（执行 `/clear` 时同步 `sessionAllowedTools.clear()`）。
    - 需要确认时提示改为：`Allow ${call.name}? (y=once / a=always this session / N=deny): `
      - 输入 `y` / `yes`：仅本次放行；
      - 输入 `a` / `always`：在 `ask` 模式下将 `call.name` 加入 `sessionAllowedTools` 并放行，本会话后续同类工具不再重复弹窗；在 `dangerous-only` 模式下命中高危 `bash` 命令时仍建议每次确认，避免 `a` 绕过高危护栏；
      - 其他输入：返回 `{ block: true, reason: "Denied by user" }`。
- **Ctrl+C 与非交互输入守卫**：
  - `readline.question()` 等待确认期间，若用户按 `Ctrl+C`，要同时把 `signal` abort 掉并让确认逻辑响应 `signal` 返回 `{ block: true, reason: "Operation aborted" }`，避免卡死。
  - 当 `stdin` 不是 TTY（管道 / CI 重定向）时，`rl.question()` 会丢弃已缓冲的行并 reject，导致确认结果不可信。因此在需要弹窗提问前检查 `input.isTTY`，非 TTY 直接返回 `{ block: true, reason: "Denied: confirmation requires an interactive terminal" }`（fail-closed）。脚本化场景应通过 `PICO_APPROVAL_MODE=auto` 或 `PICO_CONFIRM_TOOLS=""` 显式放行，而不是依赖管道喂 `y`。
- **后续优化说明（当前步骤暂不实施）**：基于规则的细粒度命令黑白名单（类似 Claude `settings.json` 的 `allow` / `deny` 模式匹配规则）作为后续优化方案，当前步骤暂不实施。

## 4. 验收清单

- [x] `bun run typecheck` 通过（0 错误）。
- [x] **配置覆盖测试**：设置 `PICO_MAX_TURNS=2 bun run main.ts "..."` 或修改 `pico.config.json`，确认配置生效且无需改源码。
- [x] **`dangerous-only` 默认模式测试**：默认启动 TUI 时，普通 `read` / `edit` / `ls` 不弹窗直接执行；要求模型执行高危 `bash`（如 `rm -rf /tmp/test`）时必须弹窗，输入 `n` 拒绝后工具不执行且模型收到 `"Denied by user"`。
- [x] **`ask` 模式与 `y / a / N` 会话记忆测试**：在 TUI 中输入 `/mode ask`，首次调用 `edit` 时输入 `a` 放行，同会话再次调用 `edit` 不再重复询问；执行 `/clear` 后重新询问。
- [x] **`auto` 模式测试**：输入 `/mode auto` 后工具自动放行，无确认提示。
- [x] **无交互入口（`main.ts`）fail-closed 测试**：默认模式下高危 `bash` 被拒绝且无副作用；`PICO_APPROVAL_MODE=auto` 时放行；`ask` 模式下需要确认的工具被拒绝。
- [x] **未知工具保守拦截**：`dangerous-only` 下未注册的工具名（模型幻觉）返回 `ask`，不会被自动放行。
- [x] `read` / `edit` / `write` 闭环测试：在 TUI 中让模型读取 `types.ts` 指定行范围，创建一个临时测试文件并完成局部 `edit` 替换，确认无转义损坏。
- [x] **边界与回归测试**：环境变量/配置文件优先级与非法值回退、`edit` 的 0 次与多次匹配不改文件、`bash` 拒绝后无副作用、符号链接逃逸被拒绝、非 TTY 确认 fail-closed。
- [x] **`bash` 进程收尾测试**：`echo started; sleep 20 &` 不再挂起（约 200ms 返回）；普通命令、多行输出、非零退出码、超时与 abort 行为均正常。

## 5. 里程碑归档提示

验收通过后，同步最新源码到 `steps/04-safety-hooks/`，更新 `docs/index.md` 状态并打 Tag：

```sh
git tag -a step-04-safety-hooks -m "Step 04: config, beforeToolCall hooks, and file tools"
```
