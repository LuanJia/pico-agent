import type { Tool } from "./types";
import type { PicoConfig } from "./config";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const addTool: Tool = {
    spec: {
        name: "add",
        description: "Add two finite numbers.",
        parameters: {
            type: "object",
            properties: { a: { type: "number" }, b: { type: "number" } },
            required: ["a", "b"],
            additionalProperties: false,
        }
    },
    async execute(args) {
        if (
            typeof args != "object" ||
            args === null ||
            Array.isArray(args) ||
            !("a" in args) ||
            !("b" in args) ||
            typeof args.a !== "number" ||
            typeof args.b !== "number" ||
            !Number.isFinite(args.a) ||
            !Number.isFinite(args.b)
        ) {
            throw new Error("Expected {a: number, b: number } with finite numbers");
        }
        return String(args.a + args.b);
    },
};

function runBash(
    command: string,
    timeoutMs: number,
    maxOutputChars: number,
    signal?: AbortSignal,
): Promise<string> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(new Error("Command aborted"));
            return;
        }

        // detached: 让 bash 成为独立进程组的组长，便于超时/中止时整组回收
        // （否则 `cmd &` 之类留在后台的孙进程会继续持有 stdout 管道）。
        const child = spawn("bash", ["-c", command], {
            cwd: process.cwd(),
            stdio: ["ignore", "pipe", "pipe"],
            detached: true,
        });

        let output = "";
        let truncated = false;
        const append = (chunk: Buffer) => {
            output += chunk.toString("utf8");
            if (output.length > maxOutputChars) {
                output = output.slice(-maxOutputChars);
                truncated = true;
            }
        };

        child.stdout.on("data", append);
        child.stderr.on("data", append);

        let timeOut = false;
        let settled = false;

        /** 向整个进程组发信号，确保后台孙进程不再持有管道。 */
        const killGroup = (sig: NodeJS.Signals) => {
            if (child.pid === undefined) return;
            try {
                process.kill(-child.pid, sig);
            } catch {
                try { child.kill(sig); } catch { /* 进程已退出 */ }
            }
        };

        const timer = setTimeout(() => {
            timeOut = true;
            killGroup("SIGKILL");
        }, timeoutMs);

        const onAbort = () => killGroup("SIGKILL");
        signal?.addEventListener("abort", onAbort, { once: true });

        const cleanup = () => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
        }

        const finish = (code: number | null) => {
            if (settled) return;
            settled = true;
            cleanup();
            // 释放管道，避免残留 fd 让本进程继续等 close 事件。
            child.stdout.destroy();
            child.stderr.destroy();
            const prefix = truncated ? `[output truncated to last ${maxOutputChars} chars]\n` : "";
            const text = `${prefix}${output.trimEnd() || "(no output)"}`;

            if (signal?.aborted) {
                reject(new Error(`${text}\n\nCommand aborted`));
            } else if (timeOut) {
                reject(new Error(`${text}\n\nCommand timed out after ${timeoutMs / 1000}s`));
            } else if (code != 0) {
                reject(new Error(`${text}\n\nExited with code ${code}`));
            } else {
                resolve(text);
            }
        };

        child.on("error", (err) => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(err);
        });

        // 首选 close（能保证输出已全部送达）；但 close 要等所有 fd 关闭，
        // 后台孙进程可能长期持有管道 -> 永久挂起。
        // 因此 exit 后再等一个很短的排空窗口，超时则主动关闭管道收尾。
        let exitCode: number | null = null;
        let graceTimer: NodeJS.Timeout | undefined;

        child.on("exit", (code) => {
            exitCode = code;
            graceTimer = setTimeout(() => finish(exitCode), 200);
        });

        child.on("close", (code) => {
            if (graceTimer) clearTimeout(graceTimer);
            finish(code ?? exitCode);
        });

    });
}

function createBashTool(config: PicoConfig): Tool {
    const { maxOutputChars, defaultTimeoutMs, maxTimeoutMs } = config.tools.bash;

    return {
        spec: {
            name: "bash",
            description: `Execute a bash command in the current working directory. Output is capped at ${maxOutputChars} chars.`,
            parameters: {
                type: "object",
                properties: {
                    command: { type: "string", description: "Shell command to execute" },
                    timeout: { type: "number", description: `Optional timeout in seconds (default ${defaultTimeoutMs / 1000})` },
                },
                required: ["command"],
                additionalProperties: false,
            }
        },
        async execute(args, signal) {
            if (typeof args != "object" || args === null || Array.isArray(args)) {
                throw new Error("Expected object arguments.");
            }
            const { command, timeout } = args as { command?: unknown; timeout?: unknown };
            if (typeof command !== "string" || command.trim() === "") {
                throw new Error("command must be a non-empty string");
            }
            if (timeout !== undefined && (typeof timeout !== "number" || !Number.isFinite(timeout) || timeout <= 0)) {
                throw new Error("timeout must be a positive finite number");
            }
            const timeoutMs = timeout ? Math.min(timeout * 1000, maxTimeoutMs) : defaultTimeoutMs;
            return runBash(command, timeoutMs, maxOutputChars, signal);
        }
    };
}

function requireObjectArgs(args: unknown): Record<string, unknown> {
    if (typeof args !== "object" || args === null || Array.isArray(args)) {
        throw new Error("Expected object arguments.");
    }
    return args as Record<string, unknown>;
}

function requireString(args: Record<string, unknown>, key: string): string {
    const value = args[key];
    if (typeof value !== "string") throw new Error(`${key} must be a string`);
    return value;
}

/**
 * 将用户提供的路径解析为绝对路径，并确保位于当前工作目录内，
 * 防止意外读写工作区外的系统文件。
 */
function resolveSafePath(inputPath: string): string {
    if (inputPath.trim() === "") throw new Error("path must be a non-empty string");
    const cwd = process.cwd();
    const abs = resolve(cwd, inputPath);
    assertInside(cwd, abs, inputPath);

    // 词法检查通过后还要检查真实路径：符号链接可能指向工作区之外。
    const realCwd = realpathSync(cwd);
    if (existsSync(abs)) {
        const real = realpathSync(abs);
        assertInside(realCwd, real, inputPath);
        return real;
    }

    // 目标尚不存在（如 write）：校验最近的已存在祖先目录的真实路径，
    // 再把剩余的相对片段拼回真实目录，避免经由 symlink 目录逃逸。
    let ancestor = dirname(abs);
    while (!existsSync(ancestor) && dirname(ancestor) !== ancestor) ancestor = dirname(ancestor);
    const realAncestor = realpathSync(ancestor);
    assertInside(realCwd, join(realAncestor, relative(ancestor, abs)), inputPath);
    return abs;
}

/** 断言 target 位于 cwd 之内（词法层面，字符串已归一化）。 */
function assertInside(cwd: string, target: string, raw: string): void {
    const rel = relative(cwd, target);
    if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
        throw new Error(`Path escapes the working directory: ${raw}`);
    }
}

function createReadTool(config: PicoConfig): Tool {
    const { maxLines, maxOutputChars } = config.tools.read;

    return {
        spec: {
            name: "read",
            description: `Read a text file by line. Returns lines formatted as "lineNo: content", up to ${maxLines} lines and ${maxOutputChars} chars per call.`,
            parameters: {
                type: "object",
                properties: {
                    path: { type: "string", description: "File path relative to the working directory" },
                    offset: { type: "number", description: "1-based line number to start reading from (default 1)" },
                    limit: { type: "number", description: `Maximum number of lines to read (default and max ${maxLines})` },
                },
                required: ["path"],
                additionalProperties: false,
            }
        },
        async execute(args) {
            const obj = requireObjectArgs(args);
            const path = requireString(obj, "path");
            const { offset, limit } = obj;

            if (offset !== undefined && (typeof offset !== "number" || !Number.isInteger(offset) || offset < 1)) {
                throw new Error("offset must be a positive integer");
            }
            if (limit !== undefined && (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1)) {
                throw new Error("limit must be a positive integer");
            }

            const abs = resolveSafePath(path);
            if (!existsSync(abs)) throw new Error(`File not found: ${path}`);

            const content = readFileSync(abs, "utf8");
            const lines = content.split("\n");
            // 末尾换行会产生一个空行，读取时忽略以免显示多余行号。
            if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();

            const startLine = (offset as number | undefined) ?? 1;
            // 空文件允许 offset=1（返回空提示），其余越界一律报错。
            if (startLine > Math.max(lines.length, 1)) {
                throw new Error(`offset ${startLine} is beyond end of file (${lines.length} lines)`);
            }
            const requested = Math.min((limit as number | undefined) ?? maxLines, maxLines);
            const endLine = Math.min(startLine - 1 + requested, lines.length);

            const out: string[] = [];
            let chars = 0;
            let lastLine = startLine - 1;
            for (let i = startLine - 1; i < endLine; i++) {
                const prefix = `${i + 1}: `;
                const line = lines[i]!;
                const entry = `${prefix}${line}`;
                if (chars + entry.length + 1 > maxOutputChars) {
                    // 单行本身就超过预算：至少截断后返回这一行，而不是误报「空文件」。
                    if (out.length === 0) {
                        const room = maxOutputChars - prefix.length;
                        if (room > 0) {
                            out.push(`${prefix}${line.slice(0, room)}... [line truncated]`);
                            lastLine = i + 1;
                        }
                    }
                    break;
                }
                out.push(entry);
                chars += entry.length + 1;
                lastLine = i + 1;
            }

            if (out.length === 0) return "(empty file or no content within limits)";

            const truncated = lastLine < lines.length;
            if (truncated) {
                out.push(`... [truncated; continue with offset: ${lastLine + 1}]`);
            }
            return out.join("\n");
        }
    };
}

function createEditTool(): Tool {
    return {
        spec: {
            name: "edit",
            description: "Replace exactly one occurrence of oldText with newText in a file. Fails if oldText is missing or appears more than once.",
            parameters: {
                type: "object",
                properties: {
                    path: { type: "string", description: "File path relative to the working directory" },
                    oldText: { type: "string", description: "Exact text to replace (must be unique in the file)" },
                    newText: { type: "string", description: "Replacement text" },
                },
                required: ["path", "oldText", "newText"],
                additionalProperties: false,
            }
        },
        async execute(args) {
            const obj = requireObjectArgs(args);
            const path = requireString(obj, "path");
            const oldText = requireString(obj, "oldText");
            const newText = requireString(obj, "newText");
            if (oldText === "") throw new Error("oldText must be a non-empty string");

            const abs = resolveSafePath(path);
            if (!existsSync(abs)) throw new Error(`File not found: ${path}`);

            const content = readFileSync(abs, "utf8");
            const count = content.split(oldText).length - 1;
            if (count === 0) {
                throw new Error(`oldText not found in ${path}`);
            }
            if (count > 1) {
                throw new Error(`oldText appears ${count} times in ${path}; provide a longer, unique context`);
            }

            // 用函数形式替换：字符串形式的 replace 会把 newText 中的特殊替换
            // 模式（美元符号加 & / 美元符号加美元符号等）解析掉，导致写入内容被破坏。
            writeFileSync(abs, content.replace(oldText, () => newText), "utf8");
            return `Updated ${path}`;
        }
    };
}

function createWriteTool(): Tool {
    return {
        spec: {
            name: "write",
            description: "Write full content to a file, creating parent directories as needed.",
            parameters: {
                type: "object",
                properties: {
                    path: { type: "string", description: "File path relative to the working directory" },
                    content: { type: "string", description: "Full file content" },
                },
                required: ["path", "content"],
                additionalProperties: false,
            }
        },
        async execute(args) {
            const obj = requireObjectArgs(args);
            const path = requireString(obj, "path");
            const content = requireString(obj, "content");

            const abs = resolveSafePath(path);
            mkdirSync(dirname(abs), { recursive: true });
            writeFileSync(abs, content, "utf8");
            return `Wrote ${path} (${content.length} chars)`;
        }
    };
}

export function createTools(config: PicoConfig): Map<string, Tool> {
    return new Map<string, Tool>([
        ["add", addTool],
        ["bash", createBashTool(config)],
        ["read", createReadTool(config)],
        ["edit", createEditTool()],
        ["write", createWriteTool()],
    ]);
}
