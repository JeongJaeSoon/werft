import { describe, expect, test } from "bun:test";
import {
  builtinMcpToolOf,
  isMcpServerWildcard,
  isMcpToolName,
  mcpServerWildcard,
  mcpToolNameSchema,
  mcpToolOfServer,
  mcpToolParts,
} from "./tool-names.ts";

describe("the mcp__ name rule", () => {
  test("one shape: the prefix, a server id, a tool without spaces or control characters, 128 characters", () => {
    for (const name of [
      "mcp__docs__read",
      "mcp__docs__read:all",
      "mcp__docs__a__b",
      "mcp__docs__Bash(rm:*)",
      `mcp__docs__${"x".repeat(128 - 11)}`,
    ]) {
      expect(isMcpToolName(name)).toBe(true);
      expect(mcpToolNameSchema.safeParse(name).success).toBe(true);
    }
    for (const name of [
      "docs__read",
      "mcp__docs",
      "mcp__docs__",
      "mcp____read",
      "mcp__Docs__read",
      "mcp__docs__read all",
      "mcp__docs__a\tb",
      "mcp__docs__a\u0000b",
      `mcp__docs__${"x".repeat(128 - 10)}`,
    ]) {
      expect(isMcpToolName(name)).toBe(false);
      expect(mcpToolNameSchema.safeParse(name).success).toBe(false);
    }
  });

  test("a surrogate alone is no tool name; a whole emoji is", () => {
    const grin = "😀";
    for (const [name, ok] of [
      [`mcp__docs__n${grin.charAt(0)}m`, false],
      [`mcp__docs__n${grin.charAt(1)}m`, false],
      [`mcp__docs__n${grin.charAt(1)}${grin.charAt(0)}m`, false],
      [`mcp__docs__n${grin}m`, true],
    ] as const) {
      expect(isMcpToolName(name)).toBe(ok);
      expect(mcpToolNameSchema.safeParse(name).success).toBe(ok);
    }
  });

  test("a name ending in __* is a whole-server deny rule, never a tool", () => {
    expect(isMcpToolName("mcp__docs__*")).toBe(false);
    expect(isMcpToolName("mcp__docs__a__*")).toBe(false);
    expect(mcpToolOfServer("mcp__docs__*", "docs")).toBe(false);
    expect(isMcpToolName("mcp__docs__a*")).toBe(true);
    expect(mcpServerWildcard("docs")).toBe("mcp__docs__*");
    expect(isMcpServerWildcard("mcp__docs__*")).toBe(true);
    expect(isMcpServerWildcard("mcp__docs_a__*")).toBe(true);
    for (const rule of [
      "mcp__*",
      "mcp____*",
      "mcp__Docs__*",
      "mcp__docs__a__*",
      "mcp__docs__*x",
      "mcp__docs_*",
      "docs__*",
    ]) {
      expect(isMcpServerWildcard(rule)).toBe(false);
    }
  });

  test("an id ending in _ makes a name read two ways, so the server is asked about, not split out", () => {
    expect(mcpToolOfServer("mcp__docs___read", "docs")).toBe(true);
    expect(mcpToolOfServer("mcp__docs___read", "docs_")).toBe(true);
    expect(mcpToolOfServer("mcp__docs__read", "docs_")).toBe(false);
    expect(mcpToolOfServer("mcp__docs__", "docs")).toBe(false);
  });

  test("a built-in server's tool is told by the server's whole name", () => {
    for (const server of ["github", "werft"] as const) {
      expect(builtinMcpToolOf(server, `mcp__${server}__search`)).toBe("search");
      for (const other of [`${server}_`, `${server}_x`, "docs"]) {
        expect(builtinMcpToolOf(server, `mcp__${other}__search`)).toBeNull();
      }
    }
  });

  test.each([
    ["mcp__werft__post_to_thread", { server: "werft", tool: "post_to_thread" }],
    ["mcp__werft___send", { server: "werft_", tool: "send" }],
    ["mcp__github____send", { server: "github_", tool: "_send" }],
    ["mcp__github_x__send", { server: "github_x", tool: "send" }],
    ["mcp__docs___read", { server: "docs", tool: "_read" }],
    ["mcp__docs__", null],
    ["mcp____read", null],
    ["mcp__docs", null],
    ["Read", null],
  ])("%s is shown by its server and tool", (name, parts) => {
    expect(mcpToolParts(name)).toEqual(parts);
  });

  test("a name past an id ending in _ must leave a tool of its own", () => {
    expect(mcpToolOfServer("mcp__docs___", "docs_")).toBe(false);
    expect(mcpToolOfServer("mcp__docs___", "docs")).toBe(true);
  });
});
