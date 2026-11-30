import { Tool } from "./types";

export const tools = new Map<string, Tool>([
    [
        "add",
        {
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
        },
    ],
]);
