import { existsSync, readFileSync } from "node:fs";

/**
 * 工具审批模式：
 * - `dangerous-only`（默认）：工作区内 read / edit / write 直接放行，仅高危 bash 需确认。
 * - `ask`：confirmTools 中的工具有一次确认；支持 `a` 在会话内记住。
 * - `auto`：全部放行，不做确认。
 */
export type ApprovalMode = "dangerous-only" | "ask" | "auto";

export const APPROVAL_MODES: readonly ApprovalMode[] = ["dangerous-only", "ask", "auto"];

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

type PartialConfig = {
	loop?: { maxTurns?: number };
	model?: { requestTimeoutMs?: number };
	tools?: {
		approvalMode?: string;
		confirmTools?: string[];
		bash?: { maxOutputChars?: number; defaultTimeoutMs?: number; maxTimeoutMs?: number };
		read?: { maxLines?: number; maxOutputChars?: number };
	};
};

/** 只接受三个合法取值，其余（拼错、大小写不符、类型错误）一律回退。 */
function parseApprovalMode(raw: unknown, fallback: ApprovalMode): ApprovalMode {
	return raw === "dangerous-only" || raw === "ask" || raw === "auto" ? raw : fallback;
}

function readConfigFile(configPath: string): PartialConfig {
	if (!existsSync(configPath)) return {};
	try {
		return JSON.parse(readFileSync(configPath, "utf8")) as PartialConfig;
	} catch (err) {
		throw new Error(`Failed to load config file ${configPath}: ${err instanceof Error ? err.message : String(err)}`);
	}
}

/**
 * 配置加载优先级：代码默认值 < pico.config.json < 环境变量。
 * API Key 不在此处读取，始终只从环境变量获取。
 */
export function loadConfig(configPath = "pico.config.json"): PicoConfig {
	const file = readConfigFile(configPath);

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

	// 优先级：环境变量 > pico.config.json > 默认值。
	const fileMode = parseApprovalMode(file.tools?.approvalMode, "dangerous-only");

	return {
		loop: { maxTurns: numEnv("PICO_MAX_TURNS", file.loop?.maxTurns ?? 30) },
		model: { requestTimeoutMs: numEnv("PICO_REQUEST_TIMEOUT_MS", file.model?.requestTimeoutMs ?? 60_000) },
		tools: {
			approvalMode: parseApprovalMode(process.env.PICO_APPROVAL_MODE, fileMode),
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
