import { MCP_TOOL_PREFIX } from "@werft-ai/contracts";

/**
 * The JSON-RPC methods a tool call takes. Resources, prompts, completions
 * and the rest would reach the service account's data past the tool pins.
 */
export const MCP_TOOL_METHODS: readonly string[] = [
  "initialize",
  "ping",
  "tools/list",
  "tools/call",
];

/**
 * What a session may send one MCP server: the JSON-RPC methods it routes (a
 * notification always passes), and the tools a `tools/call` may name, by
 * full `mcp__<server>__<tool>` name, or every one the server serves.
 */
export type McpCallRule = {
  methods: readonly string[];
  tools: readonly string[] | "every";
};

export type McpCallVerdict =
  | "allowed"
  | "method_not_routed"
  | "tool_not_allowed";

/**
 * The one decision on an MCP exchange, for the built-in servers and the
 * workspace's remote ones alike: each server's rule says what it lets
 * through, and the egress only enforces the verdict. A `tools/call` that
 * names no tool is refused under a rule that lists them.
 */
export function decideMcpCall(input: {
  server: string;
  rpc: { method: string | null; tool: string | null };
  rule: McpCallRule;
}): McpCallVerdict {
  const { server, rpc, rule } = input;
  const { method, tool } = rpc;
  if (
    method !== null &&
    !rule.methods.includes(method) &&
    !method.startsWith("notifications/")
  ) {
    return "method_not_routed";
  }
  if (
    method === "tools/call" &&
    rule.tools !== "every" &&
    (tool === null ||
      !rule.tools.includes(`${MCP_TOOL_PREFIX}${server}__${tool}`))
  ) {
    return "tool_not_allowed";
  }
  return "allowed";
}
