import { describe, expect, test } from "bun:test";
import {
  AUTO_MODE_ALLOW_RULE_LIMITS,
  autoModeAllowRuleRefusal,
  autoModeAllowRuleRequestSchema,
} from "./auto-mode-allow-rules.ts";

const { rule, total, count } = AUTO_MODE_ALLOW_RULE_LIMITS;
const taken = (text: string) =>
  autoModeAllowRuleRequestSchema.safeParse({ text }).success;

describe("an allow rule's text", () => {
  test("is taken as written, with its line breaks, tabs and surrounding space", () => {
    const text =
      "  Deploys to staging (stg-) are allowed.\r\n\tNot production. ";
    expect(autoModeAllowRuleRequestSchema.parse({ text })).toEqual({ text });
    expect(taken("스테이징 배포는 허용합니다. 🚢")).toBe(true);
  });

  test("is no blank, no name of the engine's own rules, and nothing unwritable", () => {
    expect(
      [
        "",
        " \n\t ",
        "$defaults",
        " $defaults\n",
        "a\u0000b",
        "a\u001bb",
        "a\ud83d",
      ].filter(taken),
    ).toEqual([]);
    expect(taken("$defaults are not enough here")).toBe(true);
  });
});

describe("the limits of one place", () => {
  test("one rule holds its limit and not one character more", () => {
    expect(autoModeAllowRuleRefusal([], "x".repeat(rule))).toBeNull();
    expect(autoModeAllowRuleRefusal([], "x".repeat(rule + 3))).toEqual({
      reason_code: "allow_rule_too_long",
      max: rule,
      over: 3,
    });
  });

  test("the rules together hold theirs, and a refusal says how much is over", () => {
    const others = ["x".repeat(total - 100)];
    expect(autoModeAllowRuleRefusal(others, "y".repeat(100))).toBeNull();
    expect(autoModeAllowRuleRefusal(others, "y".repeat(107))).toEqual({
      reason_code: "allow_rules_too_long",
      max: total,
      over: 7,
    });
  });

  test("the last rule there is room for is taken, and the next one refused", () => {
    const others = Array.from({ length: count }, () => "x");
    expect(autoModeAllowRuleRefusal(others.slice(1), "y")).toBeNull();
    expect(autoModeAllowRuleRefusal(others, "y")).toEqual({
      reason_code: "too_many_allow_rules",
      max: count,
      over: 1,
    });
  });
});
