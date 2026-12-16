import { describe, expect, test } from "bun:test";
import type { ApiClient } from "@werft-ai/client";
import { setupDom } from "@werft-ai/ui/test-support/dom";
import type { ReactNode } from "react";

const { render, within } = await setupDom();
// After setupDom: these load @werft-ai/ui, whose Radix decides at import time
// whether a DOM exists, for every later file in the run too.
const { WerftProvider } = await import("../../provider.tsx");
const { UsageCard } = await import("./usage-card.tsx");
const { cacheHitRate, UsageTotalsCard } = await import("./usage-totals.tsx");
const { UsageTrendCard } = await import("./usage-trend.tsx");

function withPlatform(node: ReactNode, locale: "ko" | "en" | "ja" = "ko") {
  return render(
    <WerftProvider
      client={{} as ApiClient}
      locale={locale}
      renderLink={({ children }) => <span>{children}</span>}
    >
      {node}
    </WerftProvider>,
  );
}

const day = (
  date: string,
  session_count: number,
  cost_usd: string,
  conversation_cost_usd = "0",
) => ({
  date,
  session_count,
  cost_usd,
  cost_complete: true,
  token_count: session_count * 10_000,
  run_seconds: session_count * 600,
  conversation_cost_usd,
  conversation_cost_complete: true,
});

const BUCKETS = [
  day("2026-10-21", 3, "6.00", "1.50"),
  day("2026-10-22", 0, "0"),
  day("2026-10-23", 5, "10.00", "0.50"),
];

const MIX = {
  input_tokens: 200,
  cache_read_input_tokens: 600,
  cache_creation_input_tokens: 200,
};

describe("기간 합계 카드", () => {
  test("캐시 적중률은 읽기 ÷ (읽기 + 입력 + 쓰기)이고, 입력이 하나도 없으면 비율 대신 —다", () => {
    expect(cacheHitRate(MIX)).toBe(0.6);
    const { getByRole, unmount } = withPlatform(
      <UsageTotalsCard buckets={BUCKETS} mix={MIX} />,
    );
    expect(getByRole("region", { name: "기간 합계" }).textContent).toContain(
      "60.0%",
    );
    unmount();

    const none = {
      input_tokens: 0,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    };
    expect(cacheHitRate(none)).toBeNull();
    // Writes alone are input the cache did not serve: 0%, not "—".
    expect(cacheHitRate({ ...none, cache_creation_input_tokens: 5 })).toBe(0);
    const empty = withPlatform(
      <UsageTotalsCard buckets={BUCKETS} mix={none} />,
    );
    const card = empty.getByRole("region", { name: "기간 합계" });
    expect(
      within(card).getByText("캐시 적중률").parentElement?.textContent,
    ).toBe("캐시 적중률—캐시에서 읽은 입력");
    empty.unmount();
  });

  test("여섯 칸이고, 세션당 비용은 대화 비용을 뺀 세션 비용 ÷ 세션 수다", () => {
    const { getByRole } = withPlatform(
      <UsageTotalsCard buckets={BUCKETS} mix={MIX} />,
    );
    const card = getByRole("region", { name: "기간 합계" });
    const labels = [
      "비용",
      "세션",
      "실행 시간",
      "토큰",
      "세션당 비용",
      "캐시 적중률",
    ];
    for (const label of labels)
      expect(within(card).getByText(label)).toBeTruthy();
    // 8 sessions, $16.00 of sessions and $2.00 of conversations.
    expect(card.textContent).toContain("$18.00");
    expect(
      within(card).getByText("세션당 비용").parentElement?.textContent,
    ).toBe("세션당 비용$2.00세션 비용 ÷ 세션 수");
    expect(card.querySelectorAll('[data-slot="stat-card"]').length).toBe(6);
    expect(card.querySelector("[data-views]")).toBeNull();
  });

  test("비용 칸은 숫자와 '추정'뿐이고, 단가를 몰라 빠진 호출이 있을 때만 그 한 줄을 더한다", () => {
    const cost = (unknownPrice?: {
      call_count: number;
      token_count: number;
    }) => {
      const { getByRole, unmount } = withPlatform(
        <UsageTotalsCard
          buckets={BUCKETS}
          mix={MIX}
          unknownPrice={unknownPrice}
        />,
      );
      const text = within(getByRole("region", { name: "기간 합계" }))
        .getByText("비용")
        .closest('[data-slot="stat-card"]')?.textContent;
      unmount();
      return text;
    };
    // The split is card 8's, the unreported days card 1's hatching.
    expect(cost()).toBe("비용$18.00추정");
    expect(cost({ call_count: 0, token_count: 0 })).toBe("비용$18.00추정");
    expect(cost({ call_count: 2, token_count: 3000 })).toContain(
      "추정+ 단가 미상 2건",
    );
  });

  test("breakdown을 못 읽으면 캐시 적중률만 —이고, 읽는 동안은 자리표시다", () => {
    const failed = withPlatform(
      <UsageTotalsCard buckets={BUCKETS} mix={null} />,
    );
    const card = failed.getByRole("region", { name: "기간 합계" });
    expect(
      within(card).getByText("캐시 적중률").parentElement?.textContent,
    ).toBe("캐시 적중률—캐시에서 읽은 입력");
    failed.unmount();
    const reading = withPlatform(
      <UsageTotalsCard buckets={BUCKETS} mix={undefined} />,
    );
    expect(
      within(reading.getByRole("region", { name: "기간 합계" }))
        .getByText("캐시 적중률")
        .parentElement?.querySelector("[data-shape]"),
    ).toBeTruthy();
    reading.unmount();
  });
});

describe("세션 수·실행 시간·토큰 카드", () => {
  test("셋 다 보기 단추가 없고, 표 이름이 있는 숨긴 표에 날마다 한 줄을 둔다", () => {
    for (const [kind, name, cells] of [
      ["sessions", "일자별 세션 수, 3일", ["3", "0", "5"]],
      ["runTime", "일자별 실행 시간, 3일", ["30분", "0분", "50분"]],
      ["tokens", "일자별 토큰, 3일", ["3만", "0", "5만"]],
    ] as const) {
      const { getByRole, container, unmount } = withPlatform(
        <UsageTrendCard kind={kind} buckets={BUCKETS} />,
      );
      expect(container.querySelector("[data-views]")).toBeNull();
      const table = getByRole("table", { name });
      expect(table.classList.contains("sr-only")).toBe(true);
      expect(
        [...table.querySelectorAll("tbody tr")].map((row) =>
          [...row.children].map((cell) => cell.textContent),
        ),
      ).toEqual([
        ["10/21", cells[0]],
        ["10/22", cells[1]],
        ["10/23", cells[2]],
      ]);
      unmount();
    }
  });

  test("선은 색만으로 말하지 않는다: 그림은 통째로 숨기고 이름과 값은 표 하나가 읽는다", () => {
    const { getByRole, container } = withPlatform(
      <UsageTrendCard kind="runTime" buckets={BUCKETS} />,
    );
    const line = container.querySelector('[data-trend="line"]');
    expect(line?.getAttribute("aria-hidden")).toBe("true");
    // The name is read once, from the table, not again from the picture.
    expect(container.querySelectorAll("[aria-label]").length).toBe(0);
    expect(getByRole("table", { name: "일자별 실행 시간, 3일" })).toBeTruthy();
    // Each tick sits on its grid line, top to bottom.
    expect(
      [...(line?.firstElementChild?.children ?? [])].map(
        (tick) => (tick as HTMLElement).style.top,
      ),
    ).toEqual(["0%", "25%", "50%", "75%", "100%"]);
    // The total is written above the chart.
    expect(getByRole("region", { name: "실행 시간" }).textContent).toContain(
      "1시간 20분",
    );
    expect(container.querySelector("path")?.getAttribute("d")).toBe(
      "M0.5 50.00L1.5 100.00L2.5 16.67",
    );
  });

  test("하루 자료는 굵은 점 하나와 한 줄 표, 빈 자료는 그래프·표 없이 안내 한 줄이다", () => {
    const one = withPlatform(
      <UsageTrendCard kind="tokens" buckets={[day("2026-10-23", 2, "1.00")]} />,
    );
    const path = one.container.querySelector("path");
    expect(path?.getAttribute("d")).toMatch(/^M0\.5 [\d.]+h0$/);
    expect(path?.getAttribute("stroke-width")).toBe("6");
    expect(
      one
        .getByRole("table", { name: "일자별 토큰, 1일" })
        .querySelectorAll("tbody tr").length,
    ).toBe(1);
    one.unmount();

    const none = withPlatform(<UsageTrendCard kind="sessions" buckets={[]} />);
    expect(none.getByText("이 기간의 기록이 없습니다.")).toBeTruthy();
    expect(none.queryByRole("table")).toBeNull();
    expect(none.container.querySelector('[data-trend="line"]')).toBeNull();
    none.unmount();
  });

  test("세션 수 막대는 날짜와 함께 무엇을 센 값인지 말한다", () => {
    const { getByRole } = withPlatform(
      <UsageTrendCard kind="sessions" buckets={BUCKETS} />,
    );
    expect(getByRole("button", { name: "10/23 · 세션 수 5" })).toBeTruthy();
  });

  test("세 말로 제목과 표 이름을 쓴다", () => {
    for (const [locale, name] of [
      ["en", "Run time per day, 3 days"],
      ["ja", "日別実行時間、3日"],
    ] as const) {
      const { getByRole, unmount } = withPlatform(
        <UsageTrendCard kind="runTime" buckets={BUCKETS} />,
        locale,
      );
      expect(getByRole("table", { name })).toBeTruthy();
      unmount();
    }
  });
});

describe("카드 틀", () => {
  test("보기 단추 자리는 비용·도구 호출·예산 카드만 받는다", () => {
    const { container } = withPlatform(
      <>
        <UsageCard
          card="cost"
          title="비용 추이"
          views={<button type="button">표</button>}
        >
          {null}
        </UsageCard>
        {/* @ts-expect-error A one-view card takes no switch. */}
        <UsageCard card="tokens" title="토큰" views={<span />}>
          {null}
        </UsageCard>
      </>,
    );
    expect(
      // The mockup's name for a card, which the layout checks look for.
      [...container.querySelectorAll('[data-slot="card"]')].map((card) =>
        card.getAttribute("data-card"),
      ),
    ).toEqual(["cost", "tokens"]);
    expect(
      container.querySelectorAll('[data-card="cost"] [data-views]').length,
    ).toBe(1);
  });
});
