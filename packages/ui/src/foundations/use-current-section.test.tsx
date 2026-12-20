import { afterAll, describe, expect, test } from "bun:test";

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

function Sections() {
  const [current, pick] = useCurrentSection(IDS);
  return (
    <>
      <output data-testid="current">{current}</output>
      <button type="button" onClick={() => pick("c")}>
        pick c
      </button>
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
});
