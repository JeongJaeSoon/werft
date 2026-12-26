import { describe, expect, test } from "bun:test";
import type { ApiClient } from "@werft-ai/client";
import { setupDom } from "@werft-ai/ui/test-support/dom";
import type { ReactNode } from "react";

const { fireEvent, render, within } = await setupDom();
// After setupDom: these load @werft-ai/ui, whose Radix decides at import time
// whether a DOM exists, for every later file in the run too.
const { WerftProvider } = await import("../../provider.tsx");
const { UsageCard } = await import("./usage-card.tsx");
const { cacheHitRate, UsageTotalsCard } = await import("./usage-totals.tsx");
const { UsageTrendCard } = await import("./usage-trend.tsx");
const { UsageMeter } = await import("./usage-meter.tsx");
const { UsageInitiatorSplit } = await import("./usage-initiator-split.tsx");
const { toolCallBuckets, UsageToolCallsCard } = await import(
  "./usage-tool-calls.tsx"
);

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

const tileOf = (card: HTMLElement, label: string) =>
  within(card).getByText(label).closest('[data-slot="stat-card"]');

describe("기간 합계 카드", () => {
  test("캐시 사용 비율은 읽기 ÷ (읽기 + 입력 + 쓰기)이고, 입력이 하나도 없으면 비율 대신 —다", () => {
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
    expect(tileOf(card, "캐시 사용 비율")?.textContent).toBe(
      "캐시 사용 비율—캐시에서 읽은 입력",
    );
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
      "세션당 비용",
      "토큰",
      "캐시 사용 비율",
    ];
    for (const label of labels)
      expect(within(card).getByText(label)).toBeTruthy();
    // 8 sessions, $16.00 of sessions and $2.00 of conversations.
    expect(card.textContent).toContain("$18.00");
    expect(tileOf(card, "세션당 비용")?.textContent).toBe(
      "세션당 비용$2.00세션 비용 ÷ 세션 수",
    );
    expect(card.querySelectorAll('[data-slot="stat-card"]').length).toBe(6);
    expect(card.querySelector("[data-views]")).toBeNull();
  });

  test("토큰과 캐시 칸만 칸 전체가 링크이고, 라벨 옆 화살표로 알린다", () => {
    const { container } = withPlatform(
      <UsageTotalsCard
        buckets={BUCKETS}
        mix={MIX}
        callsLink={(children) => <a href="/calls">{children}</a>}
      />,
    );
    const tiles = [
      ...container.querySelectorAll<HTMLElement>('[data-slot="stat-card"]'),
    ].map((tile) => ({
      link: tile.querySelector("a")?.textContent ?? null,
      whole:
        tile.classList.contains("relative") &&
        tile.querySelector("a")?.classList.contains("after:inset-0") === true,
      arrow: tile.querySelector("svg") !== null,
    }));
    const plain = { link: null, whole: false, arrow: false };
    expect(tiles).toEqual([
      plain,
      plain,
      plain,
      plain,
      { link: "토큰 80K", whole: true, arrow: true },
      { link: "캐시 사용 비율 60.0%", whole: true, arrow: true },
    ]);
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

  test("단가 미상 호출만 있으면 비용과 세션당 비용은 $0.00이 아니라 금액 미상이고, 토큰은 둘로 나눠 적는다", () => {
    const { getByRole } = withPlatform(
      <UsageTotalsCard
        buckets={[day("2026-10-21", 3, "0.000000")]}
        mix={MIX}
        unknownPrice={{ call_count: 3, token_count: 20_000 }}
      />,
    );
    const card = getByRole("region", { name: "기간 합계" });
    expect(within(card).getAllByText("금액 미상")).toHaveLength(2);
    expect(card.textContent).not.toContain("$0.00");
    expect(within(card).getByText("비용을 센 호출의 토큰 10K")).toBeTruthy();
    expect(within(card).getByText("단가 미상 호출의 토큰 20K")).toBeTruthy();
  });

  test("1센트에 못 미치는 비용은 $0.00이 아니라 <$0.01로 쓴다", () => {
    const { container } = withPlatform(
      <UsageTotalsCard
        buckets={[day("2026-10-21", 1, "0.000063")]}
        mix={MIX}
      />,
    );
    expect(container.textContent).toContain("<$0.01");
    expect(container.textContent).not.toContain("$0.00");
  });

  test("칸 글은 시안 그대로이고 토큰은 27.4M 꼴이다", () => {
    const tiles = (locale: "ko" | "en" | "ja") => {
      const { container, unmount } = withPlatform(
        <UsageTotalsCard
          buckets={[
            { ...day("2026-10-23", 8, "16.00"), token_count: 27_362_400 },
          ]}
          mix={MIX}
        />,
        locale,
      );
      const text = [
        ...container.querySelectorAll('[data-slot="stat-card"]'),
      ].map((tile) => [...tile.children].map((part) => part.textContent));
      unmount();
      return text;
    };
    expect(tiles("ja")).toEqual([
      ["費用", "$16.00", "推定"],
      ["セッション", "8", "この期間に開始"],
      ["実行時間", "1時間20分", "回答待ちの時間を含む"],
      ["セッションあたりの費用", "$2.00", "費用 ÷ セッション数"],
      ["トークン", "27.4M", "全呼び出しのトークン"],
      ["キャッシュ利用率", "60.0%", "キャッシュ済み入力"],
    ]);
    expect(tiles("ko").map((tile) => tile[2])).toEqual([
      "추정",
      "이 기간에 시작한 것",
      "답을 기다린 시간 포함",
      "세션 비용 ÷ 세션 수",
      "모든 호출의 토큰",
      "캐시에서 읽은 입력",
    ]);
    // The mockup's strings.js c.estimated, use.runNote and the rest, in English.
    expect(tiles("en")).toEqual([
      ["Cost", "$16.00", "Est."],
      ["Sessions", "8", "Started in this period"],
      ["Run time", "1h 20m", "Incl. waiting time"],
      ["Cost per session", "$2.00", "Session cost ÷ sessions"],
      ["Tokens", "27.4M", "Tokens of every call"],
      ["Cache use", "60.0%", "Input read from cache"],
    ]);
    const en = withPlatform(<UsageTotalsCard buckets={[]} mix={MIX} />, "en");
    expect(
      en.getByRole("region", { name: "Totals for the period" }),
    ).toBeTruthy();
    en.unmount();
  });

  test("백만 달러를 넘는 수치는 자르지 않고 천 단위 쉼표 뒤에서만 감고, 그보다 짧은 수치는 한 줄이다", () => {
    const { container } = withPlatform(
      <UsageTotalsCard
        buckets={[day("2026-10-23", 8, "24934000.00")]}
        mix={MIX}
      />,
    );
    const values = [...container.querySelectorAll('[data-slot="stat-value"]')];
    const figures = values.map((figure) => [
      figure.textContent,
      figure.className,
    ]);
    expect(figures[0]?.[0]).toBe("$24,934,000.00");
    // A break may come only right after each comma, not inside "000.00".
    expect(
      [...(values[0]?.querySelectorAll("wbr") ?? [])].map(
        (mark) => mark.previousSibling?.textContent,
      ),
    ).toEqual([",", ","]);
    expect(figures[0]?.[1]).not.toContain("wrap-anywhere");
    expect(figures[0]?.[1]).not.toContain("whitespace-nowrap");
    expect(figures[0]?.[1]).not.toContain("truncate");
    expect(figures[1]).toEqual([
      "8",
      expect.stringContaining("whitespace-nowrap"),
    ]);
  });

  test("breakdown을 못 읽으면 캐시 사용 비율만 —이고, 읽는 동안은 자리표시다", () => {
    const failed = withPlatform(
      <UsageTotalsCard buckets={BUCKETS} mix={null} />,
    );
    const card = failed.getByRole("region", { name: "기간 합계" });
    expect(tileOf(card, "캐시 사용 비율")?.textContent).toBe(
      "캐시 사용 비율—캐시에서 읽은 입력",
    );
    failed.unmount();
    const reading = withPlatform(
      <UsageTotalsCard buckets={BUCKETS} mix={undefined} />,
    );
    expect(
      tileOf(
        reading.getByRole("region", { name: "기간 합계" }),
        "캐시 사용 비율",
      )?.querySelector("[data-shape]"),
    ).toBeTruthy();
    reading.unmount();
  });

  test("토큰과 캐시 사용 비율만 모델 호출로 가는 링크이고, 이름에 무엇의 수인지가 들어간다", () => {
    const { getAllByRole } = withPlatform(
      <UsageTotalsCard
        buckets={BUCKETS}
        mix={MIX}
        callsLink={(children) => <a href="/calls">{children}</a>}
      />,
    );
    expect(getAllByRole("link").map((link) => link.textContent)).toEqual([
      "토큰 80K",
      "캐시 사용 비율 60.0%",
    ]);
  });
});

describe("세션 수·실행 시간 카드", () => {
  test("둘 다 보기 단추가 없고, 표 이름이 있는 숨긴 표에 날마다 한 줄을 둔다", () => {
    for (const [kind, name, cells] of [
      ["sessions", "일자별 세션 수, 3일", ["3", "0", "5"]],
      ["runTime", "일자별 실행 시간, 3일", ["30분", "0분", "50분"]],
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
    // 50 minutes at most: steps of 0.2 hours to 1.0, each tick on its grid
    // line, top to bottom, with the step's one decimal.
    const ticks = [...(line?.querySelectorAll("[data-axis=y] > span") ?? [])];
    expect(ticks.map((tick) => (tick as HTMLElement).style.top)).toEqual([
      "0%",
      "20%",
      "40%",
      "60%",
      "80%",
      "100%",
    ]);
    expect(ticks.map((tick) => tick.textContent)).toEqual([
      "1.0시간",
      "0.8시간",
      "0.6시간",
      "0.4시간",
      "0.2시간",
      "0.0시간",
    ]);
    // The total is written above the chart.
    expect(getByRole("region", { name: "실행 시간" }).textContent).toContain(
      "1시간 20분",
    );
    // As the mockup's xLine: the first and last days on the plot's edges.
    expect(container.querySelector("path")?.getAttribute("d")).toBe(
      "M0 50.00L1 100.00L2 16.67",
    );
    expect(line?.querySelector("svg")?.getAttribute("viewBox")).toBe(
      "0 0 2 100",
    );
  });

  test("차트 속 자리는 시안 charts.js 꼴이다: 눈금 칸 36, 틈 8, 오른쪽 여백 12, x 라벨 4px 아래, 비례 숫자", () => {
    for (const kind of ["sessions", "runTime"] as const) {
      const { container, unmount } = withPlatform(
        <UsageTrendCard kind={kind} buckets={BUCKETS} unit="day" />,
      );
      const box = container.querySelector(
        kind === "sessions" ? "[data-slot=bar-chart]" : "[data-trend=line]",
      );
      const classes = (node: Element | null | undefined) =>
        (node?.getAttribute("class") ?? "").split(" ");
      expect(classes(box)).toEqual(
        expect.arrayContaining(["grid-cols-[auto_1fr]", "gap-x-2", "pr-3"]),
      );
      const yAxis = box?.querySelector("[data-axis=y]");
      const xAxis = box?.querySelector("[data-axis=x]");
      expect(classes(yAxis)).toEqual(
        expect.arrayContaining(["w-9", "text-caption"]),
      );
      expect(classes(xAxis?.firstElementChild)).toContain("top-1");
      // "2.0時間" is wider than 36px: it runs left in one line, as in the mockup.
      for (const tick of yAxis?.children ?? [])
        expect(classes(tick)).toContain("whitespace-nowrap");
      for (const axis of [yAxis, xAxis])
        expect(classes(axis)).not.toContain("tabular-nums");
      unmount();
    }
  });

  test("선 그래프 x 라벨은 첫째는 왼끝, 끝은 오른끝에 붙고 가운데 것은 그 점 위치다", () => {
    const buckets = Array.from({ length: 30 }, (_, i) =>
      day(`2026-10-${String(i + 1).padStart(2, "0")}`, i, "1.00"),
    );
    const { container } = withPlatform(
      <UsageTrendCard kind="runTime" buckets={buckets} unit="day" />,
    );
    const labels = [
      ...container.querySelectorAll<HTMLElement>("[data-axis=x] > span"),
    ];
    expect(labels.map((label) => label.textContent)).toEqual([
      "10/1",
      "10/9",
      "10/17",
      "10/30",
    ]);
    expect(labels[0]?.style.left).toBe("0px");
    expect(labels[1]?.style.left).toBe(`${(8 / 29) * 100}%`);
    expect(labels[1]?.style.translate).toBe("-50%");
    expect(labels[3]?.style.right).toBe("0px");
  });

  test("하루 자료는 굵은 점 하나와 한 줄 표, 빈 자료는 그래프·표 없이 안내 한 줄이다", () => {
    const one = withPlatform(
      <UsageTrendCard
        kind="runTime"
        buckets={[day("2026-10-23", 2, "1.00")]}
        unit="day"
      />,
    );
    const path = one.container.querySelector("path");
    expect(path?.getAttribute("d")).toMatch(/^M0\.5 [\d.]+h0$/);
    expect(path?.getAttribute("stroke-width")).toBe("6");
    expect(
      one
        .getByRole("table", { name: "일자별 실행 시간, 1일" })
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
    // A zone nine hours off UTC: a local clock would read 09:00 and 10:00.
    // bun test runs in UTC when TZ is not set, so that is what comes back.
    const zone = process.env.TZ ?? "UTC";
    process.env.TZ = "Asia/Seoul";
    try {
      const { getByRole, container } = withPlatform(
        <UsageTrendCard kind="runTime" buckets={hours} unit="hour" />,
      );
      const table = getByRole("table", { name: "시간별 실행 시간, 1일" });
      expect(
        [...table.querySelectorAll("tbody tr")].map((row) =>
          [...row.children].map((cell) => cell.textContent),
        ),
      ).toEqual([
        ["00:00", "10분"],
        ["01:00", "20분"],
      ]);
      expect(
        [...container.querySelectorAll("[data-axis=x] > span")].map(
          (label) => label.textContent,
        ),
      ).toEqual(["00:00", "01:00"]);
    } finally {
      process.env.TZ = zone;
    }
  });

  test("세션 축은 1·2·5 × 10의 거듭제곱 간격이라 눈금이 늘 정수다", () => {
    const ticks = (peak: number) => {
      const { container, unmount } = withPlatform(
        <UsageTrendCard
          kind="sessions"
          buckets={[day("2026-10-22", 0, "0"), day("2026-10-23", peak, "1.00")]}
          unit="day"
        />,
      );
      const text = [...container.querySelectorAll("[data-axis=y] > span")].map(
        (tick) => tick.textContent,
      );
      unmount();
      return text;
    };
    expect(ticks(1)).toEqual(["2", "1", "0"]);
    expect(ticks(2)).toEqual(["2", "1", "0"]);
    expect(ticks(5)).toEqual(["5", "4", "3", "2", "1", "0"]);
    expect(ticks(6)).toEqual(["6", "4", "2", "0"]);
    expect(ticks(9)).toEqual(["10", "8", "6", "4", "2", "0"]);
    expect(ticks(14)).toEqual(["15", "10", "5", "0"]);
  });

  test("x 라벨은 넷까지 고르게 벌리고 같은 묶음을 두 번 쓰지 않는다", () => {
    const labels = (count: number) => {
      const buckets = Array.from({ length: count }, (_, i) =>
        day(`2026-10-${String(i + 1).padStart(2, "0")}`, i, "1.00"),
      );
      const { container, unmount } = withPlatform(
        <UsageTrendCard kind="sessions" buckets={buckets} unit="day" />,
      );
      const text = [...container.querySelectorAll("[data-axis=x] > span")].map(
        (label) => label.textContent,
      );
      unmount();
      return text;
    };
    expect(labels(30)).toEqual(["10/1", "10/9", "10/17", "10/30"]);
    expect(labels(7)).toEqual(["10/1", "10/3", "10/5", "10/7"]);
    expect(labels(1)).toEqual(["10/1"]);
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

describe("도구 호출 묶음", () => {
  /** `days` UTC dates from `first`: calls 1..10 again and again, a failure each fifth day. */
  const perDay = (first: string, days: number) =>
    Array.from({ length: days }, (_, i) => ({
      date: new Date(Date.parse(first) + i * 86_400_000)
        .toISOString()
        .slice(0, 10),
      calls: (i % 10) + 1,
      failed: i % 5 === 0 ? 1 : 0,
    }));
  const spans = (days: ReturnType<typeof perDay>) =>
    toolCallBuckets(days).buckets.map((b) => [b.first, b.last, b.days]);

  test("90일은 bucket=auto의 주 13개다: 마지막 날부터 7일씩, 첫 묶음은 남은 6일이고 합은 날의 합이다", () => {
    // The period of the server's own 90-day test, 2026-09-18 to 2026-12-16:
    // it answers weeks starting 09-18 (6 days), 09-24, … 12-10 (7 days).
    const days = perDay("2026-09-18", 90);
    const { week, buckets } = toolCallBuckets(days);
    expect(week).toBe(true);
    expect(buckets).toHaveLength(13);
    expect(buckets.slice(0, 2)).toEqual([
      {
        first: "2026-09-18",
        last: "2026-09-23",
        days: 6,
        calls: 21,
        failed: 2,
      },
      {
        first: "2026-09-24",
        last: "2026-09-30",
        days: 7,
        calls: 40,
        failed: 1,
      },
    ]);
    expect(buckets.at(-1)).toEqual({
      first: "2026-12-10",
      last: "2026-12-16",
      days: 7,
      calls: 49,
      failed: 1,
    });
    expect(buckets.slice(1).every((b) => b.days === 7)).toBe(true);
    expect(buckets.reduce((sum, b) => sum + b.calls, 0)).toBe(495);
    expect(buckets.reduce((sum, b) => sum + b.failed, 0)).toBe(18);
  });

  test("31일까지는 날마다, 32일부터 주다(bucket=auto의 31일 경계)", () => {
    expect(toolCallBuckets(perDay("2026-10-25", 30)).week).toBe(false);
    expect(spans(perDay("2026-10-25", 30))).toHaveLength(30);
    expect(spans(perDay("2026-10-25", 30)).at(-1)).toEqual([
      "2026-11-23",
      "2026-11-23",
      1,
    ]);
    expect(spans(perDay("2026-10-25", 31))).toHaveLength(31);
    expect(toolCallBuckets(perDay("2026-10-25", 32)).week).toBe(true);
    expect(spans(perDay("2026-10-25", 32))).toEqual([
      ["2026-10-25", "2026-10-28", 4],
      ["2026-10-29", "2026-11-04", 7],
      ["2026-11-05", "2026-11-11", 7],
      ["2026-11-12", "2026-11-18", 7],
      ["2026-11-19", "2026-11-25", 7],
    ]);
    expect(toolCallBuckets([]).buckets).toEqual([]);
  });

  test("시간별 수가 오면 날 대신 시간마다 막대 하나고, 합과 표도 시간의 것이다", async () => {
    const hours = Array.from({ length: 24 }, (_, i) => ({
      since: new Date(Date.UTC(2026, 9, 1, 13 + i)).toISOString(),
      calls: i,
      failed: i === 23 ? 2 : 0,
    }));
    const { getByRole, container } = withPlatform(
      <UsageToolCallsCard perDay={perDay("2026-10-01", 2)} perHour={hours} />,
    );
    const name = "시간별 도구 호출, 24시간";
    expect(getByRole("figure", { name })).toBeTruthy();
    expect(
      container.querySelector("[data-slot=tool-calls-figure]")?.textContent,
    ).toBe("276실패 2");
    fireEvent.click(getByRole("button", { name: "표" }));
    const table = getByRole("table", { name });
    const [head, last] = within(table)
      .getAllByRole("row")
      .map((row) => row.textContent);
    expect(head).toBe("시각 (UTC)도구 호출");
    expect(last).toBe("12:0023");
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
        <UsageCard card="sessions" title="세션 수" views={<span />}>
          {null}
        </UsageCard>
      </>,
    );
    expect(
      // The mockup's name for a card, which the layout checks look for.
      [...container.querySelectorAll('[data-slot="card"]')].map((card) =>
        card.getAttribute("data-card"),
      ),
    ).toEqual(["cost", "sessions"]);
    expect(
      container.querySelectorAll('[data-card="cost"] [data-views]').length,
    ).toBe(1);
  });
});
