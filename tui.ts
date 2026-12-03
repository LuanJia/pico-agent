import { stdin as input, stdout as output } from "node:process";
import * as readline from "node:readline/promises";
import { runAgentLoop } from "./loop.ts";
import { openAIModel } from "./openai.ts";
import { createTools } from "./tools.ts";
import { APPROVAL_MODES, loadConfig, type ApprovalMode } from "./config.ts";
import { classifyCall } from "./approval.ts";
import type { Message, ToolCall } from "./types.ts";

const {
	OPENAI_API_KEY: apiKey,
	OPENAI_MODEL: modelName,
	OPENAI_BASE_URL: baseUrl = "https://api.openai.com/v1",
} = process.env;

if (!apiKey || !modelName) throw new Error("Set OPENAI_API_KEY and OPENAI_MODEL");

const config = loadConfig();
const model = openAIModel({
	baseUrl,
	apiKey,
	model: modelName,
	requestTimeoutMs: config.model.requestTimeoutMs,
});
const tools = createTools(config);
const systemPrompt = "You are a concise coding assistant. Use tools when needed.";
const history: Message[] = [];

/**
 * 会话级审批状态。`approvalMode` 可由 `/mode` 命令在运行时切换，
 * 初始值来自 `config.tools.approvalMode`。
 */
let approvalMode: ApprovalMode = config.tools.approvalMode;
/** `ask` 模式下用 `a` 记住的工具名，会话内不再重复确认。 */
const sessionAllowedTools = new Set<string>();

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

console.log(
	`Pi MVP TUI started. Commands: /clear, /mode <${APPROVAL_MODES.join("|")}>, /exit`,
);
console.log(`[approval] mode=${approvalMode}`);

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
		sessionAllowedTools.clear();
		console.log("[history cleared]");
		continue;
	}
	if (userText === "/mode" || userText.startsWith("/mode ")) {
		handleModeCommand(userText.slice("/mode".length).trim());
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
			maxTurns: config.loop.maxTurns,
			signal: activeAbort.signal,
			beforeToolCall: confirmBeforeToolCall,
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

		if (isCompletedAssistant(newMessages.at(-1))) {
			history.push(...newMessages);
		} else {
			console.log("[run ended before completing; incomplete turn discarded]");
		}
	} catch (err) { console.error("[run failed]", err instanceof Error ? err.message : err) }
	finally {
		activeAbort = undefined;
	}
}

rl.close();

/** 处理 `/mode <mode>`：无参数时打印当前模式，非法值给出提示。 */
function handleModeCommand(arg: string): void {
	if (!arg) {
		console.log(`[approval] current mode=${approvalMode} (available: ${APPROVAL_MODES.join("|")})`);
		return;
	}
	if (!APPROVAL_MODES.includes(arg as ApprovalMode)) {
		console.log(`[approval] unknown mode "${arg}". available: ${APPROVAL_MODES.join("|")}`);
		return;
	}
	approvalMode = arg as ApprovalMode;
	// 切回 ask 之外的模式时清空会话记忆，避免旧授权跨模式生效。
	sessionAllowedTools.clear();
	console.log(`[approval] mode=${approvalMode}`);
}

/** 高风险工具执行前请求用户确认；y=本次放行 / a=本会话记住 / 其他=拒绝。 */
async function confirmBeforeToolCall({ call }: { call: ToolCall }, signal?: AbortSignal) {
	const decision = classifyCall(call, config, approvalMode, sessionAllowedTools, tools);
	if (decision === "allow") return undefined;
	if (decision === "deny") {
		return { block: true, reason: "Denied by approval policy" };
	}

	console.log(`\n[confirm] ${call.name}`, summarizeArgs(call.args));

	// 非交互输入（stdin 非 TTY）下 rl.question 会静默丢弃缓冲输入并 reject，
	// 无法可靠获知用户意图，因此直接拒绝，避免误放行。
	if (!input.isTTY) {
		return { block: true, reason: "Denied: confirmation requires an interactive terminal" };
	}

	const answer = await askWithAbort(`Allow ${call.name}? (y=once / a=always this session / N=deny): `, signal);
	if (answer === undefined) return { block: true, reason: "Operation aborted" };

	const trimmed = answer.trim();
	if (/^(y|yes)$/i.test(trimmed)) return undefined;

	// 会话级记住：仅 ask 模式下记忆；dangerous-only 命中的高危命令每次都要确认，
	// 避免 `a` 把高危护栏永久关掉。
	if (/^(a|always)$/i.test(trimmed)) {
		if (approvalMode === "ask") {
			sessionAllowedTools.add(call.name);
			console.log(`[approval] will allow ${call.name} for the rest of this session`);
			return undefined;
		}
		console.log(`[approval] "always" is only remembered in ask mode; approving once`);
		return undefined;
	}

	return { block: true, reason: "Denied by user" };
}

/**
 * 询问用户，同时响应 abort：被中止时立即返回 undefined，
 * 并写入一个换行结束挂起的 question，避免后续输入被吞掉。
 */
function askWithAbort(question: string, signal?: AbortSignal): Promise<string | undefined> {
	return new Promise((complete) => {
		let settled = false;
		const done = (value: string | undefined) => {
			if (settled) return;
			settled = true;
			signal?.removeEventListener("abort", onAbort);
			complete(value);
		};
		const onAbort = () => {
			done(undefined);
			rl.write("\n");
		};

		if (signal?.aborted) {
			done(undefined);
			return;
		}
		signal?.addEventListener("abort", onAbort, { once: true });
		rl.question(question).then(done, () => done(undefined));
	});
}

/** 生成工具参数摘要，避免在确认提示中输出超长内容。 */
function summarizeArgs(args: unknown, maxChars = 200): string {
	let text: string;
	try {
		text = JSON.stringify(args) ?? String(args);
	} catch {
		text = String(args);
	}
	return text.length > maxChars ? `${text.slice(0, maxChars)}... [truncated]` : text;
}

/** 仅当最后一条是正常收尾且无待执行工具调用的 assistant 消息时，才认为本轮可安全写入历史。 */
function isCompletedAssistant(message: Message | undefined): boolean {
	return (
		message?.role === "assistant" &&
		message.calls.length === 0 &&
		message.stopReason !== "aborted" &&
		message.stopReason !== "error"
	);
}
