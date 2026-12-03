import { runAgentLoop } from "./loop";
import { openAIModel } from "./openai";
import { createTools } from "./tools";
import { loadConfig } from "./config";
import { classifyCall } from "./approval";
import type { BeforeToolCallContext } from "./types";

const { OPENAI_API_KEY: apiKey, OPENAI_MODEL: model, OPENAI_BASE_URL: baseUrl = "https://api.openai.com/v1" } =
    process.env;

if (!apiKey || !model) throw new Error("Set OPENAI_API_KEY and OPENAI_MODEL");

const config = loadConfig();
const tools = createTools(config);

// 无交互入口：需要确认的调用一律拒绝（fail-closed），而不是挂起等待输入。
// 需要全自动运行时使用 PICO_APPROVAL_MODE=auto。
const beforeToolCall = ({ call }: BeforeToolCallContext) => {
    const decision = classifyCall(call, config, config.tools.approvalMode, new Set(), tools);
    if (decision === "allow") return undefined;
    return { block: true, reason: `Denied: "${call.name}" requires confirmation (no interactive terminal; use PICO_APPROVAL_MODE=auto to allow)` };
};

const controller = new AbortController();
const onSigint = () => {
    console.log("\n[aborting...]");
    controller.abort();
}
process.once("SIGINT", onSigint);

try {
    const messages = await runAgentLoop({
        systemPrompt: "You are a concise assistant. Use tools when calculation is needed.",
        history: [],
        input: process.argv[2] ?? "Use add to compute 22 + 25.",
        model: openAIModel({ baseUrl, apiKey, model, requestTimeoutMs: config.model.requestTimeoutMs }),
        tools,
        maxTurns: config.loop.maxTurns,
        beforeToolCall,
        emit(event) {
            if (event.type === "tool_execute_start") console.log(`[tool:start] ${event.name}`, event.args);
            if (event.type === "tool_execute_end") console.log(`[tool:end] ${event.name} -> ${event.text}`);
        },
        signal: controller.signal,
    });

    console.log("Final: ", messages.at(-1));
} finally {
    process.off("SIGINT", onSigint);
}