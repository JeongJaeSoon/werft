import { describe, expect, test } from "bun:test";
import type { ApiClient } from "@werft-ai/client";
import { setupDom, setupUser } from "@werft-ai/ui/test-support/dom";
import type { ComponentProps, ReactNode } from "react";

const { render } = await setupDom();
const { WerftProvider } = await import("../../provider.tsx");
const { QueueHistoryChart, historyRows, lastMinutes, seriesPath } =
  await import("./queue-history.tsx");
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
      seats={{ used: 4, limit: 10 }}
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
    expect(seriesPath([2, null, 1, 0], 2)).toBe(
      "M0.5 0.00h0M2.5 50.00h0L3.5 100.00",
    );
    expect(seriesPath([null, null], 2)).toBe("");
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
      view.getByRole("img", {
        name: "지난 24시간의 실행 자리. 지금 쓰는 자리 3, 줄 선 세션 6, 가장 길었던 줄 6.",
      }),
    ).toBeTruthy();
    expect(view.container.querySelectorAll("tbody tr")).toHaveLength(24);
    expect(view.getByText("4 / 10")).toBeTruthy();
    view.unmount();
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

  test("says nothing is recorded yet rather than drawing an empty plot", () => {
    const { container, getByText } = chart({ history: day([], null) });
    expect(getByText(QUEUE_HISTORY_MESSAGES.ko.empty)).toBeTruthy();
    expect(container.querySelector("svg[role=img]")).toBeNull();
  });

  test("while it is read there is neither a plot nor words that nothing was recorded", () => {
    const { container, queryByText } = chart({ seats: undefined });
    expect(container.querySelector("svg[role=img]")).toBeNull();
    expect(queryByText(QUEUE_HISTORY_MESSAGES.ko.empty)).toBeNull();
  });

  test("seats that could not be read leave no figure behind", () => {
    const { queryByText } = chart({ history: day([1]), seats: null });
    expect(queryByText(QUEUE_HISTORY_MESSAGES.ko.figure)).toBeNull();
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
