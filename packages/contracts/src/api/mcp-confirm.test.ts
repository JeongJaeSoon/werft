import { describe, expect, test } from "bun:test";
import { mcpChoiceKind } from "./mcp-confirm.ts";

describe("mcpChoiceKind", () => {
  test("knows Google's own by their values", () => {
    const of = (value: string, label = value) => {
      const option = { value, label };
      return mcpChoiceKind("approval_choice", option);
    };
    expect(of("ALLOW_ONCE")).toBe("once");
    expect(of("DENY")).toBe("refusal");
    expect(of("DENY_ONCE")).toBe("refusal");
    expect(of("ALLOW_TOOL_ALWAYS")).toBe("lasting");
    expect(of("SOMETHING_NEW", "Allow once")).toBe("lasting");
  });

  test("takes every option of another server for one that lasts, whatever it says", () => {
    for (const [value, label] of [
      ["ok", "Allow once"],
      ["ALLOW_ONCE", "Allow"],
      ["y", "항상 허용"],
      ["y", "常に許可"],
      ["y", "Don't ask again"],
      ["y", "Allow for 90 days"],
      ["always", "Always"],
      ["DENY", "Deny"],
    ] as const) {
      const option = { value, label };
      expect(mcpChoiceKind("decision", option)).toBe("lasting");
    }
  });
});
