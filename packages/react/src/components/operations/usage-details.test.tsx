import { describe, expect, test } from "bun:test";
import type { ApiClient } from "@werft-ai/client";
import type { UsageSeriesResponse } from "@werft-ai/contracts";
import { setupDom } from "@werft-ai/ui/test-support/dom";
import type { ComponentProps } from "react";

const { render, within } = await setupDom();
// After setupDom: these load @werft-ai/ui, whose Radix decides at import time
// whether a DOM exists, for every later file in the run too.
const { WerftProvider } = await import("../../provider.tsx");
const { UsageDetails } = await import("./usage-details.tsx");

const calls = (call_count: number) => ({
  unknown_price: { call_count, token_count: call_count * 10 },
});

/** One day's cost for two names, and how many calls of each had no price. */
function day(
  date: string,
  parts: readonly [string, number][],
  session_count = 1,
): UsageSeriesResponse["buckets"][number] {
  return {
    date,
    session_count,
    cost_usd: String(parts.reduce((sum, [usd]) => sum + Number(usd), 0)),
    cost_complete: true,
    token_count: 10,
    run_seconds: 60,
    conversation_cost_usd: "0",
    conversation_cost_complete: true,
    rest_cost_usd: "0",
    ...calls(parts.reduce((sum, [, count]) => sum + count, 0)),
    top: parts.map(([cost_usd, count], at) => ({
      key: `k${at}`,
      cost_usd,
      ...calls(count),
    })),
  };
}

const series = (
  buckets: UsageSeriesResponse["buckets"],
): UsageSeriesResponse => ({
  period: {
    since: "2026-10-19T00:00:00.000Z",
    until: "2026-10-26T00:00:00.000Z",
  },
  refreshed_at: "2026-10-26T12:00:00.000Z",
  bucket: "day",
  by: "agent",
  top: ["triage-bot", "deploy-bot"].map((label, at) => ({
    key: `k${at}`,
    label,
    kind: "key" as const,
    cost_usd: "0",
  })),
  ...calls(
    buckets.reduce(
      (sum, bucket) => sum + (bucket.unknown_price?.call_count ?? 0),
      0,
    ),
  ),
  buckets,
});

const details = (
  buckets: UsageSeriesResponse["buckets"],
  props: Partial<ComponentProps<typeof UsageDetails>> = {},
) =>
  render(
    <WerftProvider
      client={{} as ApiClient}
      locale="ko"
      renderLink={({ children }) => <span>{children}</span>}
    >
      <UsageDetails
        kind="cost"
        series={series(buckets)}
        split="agent"
        restCount={0}
        {...props}
      />
    </WerftProvider>,
  );

/** Each figure at the top by its label. */
const figures = (container: HTMLElement) =>
  Object.fromEntries(
    [...container.querySelectorAll("dl > div")].map((item) => [
      item.querySelector("dt")?.textContent,
      item.querySelector("dd")?.textContent,
    ]),
  );

describe("비용의 자세히", () => {
  test("고른 날의 합과 이름마다의 몫에 단가 미상 호출을 적고, 그런 호출뿐인 이름은 금액 미상이다", () => {
    const { getByRole } = details(
      [
        day("2026-10-19", [
          ["4", 0],
          ["0", 3],
        ]),
      ],
      { pick: "2026-10-19", onPick: () => {} },
    );
    const picked = getByRole("region", { name: "10/19" });
    expect(picked.textContent).toContain("$4.00 + 단가 미상 3건");
    expect(
      within(picked)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["triage-bot$4.00100%", "deploy-bot금액 미상단가 미상 3건—"]);
  });

  test("단가를 모르는 호출이 대화에만 있으면 합계와 대화 몫만 금액 미상이고 세션당은 아는 금액이다", () => {
    const { container } = details([
      {
        ...day("2026-10-20", [["0", 0]]),
        conversation_unknown_price: { call_count: 3, token_count: 30 },
      },
    ]);
    const figures = [...container.querySelectorAll("dl > div")].map(
      (figure) => figure.textContent,
    );
    expect(figures).toEqual([
      "기간 합계금액 미상",
      "하루 평균금액 미상",
      "세션당$0.00대화 제외",
    ]);
    expect(container.textContent).toContain("세션 $0.00 · 대화 금액 미상");
    expect(container.textContent).toContain("단가 미상 3건");
  });

  test("기간의 호출이 모두 단가 미상이면 합계, 평균, 세션당이 금액 미상이고 가장 많은 날은 없다", () => {
    const { container } = details([
      day("2026-10-19", [
        ["0", 1],
        ["0", 1],
      ]),
      day("2026-10-20", []),
    ]);
    expect(figures(container)).toEqual({
      "기간 합계": "금액 미상",
      "하루 평균": "금액 미상",
      세션당: "금액 미상",
    });
  });

  test("이름이 하나뿐이어도 이름 표를 두고, 비용이 0인 세션뿐이면 0으로 적는다", () => {
    const one = details([day("2026-10-19", [["0", 0]])], {
      names: <p>이름 표</p>,
    });
    expect(one.getByText("이름 표")).toBeTruthy();
    expect(figures(one.container)["기간 합계"]).toBe("$0.00");
    one.unmount();
    expect(
      details([day("2026-10-19", [], 0)]).getByText(
        "이 기간의 기록이 없습니다.",
      ),
    ).toBeTruthy();
  });
});
