import type { ToolCall, ToolCallKind } from "@werft-ai/contracts";
import type { ToolCallDescription } from "@werft-ai/runtime-core";

// The input field that names what each built-in tool works on; the first
// one present wins (NotebookEdit takes notebook_path).
const TOOLS: Readonly<
  Record<string, { kind: ToolCallKind; fields: readonly string[] }>
> = {
  Read: { kind: "read", fields: ["file_path"] },
  Edit: { kind: "edit", fields: ["file_path"] },
  MultiEdit: { kind: "edit", fields: ["file_path"] },
  Write: { kind: "edit", fields: ["file_path"] },
  NotebookEdit: { kind: "edit", fields: ["notebook_path", "file_path"] },
  Bash: { kind: "run", fields: ["command"] },
  Grep: { kind: "search", fields: ["pattern"] },
  Glob: { kind: "search", fields: ["pattern"] },
  WebFetch: { kind: "web", fields: ["url"] },
  WebSearch: { kind: "web", fields: ["query"] },
};

const OTHER: ToolCallDescription = { kind: "other", target: null };

export function describeClaudeToolCall(call: ToolCall): ToolCallDescription {
  const tool = Object.hasOwn(TOOLS, call.name) ? TOOLS[call.name] : undefined;
  const input = call.input;
  if (
    tool === undefined ||
    typeof input !== "object" ||
    input === null ||
    Array.isArray(input)
  ) {
    return OTHER;
  }
  for (const field of tool.fields) {
    const value = (input as Record<string, unknown>)[field];
    const target =
      typeof value === "string" ? value.trim().split("\n")[0]?.trim() : "";
    if (target) return { kind: tool.kind, target };
  }
  return OTHER;
}
