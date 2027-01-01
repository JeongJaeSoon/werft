import { describe, expect, test } from "bun:test";
import type { ApiClient } from "@werft-ai/client";
import { setupDom, setupUser } from "@werft-ai/ui/test-support/dom";
import type { ComponentProps, ReactNode } from "react";

const { fireEvent, render } = await setupDom();
const { WerftProvider } = await import("../../provider.tsx");
const { QueueHistoryChart, historyRows, lastMinutes } = await import(
  "./queue-history.tsx"
);
const { trendPath } = await import("./usage-trend.tsx");
const { QUEUE_HISTORY_MESSAGES } = await import("./queue-history-messages.ts");

const DAY = 1440;

function withPlatform(node: ReactNode, locale: "ko" | "en" | "ja" = "ko") {
  return render(
    <WerftProvider
      client={{} as ApiClient}
      locale={locale}
      renderLink={({ children }) => children}
    >
      {node}
    </WerftProvider>,
  );
}

function chart(
  props: Partial<ComponentProps<typeof QueueHistoryChart>>,
  locale?: "ko" | "en" | "ja",
) {
  return withPlatform(
    <QueueHistoryChart
      history={undefined}
      span="hour"
      onSpanChange={() => {}}
      {...props}
    />,
    locale,
  );
}

/** A day of samples: `inLine` at the end, the rest of the day as given. */
function day(tail: readonly (number | null)[], rest: number | null = null) {
  const lead = Array<number | null>(DAY - tail.length).fill(rest);
  const inLine = [...lead, ...tail];
  return {
    from: "2026-12-06T00:00:00.000Z",
    minute_sec: 60 as const,
    sessions_in_line: inLine,
    execution_slots_used: inLine.map((v) => (v === null ? null : 3)),
    execution_slot_limit: inLine.map((v) => (v === null ? null : 4)),
  };
}

describe("the seats line", () => {
  test("a minute with no sample breaks the line; a lone minute is a dot", () => {
    expect(trendPath([2, null, 1, 0], 2)).toBe("M0 0.00h0M2 50.00L3 100.00");
    expect(trendPath([null, null], 2)).toBe("");
    expect(trendPath([1], 2)).toBe("M0.5 50.00h0");
  });

  test("the last hour is the day's last 60 minutes, starting at their time", () => {
    const hour = lastMinutes(day([9]), 60);
    expect(hour.from).toBe("2026-12-06T23:00:00.000Z");
    expect(hour.sessions_in_line).toHaveLength(60);
    expect(hour.execution_slots_used).toHaveLength(60);
    expect(hour.execution_slot_limit).toHaveLength(60);
    expect(hour.sessions_in_line.at(-1)).toBe(9);
    expect(lastMinutes(hour, DAY)).toEqual(hour);
  });

  test("a table row holds its minutes' most seats, longest line, last seat count and gaps", () => {
    const rows = historyRows(day([5, null, 7], 2), 60);
    expect(rows).toHaveLength(24);
    expect(rows[0]).toEqual({
      at: "2026-12-06T00:00:00.000Z",
      used: 3,
      inLine: 2,
      limit: 4,
      unrecorded: 0,
    });
    expect(rows[23]).toMatchObject({ inLine: 7, limit: 4, unrecorded: 1 });
    expect(historyRows(day([], null), 60)[5]).toMatchObject({
      used: null,
      inLine: null,
      limit: null,
      unrecorded: 60,
    });
  });
});

describe("QueueHistoryChart", () => {
  test("draws both lines over the span, a minute no pass recorded left blank", () => {
    const history = day([3, null, null, 6]);
    const view = chart({ history, span: "day" });
    const lines = (from: ParentNode) =>
      ["used", "in-line"].map(
        (name) =>
          from
            .querySelector(`[data-series="${name}"]`)
            ?.getAttribute("d")
            ?.match(/M/g)?.length,
      );
    // Before the tail nothing was recorded: one dot, then a gap, then one.
    expect(lines(view.container)).toEqual([2, 2]);
    expect(
      view.getByRole("slider", {
        name: "지난 24시간의 실행 자리. 지금 사용 중인 자리 3, 대기 중인 세션 6, 최대 대기 수 6.",
      }),
    ).toBeTruthy();
    expect(view.container.querySelectorAll("tbody tr")).toHaveLength(24);
    // Named only where there is one.
    const gaps = "빈칸: 기록 없음";
    expect(view.getByText(gaps)).toBeTruthy();
    view.unmount();
    const whole = chart({ history: day([1], 1) });
    expect(whole.queryByText(gaps)).toBeNull();
    whole.unmount();
    // Told apart without colour: one of the two is dashed.
    const hour = chart({ history });
    expect(
      hour.container
        .querySelector('[data-series="in-line"]')
        ?.getAttribute("stroke-dasharray"),
    ).toBeTruthy();
    expect(
      hour.container
        .querySelector('[data-series="used"]')
        ?.getAttribute("stroke-dasharray"),
    ).toBeNull();
    expect(hour.container.querySelectorAll("tbody tr")).toHaveLength(6);
  });

  test("the span is asked for, and the pressed one is the one shown", async () => {
    const asked: string[] = [];
    const { getByRole } = chart({
      history: day([1]),
      onSpanChange: (span) => asked.push(span),
    });
    await (await setupUser()).click(getByRole("button", { name: "24시간" }));
    expect(asked).toEqual(["day"]);
  });

  const clock = (iso: string) => {
    const at = new Date(iso);
    return [at.getHours(), at.getMinutes()]
      .map((part) => String(part).padStart(2, "0"))
      .join(":");
  };

  test("the keys read each minute of the hour, each ten of the day, and a gap as not recorded", () => {
    const history = day([null, 6], 1);
    const view = chart({ history });
    const press = (key: string) => {
      const seats = view.getByRole("slider");
      fireEvent.keyDown(seats, { key });
      return seats.getAttribute("aria-valuetext");
    };
    expect(press("End")).toBe(
      `${clock("2026-12-06T23:59:00.000Z")}, 사용 중인 자리 3, 대기 중인 세션 6, 전체 자리 4`,
    );
    expect(press("ArrowLeft")).toBe(
      `${clock("2026-12-06T23:58:00.000Z")}, 사용 중인 자리 기록 없음, 대기 중인 세션 기록 없음, 전체 자리 기록 없음`,
    );
    expect(press("Home")).toStartWith(clock("2026-12-06T23:00:00.000Z"));
    view.unmount();
    const whole = chart({ history, span: "day" });
    const seats = whole.getByRole("slider");
    fireEvent.keyDown(seats, { key: "Home" });
    fireEvent.keyDown(seats, { key: "ArrowRight" });
    expect(seats.getAttribute("aria-valuetext")).toStartWith(
      clock("2026-12-06T00:10:00.000Z"),
    );
  });

  test("names the span's longest line and when it was, or that there was none", () => {
    const early = day([3, 2], 0);
    early.sessions_in_line[120] = 7;
    const longest = (props: Parameters<typeof chart>[0]) => {
      const view = chart(props);
      const said = [...view.container.querySelectorAll("li")].at(-1);
      const text = said?.textContent;
      view.unmount();
      return text;
    };
    expect(longest({ history: early })).toBe(
      `최대 대기 수 3개 · ${clock("2026-12-06T23:58:00.000Z")}`,
    );
    expect(longest({ history: early, span: "day" })).toBe(
      `최대 대기 수 7개 · ${clock("2026-12-06T02:00:00.000Z")}`,
    );
    expect(longest({ history: day([0], 0) })).toBe("최대 대기 수 0개");
  });

  test("says nothing is recorded yet rather than drawing an empty plot", () => {
    const { container, getByText } = chart({ history: day([], null) });
    expect(getByText(QUEUE_HISTORY_MESSAGES.ko.empty)).toBeTruthy();
    expect(container.querySelector("[role=slider]") === null).toBe(true);
  });

  test("while it is read there is neither a plot nor words that nothing was recorded", () => {
    const { container, queryByText } = chart({});
    expect(container.querySelector("[role=slider]") === null).toBe(true);
    expect(queryByText(QUEUE_HISTORY_MESSAGES.ko.empty)).toBeNull();
  });

  test("speaks the provider's locale", () => {
    for (const locale of ["en", "ja"] as const) {
      const { getByRole, unmount } = chart({ history: day([1]) }, locale);
      expect(
        getByRole("region", { name: QUEUE_HISTORY_MESSAGES[locale].title }),
      ).toBeTruthy();
      unmount();
    }
  });
});
