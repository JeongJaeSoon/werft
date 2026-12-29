import { describe, expect, test } from "bun:test";

import { setupDom, setupUser } from "../test-support/dom.ts";

const { fireEvent, render } = await setupDom();
const { BarChart, fittedLabelIndexes, niceMax, xLabelBoxes } = await import(
  "./bar-chart.tsx"
);

const DATA = Array.from({ length: 30 }, (_, i) => ({
  x: `2026-10-${String(i + 1).padStart(2, "0")}`,
  y: 10 + i,
  partial: i === 12,
}));
const day = (x: string) => `${Number(x.slice(5, 7))}/${Number(x.slice(8))}`;
const tip = (d: { x: string; y: number }) => `${day(d.x)} · $${d.y}`;
const TIPS = DATA.map(tip);

function Chart() {
  return (
    <>
      <button type="button">앞</button>
      <BarChart
        data={DATA}
        label="일자별 비용, 30일"
        formatX={day}
        formatY={(y) => `$${Math.round(y)}`}
        formatTip={tip}
      />
    </>
  );
}

describe("BarChart", () => {
  test("차트 전체가 Tab 정지 하나이고 마지막 막대에서 시작한다", async () => {
    const user = await setupUser();
    const { getAllByRole, getByRole } = render(<Chart />);
    getByRole("button", { name: "앞" }).focus();
    await user.tab();
    const bars = getAllByRole("button").slice(1);
    expect(bars).toHaveLength(30);
    expect(bars.filter((bar) => bar.tabIndex === 0)).toHaveLength(1);
    expect(document.activeElement === bars[29]).toBe(true);
    await user.tab();
    expect(bars.includes(document.activeElement as HTMLElement)).toBe(false);
  });

  test("화살표·Home·End만으로 모든 막대의 툴팁을 읽는다", async () => {
    const user = await setupUser();
    const { getAllByRole, getByRole, container } = render(<Chart />);
    const bars = getAllByRole("button").slice(1);
    await user.click(getByRole("button", { name: "앞" }));
    await user.tab();
    expect(document.activeElement === bars[29]).toBe(true);
    const tipText = () =>
      container.querySelector("[data-slot=bar-chart-tip]")?.textContent;
    expect(tipText()).toBe(TIPS[29]);
    await user.keyboard("{Home}");
    const seen = [tipText()];
    for (let i = 1; i < 30; i += 1) {
      await user.keyboard("{ArrowRight}");
      seen.push(tipText());
    }
    expect(seen).toEqual(DATA.map(tip));
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement === bars[29]).toBe(true);
    await user.keyboard("{End}{ArrowLeft}");
    expect(document.activeElement === bars[28]).toBe(true);
  });

  test("포인터는 플롯 전체에서 가장 가까운 막대의 툴팁을 띄우고, 막대 버튼은 포인터를 받지 않는다", () => {
    const { container, getAllByRole } = render(<Chart />);
    const plot = container.querySelector(
      "[data-slot=bar-chart-plot]",
    ) as HTMLElement;
    plot.getBoundingClientRect = () =>
      ({ left: 100, width: 300, top: 0, height: 160 }) as DOMRect;
    const tipText = () =>
      container.querySelector("[data-slot=bar-chart-tip]")?.textContent;
    fireEvent.pointerMove(plot, { clientX: 100 + 10 * 15 + 3 });
    expect(tipText()).toBe(TIPS[15]);
    fireEvent.pointerDown(plot, { clientX: 399 });
    expect(tipText()).toBe(TIPS[29]);
    const tipBox = container.querySelector(
      "[data-slot=bar-chart-tip]",
    ) as HTMLElement;
    // Onto the tip keeps it; out of the chart hides it.
    fireEvent.pointerLeave(plot, { relatedTarget: tipBox });
    expect(tipBox.hidden).toBe(false);
    fireEvent.pointerLeave(
      container.querySelector("[data-slot=bar-chart]") as HTMLElement,
    );
    expect(tipBox.hidden).toBe(true);
    for (const bar of getAllByRole("button").slice(1)) {
      expect(bar.className).toContain("pointer-events-none");
    }
  });

  test("손가락으로 짚은 값은 손을 떼도 남고, 다른 곳을 눌러야 사라진다", () => {
    const { container } = render(
      <>
        <Chart />
        <p>밖</p>
      </>,
    );
    const chart = container.querySelector(
      "[data-slot=bar-chart]",
    ) as HTMLElement;
    const plot = container.querySelector(
      "[data-slot=bar-chart-plot]",
    ) as HTMLElement;
    plot.getBoundingClientRect = () =>
      ({ left: 100, width: 300, top: 0, height: 160 }) as DOMRect;
    const tipBox = container.querySelector(
      "[data-slot=bar-chart-tip]",
    ) as HTMLElement;
    fireEvent.pointerDown(plot, { clientX: 399, pointerType: "touch" });
    fireEvent.pointerUp(plot, { pointerType: "touch" });
    fireEvent.pointerLeave(chart, { pointerType: "touch" });
    expect(tipBox.hidden).toBe(false);
    expect(tipBox.textContent).toBe(TIPS[29] as string);
    fireEvent.pointerDown(container.querySelector("p") as HTMLElement, {
      pointerType: "touch",
    });
    expect(tipBox.hidden).toBe(true);
  });

  test("막대는 포인터가 그 위 어디를 누르든, 키보드로 눌러도 한 번 눌리고, 눌린 막대를 읽어 준다", async () => {
    const user = await setupUser();
    const pressed: string[] = [];
    const chart = (pickedBar: string | null) => (
      <BarChart
        data={DATA}
        label="일자별 비용, 30일"
        formatX={day}
        formatTip={tip}
        onPick={(x) => pressed.push(x)}
        pickedBar={pickedBar}
      />
    );
    const { container, getByRole, getAllByRole, rerender } = render(
      chart(null),
    );
    const plot = container.querySelector(
      "[data-slot=bar-chart-plot]",
    ) as HTMLElement;
    plot.getBoundingClientRect = () =>
      ({ left: 100, width: 300, top: 0, height: 160 }) as DOMRect;
    // On a phone the tip the finger brought up covers the bars it is let go on.
    fireEvent.pointerDown(plot, { clientX: 100 + 10 * 15 + 3 });
    fireEvent.click(
      container.querySelector("[data-slot=bar-chart-tip]") as HTMLElement,
    );
    expect(pressed).toEqual(["2026-10-16"]);
    fireEvent.click(container.querySelector("[data-axis=x]") as HTMLElement);
    expect(pressed).toHaveLength(1);
    // The keyboard goes on from the bar the pointer pressed.
    await user.keyboard("{ArrowRight}{Enter}");
    await user.keyboard("[Space]");
    expect(pressed).toEqual(["2026-10-16", "2026-10-17", "2026-10-17"]);
    expect(getAllByRole("button", { pressed: false })).toHaveLength(30);
    rerender(chart("2026-10-17"));
    expect(
      getByRole("button", { pressed: true }).getAttribute("aria-label"),
    ).toBe(TIPS[16] as string);
  });

  test("formatValue가 있으면 막대마다 제 값과 이름을 적고 y축은 없다", () => {
    const { container } = render(
      <BarChart
        data={DATA.slice(0, 5)}
        label="비용"
        formatX={day}
        formatValue={(y) => `$${y}`}
      />,
    );
    expect(container.querySelector("[data-axis=y]")).toBeNull();
    expect(
      [...container.querySelectorAll("[data-axis=x] > span")].map(
        (label) => label.textContent,
      ),
    ).toEqual(["10/1", "10/2", "10/3", "10/4", "10/5"]);
    for (const datum of DATA.slice(0, 5))
      expect(container.textContent).toContain(`$${datum.y}`);
  });

  test("고른 색은 막대 맨 아래로 내려오고 나머지는 흐려진다", () => {
    const { container } = render(
      <BarChart
        data={[
          {
            x: "2026-10-01",
            y: 6,
            segments: [
              { value: 3, series: 1 },
              { value: 2, series: 2 },
              { value: 1, series: "rest" },
            ],
          },
        ]}
        label="비용"
        formatX={day}
        picked={2}
      />,
    );
    expect(
      [...container.querySelectorAll("[data-series]")].map((part) => [
        part.getAttribute("data-series"),
        part.className.includes("opacity-25"),
      ]),
    ).toEqual([
      ["2", false],
      ["1", true],
      ["rest", true],
    ]);
  });

  test("포인터가 고른 막대는 보고 안 된 날도 진하게 바뀌고 차트는 손가락 커서다", () => {
    const { container, getAllByRole } = render(<Chart />);
    const plot = container.querySelector(
      "[data-slot=bar-chart-plot]",
    ) as HTMLElement;
    expect(plot.className.split(" ")).toContain("cursor-pointer");
    const partial = getAllByRole("button")[13] as HTMLElement;
    expect(partial.dataset.partial).toBe("true");
    const mark = partial.firstElementChild as HTMLElement;
    expect(mark.className.split(" ")).toContain(
      "group-data-active:bg-chart-mark-active",
    );
  });

  test("Escape는 포인터나 포커스를 옮기지 않고 툴팁을 닫는다", async () => {
    const user = await setupUser();
    const { container, getAllByRole, getByRole } = render(<Chart />);
    const tipBox = () =>
      container.querySelector("[data-slot=bar-chart-tip]") as HTMLElement;
    getByRole("button", { name: "앞" }).focus();
    await user.tab();
    expect(tipBox().hidden).toBe(false);
    await user.keyboard("{Escape}");
    expect(tipBox().hidden).toBe(true);
    expect(document.activeElement === getAllByRole("button")[30]).toBe(true);
  });

  test("데이터가 바뀌어도 Tab 정지는 하나이고 마지막 막대다", () => {
    const one = (data: typeof DATA) => (
      <BarChart data={data} label="일자별 비용" formatX={day} />
    );
    const { getAllByRole, queryAllByRole, rerender } = render(one(DATA));
    const stops = () =>
      getAllByRole("button").flatMap((bar, i) =>
        bar.tabIndex === 0 ? [i] : [],
      );
    rerender(one(DATA.slice(0, 7)));
    expect(stops()).toEqual([6]);
    rerender(one([]));
    expect(queryAllByRole("button")).toHaveLength(0);
    rerender(one(DATA));
    expect(stops()).toEqual([29]);
  });

  test("기본 툴팁은 보고 안 된 날에 partialLabel을 붙인다", () => {
    const { getAllByRole } = render(
      <BarChart
        data={DATA}
        label="일자별 비용"
        formatX={day}
        partialLabel="보고 안 된 비용 있음"
      />,
    );
    const names = getAllByRole("button").map((b) =>
      b.getAttribute("aria-label"),
    );
    expect(names[12]).toBe("10/13 · 22 · 보고 안 된 비용 있음");
    expect(names[11]).toBe("10/12 · 21");
  });

  test("partialLabel이 없어도 기본 툴팁은 보고 안 된 날을 말한다", () => {
    const { getAllByRole } = render(
      <BarChart data={DATA} label="일자별 비용" formatX={day} />,
    );
    expect(getAllByRole("button")[12]?.getAttribute("aria-label")).toBe(
      "10/13 · 22 · 집계 중",
    );
  });

  test("막대의 이름은 툴팁 문장이고, 보고 안 된 날은 빗금으로 표시한다", () => {
    const { getAllByRole } = render(<Chart />);
    const bars = getAllByRole("button").slice(1);
    expect(bars.map((bar) => bar.getAttribute("aria-label"))).toEqual(
      DATA.map(tip),
    );
    expect(
      bars
        .filter((bar) => bar.dataset.partial !== undefined)
        .map((bar) => bar.getAttribute("aria-label")),
    ).toEqual([TIPS[12] ?? ""]);
  });

  test("y 눈금 다섯 개와, 시안의 간격으로 고른 x 라벨", () => {
    const { container } = render(<Chart />);
    const [yAxis, , xAxis] = [
      ...(container.querySelector("[data-slot=bar-chart]")?.children ?? []),
    ];
    expect([...(yAxis?.children ?? [])].map((n) => n.textContent)).toEqual([
      "$40",
      "$30",
      "$20",
      "$10",
      "$0",
    ]);
    expect([...(xAxis?.children ?? [])].map((n) => n.textContent)).toEqual([
      "10/6",
      "10/14",
      "10/22",
      "10/30",
    ]);
  });

  test("눈금은 저마다 제 격자선 위다: 처음은 맨 위, 끝은 바닥", () => {
    const { container } = render(
      <BarChart
        small
        data={DATA}
        label="일자별 세션 수, 30일"
        formatX={day}
        yMax={45}
        yIntervals={3}
      />,
    );
    const ticks = [
      ...container.querySelectorAll<HTMLElement>("[data-axis=y] > span"),
    ];
    expect(ticks.map((tick) => tick.textContent)).toEqual([
      "45",
      "30",
      "15",
      "0",
    ]);
    const tops = ticks.map((tick) => Number.parseFloat(tick.style.top));
    expect(tops[0]).toBe(0);
    expect(tops[1]).toBeCloseTo(33.333, 2);
    expect(tops[2]).toBeCloseTo(66.667, 2);
    expect(tops[3]).toBe(100);
    // One grid line a step, the baseline being the plot's border.
    expect(
      container.querySelector<HTMLElement>("[data-slot=bar-chart-plot]")?.style
        .backgroundSize,
    ).toMatch(/^100% 33\.33/);
  });

  test("small은 x 라벨을 넷까지 고르게 벌리고, 시안처럼 저마다 제 막대 가운데에 둔다", () => {
    const { container } = render(
      <BarChart small data={DATA} label="일자별 세션 수, 30일" formatX={day} />,
    );
    const labels = [
      ...container.querySelectorAll<HTMLElement>("[data-axis=x] > span"),
    ];
    expect(labels.map((label) => label.textContent)).toEqual([
      "10/6",
      "10/14",
      "10/22",
      "10/30",
    ]);
    expect(labels.map((label) => label.style.left)).toEqual([
      `${(5.5 / 30) * 100}%`,
      `${(13.5 / 30) * 100}%`,
      `${(21.5 / 30) * 100}%`,
      `${(29.5 / 30) * 100}%`,
    ]);
    expect(labels.every((label) => label.style.translate === "-50%")).toBe(
      true,
    );
    // A bar takes two thirds of its band, at most 28px, centred.
    const bar = container.querySelector("[data-slot=bar-chart-plot] button");
    expect(bar?.firstElementChild?.className).toContain("w-[68%]");
    expect(bar?.firstElementChild?.className).toContain("max-w-7");
    expect(bar?.firstElementChild?.className).toContain("mx-auto");
  });

  test("하루치 자료의 x 라벨은 한 번, 이틀치는 두 번이다", () => {
    const labels = (count: number) => {
      const { container, unmount } = render(
        <BarChart
          data={DATA.slice(0, count)}
          label="일자별 비용"
          formatX={day}
        />,
      );
      const text = [...container.querySelectorAll("[data-axis=x] > span")].map(
        (label) => label.textContent,
      );
      unmount();
      return text;
    };
    expect(labels(1)).toEqual(["10/1"]);
    expect(labels(2)).toEqual(["10/1", "10/2"]);
    expect(labels(3)).toEqual(["10/1", "10/2", "10/3"]);
  });

  test("x 라벨 수는 차트 폭 420 아래는 넷, 그 위는 여덟까지고 늘 끝을 포함한다", () => {
    const days = DATA.map((datum) => day(datum.x));
    // A 1440 or 390 card's plot (274, 268) and a 2560 one's (466).
    expect(fittedLabelIndexes(days, "band", 274)).toEqual([5, 13, 21, 29]);
    expect(fittedLabelIndexes(days, "band", 268)).toEqual([5, 13, 21, 29]);
    expect(fittedLabelIndexes(days, "band", 466)).toEqual([
      4, 9, 14, 19, 24, 29,
    ]);
    expect(fittedLabelIndexes(days, "point", 466)).toEqual([
      4, 9, 14, 19, 24, 29,
    ]);
    // Not laid out yet: four.
    expect(fittedLabelIndexes(days, "band", 0)).toEqual([5, 13, 21, 29]);
    expect(fittedLabelIndexes(days.slice(0, 7), "band", 274)).toEqual([
      0, 2, 4, 6,
    ]);
  });

  test("90일 주 묶음 13개의 x 라벨 글자 상자는 어느 폭에서도 8px 넘게 떨어진다", () => {
    // As the usage cards write the API's weeks back from 12/17.
    const weeks = [
      "9/19–9/24",
      "9/25–10/1",
      "10/2–10/8",
      "10/9–10/15",
      "10/16–10/22",
      "10/23–10/29",
      "10/30–11/5",
      "11/6–11/12",
      "11/13–11/19",
      "11/20–11/26",
      "11/27–12/3",
      "12/4–12/10",
      "12/11–12/17",
    ];
    // Plots at 1440, 1280 and 390 wide: the mockup's four would overlap.
    expect(fittedLabelIndexes(weeks, "band", 274)).toEqual([0, 4, 8, 12]);
    expect(fittedLabelIndexes(weeks, "band", 221)).toEqual([2, 7, 12]);
    expect(fittedLabelIndexes(weeks, "point", 274)).toEqual([2, 7, 12]);
    expect(fittedLabelIndexes(weeks, "point", 221)).toEqual([0, 6, 12]);
    for (const place of ["band", "point"] as const)
      for (let plot = 120; plot <= 1600; plot += 1) {
        const boxes = xLabelBoxes(
          weeks,
          fittedLabelIndexes(weeks, place, plot),
          place,
          plot,
        );
        for (let index = 1; index < boxes.length; index += 1)
          expect(
            (boxes[index]?.[0] ?? 0) - (boxes[index - 1]?.[1] ?? 0),
          ).toBeGreaterThanOrEqual(8);
      }
    // No box is estimated narrower than ego lite drew it in 11px Geist at
    // 1440 (Range widths): 53.3, 63.5, 53.9 and 56.0px; "11/18" 23.5px.
    const drawn: [string[], number[], number][] = [
      [weeks, [0, 4, 8, 12], 53.3],
      [weeks, [4], 63.5],
      [weeks, [8], 53.9],
      [weeks, [12], 56],
      [["11/18"], [0], 23.5],
    ];
    for (const [labels, indexes, width] of drawn)
      for (const [left, right] of xLabelBoxes(labels, indexes, "band", 274))
        expect(right - left).toBeGreaterThanOrEqual(width);
  });

  test("한글과 가나는 12px로 세어 시각 라벨이 서로 붙지 않는다", () => {
    for (const label of ["오후", "午後"])
      expect(xLabelBoxes([label], [0], "band", 100)).toEqual([[38, 62]]);
  });

  test("x 라벨은 끝에서부터 같은 간격으로 고른다(플롯 379)", () => {
    const days = DATA.map((datum) => day(datum.x));
    expect(fittedLabelIndexes(days, "point", 379)).toEqual([5, 11, 17, 23, 29]);
  });

  test("compact는 포커스 없는 이미지 하나이고 이름에 요약을 담는다", () => {
    const { getByRole, queryAllByRole } = render(
      <BarChart
        compact
        data={DATA.slice(0, 14)}
        label="Bash 일자별 호출, 최근 14일, 합계 287번"
        formatX={day}
      />,
    );
    expect(
      getByRole("img", { name: "Bash 일자별 호출, 최근 14일, 합계 287번" }),
    ).toBeTruthy();
    expect(queryAllByRole("button")).toHaveLength(0);
  });

  test("y축 꼭대기는 가장 큰 값을 2·4·6… × 10의 거듭제곱으로 올린다", () => {
    expect(niceMax([56.4])).toBe(60);
    expect(niceMax([80])).toBe(80);
    expect(niceMax([81])).toBe(100);
    expect(niceMax([0])).toBe(1);
    expect(niceMax([])).toBe(1);
  });
});
