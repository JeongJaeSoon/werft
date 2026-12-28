import { describe, expect, test } from "bun:test";
import type { ApiClient } from "@werft-ai/client";
import type { UsageSeriesResponse } from "@werft-ai/contracts";
import { setupDom, setupUser } from "@werft-ai/ui/test-support/dom";
import type { ReactNode } from "react";

const { render, within } = await setupDom();
// After setupDom: these load @werft-ai/ui, whose Radix decides at import time
// whether a DOM exists, for every later file in the run too.
const { WerftProvider } = await import("../../provider.tsx");
const { UsageCostTrend } = await import("./usage-cost-trend.tsx");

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

type Top = NonNullable<UsageSeriesResponse["top"]>[number];

const DAY_MS = 86_400_000;

/** A bucket whose sessions' cost is its top parts and rest together. */
function bucket(
  date: string,
  parts: readonly string[],
  rest: string,
  extra: Partial<UsageSeriesResponse["buckets"][number]> = {},
): UsageSeriesResponse["buckets"][number] {
  const cost = [...parts, rest].reduce((sum, part) => sum + Number(part), 0);
  return {
    date,
    session_count: 1,
    cost_usd: cost.toFixed(6),
    cost_complete: true,
    token_count: 10,
    run_seconds: 60,
    conversation_cost_usd: "0",
    conversation_cost_complete: true,
    top: parts.map((cost_usd, index) => ({ key: `k${index}`, cost_usd })),
    rest_cost_usd: rest,
    ...extra,
  };
}

const name = (key: string, label: string): Top => ({
  key,
  label,
  kind: "key",
  cost_usd: "0",
});

function response(
  top: readonly Top[],
  buckets: UsageSeriesResponse["buckets"],
  unit: "hour" | "day" | "week" = "day",
): UsageSeriesResponse {
  return {
    period: {
      since: "2026-10-23T00:00:00.000Z",
      until: "2026-10-25T00:00:00.000Z",
    },
    refreshed_at: "2026-10-24T12:00:00.000Z",
    bucket: unit,
    by: "agent",
    top: [...top],
    unknown_price: { call_count: 0, token_count: 0 },
    buckets,
  };
}

const FOUR = [
  name("k0", "triage-bot"),
  name("k1", "deploy-bot"),
  name("k2", "review-bot"),
  name("k3", "docs-bot"),
];

// The y ticks come before the plot and its x labels.
const ticks = () =>
  [
    ...(document.querySelector('[data-slot="bar-chart"] .tabular-nums')
      ?.children ?? []),
  ].map((tick) => tick.textContent);

/** The names over the chart, each a button that brings its part out. */
const names = () =>
  [...document.querySelectorAll("fieldset button")].map(
    (button) => button.textContent,
  );

const stacks = () =>
  [
    ...document.querySelectorAll<HTMLElement>('[data-slot="bar-chart-stack"]'),
  ].map((stack) => stack.style.height);

describe("비용 추이 카드", () => {
  test("묶음 막대 높이는 상위 넷과 나머지를 더한 그 묶음 전체 비용이다", () => {
    withPlatform(
      <UsageCostTrend
        series={response(FOUR, [
          bucket("2026-10-23", ["10", "5", "3", "2"], "20"),
          bucket("2026-10-24", ["20", "0", "0", "0"], "0"),
        ])}
        split="agent"
        restCount={3}
        days={7}
      />,
    );
    // $40 and $20 on a $40 axis.
    expect(ticks()).toEqual(["$40", "$30", "$20", "$10", "$0"]);
    expect(stacks()).toEqual(["100.0%", "50.0%"]);
    const first = document.querySelector('[data-slot="bar-chart-stack"]');
    expect(
      [...(first?.children ?? [])].map((part) => [
        part.getAttribute("data-series"),
        (part as HTMLElement).style.height,
      ]),
    ).toEqual([
      ["1", "25.0%"],
      ["2", "12.5%"],
      ["3", "7.5%"],
      ["4", "5.0%"],
      ["rest", "50.0%"],
    ]);
    const bar = document.querySelector('[data-slot="bar-chart-plot"] button');
    expect(bar?.getAttribute("aria-label")).toBe(
      [
        "10/23 · $40.00",
        "triage-bot $10.00",
        "deploy-bot $5.00",
        "review-bot $3.00",
        "docs-bot $2.00",
        "나머지 3개 $20.00",
      ].join("\n"),
    );
    expect(names()).toEqual([
      "모두",
      "triage-bot$30.00",
      "deploy-bot$5.00",
      "review-bot$3.00",
      "docs-bot$2.00",
      "나머지 3개$20.00",
    ]);
  });

  test("이름을 누르면 그 몫만 아래로 내려와 진하고, 다시 누르거나 '모두'를 누르면 풀린다", async () => {
    const user = await setupUser();
    const { getByRole } = withPlatform(
      <UsageCostTrend
        series={response(FOUR, [
          bucket("2026-10-23", ["10", "5", "3", "2"], "20"),
        ])}
        split="agent"
        restCount={3}
        days={7}
      />,
    );
    const parts = () =>
      [
        ...document.querySelectorAll(
          '[data-slot="bar-chart-stack"] [data-series]',
        ),
      ].map((part) => [
        part.getAttribute("data-series"),
        part.className.includes("opacity-25"),
      ]);
    const whole = [
      ["1", false],
      ["2", false],
      ["3", false],
      ["4", false],
      ["rest", false],
    ];
    expect(parts()).toEqual(whole);
    const deploy = getByRole("button", { name: /^deploy-bot/ });
    await user.click(deploy);
    expect(deploy.getAttribute("aria-pressed")).toBe("true");
    expect(parts()).toEqual([
      ["2", false],
      ["1", true],
      ["3", true],
      ["4", true],
      ["rest", true],
    ]);
    await user.click(deploy);
    expect(parts()).toEqual(whole);
    await user.click(deploy);
    await user.click(getByRole("button", { name: "모두" }));
    expect(parts()).toEqual(whole);
  });

  test("합계 옆에 평균과 세션당 비용을 적고, 대화 비용이 있을 때만 나눠 적는다", () => {
    const figure = (talk: string) => {
      const view = withPlatform(
        <UsageCostTrend
          series={response(FOUR, [
            bucket("2026-10-23", ["4", "0", "0", "0"], "0", {
              session_count: 2,
              conversation_cost_usd: talk,
            }),
            bucket("2026-10-22", ["2", "0", "0", "0"], "0"),
          ])}
          split="agent"
          days={7}
        />,
      );
      const text = document.querySelector(
        '[data-slot="cost-trend-figure"]',
      )?.textContent;
      view.unmount();
      return text;
    };
    expect(figure("0")).toBe("$6.00추정세션당 $2.00하루 평균 $3.00");
    expect(figure("1")).toBe(
      "$7.00추정 · 세션 $6.00 · 대화 $1.00세션당 $2.00 (대화 제외)하루 평균 $3.50",
    );
  });

  test("단가를 모르는 호출뿐이면 $0.00이 아니라 금액 미상이고, 그 호출 수를 적는다", () => {
    const unknown = {
      ...response([], [bucket("2026-10-23", [], "0")]),
      unknown_price: { call_count: 3, token_count: 20 },
    };
    withPlatform(<UsageCostTrend series={unknown} split="agent" days={7} />);
    const figure = document.querySelector('[data-slot="cost-trend-figure"]');
    expect(figure?.textContent).toStartWith("금액 미상");
    expect(figure?.textContent).toContain("단가 미상 3건");
  });

  test("나눔 없이 온 답(옛 서버)의 막대는 그 날 세션과 대화 비용을 더한 한 몫이다", () => {
    const {
      top: _top,
      rest_cost_usd: _rest,
      ...plain
    } = bucket("2026-10-23", [], "7", { conversation_cost_usd: "3" });
    const old = response([], [plain]);
    delete old.top;
    withPlatform(
      <UsageCostTrend series={old} split="agent" restCount={0} days={7} />,
    );
    expect(
      document
        .querySelector('[data-slot="bar-chart-plot"] button')
        ?.getAttribute("aria-label"),
    ).toContain(" · $10.00");
    // One part is the whole: there is nothing to pick.
    expect(names()).toEqual([]);
  });

  test("이름 없는 몫과 삭제된 에이전트, 볼 수 없는 에이전트는 회색 나머지와 섞이지 않고 제 색과 이름을 받는다", () => {
    withPlatform(
      <UsageCostTrend
        series={response(
          [
            name("k0", "triage-bot"),
            { key: "k1", label: null, kind: "deleted", cost_usd: "0" },
            { key: null, label: null, kind: "none", cost_usd: "0" },
            { key: null, label: null, kind: "hidden", cost_usd: "0" },
          ],
          [bucket("2026-10-24", ["4", "3", "2", "1"], "1")],
        )}
        split="agent"
        restCount={2}
        days={7}
      />,
    );
    expect(names()).toEqual([
      "모두",
      "triage-bot$4.00",
      "삭제된 에이전트$3.00",
      "이름 없음$2.00",
      "볼 수 없는 에이전트$1.00",
      "나머지 2개$1.00",
    ]);
    const stack = document.querySelector('[data-slot="bar-chart-stack"]');
    expect(
      [...(stack?.children ?? [])].map((part) =>
        part.getAttribute("data-series"),
      ),
      // The day read is hatched over its parts.
    ).toEqual(["1", "2", "3", "4", "rest", null]);
  });

  test("보고 안 된 날은 조각 수와 무관하게 그 날 막대 전체에 빗금 한 겹을 덮고 조각 색은 그대로다", () => {
    withPlatform(
      <UsageCostTrend
        series={response(FOUR, [
          bucket("2026-10-23", ["10", "5", "3", "2"], "20"),
          bucket("2026-10-24", ["10", "5", "3", "2"], "20", {
            cost_complete: false,
          }),
          bucket("2026-10-25", ["20", "0", "0", "0"], "0", {
            conversation_cost_complete: false,
          }),
        ])}
        split="agent"
        restCount={3}
        days={7}
      />,
    );
    const hatches = [
      ...document.querySelectorAll('[data-slot="bar-chart-stack"]'),
    ].map((stack) => stack.querySelectorAll('[data-slot="bar-chart-hatch"]'));
    expect(hatches.map((layer) => layer.length)).toEqual([0, 1, 1]);
    const [, second] = document.querySelectorAll(
      '[data-slot="bar-chart-stack"]',
    );
    // The layer sits over the bar, after the five parts, and the parts keep their hues.
    expect(
      [...(second?.children ?? [])].map((part) =>
        part.getAttribute("data-series"),
      ),
    ).toEqual(["1", "2", "3", "4", "rest", null]);
    expect(second?.lastElementChild?.className).toContain(
      "var(--werft-chart-hatch)",
    );
    const bars = document.querySelectorAll(
      '[data-slot="bar-chart-plot"] button',
    );
    expect(bars[1]?.getAttribute("aria-label")?.split("\n")[0]).toBe(
      "10/24 · $40.00 · 아직 세는 중 · 보고 안 된 비용 있음",
    );
  });

  test("표 보기에서 보고 안 된 날 줄의 날짜 칸에 '보고 안 됨'이 적힌다(세 언어)", async () => {
    const user = await setupUser();
    const expected = { ko: "보고 안 됨", en: "not reported", ja: "未報告" };
    for (const locale of ["ko", "en", "ja"] as const) {
      const { getByRole, unmount } = withPlatform(
        <UsageCostTrend
          series={response(
            [name("k0", "triage-bot")],
            [
              bucket("2026-10-23", ["4"], "0"),
              bucket("2026-10-24", ["2"], "0", { cost_complete: false }),
            ],
          )}
          split="agent"
          restCount={0}
          days={7}
        />,
        locale,
      );
      await user.click(
        getByRole("button", {
          name: { ko: "표", en: "Table", ja: "表" }[locale],
        }),
      );
      const rows = within(getByRole("table")).getAllByRole("row");
      const when = (row: HTMLElement | undefined) =>
        row?.querySelector('[role="cell"] span')?.textContent;
      // Newest first: the partial day is the first row after the head.
      expect(when(rows[1])).toBe(`10/24 · ${expected[locale]}`);
      expect(when(rows[2])).toBe("10/23");
      unmount();
    }
  });

  test("필터로 하나만 남으면 그 이름이 계열 1 색 막대이고, 고를 이름 단추는 없다", () => {
    withPlatform(
      <UsageCostTrend
        series={response(
          [name("k0", "triage-bot")],
          [
            bucket("2026-10-23", ["4"], "0"),
            bucket("2026-10-24", ["2"], "0", { cost_complete: false }),
          ],
        )}
        split="agent"
        restCount={0}
        days={7}
      />,
    );
    expect(stacks()).toEqual(["100.0%", "50.0%"]);
    const parts = [
      ...document.querySelectorAll('[data-slot="bar-chart-stack"]'),
    ].map((stack) =>
      [...stack.children].map((part) => part.getAttribute("data-series")),
    );
    // The hatch layer of the partial day carries no series.
    expect(parts).toEqual([["1"], ["1", null]]);
    const bars = document.querySelectorAll(
      '[data-slot="bar-chart-plot"] button',
    );
    expect(bars[1]?.getAttribute("data-partial")).toBe("true");
    // One name: no part lines under the total.
    expect(bars[1]?.getAttribute("aria-label")).toBe(
      "10/24 · $2.00 · 아직 세는 중 · 보고 안 된 비용 있음",
    );
    expect(names()).toEqual([]);
    expect(
      document
        .querySelector('[data-slot="bar-chart-stack"] [data-series="1"]')
        ?.className.split(" "),
    ).toContain("bg-series-1");
    expect(
      document.querySelector('[data-slot="bar-chart-plot"] .bg-chart-mark'),
    ).toBeNull();
  });

  test("24시간은 시간 묶음이고, 그래프 이름이 기간을 24시간이라 적는다", () => {
    const since = Date.parse("2026-10-24T03:00:00.000Z");
    withPlatform(
      <UsageCostTrend
        series={response(
          FOUR,
          Array.from({ length: 24 }, (_, hour) =>
            bucket("2026-10-24", ["1", "0", "0", "0"], "0", {
              since: new Date(since + hour * 3_600_000).toISOString(),
              days: 1,
            }),
          ),
          "hour",
        )}
        split="model"
        days={1}
      />,
    );
    const chart = document.querySelector('[data-slot="bar-chart"]');
    expect(chart?.getAttribute("aria-label")).toBe(
      "비용 추이 · 모델별, 24시간",
    );
    expect(
      document.querySelectorAll('[data-slot="bar-chart-plot"] button').length,
    ).toBe(24);
    expect(
      document
        .querySelector('[data-slot="bar-chart-plot"] button')
        ?.getAttribute("aria-label")
        ?.startsWith("03:00 · "),
    ).toBe(true);
  });

  test("90일 표는 13줄이 새것부터이고 마지막(첫 묶음) 줄은 6일, 머리 줄은 굴리는 상자 안에 붙어 있다", async () => {
    const user = await setupUser();
    const until = Date.parse("2026-10-25T00:00:00.000Z");
    const weeks = Array.from({ length: 13 }, (_, index) => {
      const end = until - (12 - index) * 7 * DAY_MS;
      const days = index === 0 ? 6 : 7;
      const start = end - days * DAY_MS;
      return bucket(
        new Date(start).toISOString().slice(0, 10),
        ["7", "0", "0", "0"],
        "1",
        {
          since: new Date(start).toISOString(),
          until: new Date(end).toISOString(),
          days,
        },
      );
    });
    const { getByRole } = withPlatform(
      <UsageCostTrend
        series={response(FOUR, weeks, "week")}
        split="agent"
        restCount={5}
        days={90}
      />,
    );
    await user.click(getByRole("button", { name: "표" }));
    const table = getByRole("table", { name: "비용 추이 · 에이전트별, 90일" });
    const rows = within(table).getAllByRole("row");
    // The head row and 13 weeks.
    expect(rows.length).toBe(14);
    expect(
      within(rows[0] as HTMLElement)
        .getAllByRole("columnheader")
        .map((cell) => cell.textContent),
    ).toEqual([
      "때",
      "합계",
      "triage-bot",
      "deploy-bot",
      "review-bot",
      "docs-bot",
      "나머지 5개",
    ]);
    const firstCell = (row: HTMLElement) =>
      within(row).getAllByRole("cell")[0]?.querySelector("span")?.textContent;
    expect(firstCell(rows[1] as HTMLElement)).toBe("10/18–10/24 · 7일");
    expect(firstCell(rows[13] as HTMLElement)).toBe("7/27–8/1 · 6일");
    expect(
      within(rows[1] as HTMLElement)
        .getAllByRole("cell")
        .map((cell) => cell.textContent)
        .slice(1),
    ).toEqual(["$8.00", "$7.00", "$0.00", "$0.00", "$0.00", "$1.00"]);
    const head = rows[0] as HTMLElement;
    expect(head.className.split(" ")).toContain("sticky");
    expect(head.className.split(" ")).toContain("top-0");
    const box = table.closest('[data-slot="cost-trend-table"]');
    expect(box?.className.split(" ")).toContain("md:overflow-y-auto");
    expect(box?.contains(head)).toBe(true);
    // The note that sends the reader to the day counts stays under the table.
    expect(box?.nextElementSibling?.textContent).toBe(
      "7일씩 묶었습니다. 마지막 묶음이 오늘까지이고, 첫 묶음은 더 짧을 수 있습니다(표에 날 수). 추정값이라 모델 회사의 청구액과 다를 수 있습니다.",
    );
  });

  test("휴대폰의 30일 표는 7일씩 묶고, 줄을 펴면 그 7일이 새것부터 날마다 나온다", async () => {
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: true,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
    try {
      const user = await setupUser();
      const days = Array.from({ length: 30 }, (_, index) =>
        bucket(`2026-09-${String(index + 1).padStart(2, "0")}`, [], `${index}`),
      );
      const { getByRole } = withPlatform(
        <UsageCostTrend
          series={response([], days)}
          split="total"
          restCount={0}
          days={30}
        />,
      );
      await user.click(getByRole("button", { name: "표" }));
      const [, ...rows] = within(getByRole("table")).getAllByRole("row");
      expect(rows.length).toBe(5);
      const newest = rows[0] as HTMLElement;
      expect(newest.textContent).toContain("9/24–9/30");
      expect(newest.textContent).toContain("$182.00");
      const list = newest.querySelector("[hidden]") as HTMLElement;
      await user.click(within(newest).getByRole("button"));
      expect(list.hidden).toBe(false);
      expect([...list.children].map((line) => line.textContent)).toEqual(
        [30, 29, 28, 27, 26, 25, 24].map((day) => `9/${day}$${day - 1}.00`),
      );
    } finally {
      window.matchMedia = original;
    }
  });

  test("펼침 단추와 이름 목록은 표가 이름 열을 접는 바로 그 폭에서 나타난다", async () => {
    const user = await setupUser();
    const { getByRole } = withPlatform(
      <UsageCostTrend
        series={response(FOUR, [
          bucket("2026-10-24", ["4", "3", "2", "1"], "5"),
        ])}
        split="agent"
        restCount={9}
        days={7}
      />,
    );
    await user.click(getByRole("button", { name: "표" }));
    const table = document.querySelector<HTMLElement>("[data-narrow-at]");
    const at = table?.getAttribute("data-narrow-at");
    expect(at).toBeTruthy();
    const slots = [
      document.querySelector("button[aria-expanded]"),
      document.querySelector('[data-slot="cost-trend-names"]'),
    ].map((el) => el?.closest('[data-slot="grid-table-narrow-only"]'));
    expect(slots.every((slot) => slot !== null && slot !== undefined)).toBe(
      true,
    );
    // Both come from the table's own narrow width, not a width of their own.
    for (const slot of slots)
      expect(slot?.className).toContain(`width<${at}px`);
  });

  test("펼침 단추의 누르는 자리는 쉐브론만이 아니라 날짜 줄 전체다", async () => {
    const user = await setupUser();
    const { getByRole } = withPlatform(
      <UsageCostTrend
        series={response(FOUR, [
          bucket("2026-10-24", ["4", "3", "2", "1"], "5"),
        ])}
        split="agent"
        restCount={9}
        days={7}
      />,
    );
    await user.click(getByRole("button", { name: "표" }));
    const open = document.querySelector<HTMLButtonElement>(
      "button[aria-expanded]",
    );
    // The button's ::after fills the date line, which is its positioned box.
    expect(open?.className.split(" ")).toContain("after:absolute");
    expect(open?.className.split(" ")).toContain("after:inset-0");
    const line = open?.closest("span.relative");
    expect(line?.textContent).toContain("10/24");
  });

  test("좁은 표의 줄은 때와 합계만 두고, 누르면 이름과 값을 펼친다", async () => {
    const user = await setupUser();
    const { getByRole } = withPlatform(
      <UsageCostTrend
        series={response(FOUR, [
          bucket("2026-10-24", ["4", "3", "2", "1"], "5"),
        ])}
        split="agent"
        restCount={9}
        days={7}
      />,
    );
    await user.click(getByRole("button", { name: "표" }));
    const open = document.querySelector<HTMLButtonElement>(
      "button[aria-expanded]",
    );
    const names = document.querySelector<HTMLElement>(
      '[data-slot="cost-trend-names"]',
    );
    expect(open?.getAttribute("aria-expanded")).toBe("false");
    expect(names?.hidden).toBe(true);
    expect(open?.getAttribute("aria-controls")).toBe(names?.id ?? "");
    await user.click(open as HTMLButtonElement);
    expect(open?.getAttribute("aria-expanded")).toBe("true");
    expect(names?.hidden).toBe(false);
    expect(
      [...(names?.children ?? [])].map((pair) => pair.textContent),
    ).toEqual([
      "triage-bot$4.00",
      "deploy-bot$3.00",
      "review-bot$2.00",
      "docs-bot$1.00",
      "나머지 9개$5.00",
    ]);
    // The name columns go on a narrow table, the dates and total stay.
    const hidden = [
      ...document.querySelectorAll('[data-slot="grid-table-row"] [role=cell]'),
    ].map((cell) => cell.getAttribute("data-hide-narrow"));
    expect(hidden).toEqual([
      null,
      null,
      "true",
      "true",
      "true",
      "true",
      "true",
    ]);
  });

  test("나머지 수를 모르면 '나머지'만 적는다", () => {
    withPlatform(
      <UsageCostTrend
        series={response(FOUR, [
          bucket("2026-10-24", ["4", "3", "2", "1"], "5"),
        ])}
        split="team"
        days={7}
      />,
      "en",
    );
    expect(names().at(-1)).toBe("Others$5.00");
    expect(
      document
        .querySelector('[data-slot="bar-chart"]')
        ?.getAttribute("aria-label"),
    ).toBe("Cost over time by team, 7 days");
  });

  describe("y축 눈금", () => {
    const one = (cost: string) =>
      bucket("2026-10-25", ["0", "0", "0", "0"], cost);

    test("비용이 $0.01보다 작아도 y축 눈금이 서로 다르다", () => {
      withPlatform(
        <UsageCostTrend
          series={response(FOUR, [
            bucket("2026-10-24", ["0", "0", "0", "0"], "0.000084"),
            one("0.000336"),
          ])}
          split="agent"
          days={7}
        />,
      );
      expect(ticks()).toEqual([
        "$0.0004",
        "$0.0003",
        "$0.0002",
        "$0.0001",
        "$0",
      ]);
    });

    test("$0.01보다 작은 눈금은 그 눈금의 소수 자리까지 적고, 꼭대기는 최댓값을 올린 한 눈금이다", () => {
      withPlatform(
        <UsageCostTrend
          series={response(FOUR, [
            bucket("2026-10-24", ["0", "0", "0", "0"], "0.0001"),
            one("0.00056"),
          ])}
          split="agent"
          days={7}
        />,
      );
      expect(ticks()).toEqual(["$0.0006", "$0.0004", "$0.0002", "$0"]);
    });

    test("$0.01부터 $20 미만도 눈금이 서로 다르다", () => {
      for (const [cost, want] of [
        ["0.01", ["$0.010", "$0.005", "$0"]],
        ["0.03", ["$0.03", "$0.02", "$0.01", "$0.00"]],
        ["0.07", ["$0.08", "$0.06", "$0.04", "$0.02", "$0.00"]],
        ["5.10", ["$6", "$4", "$2", "$0"]],
      ] as const) {
        const { unmount } = withPlatform(
          <UsageCostTrend
            series={response(FOUR, [one(cost)])}
            split="agent"
            days={7}
          />,
        );
        expect(ticks()).toEqual([...want]);
        unmount();
      }
    });

    test("하루 최대 $5는 $2 단위의 정수 눈금이다(1달러 단위부터 정수)", () => {
      withPlatform(
        <UsageCostTrend
          series={response(FOUR, [one("5.00")])}
          split="agent"
          days={7}
        />,
      );
      expect(ticks()).toEqual(["$6", "$4", "$2", "$0"]);
    });

    test("비용이 0이면 $0.50 한 칸의 센트 눈금이다", () => {
      withPlatform(
        <UsageCostTrend
          series={response(FOUR, [one("0")])}
          split="agent"
          days={7}
        />,
      );
      expect(ticks()).toEqual(["$0.50", "$0.00"]);
    });

    test("하루 최대 $2는 $0.50 단위의 센트 눈금이다", () => {
      withPlatform(
        <UsageCostTrend
          series={response(FOUR, [one("2.00")])}
          split="agent"
          days={7}
        />,
      );
      expect(ticks()).toEqual(["$2.00", "$1.50", "$1.00", "$0.50", "$0.00"]);
    });

    test("1·2·5 단위에 눈금 네 칸 안이라, 하루 최대 $25면 꼭대기가 $30다", () => {
      withPlatform(
        <UsageCostTrend
          series={response(FOUR, [
            bucket("2026-10-24", ["0", "0", "0", "0"], "9.00"),
            one("25.00"),
          ])}
          split="agent"
          days={7}
        />,
      );
      expect(ticks()).toEqual(["$30", "$20", "$10", "$0"]);
    });

    test("$1 이상은 정수 눈금이고, 꼭대기는 최댓값을 올린 한 눈금이다", () => {
      withPlatform(
        <UsageCostTrend
          series={response(FOUR, [
            bucket("2026-10-24", ["0", "0", "0", "0"], "12.00"),
            one("57.10"),
          ])}
          split="agent"
          days={7}
        />,
      );
      expect(ticks()).toEqual(["$60", "$40", "$20", "$0"]);
    });

    test("주 묶음처럼 천 달러를 넘는 눈금은 천 단위를 쉼표로 끊는다", () => {
      withPlatform(
        <UsageCostTrend
          series={response(FOUR, [one("12345.00")], "week")}
          split="agent"
          days={90}
        />,
      );
      expect(ticks()).toEqual(["$15,000", "$10,000", "$5,000", "$0"]);
    });
  });
});
