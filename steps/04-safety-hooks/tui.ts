import { stdin as input, stdout as output } from "node:process";
import * as readline from "node:readline/promises";
import { runAgentLoop } from "./loop.ts";
import { openAIModel } from "./openai.ts";
import { createTools } from "./tools.ts";
import { loadConfig } from "./config.ts";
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

/** 高风险工具执行前请求用户确认；仅 y / yes 放行。 */
async function confirmBeforeToolCall({ call }: { call: ToolCall }, signal?: AbortSignal) {
	if (!config.tools.confirmTools.includes(call.name)) return undefined;

	console.log(`\n[confirm] ${call.name}`, summarizeArgs(call.args));

	// 非交互输入（stdin 非 TTY）下 rl.question 会静默丢弃缓冲输入并 reject，
	// 无法可靠获知用户意图，因此直接拒绝，避免误放行。
	if (!input.isTTY) {
		return { block: true, reason: "Denied: confirmation requires an interactive terminal" };
	}

	const answer = await askWithAbort(`Allow ${call.name}? (y/N): `, signal);
	if (answer === undefined) return { block: true, reason: "Operation aborted" };
	if (!/^(y|yes)$/i.test(answer.trim())) return { block: true, reason: "Denied by user" };
	return undefined;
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
