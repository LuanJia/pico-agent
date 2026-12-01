import type { Tool } from "./types";
import { spawn } from "node:child_process";

const MAX_OUTPUT_CHARS = 8_000;
const DEFAULT_TIMEOUT_MS = 15_000;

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

function runBash(command: string, timeoutMs: number, signal?: AbortSignal): Promise<string> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(new Error("Command aborted"));
            return;
        }

        const child = spawn("bash", ["-c", command], {
            cwd: process.cwd(),
            stdio: ["ignore", "pipe", "pipe"],
        });

        let output = "";
        let truncated = false;
        const append = (chunk: Buffer) => {
            output += chunk.toString("utf8");
            if (output.length > MAX_OUTPUT_CHARS) {
                output = output.slice(-MAX_OUTPUT_CHARS);
                truncated = true;
            }
        };

        child.stdout.on("data", append);
        child.stderr.on("data", append);

        let timeOut = false;
        const timer = setTimeout(() => {
            timeOut = true;
            child.kill("SIGKILL");
        }, timeoutMs);

        const onAbort = () => child.kill("SIGKILL");
        signal?.addEventListener("abort", onAbort, { once: true });

        const cleanup = () => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
        }

        child.on("error", (err) => {
            cleanup();
            reject(err);
        });

        child.on("close", (code) => {
            cleanup();
            const prefix = truncated ? "[output truncated to last 8000 chars]\n" : "";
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
        });

    });
}

export const bashTool: Tool = {
    spec: {
        name: "bash",
        description: "Execute a bash command in the current working directory. Output is capped at 8000 chars.",
        parameters: {
            type: "object",
            properties: {
                command: { type: "string", description: "Shell command to execute" },
                timeout: { type: "number", description: "Optional timeout in seconds (default 15)" },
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
        const timeoutMs = timeout ? Math.min(timeout * 1000, 60_000) : DEFAULT_TIMEOUT_MS;
        return runBash(command, timeoutMs, signal);
    }
}

export const tools = new Map<string, Tool>([
    ["add", addTool],
    ["bash", bashTool]
]);