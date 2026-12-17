import { expect, test } from "bun:test";
import {
  BUDGET_ROOT_KIND_VALUES,
  INITIATOR_ROOT_KINDS,
  inBudgetTimeZone,
} from "./budget.ts";
import { SLACK_NOTICE_MESSAGES } from "./slack-notices.ts";

test("a budget notice keeps its UTC words byte for byte in UTC or with no zone, and names any other zone in each place UTC stood", () => {
  const ko =
    "요청한 사람의 이번 달 예산 한도에 닿아 모델을 부르지 못했어요. 다음 달 1일(UTC)에 풀려요";
  expect(inBudgetTimeZone(ko, "UTC")).toBe(ko);
  expect(inBudgetTimeZone(ko, null)).toBe(ko);
  expect(inBudgetTimeZone(ko, undefined)).toBe(ko);
  expect(inBudgetTimeZone(ko, "Asia/Seoul")).toBe(
    "요청한 사람의 이번 달 예산 한도에 닿아 모델을 부르지 못했어요. 다음 달 1일(Asia/Seoul)에 풀려요",
  );
  expect(inBudgetTimeZone("来月1日（UTC）に解除されます", "Asia/Tokyo")).toBe(
    "来月1日（Asia/Tokyo）に解除されます",
  );
  // Every notice that names UTC names it in a form the zone replaces.
  const named = Object.values(SLACK_NOTICE_MESSAGES)
    .flatMap((messages) => Object.values(messages))
    .filter((text) => text.includes("UTC"));
  expect(named.length).toBe(15);
  for (const text of named) {
    expect(inBudgetTimeZone(text, "America/New_York")).not.toContain("UTC");
  }
});

test("every root kind is on exactly one side of the initiator split", () => {
  const sides = [...INITIATOR_ROOT_KINDS.person, ...INITIATOR_ROOT_KINDS.agent];
  expect([...sides].sort()).toEqual([...BUDGET_ROOT_KIND_VALUES].sort());
  expect(new Set(sides).size).toBe(sides.length);
});
