import { describe, expect, test } from "bun:test";
import { visibleMcpTools } from "../../catalog/index.ts";
import {
  decideMcpCall,
  MCP_TOOL_METHODS,
  type McpCallRule,
} from "./call-decision.ts";

const call = (tool: string | null) => ({ method: "tools/call", tool });

describe("decideMcpCall", () => {
  const allow = ["mcp__docs__search", "mcp__docs__read", "mcp__wiki__read"];
  const visible: McpCallRule = {
    methods: MCP_TOOL_METHODS,
    tools: visibleMcpTools("docs", allow, ["mcp__docs__search"]),
  };

  test("a listed tool passes; a denied, unknown or other server's one does not", () => {
    const of = (server: string, tool: string) =>
      decideMcpCall({ server, rpc: call(tool), rule: visible });
    expect(of("docs", "read")).toBe("allowed");
    expect(of("docs", "search")).toBe("tool_not_allowed");
    expect(of("docs", "other")).toBe("tool_not_allowed");
    expect(of("wiki", "read")).toBe("tool_not_allowed");
  });

  test("an empty list, or a call naming no tool, is refused", () => {
    const none: McpCallRule = { methods: MCP_TOOL_METHODS, tools: [] };
    expect(
      decideMcpCall({ server: "docs", rpc: call("read"), rule: none }),
    ).toBe("tool_not_allowed");
    expect(
      decideMcpCall({ server: "docs", rpc: call(null), rule: visible }),
    ).toBe("tool_not_allowed");
  });

  test("only the rule's methods are routed; a notification, or no method, always passes", () => {
    const of = (method: string | null) =>
      decideMcpCall({
        server: "docs",
        rpc: { method, tool: null },
        rule: visible,
      });
    expect(of("tools/list")).toBe("allowed");
    expect(of("resources/read")).toBe("method_not_routed");
    expect(of("notifications/initialized")).toBe("allowed");
    expect(of(null)).toBe("allowed");
  });

  test("a rule over every tool passes any call its methods route", () => {
    const every: McpCallRule = {
      methods: [...MCP_TOOL_METHODS, "resources/read"],
      tools: "every",
    };
    expect(
      decideMcpCall({ server: "werft", rpc: call("anything"), rule: every }),
    ).toBe("allowed");
    expect(
      decideMcpCall({ server: "werft", rpc: call(null), rule: every }),
    ).toBe("allowed");
    expect(
      decideMcpCall({
        server: "werft",
        rpc: { method: "resources/read", tool: null },
        rule: every,
      }),
    ).toBe("allowed");
  });
});
