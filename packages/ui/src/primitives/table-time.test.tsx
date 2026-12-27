import { describe, expect, setSystemTime, spyOn, test } from "bun:test";

import { setupDom, setupUser } from "../test-support/dom.ts";
import { inTimeZone } from "../test-support/time-zone.ts";

const { act, render, waitFor } = await setupDom();
// Radix decides at import time whether a DOM exists; see test-support/dom.ts.
const { TableDay, TableTime } = await import("./table-time.tsx");

const NOW = Date.parse("2026-11-11T14:42:00+09:00");
const AT = "2026-11-11T09:42:00+09:00";
const OLDER = "2026-11-09T09:42:00+09:00";

describe("TableTime", () => {
  test("표 칸에는 오늘 시각을, 설명에는 상대 시각을 둔다", () => {
    const { container } = render(<TableTime value={AT} now={NOW} />);
    const time = container.querySelector("time");
    expect(time?.getAttribute("datetime")).toBe(AT);
    expect(time?.getAttribute("data-slot")).toBe("table-time");
    expect(time?.tabIndex).toBe(0);
    expect(time?.textContent).toBe("오늘 09:42");
    expect(
      document.getElementById(time?.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toBe("5시간 전");
  });

  test("어제와 그보다 앞은 서울 날짜로 가른다", () => {
    const yesterday = render(
      <TableTime value="2026-11-10T14:59:00.000Z" now={NOW} />,
    );
    expect(yesterday.container.querySelector("time")?.textContent).toBe(
      "어제 23:59",
    );
    const older = render(<TableTime value={OLDER} now={NOW} />);
    expect(older.container.querySelector("time")?.textContent).toBe(
      "11월 9일 09:42",
    );
  });

  test("브라우저 시간대의 날짜와 시각으로 적는다", async () => {
    // 2026-11-10 19:42 and 2026-11-11 00:42 in New York.
    await inTimeZone("America/New_York", () => {
      const { container } = render(<TableTime value={AT} now={NOW} />);
      expect(container.querySelector("time")?.textContent).toBe("어제 19:42");
    });
  });

  test("영어와 일본어도 같은 형식 규칙을 따른다", () => {
    const en = render(<TableTime value={AT} locale="en" now={NOW} />);
    expect(en.container.querySelector("time")?.textContent).toBe("Today 09:42");
    const enOlder = render(<TableTime value={OLDER} locale="en" now={NOW} />);
    expect(enOlder.container.querySelector("time")?.textContent).toBe(
      "Nov 9, 09:42",
    );
    const ja = render(<TableTime value={AT} locale="ja" now={NOW} />);
    expect(ja.container.querySelector("time")?.textContent).toBe("今日 9:42");
    const jaOlder = render(<TableTime value={OLDER} locale="ja" now={NOW} />);
    expect(jaOlder.container.querySelector("time")?.textContent).toBe(
      "11月9日 9:42",
    );
  });

  test("Tab으로 닿으면 상대 시각이 열린다", async () => {
    const user = await setupUser();
    const { container } = render(<TableTime value={AT} now={NOW} />);
    await user.tab();
    expect(document.activeElement === container.querySelector("time")).toBe(
      true,
    );
    await waitFor(() =>
      expect(
        document.querySelector('[data-slot="popover-content"]')?.textContent,
      ).toBe("5시간 전"),
    );
  });

  test("어제 행의 설명도 칸과 같은 말투다(en)", () => {
    const yesterday = "2026-11-10T17:31:00+09:00";
    const en = render(<TableTime value={yesterday} locale="en" now={NOW} />);
    const time = en.container.querySelector("time");
    expect(time?.textContent).toBe("Yesterday 17:31");
    expect(
      document.getElementById(time?.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toBe("Yesterday 17:31");
  });

  test.each([
    ["ko", "오늘 09:42", "11월 9일", "11월 9일 09:42"],
    ["en", "Today 09:42", "Nov 9", "Nov 9, 09:42"],
    ["ja", "今日 9:42", "11月9日", "11月9日 9:42"],
  ] as const)(
    "dateAlone drops the clock from an older day and keeps it in the hover (%s)",
    (locale, today, older, hover) => {
      const cell = (value: string) => {
        const { container } = render(
          <TableTime value={value} locale={locale} now={NOW} dateAlone />,
        );
        const time = container.querySelector("time");
        return [
          time?.textContent,
          document.getElementById(time?.getAttribute("aria-describedby") ?? "")
            ?.textContent,
        ];
      };
      expect(cell(AT)[0]).toBe(today);
      expect(cell(OLDER)).toEqual([older, hover]);
    },
  );

  test("a day heads its rows, which then say the clock alone and the day in the hover", () => {
    setSystemTime(new Date(NOW));
    try {
      const { container } = render(
        <table>
          <tbody>
            <TableDay value={AT} columns={2} />
            <tr>
              <td>
                <TableTime value={AT} clockAlone />
              </td>
            </tr>
            <TableDay value={OLDER} locale="en" columns={2} />
          </tbody>
        </table>,
      );
      const days = [...container.querySelectorAll("th")];
      expect(
        days.map((day) => [day.textContent, day.scope, day.colSpan]),
      ).toEqual([
        ["오늘", "rowgroup", 2],
        ["Nov 9", "rowgroup", 2],
      ]);
      const time = container.querySelector("time");
      expect(time?.textContent).toBe("09:42");
      expect(
        document.getElementById(time?.getAttribute("aria-describedby") ?? "")
          ?.textContent,
      ).toBe("오늘 09:42");
    } finally {
      setSystemTime();
    }
  });

  test("열어 둔 화면은 서울 자정에 오늘을 어제로 바꾸고, 칸이 여럿이어도 timer는 하나다", async () => {
    // 2026-12-17 23:59:00 in Seoul.
    setSystemTime(new Date("2026-12-17T14:59:00.000Z"));
    const timers: { readonly wake: () => void; readonly ms: number }[] = [];
    const schedule = spyOn(globalThis, "setTimeout").mockImplementation(((
      wake: () => void,
      ms: number,
    ) => {
      timers.push({ wake, ms });
      return 0;
    }) as unknown as typeof setTimeout);
    try {
      const view = render(
        <>
          <TableTime value="2026-12-17T14:00:00.000Z" />
          <TableTime value="2026-12-16T14:00:00.000Z" locale="en" />
        </>,
      );
      const [first, second] = view.container.querySelectorAll("time");
      expect(first?.textContent).toBe("오늘 23:00");
      expect(second?.textContent).toBe("Yesterday 23:00");
      const midnight = timers.filter((timer) => timer.ms === 60_000);
      expect(midnight.length).toBe(1);

      setSystemTime(new Date("2026-12-17T15:00:00.000Z"));
      await act(async () => {
        midnight[0]?.wake();
      });
      expect(first?.textContent).toBe("어제 23:00");
      expect(second?.textContent).toBe("Dec 16, 23:00");
      expect(timers.at(-1)?.ms).toBe(3_600_000);
    } finally {
      schedule.mockRestore();
      setSystemTime();
    }
  });

  test("칸이 남아 있으면 자정 timer를 두고, 마지막 칸이 사라지면 거둔다", () => {
    // 2026-12-17 23:00 in Seoul: the timer is the one set an hour out.
    setSystemTime(new Date("2026-12-17T14:00:00.000Z"));
    const ids: number[] = [];
    const cleared: unknown[] = [];
    const schedule = spyOn(globalThis, "setTimeout").mockImplementation(((
      _wake: () => void,
      ms: number,
    ) => {
      if (ms !== 3_600_000) return -1;
      ids.push(ids.length + 1000);
      return ids.at(-1);
    }) as unknown as typeof setTimeout);
    const clear = spyOn(globalThis, "clearTimeout").mockImplementation(((
      id: unknown,
    ) => {
      cleared.push(id);
    }) as unknown as typeof clearTimeout);
    try {
      const first = render(<TableTime value={AT} now={NOW} />);
      const second = render(<TableTime value={OLDER} now={NOW} />);
      expect(ids.length).toBe(1);
      first.unmount();
      expect(cleared).not.toContain(ids[0]);
      second.unmount();
      expect(cleared).toContain(ids[0]);
    } finally {
      schedule.mockRestore();
      clear.mockRestore();
      setSystemTime();
    }
  });
});
