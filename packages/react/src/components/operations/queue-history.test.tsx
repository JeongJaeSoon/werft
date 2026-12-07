import { describe, expect, test } from "bun:test";
import type { ApiClient } from "@werft-ai/client";
import { setupDom } from "@werft-ai/ui/test-support/dom";
import type { ReactNode } from "react";

const { render } = await setupDom();
const { WerftProvider } = await import("../../provider.tsx");
const { QueueHistoryChart, hourRows, plotTop, seriesPath } = await import(
  "./queue-history.tsx"
);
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

/** A day of samples: `inLine` at the end, the rest of the day as given. */
function day(
  tail: readonly (number | null)[],
  rest: number | null = null,
  slots = 4,
) {
  const lead = Array<number | null>(DAY - tail.length).fill(rest);
  const inLine = [...lead, ...tail];
  return {
    from: "2026-12-06T00:00:00.000Z",
    minute_sec: 60 as const,
    sessions_in_line: inLine,
    execution_slots_used: inLine.map((v) => (v === null ? null : 1)),
    execution_slot_limit: inLine.map((v) => (v === null ? null : slots)),
  };
}

describe("the queue history line", () => {
  test("a minute with no sample breaks the line; a lone minute is a dot", () => {
    expect(seriesPath([2, null, 1, 0], 2)).toBe(
      "M0.5 0.00h0M2.5 50.00h0L3.5 100.00",
    );
    expect(seriesPath([null, null], 2)).toBe("");
  });

  test("the top keeps room over the highest of either series", () => {
    expect(plotTop([null, 3], [4, null])).toBe(5);
    expect(plotTop([null], [null])).toBe(1);
  });

  test("each hour shows its highest wait, its last slot count and its gaps", () => {
    const rows = hourRows(day([5, null, 7], 2));
    expect(rows).toHaveLength(24);
    expect(rows[0]).toEqual({
      at: "2026-12-06T00:00:00.000Z",
      highest: 2,
      slots: 4,
      unrecorded: 0,
    });
    expect(rows[23]).toMatchObject({ highest: 7, slots: 4, unrecorded: 1 });
    const blank = hourRows(day([], null));
    expect(blank[5]).toMatchObject({
      highest: null,
      slots: null,
      unrecorded: 60,
    });
  });
});

describe("QueueHistoryChart", () => {
  test("draws the waits and the slots, a minute no pass recorded left blank", () => {
    const { container, getByRole } = withPlatform(
      <QueueHistoryChart history={day([3, null, null, 6])} />,
    );
    const inLine = container.querySelector('[data-series="in-line"]');
    const slots = container.querySelector('[data-series="slots"]');
    // Before the tail nothing was recorded: one dot, then a gap, then one.
    expect(inLine?.getAttribute("d")?.match(/M/g)).toHaveLength(2);
    expect(slots?.getAttribute("d")?.match(/M/g)).toHaveLength(2);
    expect(
      getByRole("img", {
        name: "최근 24시간 슬롯을 기다리는 세션 수. 지금 6, 가장 많을 때 6, 동시 실행 슬롯 4.",
      }),
    ).toBeTruthy();
    expect(container.querySelectorAll("tbody tr")).toHaveLength(24);
  });

  test("says nothing is recorded yet rather than drawing an empty plot", () => {
    const { container, getByText } = withPlatform(
      <QueueHistoryChart history={day([], null)} />,
    );
    expect(getByText(QUEUE_HISTORY_MESSAGES.ko.empty)).toBeTruthy();
    expect(container.querySelector("svg[role=img]")).toBeNull();
  });

  test("holds the plot's place while the history is read", () => {
    const { container } = withPlatform(
      <QueueHistoryChart history={undefined} />,
    );
    expect(container.querySelector("svg[role=img]")).toBeNull();
    expect(container.querySelector("[aria-busy=true]")).toBeTruthy();
  });

  test("speaks the provider's locale", () => {
    for (const locale of ["en", "ja"] as const) {
      const { getByText, unmount } = withPlatform(
        <QueueHistoryChart history={day([1])} />,
        locale,
      );
      expect(getByText(QUEUE_HISTORY_MESSAGES[locale].title)).toBeTruthy();
      unmount();
    }
  });
});
