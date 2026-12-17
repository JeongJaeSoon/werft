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
const { UsageMeter } = await import("./usage-meter.tsx");
const { UsageInitiatorSplit } = await import("./usage-initiator-split.tsx");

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
        <UsageTrendCard kind={kind} buckets={BUCKETS} unit="day" />,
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
      <UsageTrendCard kind="runTime" buckets={BUCKETS} unit="day" />,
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
      <UsageTrendCard
        kind="tokens"
        buckets={[day("2026-10-23", 2, "1.00")]}
        unit="day"
      />,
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

    const none = withPlatform(
      <UsageTrendCard kind="sessions" buckets={[]} unit="day" />,
    );
    expect(none.getByText("이 기간의 기록이 없습니다.")).toBeTruthy();
    expect(none.queryByRole("table")).toBeNull();
    expect(none.container.querySelector('[data-trend="line"]')).toBeNull();
    none.unmount();
  });

  test("세션 수 막대는 날짜와 함께 무엇을 센 값인지 말한다", () => {
    const { getByRole } = withPlatform(
      <UsageTrendCard kind="sessions" buckets={BUCKETS} unit="day" />,
    );
    expect(getByRole("button", { name: "10/23 · 세션 수 5" })).toBeTruthy();
  });

  test("90일의 주 묶음 13개를 그대로 그리고, 첫 묶음 6일은 표의 날 수와 막대 이름이 말한다", () => {
    // As the API answers bucket=auto for 90 days: weeks back from the last
    // day, 2026-07-27 to 2026-10-24, so the first one is 6 days.
    const until = Date.parse("2026-10-25T00:00:00.000Z");
    const since = until - 90 * 86_400_000;
    const weeks = Array.from({ length: 13 }, (_, i) => {
      const end = until - (12 - i) * 7 * 86_400_000;
      const start = Math.max(since, end - 7 * 86_400_000);
      return {
        ...day(new Date(start).toISOString().slice(0, 10), i + 1, "1.00"),
        since: new Date(start).toISOString(),
        until: new Date(end).toISOString(),
        days: (end - start) / 86_400_000,
      };
    });
    const { getByRole, getAllByRole } = withPlatform(
      <UsageTrendCard kind="sessions" buckets={weeks} unit="week" />,
    );
    const rows = [
      ...getByRole("table", { name: "주별 세션 수, 90일" }).querySelectorAll(
        "tbody tr",
      ),
    ].map((row) => [...row.children].map((cell) => cell.textContent));
    expect(rows.length).toBe(13);
    expect(rows.slice(0, 2)).toEqual([
      ["7/27–8/1", "6일", "1"],
      ["8/2–8/8", "7일", "2"],
    ]);
    expect(rows.at(-1)).toEqual(["10/18–10/24", "7일", "13"]);
    expect(getAllByRole("button").length).toBe(13);
    expect(getByRole("button", { name: "7/27–8/1 · 세션 수 1" })).toBeTruthy();
  });

  test("시간 묶음은 그 UTC 시각으로 읽고, 표 이름의 날 수는 그 하루다", () => {
    const hours = [0, 1].map((h) => ({
      ...day("2026-10-23", h + 1, "1.00"),
      since: `2026-10-23T0${h}:00:00.000Z`,
      until: `2026-10-23T0${h + 1}:00:00.000Z`,
      days: 1,
    }));
    const { getByRole } = withPlatform(
      <UsageTrendCard kind="tokens" buckets={hours} unit="hour" />,
    );
    expect(
      [
        ...getByRole("table", { name: "시간별 토큰, 1일" }).querySelectorAll(
          "tbody tr",
        ),
      ].map((row) => [...row.children].map((cell) => cell.textContent)),
    ).toEqual([
      ["00:00", "1만"],
      ["01:00", "2만"],
    ]);
  });

  test("세 말로 제목과 표 이름을 쓴다", () => {
    for (const [locale, name] of [
      ["en", "Run time per day, 3 days"],
      ["ja", "日別実行時間、3日"],
    ] as const) {
      const { getByRole, unmount } = withPlatform(
        <UsageTrendCard kind="runTime" buckets={BUCKETS} unit="day" />,
        locale,
      );
      expect(getByRole("table", { name })).toBeTruthy();
      unmount();
    }
  });
});

describe("사용량 막대", () => {
  test("한 가지 막대다: 6px 두께, 둥근 끝, 회색 바탕을 토큰으로 두고, 읽는 동안도 같은 높이다", () => {
    const { getByRole, container, rerender } = withPlatform(
      <UsageMeter value={1} max={4} label="입력의 몫" />,
    );
    const meter = getByRole("meter", { name: "입력의 몫" });
    expect(meter.getAttribute("data-size")).toBe("share");
    expect([...meter.classList]).toEqual(
      expect.arrayContaining([
        "h-(--werft-space-1-5)",
        "rounded-(--werft-radius-pill)",
        "bg-chart-track",
      ]),
    );
    const mark = meter.querySelector('[data-slot="meter-mark"]');
    expect([...(mark?.classList ?? [])]).toEqual(
      expect.arrayContaining([
        "rounded-(--werft-radius-pill)",
        "bg-chart-mark",
      ]),
    );
    expect((mark as HTMLElement).style.getPropertyValue("--meter-share")).toBe(
      "25%",
    );
    rerender(
      <WerftProvider
        client={{} as ApiClient}
        locale="ko"
        renderLink={({ children }) => <span>{children}</span>}
      >
        <UsageMeter value={undefined} max={4} label="입력의 몫" />
      </WerftProvider>,
    );
    expect(container.querySelector('[role="meter"]')).toBeNull();
    expect(
      (container.querySelector(".werft-skeleton") as HTMLElement).style.height,
    ).toBe("var(--werft-space-1-5)");
  });
});

// The breakdown totals of the same period as BUCKETS: $16.00 of sessions
// and $2.00 of conversation calls.
const SPLIT_TOTALS = {
  session_count: 8,
  input_tokens: 200,
  output_tokens: 0,
  cache_read_input_tokens: 600,
  cache_creation_input_tokens: 200,
  token_count: 1000,
  cost_usd: "16.000000",
  session_by_requester: { person_usd: "12.000000", agent_usd: "4.000000" },
  conversation: {
    call_count: 9,
    cost_usd: "2.000000",
    cost_complete: true,
    by_class: {
      judgment_usd: "0.600000",
      turn_usd: "1.200000",
      summary_usd: "0.200000",
      other_usd: "0",
    },
    by_requester: { person_usd: "1.500000", agent_usd: "0.500000" },
  },
};

const tableRows = (table: HTMLElement) =>
  [...table.querySelectorAll("[role=row]")].map((row) =>
    [...row.querySelectorAll("[role=cell]")].map((cell) => cell.textContent),
  );

const usd = (text: string | null | undefined) =>
  Number(text?.match(/\$([\d,.]+)/)?.[1]?.replaceAll(",", ""));

describe("누가 시작했나 카드", () => {
  test("사람이 시작 + 에이전트 스스로 = 기간 합계의 비용(세션 + 대화)", () => {
    const view = withPlatform(
      <>
        <UsageTotalsCard buckets={BUCKETS} mix={MIX} />
        <UsageInitiatorSplit totals={SPLIT_TOTALS} />
      </>,
    );
    const kpi = within(view.getByRole("region", { name: "기간 합계" }))
      .getByText("비용")
      .closest('[data-slot="stat-card"]')?.textContent;
    expect(kpi).toBe("비용$18.00추정");
    const parts = tableRows(
      view.getByRole("table", { name: "누가 시작했나" }),
    ).map((cells) => [cells[0], cells[2], cells[3]]);
    expect(parts).toEqual([
      ["사람이 시작", "$13.50", "75%"],
      ["에이전트 스스로 (루틴, 타이머)", "$4.50", "25%"],
    ]);
    expect(usd(parts[0]?.[1]) + usd(parts[1]?.[1])).toBe(usd(kpi));
    expect(view.getByText("두 줄을 더하면 이 기간의 비용입니다")).toBeTruthy();
    view.unmount();
  });

  test("사람별 줄은 '사람이 시작' 아래 들여 쓰고, 대화 비용만이라고 한 줄로 밝힌다", () => {
    const person = (label: string | null, usd: string) => ({
      user_id: label ? crypto.randomUUID() : null,
      label,
      call_count: 1,
      cost_usd: usd,
      cost_complete: true,
    });
    const view = withPlatform(
      <UsageInitiatorSplit
        totals={SPLIT_TOTALS}
        people={[person("Alice", "1.350000"), person(null, "0.150000")]}
        sessionsLink={(children) => <a href="/sessions">{children}</a>}
      />,
    );
    const rows = tableRows(view.getByRole("table", { name: "누가 시작했나" }));
    expect(rows.map((cells) => [cells[0], cells[2], cells[3]])).toEqual([
      ["사람이 시작", "$13.50", "75%"],
      ["그 가운데 대화 호출, 사람별", undefined, undefined],
      ["Alice", "$1.35", "8%"],
      ["사람 없는 key", "$0.15", "1%"],
      ["에이전트 스스로 (루틴, 타이머)", "$4.50", "25%"],
    ]);
    const alice = view.getByText("Alice").closest('[role="cell"]');
    expect(alice?.className).toContain("ps-4");
    // One line a row: a label too long for its cell ends in "…".
    expect(
      view.getByText("에이전트 스스로 (루틴, 타이머)").className,
    ).toContain("truncate");
    // No task-session part, so nothing links to the session list.
    expect(view.queryByRole("link")).toBeNull();
    view.unmount();
  });

  test("대화 호출 비용의 종류는 턴·판단·요약 셋이고 몫은 대화 비용 대비, 기타는 0이 아닐 때만", () => {
    const view = withPlatform(<UsageInitiatorSplit totals={SPLIT_TOTALS} />);
    expect(
      tableRows(view.getByRole("table", { name: "대화 호출 비용의 종류" })).map(
        (cells) => [cells[0], cells[2], cells[3]],
      ),
    ).toEqual([
      ["대화 턴", "$1.20", "60%"],
      ["끼어들지 판단", "$0.60", "30%"],
      ["채널 요약", "$0.20", "10%"],
    ]);
    view.unmount();
    const legacy = withPlatform(
      <UsageInitiatorSplit
        totals={{
          ...SPLIT_TOTALS,
          conversation: {
            ...SPLIT_TOTALS.conversation,
            by_class: {
              judgment_usd: "0.600000",
              turn_usd: "1.000000",
              summary_usd: "0.200000",
              other_usd: "0.200000",
            },
          },
        }}
      />,
    );
    expect(
      tableRows(
        legacy.getByRole("table", { name: "대화 호출 비용의 종류" }),
      ).map((cells) => cells[0]),
    ).toEqual(["대화 턴", "끼어들지 판단", "채널 요약", "기타"]);
    legacy.unmount();
  });

  test("단가 미상 호출은 어느 쪽인지 몰라 두 줄 아래 한 줄로 적는다", () => {
    const view = withPlatform(
      <UsageInitiatorSplit
        totals={{
          ...SPLIT_TOTALS,
          unknown_price: { call_count: 2, token_count: 45 },
        }}
      />,
    );
    expect(view.getByText("+ 단가 미상 2건")).toBeTruthy();
    view.unmount();
    // Nothing of known price: the two parts say no amount, not a free $0.00.
    const unpriced = withPlatform(
      <UsageInitiatorSplit
        totals={{
          ...SPLIT_TOTALS,
          cost_usd: "0",
          session_by_requester: { person_usd: "0", agent_usd: "0" },
          conversation: {
            ...SPLIT_TOTALS.conversation,
            cost_usd: "0",
            by_class: {
              judgment_usd: "0",
              turn_usd: "0",
              summary_usd: "0",
              other_usd: "0",
            },
            by_requester: { person_usd: "0", agent_usd: "0" },
          },
          unknown_price: { call_count: 2, token_count: 45 },
        }}
      />,
    );
    expect(
      tableRows(unpriced.getByRole("table", { name: "누가 시작했나" })).map(
        (cells) => cells[2],
      ),
    ).toEqual(["금액 미상", "금액 미상"]);
    expect(unpriced.getByText("단가 미상 2건")).toBeTruthy();
    unpriced.unmount();
  });

  test("읽는 동안에도 두 줄 꼴과 대화 종류 자리를 두어, 읽고 나서 줄 수가 바뀌지 않는다", () => {
    const view = withPlatform(<UsageInitiatorSplit totals={undefined} />);
    expect(
      tableRows(view.getByRole("table", { name: "누가 시작했나" })).map(
        (cells) => cells[0],
      ),
    ).toEqual(["사람이 시작", "에이전트 스스로 (루틴, 타이머)"]);
    expect(view.getByText("두 줄을 더하면 이 기간의 비용입니다")).toBeTruthy();
    expect(
      tableRows(view.getByRole("table", { name: "대화 호출 비용의 종류" })).map(
        (cells) => cells[0],
      ),
    ).toEqual(["대화 턴", "끼어들지 판단", "채널 요약"]);
    expect(view.queryByText("작업 세션")).toBeNull();
    view.unmount();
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
