import { runAgentLoop } from "./loop";
import { openAIModel } from "./openai";
import { createTools } from "./tools";
import { loadConfig } from "./config";

const { OPENAI_API_KEY: apiKey, OPENAI_MODEL: model, OPENAI_BASE_URL: baseUrl = "https://api.openai.com/v1" } =
    process.env;

if (!apiKey || !model) throw new Error("Set OPENAI_API_KEY and OPENAI_MODEL");

const config = loadConfig();
const tools = createTools(config);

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