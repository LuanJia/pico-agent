import type { PicoConfig, ApprovalMode } from "./config.ts";
import type { ToolCall } from "./types.ts";

/**
 * 工具审批策略。与 TUI 的交互式提问解耦：
 * 这里只回答「这次调用要不要问用户」，由调用方决定问完之后怎么办。
 */
export type CallDecision = "allow" | "ask" | "deny";

/**
 * `dangerous-only` 模式下需要人工确认的高危 bash 命令特征。
 * 仅在命中这些模式时弹窗，其余 bash 命令直接放行。
 */
export const DANGEROUS_BASH_PATTERNS: readonly RegExp[] = [
	/\brm\s+(-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r|--recursive)/i,
	/\bsudo\b/i,
	/\b(chmod|chown)\b.*777/i,
	/\bgit\s+push\b.*(--force|-f)\b/i,
	/\b(curl|wget)\b.*\|\s*(sh|bash)\b/i,
];

/** 判断某次 bash 调用是否命中高危特征。 */
export function isDangerousBash(args: unknown): boolean {
	if (typeof args !== "object" || args === null) return false;
	const command = (args as { command?: unknown }).command;
	if (typeof command !== "string") return false;
	return DANGEROUS_BASH_PATTERNS.some((pattern) => pattern.test(command));
}

/**
 * 按审批模式给调用分类：
 * - `allow`：无需确认直接放行
 * - `ask`：需要交互确认
 * - `deny`：无法安全自动放行（供无交互环境 fail-closed 使用）
 *
 * `remembered` 为会话内已用 `a` 授权过的工具集合，仅在 `ask` 模式下生效。
 * `knownTools` 若提供，则只有**已注册**的工具才可能被自动放行；
 * 未提供的工具名（拼错/幻觉出来的工具）一律要求确认，避免误放行。
 */
export function classifyCall(
	call: ToolCall,
	config: PicoConfig,
	mode: ApprovalMode,
	remembered: ReadonlySet<string> = new Set(),
	knownTools?: ReadonlyMap<string, unknown> | ReadonlySet<string>,
): CallDecision {
	if (mode === "auto") return "allow";

	if (mode === "ask") {
		if (!config.tools.confirmTools.includes(call.name)) return "allow";
		return remembered.has(call.name) ? "allow" : "ask";
	}

	// dangerous-only：
	// - bash 始终按高危特征判断（普通命令放行、命中高危才问）；
	// - 其余已注册工具一律放行；
	// - 未知工具（未注册）保守起见要求确认。
	if (call.name === "bash") return isDangerousBash(call.args) ? "ask" : "allow";
	if (knownTools && !knownTools.has(call.name)) return "ask";
	return "allow";
}

