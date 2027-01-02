import { describe, expect, test } from "bun:test";
import { USER_LOCALE_VALUES } from "../access-control/auth.ts";
import { SESSION_TITLE_MAX_GRAPHEMES } from "../api/session.ts";
import { type BudgetMissed, budgetMissedSaid } from "./slack-budget-missed.ts";

const WORKS = ["reminder", "own_reminder", "once", "routine"] as const;
const WHYS = ["spent", "short", "untold"] as const;

const said = (locale: "ko" | "en" | "ja", missed: Partial<BudgetMissed>) =>
  budgetMissedSaid(locale, {
    work: "reminder",
    name: "주간 보고",
    why: "spent",
    ...missed,
  });

describe("work the agent's budget kept from being done", () => {
  test.each([
    [
      "ko",
      "이번 달 에이전트 예산을 다 써서",
      "이번 달 에이전트 예산이 모자라서",
    ],
    [
      "en",
      "This agent has used all of this month's budget",
      "This agent doesn't have enough budget left this month",
    ],
    [
      "ja",
      "このエージェントは今月の予算を使い切ったため",
      "このエージェントは今月の予算が足りないため",
    ],
  ] as const)(
    "%s: says which work and why; outside the workspace, nothing of a budget",
    (locale, spent, short) => {
      for (const work of WORKS) {
        for (const [why, budget] of [
          ["spent", spent],
          ["short", short],
        ] as const) {
          const { text } = said(locale, { work, why });
          expect(text).toStartWith(budget);
          expect(text).toContain("주간 보고");
        }
        const outside = said(locale, { work, why: "untold" }).text;
        expect(outside).toContain("주간 보고");
        expect(outside).not.toMatch(/예산|budget|予算/);
      }
    },
  );

  test("with no name to tell, every line still reads whole", () => {
    for (const locale of USER_LOCALE_VALUES)
      for (const work of WORKS)
        for (const why of WHYS)
          expect(said(locale, { work, why, name: null }).text).not.toMatch(
            /[{}‘’「」"]|\s{2}|^\s/,
          );
  });

  test("a name goes in on one line, cut where a title is, and is no placeholder", () => {
    expect(said("ko", { name: " 배포를\n\n확인  하기 " }).text).toContain(
      "‘배포를 확인 하기’",
    );
    const long = "가".repeat(SESSION_TITLE_MAX_GRAPHEMES + 1);
    expect(said("ko", { name: long }).text).toContain(
      `‘${"가".repeat(SESSION_TITLE_MAX_GRAPHEMES - 1)}…’`,
    );
    expect(said("ko", { name: "{name} $& {budget}" }).text).toContain(
      "‘{name} $& {budget}’",
    );
  });
});
