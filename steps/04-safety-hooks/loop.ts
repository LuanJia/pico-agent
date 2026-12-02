import type {
    AssistantMessage,
    BeforeToolCall,
    EventSink,
    Message,
    Model,
    Tool,
    ToolCall,
    ToolResultMessage,
} from "./types";

export interface RunOptions {
    systemPrompt?: string;
    history: readonly Message[];
    input: string;
    model: Model;
    tools: ReadonlyMap<string, Tool>;
    emit?: EventSink;
    signal?: AbortSignal;
    maxTurns?: number;
    /** 工具执行前的前置拦截钩子，返回 { block: true } 可阻止工具执行。 */
    beforeToolCall?: BeforeToolCall;
}


export async function runAgentLoop({ systemPrompt, history, input, model, tools, emit = () => { }, signal, maxTurns: maxTurnsOption, beforeToolCall }: RunOptions): Promise<Message[]> {
    const maxTurns = maxTurnsOption ?? 30;
    const messages: Message[] = [...history, { role: "user", text: input }];
    const newMessages: Message[] = [{ role: "user", text: input }];
    const toolSpecs = [...tools.values()].map(tool => tool.spec);

    await emit({ type: "agent_start" });
    await emit({ type: "message_end", message: newMessages[0]! });

    for (let turn = 0; turn < maxTurns; turn++) {
        if (signal?.aborted) break;
        await emit({ type: "turn_start" });

        const assistant = await model.respond({ systemPrompt, messages, tools: toolSpecs }, signal);
        messages.push(assistant);
        newMessages.push(assistant);
        await emit({ type: "message_end", message: assistant });

        // Error
        if (assistant.stopReason === "error" || assistant.stopReason === "aborted") {
            await emit({ type: "turn_end", message: assistant, toolResults: [] });
            break;
        }

        // NO tool call, only message, end
        if (assistant.calls.length === 0) {
            await emit({ type: "turn_end", message: assistant, toolResults: [] });
            break;
        }

        // Reach max turns.
        if (turn + 1 === maxTurns) {
            await emit({ type: "turn_end", message: assistant, toolResults: [] });
            break;
        }

        const toolResults: ToolResultMessage[] = [];
        for (const call of assistant.calls) {
            const result = assistant.stopReason === "length" ? truncatedToolResult(call) :
                await executeTool(call, assistant, tools, signal, emit, beforeToolCall);
            toolResults.push(result);
            messages.push(result);
            newMessages.push(result);
            await emit({ type: "message_end", message: result });
        }

        await emit({ type: "turn_end", message: assistant, toolResults });
    }
    await emit({ type: "agent_end", messages: newMessages });
    return newMessages;
}

function truncatedToolResult(call: ToolCall): ToolResultMessage {
    return {
        role: "tool",
        callId: call.id,
        name: call.name,
        isError: true,
        text: `Tool call ${call.name} skipped: assistant output hit token limit.`,
    };
}


async function executeTool(
    call: ToolCall,
    assistant: AssistantMessage,
    tools: ReadonlyMap<string, Tool>,
    signal: AbortSignal | undefined,
    emit: EventSink,
    beforeToolCall: BeforeToolCall | undefined,
): Promise<ToolResultMessage> {
    await emit({ type: "tool_execute_start", callId: call.id, name: call.name, args: call.args });
    let isError = false;
    let text: string;
    if (signal?.aborted) {
        isError = true;
        text = "Operation aborted";
    }
    else {
        const tool = tools.get(call.name);
        if (!tool) {
            isError = true;
            text = `Unknown tool: ${call.name}`;
        } else {
            try {
                // 前置拦截：在真正执行工具前询问/校验，返回 block 时跳过执行。
                const decision = await beforeToolCall?.({ call, assistant }, signal);
                if (decision?.block) {
                    isError = true;
                    text = decision.reason || "Tool execution blocked by user";
                } else {
                    text = await tool.execute(call.args, signal);
                }
            } catch (err) {
                isError = true;
                text = err instanceof Error ? err.message : String(err);
            }
        }
    }

    await emit({ type: "tool_execute_end", callId: call.id, name: call.name, isError, text });
    return { role: "tool", callId: call.id, name: call.name, isError, text }
}
