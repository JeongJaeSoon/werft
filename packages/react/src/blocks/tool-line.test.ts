import { describe, expect, test } from "bun:test";
import { toolLabel, toolTarget } from "./tool-line.ts";

describe("a tool call's line", () => {
  test.each([
    ["mcp__helpdesk__get_ticket", "helpdesk · get_ticket"],
    ["mcp__deep_wiki__read_wiki_structure", "deep_wiki · read_wiki_structure"],
    ["mcp__werft___send", "werft_ · send"],
    ["Read", "Read"],
    ["mcp__lonely", "mcp__lonely"],
  ])("%s reads as %s", (name, label) => {
    expect(toolLabel(name)).toBe(label);
  });

  test.each([
    [{ file_path: "a.ts", command: "x" }, "a.ts"],
    [{ pattern: "**/*.md" }, "**/*.md"],
    [{ pattern: "retry", path: "payments/" }, "retry payments/"],
    [{ command: "bun   test\n x" }, "bun test x"],
    [{ url: "https://example.com" }, "https://example.com"],
    [{ file_path: "", path: "src" }, "src"],
    [{ file_path: 3 }, undefined],
    [{}, undefined],
    ["text", undefined],
    [null, undefined],
  ])("%o targets %p", (input, target) => {
    expect(toolTarget(input)).toBe(target);
  });
});
