// use fetch call real openai-compatible APIs

import type { AssistantMessage, Message, Model, ToolCall } from "./types";

interface ChatResponse {
    choices?: Array<{
        finish_reason: string | null;
        message: {
            content?: string | null;
            tool_calls?: Array<{
                id: string;
                type: string;
                function: { name: string; arguments: string }
            }>;
        }
    }>;
}

function toApiMessages(systemPrompt: string | undefined, messags: readonly Message[]) {
    const out: Array<Record<string, unknown>> = [];
    if (systemPrompt) out.push({ role: "system", content: systemPrompt });

    for (const m of messags) {
        if (m.role === "tool") {
            out.push({
                role: "tool",
                tool_call_id: m.callId,
                content: m.isError ? `Tool error: ${m.text}` : m.text,
            });
        } else if (m.role === "assistant" && m.calls.length > 0) {
            out.push({
                role: "assistant",
                content: m.text || null,
                tool_calls: m.calls.map((c) => ({
                    id: c.id,
                    type: "function",
                    function: { name: c.name, arguments: JSON.stringify(c.args) },
                })),
            });
        } else {
            out.push({ role: m.role, content: m.text });
        }
    }
    return out;
}

function errorReply(reason: "error" | "aborted", errorMessage: string): AssistantMessage {
    return { role: "assistant", text: "", calls: [], stopReason: reason, errorMessage };
}

export function openAIModel(config: {
    baseUrl: string;
    apiKey: string;
    model: string;
    requestTimeoutMs?: number;
}): Model {
    const endpoint = `${config.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    const requestTimeoutMs = config.requestTimeoutMs ?? 60_000;

    return {
        async respond({ systemPrompt, messages, tools }, signal) {
            const requestSignal = signal
                ? AbortSignal.any([signal, AbortSignal.timeout(requestTimeoutMs)])
                : AbortSignal.timeout(requestTimeoutMs);
            try {
                const res = await fetch(endpoint, {
                    method: "POST",
                    headers: {
                        Authorization: `Bearer ${config.apiKey}`,
                        "Content-Type": "application/json"
                    },
                    body: JSON.stringify({
                        model: config.model,
                        stream: false,
                        messages: toApiMessages(systemPrompt, messages),
                        ...(tools.length > 0 && {
                            tools: tools.map((spec) => ({ type: "function", function: spec }))
                        }),
                    }),
                    signal: requestSignal
                });

                if (!res.ok) return errorReply("error", `HTTP ${res.status}: ${await res.text()}`);
                const data = (await res.json()) as ChatResponse;
                const choice = data.choices?.[0];
                if (!choice?.message) return errorReply("error", "Empty response choices");

                const calls: ToolCall[] = [];
                for (const raw of choice.message.tool_calls ?? []) {
                    if (raw.type !== "function" || !raw.id || !raw.function?.name) continue;
                    let args: unknown;
                    try {
                        args = JSON.parse(raw.function.arguments || "{}");
                    }
                    catch {
                        args = { __rawInvalidJson: raw.function.arguments };
                    }
                    calls.push({ id: raw.id, name: raw.function.name, args });
                }

                const stopReason = choice.finish_reason === "length"
                    ? "length"
                    : calls.length > 0
                        ? "tool_calls"
                        : "stop";

                return {
                    role: "assistant",
                    text: choice.message.content ?? "",
                    calls,
                    stopReason,
                }

            } catch (err) {
                if (signal?.aborted) {
                    return errorReply("aborted", "Aborted by user");
                }
                if (requestSignal.aborted) {
                    return errorReply("error", `Model request timed out after ${requestTimeoutMs / 1000}s`);
                }
                return errorReply("error", err instanceof Error ? err.message : String(err));
            }
        },
    };
}