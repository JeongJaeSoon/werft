import { describe, expect, test } from "bun:test";
import { mcpChoiceDays, mcpChoiceKind } from "./mcp-confirm.ts";

const GOOGLES = { google: true, field: "approval_choice" };

describe("mcpChoiceKind", () => {
  test("knows Google's own by their values", () => {
    const of = (value: string, label = value) => {
      const option = { value, label };
      return mcpChoiceKind(GOOGLES, option);
    };
    expect(of("ALLOW_ONCE")).toBe("once");
    expect(of("DENY")).toBe("refusal");
    expect(of("DENY_ONCE")).toBe("refusal");
    expect(of("ALLOW_TOOL_ALWAYS")).toBe("lasting");
    expect(of("SOMETHING_NEW", "Allow once")).toBe("lasting");
    expect(mcpChoiceDays(GOOGLES)).toBe(90);
  });

  test.each([
    { google: false, field: "approval_choice" },
    { google: false, field: "decision" },
    { google: true, field: "decision" },
  ])("takes every option for one that lasts, whatever it says: %o", (asker) => {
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
      expect(mcpChoiceKind(asker, option)).toBe("lasting");
    }
    expect(mcpChoiceDays(asker)).toBeUndefined();
  });
});
