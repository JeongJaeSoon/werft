import { describe, expect, test } from "bun:test";
import type { ApiClient } from "@werft-ai/client";
import type { UsageSeriesResponse } from "@werft-ai/contracts";
import { setupDom, setupUser } from "@werft-ai/ui/test-support/dom";
import type { ReactNode } from "react";

const { render, within } = await setupDom();
// After setupDom: these load @werft-ai/ui, whose Radix decides at import time
// whether a DOM exists, for every later file in the run too.
const { WerftProvider } = await import("../../provider.tsx");
const { cacheHitRate, UsageFigures } = await import("./usage-figures.tsx");
const { averageOf, groupRows, hatchNote, pieceSize, usageCosts, usageRows } =
  await import("./usage-bars.tsx");
const { UsageDetails, weekdayAverages } = await import("./usage-details.tsx");
const { USAGE_COST_TREND_MESSAGES } = await import(
  "./usage-cost-trend-messages.ts"
);

function show(node: ReactNode, locale: "ko" | "en" | "ja" = "ko") {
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

type Bucket = UsageSeriesResponse["buckets"][number];

const DAY_MS = 86_400_000;

const day = (
  date: string,
  session_count: number,
  cost_usd: string,
  conversation_cost_usd = "0",
): Bucket => ({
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

/** `count` days from the first, each with its number as cost and sessions. */
const days = (count: number, first = "2026-10-05") =>
  Array.from({ length: count }, (_, i) =>
    day(
      new Date(Date.parse(first) + i * DAY_MS).toISOString().slice(0, 10),
      i + 1,
      String(i + 1),
    ),
  );

const series = (
  buckets: Bucket[],
  bucket: UsageSeriesResponse["bucket"] = "day",
  refreshed_at = "2027-01-01T00:00:00.000Z",
): UsageSeriesResponse => ({
  period: {
    since: "2026-10-05T00:00:00.000Z",
    until: "2026-11-04T00:00:00.000Z",
  },
  refreshed_at,
  bucket,
  by: "agent",
  top: [],
  unknown_price: { call_count: 0, token_count: 0 },
  buckets,
});

const MIX = {
  input_tokens: 200,
  cache_read_input_tokens: 600,
  cache_creation_input_tokens: 200,
};
const NO_INPUT = {
  input_tokens: 0,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
};

const cards = (container: HTMLElement) => [
  ...container.querySelectorAll<HTMLElement>('[data-slot="stat-card"]'),
];

describe("기간 숫자 카드", () => {
  test("세션, 실행 시간, 토큰, 캐시 사용 비율 네 칸이고 세 말 모두 단위까지 읽힌다", () => {
    const values = (locale: "ko" | "en" | "ja") => {
      const view = show(
        <UsageFigures
          buckets={[
            { ...day("2026-10-23", 8, "16.00"), token_count: 27_362_400 },
          ]}
          mix={MIX}
        />,
        locale,
      );
      const text = cards(view.container).map(
        (card) => card.querySelector('[data-slot="stat-value"]')?.textContent,
      );
      view.unmount();
      return text;
    };
    expect(values("ko")).toEqual(["8", "1시간 20분", "27.4M", "60.0%"]);
    expect(values("en")).toEqual(["8", "1h 20m", "27.4M", "60.0%"]);
    expect(values("ja")).toEqual(["8", "1時間20分", "27.4M", "60.0%"]);
  });

  test("캐시 사용 비율은 읽기 ÷ (읽기 + 입력 + 쓰기)이고, 입력이 없거나 못 읽으면 —다", () => {
    expect(cacheHitRate(MIX)).toBe(0.6);
    expect(cacheHitRate(NO_INPUT)).toBeNull();
    // Writes alone are input the cache did not serve: 0%, not "—".
    expect(cacheHitRate({ ...NO_INPUT, cache_creation_input_tokens: 5 })).toBe(
      0,
    );
    for (const mix of [NO_INPUT, null]) {
      const { container, unmount } = show(
        <UsageFigures buckets={BUCKETS} mix={mix} />,
      );
      const last = cards(container)[3];
      expect(last?.querySelector('[data-slot="stat-value"]')?.textContent).toBe(
        "—",
      );
      expect(last?.querySelector('[role="meter"]')).toBeNull();
      unmount();
    }
  });

  test("읽는 동안은 숫자 대신 자리표시다", () => {
    const { container } = show(
      <UsageFigures buckets={undefined} mix={undefined} />,
    );
    for (const card of cards(container))
      expect(card.querySelector("[data-shape]")).toBeTruthy();
  });

  test("단가를 모르는 호출의 토큰은 따로 적는다", () => {
    const { getByText } = show(
      <UsageFigures
        buckets={[day("2026-10-21", 3, "0")]}
        mix={MIX}
        unknownPrice={{ call_count: 3, token_count: 20_000 }}
      />,
    );
    expect(getByText("비용을 센 호출의 토큰 10K")).toBeTruthy();
    expect(getByText("단가 미상 호출의 토큰 20K")).toBeTruthy();
  });

  test("세션과 실행 시간은 자세히를 열고, 토큰과 캐시는 모델 호출로 가며, 이름에 무엇인지 들어간다", async () => {
    const user = await setupUser();
    const opened: string[] = [];
    const { getAllByRole, getByRole } = show(
      <UsageFigures
        buckets={BUCKETS}
        mix={MIX}
        callsLink={(children) => <a href="/calls">{children}</a>}
        onDetails={(kind) => opened.push(kind)}
      />,
    );
    await user.click(getByRole("button", { name: "세션 수 자세히" }));
    await user.click(getByRole("button", { name: "실행 시간 자세히" }));
    expect(opened).toEqual(["sessions", "runTime"]);
    expect(getAllByRole("link").map((link) => link.textContent)).toEqual([
      "토큰 모델 호출",
      "캐시 사용 비율 모델 호출",
    ]);
  });
});

describe("묶음을 줄로", () => {
  test("시간은 UTC 시각, 주는 처음과 끝, 덜 찬 묶음은 짧다고 읽는다", () => {
    const hour = usageRows(
      series(
        [{ ...day("2026-10-23", 1, "1"), since: "2026-10-23T03:00:00.000Z" }],
        "hour",
      ),
    );
    expect(hour[0]?.label).toBe("03:00");
    const weeks = usageRows(
      series(
        [
          { ...day("2026-11-17", 1, "1"), days: 2 },
          { ...day("2026-11-28", 1, "1"), days: 4 },
          { ...day("2026-12-02", 1, "1"), days: 7 },
        ],
        "week",
      ),
    );
    expect(weeks.map((row) => [row.label, row.tick, row.short])).toEqual([
      ["11/17–11/18", "11/17–18", true],
      ["11/28–12/1", "11/28–12/1", true],
      ["12/2–12/8", "12/2~", false],
    ]);
  });

  test("다 끝나지 않은 묶음만 열려 있다", () => {
    const rows = usageRows(series(days(3), "day", "2026-10-07T00:00:00.000Z"));
    // The second day ended at the very moment of reading.
    expect(rows.map((row) => row.open)).toEqual([false, false, true]);
  });

  test("폰의 묶음 크기: 시간은 셋, 날은 여덟까지 하루씩, 주는 여섯까지 한 주씩", () => {
    expect(pieceSize("hour", 24)).toBe(3);
    expect([8, 9].map((count) => pieceSize("day", count))).toEqual([1, 7]);
    expect([6, 7].map((count) => pieceSize("week", count))).toEqual([1, 2]);
  });

  test("끝에서부터 묶어 첫 묶음만 짧고, 합과 세션 수는 그대로다", () => {
    const rows = usageRows(series(days(30)));
    const weeks = groupRows(rows, 7);
    expect(weeks.map((row) => [row.days, row.short])).toEqual([
      [2, true],
      [7, false],
      [7, false],
      [7, false],
      [7, false],
    ]);
    expect(weeks[0]?.tick).toBe("10/5–6");
    expect(weeks[1]?.tick).toBe("10/7~");
    const sum = (list: typeof rows) =>
      list.reduce((all, row) => all + row.total, 0);
    expect(sum(weeks)).toBe(sum(rows));
    expect(weeks.reduce((all, row) => all + row.sessions, 0)).toBe(465);
    expect(groupRows(rows, 1)).toEqual(rows);
  });

  test("평균은 묶음 수로 나누고, 주는 날 수로 나눠 짧은 첫 주가 끌어내리지 않는다", () => {
    const rows = usageRows(series(days(4)));
    expect(averageOf(rows, "day", 10)).toBe(2.5);
    const weeks = usageRows(
      series(
        [
          { ...day("2026-10-05", 1, "3.5"), days: 3.5 },
          { ...day("2026-10-09", 1, "7"), days: 7 },
        ],
        "week",
      ),
    );
    expect(averageOf(weeks, "week", 10.5)).toBe(7);
    expect(averageOf([], "day", 0)).toBe(0);
  });

  test("기간 비용은 세션과 대화 비용을 더한 것이다", () => {
    const none = { call_count: 0, token_count: 0 };
    expect(usageCosts(series(BUCKETS))).toEqual({
      sessions: 16,
      conversations: 2,
      total: 18,
      count: 8,
      unknown: { sessions: none, conversations: none, total: none },
    });
    expect(usageCosts(undefined).total).toBe(0);
  });

  test("빗금 설명은 빗금이 있을 때만, 보고 안 된 비용이 있으면 그 말까지 한다", () => {
    const words = USAGE_COST_TREND_MESSAGES.ko;
    const full = usageRows(series(days(2)));
    expect(hatchNote(full, words)).toBeUndefined();
    const open = usageRows(series(days(2), "day", "2026-10-06T00:00:00.000Z"));
    expect(hatchNote(open, words)).toBe(words.hatch);
    const missing = usageRows(
      series([{ ...day("2026-10-05", 1, "1"), cost_complete: false }]),
    );
    expect(hatchNote(missing, words)).toBe(words.hatchUnreported);
  });
});

describe("자세히 창", () => {
  const value = (container: HTMLElement, label: string) => {
    const term = [...container.querySelectorAll("dt")].find(
      (dt) => dt.textContent === label,
    );
    return term?.nextElementSibling?.textContent;
  };

  test("비용은 합계, 평균, 가장 많은 날, 대화를 뺀 세션당을 적는다", () => {
    const { container } = show(
      <UsageDetails kind="cost" series={series(BUCKETS)} split="agent" />,
    );
    expect(value(container, "기간 합계")).toBe("$18.00");
    expect(value(container, "하루 평균")).toBe("$6.00");
    expect(value(container, "가장 많은 날")).toBe("$10.5010/23");
    expect(value(container, "세션당")).toBe("$2.00대화 제외");
    expect(container.textContent).toContain("세션 $16.00 · 대화 $2.00");
  });

  test("대화 비용이 없으면 나눠 적는 말도 '대화 제외'도 없다", () => {
    const { container } = show(
      <UsageDetails
        kind="cost"
        series={series([day("2026-10-23", 4, "8")])}
        split="agent"
      />,
    );
    expect(value(container, "세션당")).toBe("$2.00");
    expect(container.textContent).not.toContain("대화");
  });

  test("세션 수에는 세션당이 없고, 이름마다의 세션 수를 많은 것부터 적는다", () => {
    const figures = {
      input_tokens: 0,
      output_tokens: 0,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
      token_count: 0,
      cost_usd: "0",
    };
    const row = (key: string, session_count: number) => ({
      key,
      label: key,
      session_count,
      ...figures,
    });
    const { container, getAllByRole } = show(
      <UsageDetails
        kind="sessions"
        series={series(BUCKETS)}
        split="agent"
        breakdown={{
          rows: [row("few", 2), row("none", 0), row("many", 6)],
          totals: { session_count: 8, ...figures },
        }}
      />,
    );
    expect(value(container, "세션당")).toBeUndefined();
    expect(getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "many6",
      "few2",
    ]);
  });

  test("요일별 평균은 두 주부터 있고, 월요일이 먼저다", () => {
    // 2026-10-05 is a Monday: its average over two weeks is (1 + 8) / 2.
    expect(weekdayAverages(usageRows(series(days(14))))).toEqual([
      4.5, 5.5, 6.5, 7.5, 8.5, 9.5, 10.5,
    ]);
    for (const [count, shown] of [
      [13, false],
      [14, true],
    ] as const) {
      const { queryByRole, unmount } = show(
        <UsageDetails kind="cost" series={series(days(count))} split="agent" />,
      );
      expect(queryByRole("heading", { name: "요일별 평균" }) !== null).toBe(
        shown,
      );
      unmount();
    }
  });

  test("아무것도 없는 기간은 한 줄로 말한다", () => {
    const { container, getByText } = show(
      <UsageDetails
        kind="runTime"
        series={series([day("2026-10-22", 0, "0")])}
        split="agent"
      />,
    );
    expect(getByText("이 기간의 기록이 없습니다.")).toBeTruthy();
    expect(container.querySelector("dl")).toBeNull();
  });

  test("막대는 폭과 관계없이 적게 묶어 제 값을 적는다", () => {
    const { container } = show(
      <UsageDetails kind="cost" series={series(days(30))} split="agent" />,
    );
    const chart = container.querySelector<HTMLElement>(
      '[data-slot="bar-chart"]',
    );
    expect(within(chart as HTMLElement).getAllByRole("button").length).toBe(5);
    expect(chart?.textContent).toContain("$3.0");
  });
});
