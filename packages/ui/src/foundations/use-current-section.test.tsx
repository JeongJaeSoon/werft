import { afterAll, describe, expect, spyOn, test } from "bun:test";

import { setupDom } from "../test-support/dom.ts";

const { render, act, fireEvent, within } = await setupDom();
const { useCurrentSection } = await import("./use-current-section.ts");

/* happy-dom lays nothing out: the page is stated by hand, and every ResizeObserver hears it. */
const observed = new Map<ResizeObserverCallback, Element[]>();
class FakeResizeObserver {
  constructor(private readonly callback: ResizeObserverCallback) {}
  observe(element: Element) {
    observed.set(this.callback, [
      ...(observed.get(this.callback) ?? []),
      element,
    ]);
  }
  unobserve() {}
  disconnect() {
    observed.delete(this.callback);
  }
}
const realResizeObserver = globalThis.ResizeObserver;
globalThis.ResizeObserver =
  FakeResizeObserver as unknown as typeof ResizeObserver;
afterAll(() => {
  globalThis.ResizeObserver = realResizeObserver;
});

const IDS = ["a", "b", "c"] as const;

function Sections({ ids = IDS }: { readonly ids?: readonly string[] }) {
  const [current, pick] = useCurrentSection(ids);
  return (
    <>
      <output data-testid="current">{current}</output>
      <button type="button" onClick={() => pick("c")}>
        pick c
      </button>
      {/* The hook is given `ids`; all three sections are always on the page. */}
      {IDS.map((id) => (
        <section key={id} id={id} />
      ))}
    </>
  );
}

interface Page {
  readonly tops: Readonly<Record<string, number>>;
  readonly scrollY?: number;
  readonly scrollHeight?: number;
  readonly clientHeight?: number;
}

function layOut({
  tops,
  scrollY = 0,
  scrollHeight = 3000,
  clientHeight = 900,
}: Page) {
  for (const id of IDS) {
    const element = document.getElementById(id) as HTMLElement;
    element.getBoundingClientRect = () =>
      ({ top: tops[id] ?? 0 }) as unknown as DOMRect;
    element.getClientRects = () => [{}] as unknown as DOMRectList;
  }
  const root = document.documentElement;
  Object.defineProperty(root, "clientHeight", {
    configurable: true,
    value: clientHeight,
  });
  Object.defineProperty(root, "scrollHeight", {
    configurable: true,
    value: scrollHeight,
  });
  Object.defineProperty(window, "scrollY", {
    configurable: true,
    value: scrollY,
  });
}

const frame = () =>
  act(async () => {
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
  });

async function scrollTo(page: Page) {
  layOut(page);
  await act(async () => {
    fireEvent.scroll(window);
  });
  await frame();
}

const shown = () => within(document.body).getByTestId("current").textContent;

describe("useCurrentSection", () => {
  test("바닥에서 2px 안이면 마지막 구역이고 3px 떨어지면 아니다", async () => {
    render(<Sections />);
    // Reached the bottom: 1000 + 900 is 2 short of the 1902 page.
    await scrollTo({
      tops: { a: -900, b: -400, c: 800 },
      scrollY: 1000,
      scrollHeight: 1902,
    });
    expect(shown()).toBe("c");
    await scrollTo({
      tops: { a: -900, b: -400, c: 800 },
      scrollY: 1000,
      scrollHeight: 1903,
    });
    expect(shown()).toBe("b");
  });

  for (const type of [
    "wheel",
    "touchmove",
    "keydown",
    "pointerdown",
  ] as const) {
    test(`고른 구역은 ${type}으로 풀려 다시 읽는 구역을 따른다`, async () => {
      render(<Sections />);
      await act(async () => {
        within(document.body).getByRole("button").click();
      });
      await scrollTo({ tops: { a: 0, b: 400, c: 900 } });
      expect(shown()).toBe("c");
      await act(async () => {
        window.dispatchEvent(new Event(type));
      });
      await scrollTo({ tops: { a: 0, b: 400, c: 900 } });
      expect(shown()).toBe("a");
    });
  }

  test("body 크기가 바뀌면 스크롤 없이도 다시 재고, 지나면 지켜보기를 멈춘다", async () => {
    const { unmount } = render(<Sections />);
    layOut({ tops: { a: -500, b: 50, c: 700 } });
    const watching = Array.from(observed.entries());
    expect(watching).toHaveLength(1);
    expect(watching[0]?.[1]).toEqual([document.body]);
    await act(async () => {
      watching[0]?.[0]([], {} as ResizeObserver);
    });
    await frame();
    expect(shown()).toBe("b");
    unmount();
    expect(observed.size).toBe(0);
  });

  test("창 크기가 바뀌면 스크롤 없이도 지금 구역을 다시 잰다", async () => {
    render(<Sections />);
    layOut({ tops: { a: -500, b: 50, c: 700 } });
    await act(async () => {
      fireEvent.resize(window);
    });
    await frame();
    expect(shown()).toBe("b");
  });

  test("한 frame에 scroll이 여러 번 와도 frame은 하나만 잡는다", async () => {
    const scheduled = spyOn(globalThis, "requestAnimationFrame");
    try {
      render(<Sections />);
      scheduled.mockClear();
      layOut({ tops: { a: -500, b: 50, c: 700 } });
      await act(async () => {
        fireEvent.scroll(window);
        fireEvent.scroll(window);
        fireEvent.scroll(window);
      });
      expect(scheduled).toHaveBeenCalledTimes(1);
    } finally {
      scheduled.mockRestore();
    }
  });

  test("ids가 바뀌면 새 구역으로 다시 붙어 바로 잰다", () => {
    const { rerender } = render(<Sections ids={["a", "b"]} />);
    layOut({ tops: { a: -500, b: -100, c: 50 } });
    rerender(<Sections ids={["a", "b", "c"]} />);
    expect(shown()).toBe("c");
  });

  test("지나면 붙였던 창 listener를 모두 떼고 잡아 둔 frame을 취소한다", () => {
    const TYPES = [
      "scroll",
      "resize",
      "wheel",
      "touchmove",
      "keydown",
      "pointerdown",
    ];
    const pair = (calls: readonly (readonly unknown[])[]) =>
      calls
        .filter(([type]) => TYPES.includes(type as string))
        .map(([type, listener]) => [type, listener] as const);
    const added = spyOn(window, "addEventListener");
    const removed = spyOn(window, "removeEventListener");
    const cancelled = spyOn(globalThis, "cancelAnimationFrame");
    try {
      const { unmount } = render(<Sections />);
      layOut({ tops: { a: -500, b: 50, c: 700 } });
      // The frame it asks for has not run yet when the page goes away.
      fireEvent.scroll(window);
      unmount();
      expect(
        pair(added.mock.calls)
          .map(([type]) => type)
          .sort(),
      ).toEqual([...TYPES].sort());
      expect(pair(removed.mock.calls)).toEqual(
        expect.arrayContaining(pair(added.mock.calls)),
      );
      expect(cancelled).toHaveBeenCalledTimes(1);
    } finally {
      added.mockRestore();
      removed.mockRestore();
      cancelled.mockRestore();
    }
  });
});
