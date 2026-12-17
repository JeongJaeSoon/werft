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

test("with the day it lifts on, a budget notice names that day in place of the 1st of next month, in UTC too", () => {
  expect(
    inBudgetTimeZone(
      SLACK_NOTICE_MESSAGES.ko.budgetAccountUser,
      "UTC",
      "2027-02-01",
    ),
  ).toBe(
    "요청한 사람의 이번 달 예산 한도에 닿아 모델을 부르지 못했어요. 2027-02-01(UTC)에 풀려요",
  );
  expect(
    inBudgetTimeZone(
      SLACK_NOTICE_MESSAGES.en.budgetAccountTeam,
      "Pacific/Pago_Pago",
      "2027-02-01",
    ),
  ).toBe(
    "The agent team's monthly budget limit was reached, so the model could not be called. It lifts on 2027-02-01 (Pacific/Pago_Pago), or sooner when a workspace admin raises the limit",
  );
  expect(
    inBudgetTimeZone(
      SLACK_NOTICE_MESSAGES.ja.budgetAccountUser,
      "Asia/Tokyo",
      "2027-02-01",
    ),
  ).toBe(
    "依頼した人の今月の予算上限に達したため、モデルを呼び出せませんでした。2027-02-01（Asia/Tokyo）に解除されます",
  );
  // Every notice that names UTC names "the 1st of next month" beside it.
  for (const text of Object.values(SLACK_NOTICE_MESSAGES)
    .flatMap((messages) => Object.values(messages))
    .filter((text) => text.includes("UTC"))) {
    const dated = inBudgetTimeZone(text, "UTC", "2027-02-01");
    expect(dated).toContain("2027-02-01");
    for (const first of ["1st of next month", "다음 달 1일", "来月1日"]) {
      expect(dated).not.toContain(first);
    }
  }
});

test("every root kind is on exactly one side of the initiator split", () => {
  const sides = [...INITIATOR_ROOT_KINDS.person, ...INITIATOR_ROOT_KINDS.agent];
  expect([...sides].sort()).toEqual([...BUDGET_ROOT_KIND_VALUES].sort());
  expect(new Set(sides).size).toBe(sides.length);
});
