export type ToolCall = {
    id: string;
    name: string;
    args: unknown
}

export interface UserMessage {
    role: "user";
    text: string
};

export interface AssistantMessage {
    role: "assistant";
    text: string;
    calls: ToolCall[];
    stopReason: "stop" | "tool_calls" | "length" | "error" | "aborted";
    errorMessage?: string
}

export interface ToolResultMessage {
    role: "tool";
    callId: string;
    name: string;
    isError: boolean;
    text: string
}

export type Message = UserMessage | AssistantMessage | ToolResultMessage;

export interface ToolSpec {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
}

export interface Tool {
    spec: ToolSpec;
    execute(args: unknown, signal?: AbortSignal): Promise<string>;
}

export interface ModelContext {
    systemPrompt?: string;
    messages: readonly Message[];
    tools: readonly ToolSpec[];
}


export interface Model {
    respond(context: ModelContext, signal?: AbortSignal): Promise<AssistantMessage>;
}

export type AgentEvent =
    | { type: "agent_start" }
    | { type: "turn_start" }
    | { type: "message_end"; message: Message }
    | { type: "tool_execute_start"; callId: string; name: string; args: unknown }
    | { type: "tool_execute_end"; callId: string; name: string; isError: boolean; text: string }
    | { type: "turn_end"; message: AssistantMessage; toolResults: ToolResultMessage[] }
    | { type: "agent_end"; messages: Message[] }

export type EventSink = (event: AgentEvent) => Promise<void> | void;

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
