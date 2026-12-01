import { stdin as input, stdout as output } from "node:process";
import * as readline from "node:readline/promises";
import { runAgentLoop } from "./loop.ts";
import { openAIModel } from "./openai.ts";
import { tools } from "./tools.ts";
import type { Message } from "./types.ts";

const {
	OPENAI_API_KEY: apiKey,
	OPENAI_MODEL: modelName,
	OPENAI_BASE_URL: baseUrl = "https://api.openai.com/v1",
} = process.env;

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

/** 仅当最后一条是正常收尾且无待执行工具调用的 assistant 消息时，才认为本轮可安全写入历史。 */
function isCompletedAssistant(message: Message | undefined): boolean {
	return (
		message?.role === "assistant" &&
		message.calls.length === 0 &&
		message.stopReason !== "aborted" &&
		message.stopReason !== "error"
	);
}
