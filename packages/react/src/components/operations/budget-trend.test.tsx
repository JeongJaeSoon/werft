import { describe, expect, test } from "bun:test";
import type { ApiClient } from "@werft-ai/client";
import { setupDom, setupUser } from "@werft-ai/ui/test-support/dom";
import type { BudgetTrendAgent } from "./budget-trend.tsx";

const { render, within } = await setupDom();
// After setupDom: these load @werft-ai/ui, whose Radix decides at import time
// whether a DOM exists, for every later file in the run too.
const { WerftProvider } = await import("../../provider.tsx");
const { BudgetTrendCard, budgetTrend } = await import("./budget-trend.tsx");

const agent = (
  name: string,
  days: Readonly<Record<string, number>>,
): BudgetTrendAgent => ({
  id: name,
  name,
  spent: Object.values(days).reduce((sum, cost) => sum + cost, 0),
  days: Object.entries(days).map(([date, cost_usd]) => ({ date, cost_usd })),
});

const SIX = [
  agent("다섯째", { "2026-12-01": 2 }),
  agent("첫째", { "2026-12-01": 30, "2026-12-03": 20 }),
  agent("둘째", { "2026-12-02": 40 }),
  agent("셋째", { "2026-12-01": 30 }),
  agent("넷째", { "2026-12-01": 20, "2026-12-03": -5 }),
  agent("여섯째", { "2026-12-03": 1 }),
  agent("쓰지 않은 이", {}),
];

const show = (
  agents: readonly BudgetTrendAgent[] | undefined,
  to = "2026-12-03",
) =>
  render(
    <WerftProvider client={{} as ApiClient} locale="ko" renderLink={() => null}>
      <BudgetTrendCard
        agents={agents}
        from="2026-12-01"
        to={to}
        timeZone="Asia/Seoul"
      />
    </WerftProvider>,
  );

describe("이번 달 누적", () => {
  test("많이 쓴 넷과 나머지를 하루씩 더하고, 고쳐진 날에는 내려간다", () => {
    const { dates, named, rest } = budgetTrend(SIX, "2026-12-01", "2026-12-03");
    expect(dates).toEqual(["2026-12-01", "2026-12-02", "2026-12-03"]);
    expect(named.map((line) => [line.name, line.values])).toEqual([
      ["첫째", [30, 30, 50]],
      ["둘째", [0, 40, 40]],
      ["셋째", [30, 30, 30]],
      ["넷째", [20, 20, 15]],
    ]);
    // An agent that spent nothing is not one of the rest.
    expect(rest).toEqual({ count: 2, values: [2, 2, 3] });
  });

  test("읽는 쪽 시계가 늦어도 서버가 센 마지막 날까지 있다", () => {
    const { dates, named } = budgetTrend(
      [agent("첫째", { "2026-12-04": 7 })],
      "2026-12-01",
      "2026-12-03",
    );
    expect(dates.at(-1)).toBe("2026-12-04");
    expect(named[0]?.values.at(-1)).toBe(7);
  });

  test("줄마다 색과 점선이 다르고, 그림의 이름에 저마다의 금액이 있다", () => {
    const { getByRole, container } = show(SIX);
    expect(getByRole("img").getAttribute("aria-label")).toBe(
      "에이전트별 이번 달 누적 비용, 12/1–12/3. 첫째 $50.00. 둘째 $40.00. 셋째 $30.00. 넷째 $15.00. 나머지 2개 $3.00",
    );
    const legend = [...container.querySelectorAll("li")];
    expect(legend.map((item) => item.textContent)).toEqual([
      "첫째",
      "둘째",
      "셋째",
      "넷째",
      "나머지 2개",
    ]);
    const looks = legend.map((item) => {
      const path = item.querySelector("path");
      return [
        path?.getAttribute("class"),
        path?.getAttribute("stroke-dasharray"),
      ];
    });
    expect(new Set(looks.map(([color]) => color)).size).toBe(5);
    expect(new Set(looks.map(([, dash]) => dash)).size).toBe(5);
    expect(container.textContent).toContain("$138.00");
    expect(container.textContent).toContain("같은 시간대(Asia/Seoul)");
  });

  test("달의 첫날에는 선 대신 보이는 점을 찍는다", () => {
    const width = (to: string) => {
      const view = show([agent("첫째", { "2026-12-01": 7 })], to);
      const drawn = view
        .getByRole("img")
        .querySelector("path")
        ?.getAttribute("stroke-width");
      view.unmount();
      return drawn;
    };
    expect([width("2026-12-01"), width("2026-12-02")]).toEqual(["6", "2"]);
  });

  test("표로 바꾸면 같은 값을 날마다 읽는다", async () => {
    const { container, getByRole } = show(SIX);
    const user = await setupUser();
    await user.click(getByRole("button", { name: "표" }));
    expect(container.querySelectorAll("[aria-busy=true]")).toHaveLength(0);
    const rows = within(getByRole("table"))
      .getAllByRole("row")
      .map((line) =>
        [...line.querySelectorAll('[role="columnheader"], [role="cell"]')].map(
          (cell) => cell.textContent,
        ),
      );
    expect(rows[0]).toEqual([
      "때",
      "합계",
      "첫째",
      "둘째",
      "셋째",
      "넷째",
      "나머지 2개",
    ]);
    // The first cell also holds the names a narrow table hides as columns.
    const last = rows.find((line) => line[0]?.startsWith("12/3"));
    expect(last?.slice(1)).toEqual([
      "$138.00",
      "$50.00",
      "$40.00",
      "$30.00",
      "$15.00",
      "$3.00",
    ]);
  });

  test("넷까지는 나머지 줄이 없고, 아무도 쓰지 않은 달은 그렇다고 말한다", () => {
    const four = show(SIX.slice(1, 5));
    expect(four.container.querySelectorAll("li")).toHaveLength(4);
    four.unmount();
    const none = show([agent("쓰지 않은 이", {})]);
    expect(none.container.textContent).toContain(
      "이번 달에 쓴 비용이 없습니다.",
    );
    expect(none.queryByRole("img")).toBeNull();
  });
});
